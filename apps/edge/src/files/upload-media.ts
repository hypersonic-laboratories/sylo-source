// What an uploaded file is, found from its bytes and never from the device's claim (client protocol, rule 553, capability `drive_folders`): a picture by its header, a
// document or text by the reader attachments use, a video or other well-known container by its signature. The first bytes are enough for all but a document's words,
// which are read only when the whole file is at hand (a file of one piece or less).
import { EXTRACT_TEXT_MAX, extractText, type FileFormat } from "@sylo/loop/attachment-extract";
import { checkAttachmentImage } from "@sylo/loop/attachment-image";
import { MAX_FILE_WORDS } from "@sylo/protocol/client/files";

const DOCUMENT_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  epub: "application/epub+zip",
  rtf: "application/rtf",
  text: "text/plain",
} as const satisfies Record<FileFormat, string>;

/** How much of a file's start is kept to tell what it is. */
export const HEAD_BYTES = 8192;

const ascii = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));

const TEXT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  xml: "application/xml",
  ics: "text/calendar",
  vcf: "text/vcard",
});

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

const HEIC_BRANDS: readonly string[] = Object.freeze(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);
const RIFF_KINDS: Readonly<Record<string, string>> = Object.freeze({ WAVE: "audio/wav", "AVI ": "video/x-msvideo" });
/** Signatures at the very start of a file: the first bytes as text, and the type they mean. */
const STARTS: readonly (readonly [string, string])[] = Object.freeze([
  ["ID3", "audio/mpeg"],
  ["OggS", "audio/ogg"],
  ["fLaC", "audio/flac"],
  ["PK\u0003\u0004", "application/zip"],
  ["%PDF-", "application/pdf"],
  ["\u001a\u0045\u00df\u00a3", "video/webm"],
] as const);

function boxed(head: Uint8Array): string | undefined {
  const brand = ascii(head, 8, 12);
  if (HEIC_BRANDS.includes(brand)) {
    return "image/heic";
  }
  if (brand === "avif") {
    return "image/avif";
  }
  return brand === "qt  " ? "video/quicktime" : "video/mp4";
}

/** The media type of a container recognised by its signature: HEIC, video, audio and a few others; undefined for any other. */
function signature(head: Uint8Array): string | undefined {
  if (head.length >= 12 && ascii(head, 4, 8) === "ftyp") {
    return boxed(head);
  }
  if (head.length >= 12 && ascii(head, 0, 4) === "RIFF") {
    return RIFF_KINDS[ascii(head, 8, 12)];
  }
  return STARTS.find(([start]) => ascii(head, 0, start.length) === start)?.[1];
}

export interface UploadKind {
  readonly media: string;
  /** The words read from it, when it is a document or text and the whole file was at hand. */
  readonly words?: { readonly text: string; readonly cut: boolean };
  readonly pages?: number;
}

async function readDocument(whole: Uint8Array, name: string): Promise<UploadKind | undefined> {
  const read = await extractText(whole, name, "application/octet-stream");
  if (!read.ok) {
    return undefined;
  }
  const all = [...read.text];
  const points = all.slice(0, Math.min(EXTRACT_TEXT_MAX, MAX_FILE_WORDS));
  const media = read.format === "text" ? (TEXT_TYPES[extensionOf(name)] ?? DOCUMENT_TYPES.text) : DOCUMENT_TYPES[read.format];
  return {
    media,
    ...(points.length === 0 ? {} : { words: { text: points.join(""), cut: read.truncated || points.length < all.length } }),
    ...(read.pages === undefined ? {} : { pages: read.pages }),
  };
}

/**
 * What a file is. `head` is its first bytes; `whole` its bytes when the file is one piece or less, which a document's words are read from. Picture headers, then the
 * reader attachments use for documents and text, then container signatures; anything else is `application/octet-stream`.
 */
export async function kindOfUpload(head: Uint8Array, name: string, whole: Uint8Array | undefined): Promise<UploadKind> {
  const image = checkAttachmentImage(head);
  if (image !== undefined) {
    return { media: image };
  }
  const contained = signature(head);
  const readable = contained === undefined || contained === "application/pdf" || contained === "application/zip";
  const document = whole !== undefined && readable ? await readDocument(whole, name) : undefined;
  return document ?? { media: contained ?? "application/octet-stream" };
}
