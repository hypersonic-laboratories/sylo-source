/** A fetched file held for a viewer, on the web: a Blob, shown from an object URL that is let go with the file. */

import type { Held } from "./held";

/** The types a copy may be given: what a viewer draws from its address. Anything else (a page, a script, a vector picture) is plain bytes to the browser. */
const DRAWN = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "audio/wav",
  "audio/mpeg",
  "audio/aac",
  "audio/mp4",
  "audio/ogg",
  "audio/flac",
]);

/** Nothing is held on the web beyond the page: a reload lets every copy go. */
export function sweepHeld(): void {}

export async function hold(bytes: Uint8Array, _name: string, mime: string): Promise<Held> {
  // the type comes from the name, which is the host's: a blob the browser may open as a page would run what the file says, so only a drawn type is kept
  const blob = new Blob([bytes as BlobPart], { type: DRAWN.has(mime) ? mime : "application/octet-stream" });
  const uri = URL.createObjectURL(blob);
  return { source: blob, uri, release: () => URL.revokeObjectURL(uri) };
}
