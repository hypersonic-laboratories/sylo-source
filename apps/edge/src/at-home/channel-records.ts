// A device's reads and writes of its Sylo's records and blobs at home (client protocol, rule 956; the home spec, rules 36 to 38): the
// backend refuses them for a home account, so a device asks its computer through its channel, with the backend's own route shapes, and the
// runtime answers from its own store as the backend would. A write carries the request proof the backend would take for it, by a device the
// pinned chain lists, over the request's digest; a write without one, or by a device the chain doesn't list, is refused as the backend
// refuses it. No route of the vault is answered: it stays at the backend, devices' only.
//
// Bodies and answers over 1 MB come in parts, each frame naming its `part` and the `parts` in all. Nothing here is logged but route names,
// statuses and counts.

import type { ChannelOpener } from "@sylo/crypto";
import { matchRoute } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_RECORD_PARTS, RECORD_PART_BYTES, type RecordAnswerFrame, type RecordRequestFrame, recordRequestFrameSchema } from "@sylo/protocol/client/home";
import type { Log } from "../log.ts";
import type { BackendAnswer } from "../sylo-backend.ts";
import type { SyloKeys } from "../sylo-keys.ts";
import type { LocalBlobs } from "./blobs.ts";
import type { LocalRecords } from "./records.ts";

/** The routes a device reaches through its channel (rule 956), every one but the vault's. */
const ROUTES = ["post_changeset", "get_record", "list_records", "get_changes", "put_blob", "get_blob", "delete_blob"] as const;
type ChannelRoute = (typeof ROUTES)[number];
const WRITES: readonly ChannelRoute[] = Object.freeze(["post_changeset", "put_blob", "delete_blob"] as const);

/** A request whose body comes in parts, waiting for its last. */
interface Parts {
  readonly frame: RecordRequestFrame;
  readonly bodies: Uint8Array[];
}

export interface ChannelRecordsSides {
  readonly records: LocalRecords;
  readonly blobs: LocalBlobs;
  readonly keys: SyloKeys;
  readonly log: Log;
}

const encoder = new TextEncoder();

export class ChannelRecords {
  readonly #sides: ChannelRecordsSides;
  /** Bodies in parts, by channel's opener and request id; a channel's go when it ends, as the answers would. */
  readonly #parts = new Map<string, Parts>();

  constructor(sides: ChannelRecordsSides) {
    this.#sides = sides;
  }

  /**
   * Answers `text` when it is a `record_request` (true), each answer frame given to `reply`; any other frame is the object's (false). A
   * request that isn't one the schema takes is answered 400, so the device never waits on it.
   */
  answer(opener: ChannelOpener, text: string, reply: (text: string) => void): boolean {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return false;
    }
    if (typeof json !== "object" || json === null || (json as { readonly type?: unknown }).type !== "record_request") {
      return false;
    }
    const { v: _, ...members } = json as Record<string, unknown>;
    const parsed = recordRequestFrameSchema.safeParse(members);
    if (!parsed.success) {
      const requestId = typeof members.requestId === "string" ? members.requestId : undefined;
      if (requestId !== undefined) {
        sendAnswer(reply, requestId, 400, { error: "invalid_request" });
      }
      return true;
    }
    void this.#take(opener, parsed.data, reply).catch(() => sendAnswer(reply, parsed.data.requestId, 503, { error: "unavailable" }));
    return true;
  }

  async #take(opener: ChannelOpener, frame: RecordRequestFrame, reply: (text: string) => void): Promise<void> {
    let whole = frame;
    if (frame.parts !== undefined) {
      const key = `${encodeBase64url(opener.device)}:${frame.requestId}`;
      const held = this.#parts.get(key) ?? { frame, bodies: [] };
      held.bodies.push(decodeBase64url(frame.body ?? "") ?? new Uint8Array());
      if (held.bodies.length < frame.parts || held.bodies.length > MAX_RECORD_PARTS) {
        this.#parts.set(key, held);
        return;
      }
      this.#parts.delete(key);
      const { part: _part, parts: _parts, ...rest } = held.frame;
      whole = { ...rest, body: encodeBase64url(concat(held.bodies)) };
    }
    const answered = await this.#route(opener, whole);
    this.#sides.log("home.records", { status: answered.status });
    sendAnswer(reply, frame.requestId, answered.status, answered.body);
  }

  async #route(opener: ChannelOpener, frame: RecordRequestFrame): Promise<{ readonly status: number; readonly body: unknown }> {
    const matched = matchRoute(frame.method, frame.target);
    const name = matched.ok ? (matched.matched.route.name as string) : undefined;
    if (!matched.ok || name === undefined || !(ROUTES as readonly string[]).includes(name)) {
      return { status: 404, body: { error: "not_found" } };
    }
    const route = name as ChannelRoute;
    const segments = matched.matched.segments;
    const query = new URLSearchParams(matched.matched.query ?? "");
    const body = decodeBase64url(frame.body ?? "") ?? new Uint8Array();
    if (segments.includes("vault")) {
      return { status: 403, body: { error: "caller_not_allowed" } };
    }
    if (WRITES.includes(route)) {
      const refused = await this.#proven(opener, frame, body);
      if (refused !== undefined) {
        return refused;
      }
    }
    return this.#answerRoute(route, segments, query, body);
  }

  /** What the home's store answers for a route the request named, already checked. */
  async #answerRoute(
    route: ChannelRoute,
    segments: readonly string[],
    query: URLSearchParams,
    body: Uint8Array,
  ): Promise<{ readonly status: number; readonly body: unknown }> {
    const { records, blobs } = this.#sides;
    switch (route) {
      case "post_changeset":
        return jsonOf(await records.changeset(body));
      case "get_record":
        return jsonOf(records.getRecord(segments[2] ?? "", segments[3] ?? "", segments[4] ?? ""), (record) => ({ record }));
      case "list_records":
        return jsonOf(records.listRecords(segments[2] ?? "", segments[3] ?? "", query.get("after") ?? undefined));
      case "get_changes":
        return jsonOf(records.changes(Number(query.get("after") ?? "0")));
      case "put_blob":
        return jsonOf(await blobs.put(segments[2] ?? "", body));
      case "get_blob": {
        const read = await blobs.get(segments[2] ?? "");
        return read.ok ? { status: 200, body: read.body } : refusal(read);
      }
      case "delete_blob":
        return jsonOf(await blobs.delete(segments[2] ?? "", query.get("idem") ?? ""));
    }
  }

  /**
   * A write's request proof (backend API rule 85), checked against the pinned chain and the request's digest: a full device's own key, or a
   * browser's under its grant, by the device the chain lists. Undefined when it passes.
   */
  async #proven(opener: ChannelOpener, frame: RecordRequestFrame, body: Uint8Array): Promise<{ readonly status: number; readonly body: unknown } | undefined> {
    const proof = decodeBase64url(frame.proof ?? "");
    if (proof === undefined || proof.length === 0) {
      return { status: 401, body: { error: "unauthenticated" } };
    }
    // The body's own hash, which the request digest covers; not Sylo protocol crypto.
    const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
    const verified = this.#sides.keys.verifyRequestProof({ proof, method: frame.method, target: frame.target, bodyDigest });
    if (!verified.ok) {
      return { status: 401, body: { error: "unauthenticated", detail: verified.code } };
    }
    if (!sameBytes(verified.device, opener.device)) {
      return { status: 403, body: { error: "caller_not_allowed" } };
    }
    return undefined;
  }
}

function jsonOf<T>(answer: BackendAnswer<T>, wrap: (body: T) => unknown = (body) => body): { readonly status: number; readonly body: unknown } {
  return answer.ok ? { status: 200, body: wrap(answer.body) } : refusal(answer);
}

function refusal(answer: Extract<BackendAnswer<unknown>, { ok: false }>): { readonly status: number; readonly body: unknown } {
  return {
    status: answer.status,
    body: {
      error: answer.code,
      ...(answer.detail === undefined ? {} : { detail: answer.detail }),
      ...(answer.conflicts === undefined ? {} : { conflicts: answer.conflicts }),
    },
  };
}

/** Sends an answer, its body JSON or bytes, in parts of 1 MB once it is past one (rule 956). */
function sendAnswer(reply: (text: string) => void, requestId: string, status: number, body: unknown): void {
  const bytes = body instanceof Uint8Array ? body : encoder.encode(JSON.stringify(body));
  const frame = (part: Uint8Array, at?: { readonly part: number; readonly parts: number }): RecordAnswerFrame => ({
    type: "record_answer",
    requestId,
    status,
    body: encodeBase64url(part),
    ...(at === undefined ? {} : at),
  });
  if (bytes.length <= RECORD_PART_BYTES) {
    reply(JSON.stringify({ v: 1, ...frame(bytes) }));
    return;
  }
  const parts = Math.ceil(bytes.length / RECORD_PART_BYTES);
  for (let part = 0; part < parts; part++) {
    reply(JSON.stringify({ v: 1, ...frame(bytes.subarray(part * RECORD_PART_BYTES, (part + 1) * RECORD_PART_BYTES), { part, parts }) }));
  }
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
