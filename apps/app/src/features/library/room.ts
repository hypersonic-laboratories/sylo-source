/**
 * Whether the Library has room (client protocol, rules 430 and 913): nothing is let go to make room, so a person whose Library fills is told, plainly, near
 * the limit and at it, in the words of the storage line. The limits are the server's (`MAX_ARTIFACTS`, `MAX_ARTIFACTS_TOTAL_BYTES`): one count of what the
 * server keeps (its documents and pictures, not Files), read from the Library's own items.
 *
 *   libraryRoom(items)   // "ok" | "near" (from nine tenths of either limit) | "full"
 *
 * The words for near and full are the storage screens' (./storage/model.ts `roomWords`).
 */
import { MAX_ARTIFACTS, MAX_ARTIFACTS_TOTAL_BYTES, MAX_PICTURE_ARTIFACT_BYTES } from "@sylo/protocol/client/artifacts";

import type { Room } from "@/core/files/drive-usage";

import type { LibraryItem } from "./types";

export type { Room };

const NEAR = 0.9;

export function libraryRoom(items: readonly LibraryItem[]): Room {
  let count = 0;
  let bytes = 0;
  for (const item of items) {
    if (item.remote?.kind === "document" && item.kind !== "link") {
      count += 1;
      // a picture's file is its WebP, three quarters of the base64 text the server keeps as its body
      bytes += item.kind === "photo" ? Math.ceil((item.file.bytes * 4) / 3) : item.file.bytes;
    }
  }
  // full is where the next picture would be refused (the room checked for it, at the most one takes)
  if (count >= MAX_ARTIFACTS || bytes + MAX_PICTURE_ARTIFACT_BYTES > MAX_ARTIFACTS_TOTAL_BYTES) {
    return "full";
  }
  return count >= MAX_ARTIFACTS * NEAR || bytes >= MAX_ARTIFACTS_TOTAL_BYTES * NEAR ? "near" : "ok";
}
