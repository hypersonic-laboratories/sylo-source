// A track's sealed record (kind `track`, scope `files`, the file's own id): encoded as JSON with the schema's members alone and opened only against the schema,
// so a record of another shape is no track.
import { type TrackRecord, trackRecordSchema } from "@sylo/protocol/client/music";
import type { RecordContext } from "../sealed-store.ts";

export const TRACK_KIND = "track";

export function trackContext(id: string, version: number): RecordContext {
  return { use: "record", scope: "files", kind: TRACK_KIND, id, version };
}

export function encodeTrack(record: TrackRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(trackRecordSchema.parse(record)));
}

/** The record the bytes hold, or undefined when they are not one. */
export function decodeTrack(bytes: Uint8Array): TrackRecord | undefined {
  try {
    const parsed = trackRecordSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
