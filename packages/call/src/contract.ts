// The contract between a person's Sylo (its Durable Object, in its deployment's jurisdiction, which holds the call's turns, keys and record) and the call's own
// `PhoneCall` object (in North America, beside the line, which takes the media stream). They are two classes of the same Worker talking over
// RPC; this is the shape of what passes, so both sides and their tests agree on it. Nothing here is a wire format a client sees.
//
// What `PhoneCall` holds is sealed already: it gets the person's `conversation` public key, makes a fresh key for each recording part, wraps
// that key to the public key in the part's header and seals each 5-second segment under it. It can seal, never open. Once your Sylo has copied
// a call's parts into its own storage (from where they go to the backend as the person's blobs), it tells `PhoneCall` to purge, and
// `PhoneCall` deletes its storage.
//
// A part is never authenticated (the sealer holds no secret), so anyone with the public key could make one. What makes a part trustworthy is
// the call record your Sylo writes, authenticated: it names each part's id and length, and nothing uses a part whose id and length don't match
// the record's (`checkHandedPart` when your Sylo takes parts from `PhoneCall`, `checkOpenedPart` when a device opens one to play it).

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { audioMs, SEGMENT_BYTES, SEGMENT_MS } from "./recording.ts";

/** The crypto core's KEM for X25519, the only one a scope's epoch uses today. */
export const PART_KEM = 32;
/** The most segments one `segments` call hands over: 24 of 80,000 bytes is under 2 MB, well inside an RPC's limit. */
export const MAX_SEGMENTS_BATCH = 24;
/** How long a `listen(true)` keeps the feed up: your Sylo renews it while anyone listens, so a Sylo that restarted stops paying for it. */
export const LISTEN_LEASE_MS = 60_000;
/** How often your Sylo renews the listen-in's lease while it holds a listener. */
export const LISTEN_RENEW_MS = 20_000;

/** What your Sylo gives `PhoneCall` when the line answers. */
export interface PhoneCallSetup {
  /** The call's id. */
  readonly call: string;
  /** The account slot of the person's Sylo (`slotOfSylo`), which events go back to. */
  readonly slot: string;
  /** Whether the call is recorded (the `record` setting); with it off, `PhoneCall` starts no stream, keeps no audio and feeds no listen-in. */
  readonly record: boolean;
  /** The KEM of the `conversation` epoch's key: `PART_KEM`. */
  readonly kem: number;
  /** The person's current `conversation` epoch public key, base64url: each part's key is wrapped to it. */
  readonly conversationKey: string;
  /** The line's id for the call, which `streaming_start` is sent to. */
  readonly callControlId: string;
  /** When the line answered, ms since the epoch: parts are placed on the call's timeline from it. */
  readonly answeredAt: number;
}

/** A recording part as `PhoneCall` hands it over: where it sits and its sealed header; the segments come separately. */
export interface PartRecord {
  /** The part's id, base64url, made by the crypto core; bound into its header and segments. */
  readonly id: string;
  /** Its order in the call, from 0. */
  readonly sequence: number;
  /** Its start on the call's timeline, ms from the answer. */
  readonly offsetMs: number;
  /** Its audio's length, ms. */
  readonly lengthMs: number;
  /** How many sealed segments it has. */
  readonly segments: number;
  /** The sealed header (the wrapped part key and the part's id), base64url. */
  readonly header: string;
  /** Whether the part is still being written: the stream feeding it hasn't stopped. */
  readonly open: boolean;
}

/** One sealed segment of a part, as handed over. */
export interface SealedSegment {
  readonly part: string;
  readonly index: number;
  /** The segment sealed under the part's key, its index bound in, base64url. */
  readonly sealed: string;
  /** How many bytes of stereo µ-law it seals: what the part's length is counted from. */
  readonly audioBytes: number;
}

/** Listen-in's feed at the media server: the publishing session and track a listener's session pulls. */
export interface ListenFeed {
  readonly session: string;
  readonly track: string;
}

/** What `PhoneCall` tells your Sylo, by RPC to the person's object (`SyloPhoneCallHook`). */
export type PhoneCallEvent =
  /** The stream reached us and a part began, `gapMs` after the last one ended (or after the answer, for the first). */
  | {
      readonly type: "part_started";
      readonly call: string;
      readonly part: string;
      readonly sequence: number;
      readonly offsetMs: number;
      readonly gapMs: number;
    }
  /** A part ended (the stream stopped, the object restarted, or the call ended) with this many segments. */
  | {
      readonly type: "part_ended";
      readonly call: string;
      readonly part: string;
      readonly sequence: number;
      readonly lengthMs: number;
      readonly segments: number;
    }
  /** The stream was lost and couldn't be started again: the rest of the call has no recording and no listen-in. */
  | { readonly type: "stream_lost"; readonly call: string }
  /** Listen-in's feed is up at this session and track, or down (neither): a listener on an older feed hears nothing more. */
  | { readonly type: "listen_feed"; readonly call: string; readonly session?: string; readonly track?: string };

/** What your Sylo calls on `PhoneCall`. Each method is idempotent: a retry after a restart does the same thing once. */
export interface PhoneCallApi {
  /** Sets the call up and starts the stream; a second setup for the same call changes nothing, one for another call is refused. */
  setup(setup: PhoneCallSetup): Promise<void>;
  /** The stream stopped or failed (the line's webhook, with its stream id when it named one): start it again and open a new part. */
  streamStopped(stream?: string): Promise<void>;
  /**
   * Starts (or renews for `LISTEN_LEASE_MS`) or stops feeding listen-in: only while someone listens. Answers the feed once the media server
   * has it, or undefined when no audio is flowing, the call keeps none, or listen-in isn't configured here.
   */
  listen(on: boolean): Promise<ListenFeed | undefined>;
  /** The call ended: close the open part, sealing what is held, and stop the feed. */
  end(): Promise<void>;
  /** The parts so far, in order. */
  parts(): Promise<readonly PartRecord[]>;
  /** A part's sealed segments from `from` (inclusive), at most `limit` (up to `MAX_SEGMENTS_BATCH`) of them, for copying out in batches. */
  segments(part: string, from: number, limit: number): Promise<readonly SealedSegment[]>;
  /** Your Sylo has taken every part: delete everything. */
  purge(): Promise<void>;
}

/** What the person's Sylo offers `PhoneCall`: the one method it calls back on. */
export interface SyloPhoneCallHook {
  phoneCallEvent(event: PhoneCallEvent): Promise<void>;
}

/** Why a set of parts can't be stored as they are. */
export type PartsProblem = "order" | "overlap" | "segments" | "id" | "open";

/**
 * Checks the parts `PhoneCall` handed over before your Sylo stores them: numbered in order from 0, with distinct ids, none starting before the
 * last one ended, none still open, and each with the segments its length takes (5 seconds each, the last shorter). Undefined when they are fine.
 */
export function checkParts(parts: readonly PartRecord[]): PartsProblem | undefined {
  const ids = new Set<string>();
  let end = 0;
  for (const [index, part] of parts.entries()) {
    if (part.sequence !== index) {
      return "order";
    }
    if (ids.has(part.id) || !/^[A-Za-z0-9_-]{16,64}$/u.test(part.id)) {
      return "id";
    }
    ids.add(part.id);
    if (part.open) {
      return "open";
    }
    if (part.offsetMs < end) {
      return "overlap";
    }
    end = part.offsetMs + part.lengthMs;
    if (part.segments !== Math.ceil(part.lengthMs / SEGMENT_MS)) {
      return "segments";
    }
  }
  return undefined;
}

/** A part's length from its segments' audio bytes: what `part_ended` reports. */
export function partLengthMs(segmentBytes: readonly number[]): number {
  return segmentBytes.reduce((sum, bytes) => sum + audioMs(bytes), 0);
}

/** Why one handed-over part's segments don't make the part its record says. */
export type HandedPartProblem = "count" | "order" | "part" | "size" | "length";

/**
 * Checks a part's segments as `PhoneCall` handed them over against the part's record, before your Sylo keeps them: as many as it says, in
 * index order from 0, each of this part, each but the last a full 5 seconds of stereo µ-law, and their audio as long as the part says, to the
 * millisecond. A part that fails is refused, never stored.
 */
export function checkHandedPart(part: PartRecord, segments: readonly SealedSegment[]): HandedPartProblem | undefined {
  if (segments.length !== part.segments) {
    return "count";
  }
  for (const [index, segment] of segments.entries()) {
    if (segment.index !== index) {
      return "order";
    }
    if (segment.part !== part.id) {
      return "part";
    }
    const last = index === segments.length - 1;
    if (!Number.isSafeInteger(segment.audioBytes) || segment.audioBytes <= 0 || segment.audioBytes % 2 !== 0) {
      return "size";
    }
    if (last ? segment.audioBytes > SEGMENT_BYTES : segment.audioBytes !== SEGMENT_BYTES) {
      return "size";
    }
  }
  return partLengthMs(segments.map((segment) => segment.audioBytes)) === part.lengthMs ? undefined : "length";
}

/** Why an opened part isn't the one the call's record names. */
export type OpenedPartProblem = "id" | "length";

/**
 * Checks a part a device opened (the crypto core's `open_part`) against the place the call's record gives it: the same id, and audio exactly as
 * long as the record says (stereo µ-law, two bytes a sample frame), in the segments that length takes. Undefined when it matches; a part that
 * doesn't is never played.
 */
export function checkOpenedPart(
  place: { readonly id: string; readonly lengthMs: number },
  opened: { readonly part: Uint8Array; readonly audio: Uint8Array; readonly segments: number },
): OpenedPartProblem | undefined {
  if (encodeBase64url(opened.part) !== place.id) {
    return "id";
  }
  const lengthOk = opened.audio.length % 2 === 0 && audioMs(opened.audio.length) === place.lengthMs;
  return lengthOk && opened.segments === Math.ceil(opened.audio.length / SEGMENT_BYTES) ? undefined : "length";
}

/** A part's bytes, as the crypto objects spec lays them out and a blob holds them: its header, then its sealed segments in index order. */
export function partBytes(header: Uint8Array, segments: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(segments.reduce((sum, segment) => sum + segment.length, header.length));
  out.set(header);
  let at = header.length;
  for (const segment of segments) {
    out.set(segment, at);
    at += segment.length;
  }
  return out;
}

/** The longest Sylo name a slot carries, in bytes: its base64url is then at most 128 characters, as a call token's slot may be. */
const MAX_SYLO_NAME_BYTES = 96;

/**
 * The account slot for the person's Sylo, from the name its object goes by (`<account>.main`): that name's UTF-8 in base64url, so a call's
 * token and routing tag carry it in their own alphabet and the line's events and the call's object route back to that object. Throws on an
 * empty name or one past 96 bytes: no Sylo is named so.
 */
export function slotOfSylo(name: string): string {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length === 0 || bytes.length > MAX_SYLO_NAME_BYTES) {
    throw new Error("a Sylo's name is 1 to 96 bytes");
  }
  return encodeBase64url(bytes);
}

/** The name of the Sylo a slot routes to, or undefined for a slot no `slotOfSylo` made. */
export function syloOfSlot(slot: string): string | undefined {
  const bytes = decodeBase64url(slot);
  if (bytes === undefined || bytes.length === 0 || bytes.length > MAX_SYLO_NAME_BYTES) {
    return undefined;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
