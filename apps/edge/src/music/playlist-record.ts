// A playlist's sealed record (kind `playlist`, scope `files`, the playlist's own id): its name and its tracks' ids in order.
import { type PlaylistRecord, playlistRecordSchema } from "@sylo/protocol/client/music";
import type { RecordContext } from "../sealed-store.ts";

export const PLAYLIST_KIND = "playlist";

export function playlistContext(id: string, version: number): RecordContext {
  return { use: "record", scope: "files", kind: PLAYLIST_KIND, id, version };
}

export function encodePlaylist(record: PlaylistRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(playlistRecordSchema.parse(record)));
}

/** The record the bytes hold, or undefined when they are not one. */
export function decodePlaylist(bytes: Uint8Array): PlaylistRecord | undefined {
  try {
    const parsed = playlistRecordSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** A playlist's id: `p` and 21 characters of the base64url alphabet. */
export function newPlaylistId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `p${btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "")
    .slice(0, 21)}`;
}
