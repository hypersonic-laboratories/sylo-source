// The browser box's downloads and uploads (docs/specs/browser-box/v1.md, rules 136 to 142): which files the box keeps by their bytes and
// name, and what its `downloads`, `download_end` and `upload` answers hold. The broker keeps a download only of a type `downloadType` gives;
// your Sylo reads the records it lists, takes each kept one's bytes, and keeps its words as a document.
import { decodeUtf8 } from "../json.ts";
import { MAX_DOWNLOAD_BYTES, MAX_LISTED_DOWNLOADS } from "./ops.ts";

/** The types the box keeps a download of (rule 137): those a document's words are read from. */
export const downloadTypes = ["pdf", "rtf", "office", "text"] as const;
export type DownloadType = (typeof downloadTypes)[number];
/** A download's state in its record (rule 138). */
export const downloadStates = ["coming", "done", "refused", "failed"] as const;
export type DownloadState = (typeof downloadStates)[number];
/** Why the box refused a download (rule 137). */
export type DownloadRefusal = "size" | "type";

/** How far into a file a PDF's mark may start: at any of its first 1025 bytes (rule 137). */
const PDF_REACH = 1024;
const OFFICE_ENDINGS = [".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".epub"];
const TEXT_ENDINGS = [".txt", ".csv", ".tsv", ".md", ".markdown", ".json", ".xml", ".ics", ".vcf"];
const DOWNLOAD_NAME = /^d[1-9][0-9]{0,3}$/;
const MAX_FILE = 120;
const LINE_BREAKING = /[\p{Cc}\u2028\u2029]/u;

/** The endings a text file's name keeps (rule 137), which `sylo browser upload` keeps on a document's file name too (the commands spec, rule 131). */
export const textEndings: readonly string[] = TEXT_ENDINGS;

/** A file's type by its bytes and name, as rule 137 reads it; undefined for none the box keeps (`not_allowed_type`). */
export function downloadType(name: string, bytes: Uint8Array): DownloadType | undefined {
  if (holdsAt(bytes, "%PDF-", PDF_REACH)) {
    return "pdf";
  }
  if (startsWith(bytes, [0x7b, 0x5c, 0x72, 0x74, 0x66])) {
    return "rtf";
  }
  const lower = asciiLower(name);
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) && OFFICE_ENDINGS.some((ending) => lower.endsWith(ending))) {
    return "office";
  }
  if (TEXT_ENDINGS.some((ending) => lower.endsWith(ending))) {
    const body = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? bytes.subarray(3) : bytes;
    return !body.includes(0) && decodeUtf8(body) !== undefined ? "text" : undefined;
  }
  return undefined;
}

const OFFICE_MEDIA: Readonly<Record<string, string>> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".epub": "application/epub+zip",
};
const TEXT_MEDIA: Readonly<Record<string, string>> = {
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".xml": "application/xml",
  ".ics": "text/calendar",
  ".vcf": "text/vcard",
};

/** The media type a kept download is filed under (the commands spec, rule 130): from the type its bytes gave, and its name's ending. */
export function downloadMedia(type: DownloadType, name: string): string {
  const lower = asciiLower(name);
  const ending = (table: Readonly<Record<string, string>>): string | undefined => Object.entries(table).find(([end]) => lower.endsWith(end))?.[1];
  switch (type) {
    case "pdf":
      return "application/pdf";
    case "rtf":
      return "application/rtf";
    case "office":
      return ending(OFFICE_MEDIA) ?? "application/octet-stream";
    case "text":
      return ending(TEXT_MEDIA) ?? "text/plain";
  }
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.length <= bytes.length && prefix.every((byte, index) => bytes[index] === byte);
}

// `mark` starting at one of the first `reach` + 1 bytes.
function holdsAt(bytes: Uint8Array, mark: string, reach: number): boolean {
  const wanted = [...mark].map((character) => character.charCodeAt(0));
  for (let at = 0; at <= reach && at + wanted.length <= bytes.length; at++) {
    if (wanted.every((byte, index) => bytes[at + index] === byte)) {
      return true;
    }
  }
  return false;
}

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** One download as `downloads` lists it (rules 138 and 139). */
export type DownloadRecord =
  | { readonly download: string; readonly file: string; readonly state: "coming" | "failed"; readonly size: number }
  | { readonly download: string; readonly file: string; readonly state: "done"; readonly size: number; readonly type: DownloadType }
  | { readonly download: string; readonly file: string; readonly state: "refused"; readonly size: number; readonly why: DownloadRefusal };

/** A `downloads` result's text (rule 139): its records, oldest first; undefined for anything else. */
export function readBoxDownloads(text: string): readonly DownloadRecord[] | undefined {
  const parsed = parseObject(text);
  const list = parsed?.downloads;
  if (parsed === undefined || Object.keys(parsed).length !== 1 || !Array.isArray(list) || list.length > MAX_LISTED_DOWNLOADS) {
    return undefined;
  }
  const records: DownloadRecord[] = [];
  for (const item of list) {
    const record = recordOf(item);
    if (record === undefined) {
      return undefined;
    }
    records.push(record);
  }
  return records;
}

function recordOf(value: unknown): DownloadRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const { download, file, state, size, type, why, ...rest } = value as Record<string, unknown>;
  if (!isNamed(download, file) || !isSize(size) || Object.keys(rest).length > 0) {
    return undefined;
  }
  return stateOf(download, file, size, state, type, why);
}

function isNamed(download: unknown, file: unknown): download is string {
  return typeof download === "string" && DOWNLOAD_NAME.test(download) && typeof file === "string" && isFile(file);
}

function isSize(size: unknown): size is number {
  return typeof size === "number" && Number.isSafeInteger(size) && size >= 0;
}

// The members a state carries: a type once done, a why when refused, and neither otherwise.
function stateOf(download: string, file: unknown, size: number, state: unknown, type: unknown, why: unknown): DownloadRecord | undefined {
  if (typeof file !== "string") {
    return undefined;
  }
  if (state === "done") {
    const kind = downloadTypes.find((each) => each === type);
    return kind !== undefined && why === undefined && size <= MAX_DOWNLOAD_BYTES ? { download, file, state, size, type: kind } : undefined;
  }
  if (state === "refused") {
    return (why === "size" || why === "type") && type === undefined ? { download, file, state, size, why } : undefined;
  }
  return (state === "coming" || state === "failed") && type === undefined && why === undefined ? { download, file, state, size } : undefined;
}

// A file name as rule 138 writes one: 1 to 120 code points of one line, no white space at either end.
function isFile(file: string): boolean {
  const points = [...file].length;
  return points >= 1 && points <= MAX_FILE && file.isWellFormed() && file === file.trim() && !LINE_BREAKING.test(file);
}

/** A `download_end` result's text (rule 141): the download it named; undefined for anything else. */
export function readBoxDownloadEnded(text: string): string | undefined {
  const parsed = parseObject(text);
  const download = parsed?.download;
  return parsed !== undefined && Object.keys(parsed).length === 2 && typeof download === "string" && DOWNLOAD_NAME.test(download) && parsed.ended === true
    ? download
    : undefined;
}

/** An `upload` result's text (rule 142): the part answered, `{part, parts}`, or with the last, the bytes set; undefined for anything else. */
export function readBoxUploaded(text: string): { readonly part: number; readonly parts: number } | { readonly uploaded: number } | undefined {
  const parsed = parseObject(text);
  if (parsed === undefined) {
    return undefined;
  }
  const keys = Object.keys(parsed);
  const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
  if (keys.length === 1 && count(parsed.uploaded)) {
    return { uploaded: parsed.uploaded };
  }
  return keys.length === 2 && count(parsed.part) && count(parsed.parts) && parsed.part < parsed.parts ? { part: parsed.part, parts: parsed.parts } : undefined;
}

function parseObject(text: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
}
