/**
 * What a tile can be drawn from, decided from the item alone (no read): which items get a thumbnail made of their own contents, how, and the
 * limits that keep the work small. Pure; ./thumbs.ts runs it.
 *
 *   thumbSpec(item)      // { how, ... } or undefined: the item keeps its designed face
 *   thumbKey(item)       // what the thumbnail was made from: a changed file or page is made again
 *   imageMime(bytes)     // the picture type the bytes begin as, or undefined (never trusted from a name)
 *
 * How, by what the item is:
 *   image  a PNG, JPEG, GIF, WebP, AVIF or BMP file: drawn as it is, by the image view, from a data: address (kept small: past IMAGE_MAX_BYTES it is not)
 *   svg    an SVG file, or a document that is one: drawn as an IMAGE only (never inline, never with script) after the same strict check the viewer makes (`drawableSvg`)
 *   html   a page (a file, or a document your Sylo wrote): its markup is rendered once, by the thumbnailer (./host.ts), to a small JPEG; no script runs
 *   text   CSV, JSON, text and Markdown files: their first lines, as the code face draws them
 *   photo  a picture too big for the thumbnailer's view or one it can not read (HEIC): the platform's decoder makes the JPEG (./media.ts), where it can from bytes
 *   video  one frame and the length, and pdf its first page, the same way
 * A picture your Sylo made has its own face (a photo item), and anything else keeps its designed tile.
 */
import { fileType, isSvgDocument, SVG_MAX_BYTES } from "../../../core/files/kind";

import type { LibraryItem } from "../types";
import { THUMB_RENDERER } from "./host";
import { MAKES_FROM_BYTES } from "./media-from-bytes";
import { mediaKind } from "./media-shared";

export type ThumbHow = "image" | "svg" | "html" | "text" | "photo" | "video" | "pdf";

export type ThumbSpec = {
  how: ThumbHow;
  /** Where the contents are: a stored file's bytes by its id, or a document's words by its id. */
  from: { kind: "file" | "document"; id: string };
  /** The size the list gave: a read of more than the limit for its `how` is not made. */
  bytes: number;
  sha256?: string;
  /** What the file says it is, for the decoder of a `photo`, `video` or `pdf`. */
  mime?: string;
};

/** The most a raster picture may be to be drawn from its own bytes (the address is held in memory and a decoder is given it whole). */
export const IMAGE_MAX_BYTES = 1_500_000;
/** The most a page is read for: the thumbnailer cuts it again (host.ts `THUMB_SOURCE_MAX`), but a page larger than a frame takes is not worth the read. */
export const HTML_MAX_BYTES = 1_400_000;
/** The most a text file is read for, and how much of it a face keeps (its first lines: a few hundred characters, cut at a code point). */
export const TEXT_MAX_BYTES = 2_000_000;
export const TEXT_KEEP = 700;

const TEXT_TYPES: ReadonlySet<string> = new Set(["csv", "json", "text", "markdown"]);

/** The most a picture, a video or a PDF is read for to make its thumbnail: the Drive's own file limit. */
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;

/** `fromBytes`: whether this platform makes thumbnails of pictures, videos and PDFs from bytes it reads (the web); the default is this platform's. */
export function thumbSpec(item: LibraryItem, { fromBytes = MAKES_FROM_BYTES }: { fromBytes?: boolean } = {}): ThumbSpec | undefined {
  if (item.kind !== "document" || item.file.waiting) {
    return undefined;
  }
  const { name, mime, bytes, sha256 } = item.file;
  const remote = item.remote;
  if (remote === undefined) {
    return undefined;
  }
  const type = fileType({ name, media: mime });
  if (remote.kind === "document") {
    // a document your Sylo wrote: a page or a drawing has something to show beyond its words (the Markdown face draws those)
    const from = { kind: "document" as const, id: remote.id };
    if (isSvgDocument(item)) {
      return bytes <= SVG_MAX_BYTES ? { how: "svg", from, bytes } : undefined;
    }
    return item.document.format === "HTML" && bytes <= HTML_MAX_BYTES ? { how: "html", from, bytes } : undefined;
  }
  const from = { kind: "file" as const, id: remote.id };
  const base = { from, bytes, ...(sha256 === undefined ? {} : { sha256 }) };
  const media = { ...base, mime };
  switch (type) {
    case "html":
      return bytes <= HTML_MAX_BYTES ? { how: "html", ...base } : undefined;
    case "svg":
      return bytes <= SVG_MAX_BYTES ? { how: "svg", ...base } : undefined;
    case "image":
      if (bytes <= IMAGE_MAX_BYTES && !/\.hei[cf]$/iu.test(name) && !/hei[cf]/iu.test(mime)) return { how: "image", ...base };
      return fromBytes && bytes <= MEDIA_MAX_BYTES ? { how: "photo", ...media } : undefined;
    default: {
      if (TEXT_TYPES.has(type)) return bytes <= TEXT_MAX_BYTES ? { how: "text", ...base } : undefined;
      const kind = mediaKind(mime, name);
      return fromBytes && (kind === "video" || kind === "pdf") && bytes <= MEDIA_MAX_BYTES ? { how: kind, ...media } : undefined;
    }
  }
}

/**
 * What the thumbnail was made from and by: the item and the content it had (a document's version, a stored file's hash, else its size and time), how it is
 * made, and the renderer that drew it (a page, a drawing and a picture all go through it; a text file's head is not drawn). A changed file or page, a different `how`, or a newer renderer is made again; nothing else is, so a
 * thumbnail kept by an older renderer is never handed back as if it were this one's.
 */
export function thumbKey(item: LibraryItem): string {
  if (item.kind !== "document") return item.id;
  const how = thumbSpec(item)?.how ?? "none";
  const content =
    item.remote?.kind === "document" && item.remote.version !== undefined
      ? `v${item.remote.version}`
      : (item.file.sha256 ?? `${item.file.bytes}@${item.addedAt}`);
  return `${item.id}|${content}|${how}${how === "text" || how === "none" ? "" : `|r${THUMB_RENDERER}`}`;
}

/** What a tile asks for its thumbnail again on: the key above, and the reference the list gave (it arrives after the upload that made it, with no change to the file). */
export const askKey = (item: LibraryItem): string => `${thumbKey(item)}|${item.thumb?.of ?? ""}|${item.thumb?.r ?? ""}`;

/** The picture type the bytes begin as, by their signature; undefined for anything a decoder should not be handed as a picture. */
export function imageMime(bytes: Uint8Array): string | undefined {
  const at = (i: number) => bytes[i] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return "image/gif";
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50)
    return "image/webp";
  if (at(0) === 0x42 && at(1) === 0x4d) return "image/bmp";
  // ISO base media: `ftyp` then the `avif` brand
  if (at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70 && at(8) === 0x61 && at(9) === 0x76 && at(10) === 0x69 && at(11) === 0x66)
    return "image/avif";
  return undefined;
}

/** The first lines of a text file for a face: its first TEXT_KEEP code points, never a binary file's (a NUL), cut on a line when it can be. */
export function textHead(bytes: Uint8Array): string | undefined {
  const head = bytes.subarray(0, TEXT_KEEP * 4);
  if (head.includes(0)) {
    return undefined;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8").decode(head);
  } catch {
    return undefined;
  }
  const points = Array.from(text.replace(/^\uFEFF/u, ""));
  if (points.length <= TEXT_KEEP && head.length === bytes.length) {
    return points.join("").trimEnd();
  }
  const cut = points.slice(0, TEXT_KEEP).join("");
  const line = cut.lastIndexOf("\n");
  return (line > TEXT_KEEP / 2 ? cut.slice(0, line) : cut).trimEnd();
}
