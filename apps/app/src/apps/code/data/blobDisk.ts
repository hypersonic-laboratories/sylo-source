/** The web keeps no file beyond the page: a picture is asked for again after a reload (data/blobs.ts has no store then). */
import type { BlobDisk } from "./blobs";

export function makeBlobDisk(): BlobDisk | undefined {
  return undefined;
}
