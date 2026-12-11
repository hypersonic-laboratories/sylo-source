// A kept call's recording, opened on this device for playback (client protocol, rule 712; crypto objects spec, rules 170 to 173; backend API
// spec, rule 47): each part's blob read with the person's own session; the blob's envelope opened, authenticated, under the blob context
// `{use: "blob", scope: "conversation", id}`; the sealed part inside it opened in the crypto core with the `conversation` scope's keys; and
// the parts laid out on the call's timeline by the sealed call record, with silence wherever a part is missing. Nothing of the audio is
// written anywhere but memory here; the player writes the WAV to a temporary file of its own and deletes it.
//
// A recording part is never authenticated (its sealer holds no secret), so what the call record says of it is what is trusted: a part whose
// id isn't the record's, or whose audio isn't exactly as long as the record says (`checkOpenedPart`, shared with your Sylo), is not played.
// The record itself, and each blob's envelope, are sealed and authenticated by the person's Sylo.
import { checkOpenedPart } from "@sylo/call/contract";
import { type CallPart, callPartsInOrder, MAX_CALL_PARTS } from "@sylo/protocol/client/call";

/** Stereo µ-law at 8 kHz: a byte a sample, two channels (the line's audio as a part holds it). */
export const PART_BYTES_PER_MS = 16;
/** The scope a recording part's blob is sealed to (client protocol, rule 712). */
export const RECORDING_SCOPE = "conversation";

/** The context a part's blob envelope is sealed under (backend API spec, rule 47): the same one your Sylo seals it under. */
export function partBlobContext(blob: string): { readonly use: "blob"; readonly scope: typeof RECORDING_SCOPE; readonly id: string } {
  return { use: "blob", scope: RECORDING_SCOPE, id: blob };
}

/** A part's blob read from the backend: its bytes, or why not (`blob_not_found`, `network`, a status code). */
export type BlobRead = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly code: string };

/** A part opened by the crypto core: its id (16 bytes), its segments' audio joined in order and how many segments, or the core's code. */
export type PartOpened =
  | { readonly ok: true; readonly part: Uint8Array; readonly audio: Uint8Array; readonly segments: number }
  | { readonly ok: false; readonly code: string };

/**
 * What opens a recording: reading a blob with the person's session, opening its envelope (authenticated, under `partBlobContext`) with this
 * device's keys, and opening the part of `call` it holds.
 */
export interface RecordingSource {
  readBlob(blob: string): Promise<BlobRead>;
  /** The blob envelope's payload, the sealed part's bytes; undefined when it doesn't open as the person's, under that blob's context. */
  openBlob(blob: string, envelope: Uint8Array): Uint8Array | undefined;
  openPart(call: string, bytes: Uint8Array): PartOpened;
}

/**
 * Why a part wasn't played: its blob not read, its envelope not opened, the part inside not opened, not the part the record names, or not as
 * long as the record says.
 */
export type PartProblem = "unread" | "unsealed" | "unopened" | "wrong_part" | "length";

/** One part of the recording as playback lays it out: its place, and its audio (empty when it wasn't opened). */
export interface PlayedPart {
  readonly place: { readonly id: string; readonly offsetMs: number; readonly lengthMs: number };
  readonly audio: Uint8Array;
  readonly problem?: PartProblem;
}

/** The recording opened: every part the record names, in order, each with its audio or why it has none. */
export interface OpenedRecording {
  readonly parts: readonly PlayedPart[];
  /** How many parts didn't open: the player says part of the recording couldn't be played. */
  readonly missing: number;
}

/** Why no recording could be opened at all: the record names no parts, or names them out of order or too many. */
export type RecordingRefusal = "none" | "invalid";

/**
 * Opens each part the record names, one after the other (a 15-minute part is about 14 MB: one at a time keeps the memory down), and checks
 * each against the record before any of its audio is kept.
 */
export async function openRecording(
  source: RecordingSource,
  callId: string,
  parts: readonly CallPart[],
): Promise<{ readonly ok: true; readonly recording: OpenedRecording } | { readonly ok: false; readonly refusal: RecordingRefusal }> {
  if (parts.length === 0) {
    return { ok: false, refusal: "none" };
  }
  if (parts.length > MAX_CALL_PARTS || !callPartsInOrder(parts) || new Set(parts.map((part) => part.id)).size !== parts.length) {
    return { ok: false, refusal: "invalid" };
  }
  const played: PlayedPart[] = [];
  for (const part of parts) {
    played.push(await openOne(source, callId, part));
  }
  return { ok: true, recording: { parts: played, missing: played.filter((part) => part.problem !== undefined).length } };
}

async function openOne(source: RecordingSource, callId: string, part: CallPart): Promise<PlayedPart> {
  const place = { id: part.id, offsetMs: part.offsetMs, lengthMs: part.lengthMs };
  const none = (why: PartProblem): PlayedPart => ({ place, audio: new Uint8Array(), problem: why });
  const read = await source.readBlob(part.blob).catch((): BlobRead => ({ ok: false, code: "network" }));
  if (!read.ok) {
    return none("unread");
  }
  const sealed = source.openBlob(part.blob, read.bytes);
  if (sealed === undefined) {
    return none("unsealed");
  }
  const opened = source.openPart(callId, sealed);
  if (!opened.ok) {
    return none("unopened");
  }
  const mismatch = checkOpenedPart(place, opened);
  if (mismatch !== undefined) {
    return none(mismatch === "id" ? "wrong_part" : "length");
  }
  return { place, audio: opened.audio };
}
