/**
 * An attachment that was kept in the Library when its message was sent (client protocol, rule 1010): its reference names the file (`file`). What the chat
 * does with that is two small things. A file's chip opens that Library item instead of a reader of its words, unless the Library has been read and no longer
 * lists it. And the device that sent a file has its contents in hand, so it makes the file's thumbnail then and puts it for every device (the Library's
 * thumbnail service, `offer`), with no read of the file back.
 */

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";

import { sha256 } from "../../../core/platform/sha256";
import { itemFromFile } from "../../library/stored";
import { offerThumb } from "../../library/thumb/thumbs";

import { readBytes } from "./preview/read-source";

export type ChipOpens = { readonly kind: "library"; readonly id: string } | { readonly kind: "reader" };

/** What a file's chip opens: the Library item when the message names one and the Library does not say it is gone, else the words the file was read as. */
export function chipOpens(ref: AttachmentRef, library: { readonly items: readonly { readonly id: string }[]; readonly live: boolean }): ChipOpens {
  if (ref.file === undefined) {
    return { kind: "reader" };
  }
  return library.live && !library.items.some((item) => item.id === ref.file) ? { kind: "reader" } : { kind: "library", id: ref.file };
}

/** The most of a file this device reads to make its thumbnail: a bigger one is left to the backfill, as the thumbnailer would refuse it anyway. */
const OFFER_MAX_BYTES = 2_000_000;
const offered = new Set<string>();

/** Makes a file's thumbnail of the bytes this device sent, once per file. A file it can not read, or that is too big, is left to any device's backfill. */
export async function offerFiled(ref: AttachmentRef, source: unknown): Promise<void> {
  const file = ref.file;
  if (file === undefined || ref.kind !== "file" || source === undefined || offered.has(file) || ref.size > OFFER_MAX_BYTES) {
    return;
  }
  offered.add(file);
  try {
    const bytes = await readBytes(source);
    if (bytes.length > OFFER_MAX_BYTES) {
      return;
    }
    const item = itemFromFile({
      id: file,
      name: ref.name,
      media: ref.mime,
      size: bytes.length,
      sha256: encodeBase64url(sha256(bytes)),
      source: { kind: "attachment" },
      at: new Date().toISOString(),
      waiting: false,
      words: ref.mime.startsWith("text/"),
    });
    offerThumb(item, new TextDecoder().decode(bytes));
  } catch {
    // the file can't be read back here: the backfill makes its thumbnail when a tile asks
    offered.delete(file);
  }
}

/** Forgets what was offered: another person signed in. */
export function resetFiled(): void {
  offered.clear();
}
