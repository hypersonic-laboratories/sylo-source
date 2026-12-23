// Plain text out of an attached file's bytes, for the model to read. A pure function over hostile bytes: no keys, no network, nothing logged,
// and every size is bounded while it is produced. Runs on Workers and Node, so it uses web-standard APIs only.

import { decodeStrict, ExtractFail, type FailureCode, type Gathered, gathered, newBudget, newSink } from "./attachment-extract-core.ts";
import { type ArchiveFormat, extractArchive } from "./attachment-extract-office.ts";
import { extractPdf } from "./attachment-extract-pdf.ts";
import { extractRtf } from "./attachment-extract-rtf.ts";
import { htmlText } from "./attachment-extract-xml.ts";
import { openZip, type Zip } from "./attachment-extract-zip.ts";

export const EXTRACT_TEXT_MAX = 100_000;
export const EXTRACT_INPUT_MAX = 10 * 1024 * 1024;

export type FileFormat = "pdf" | "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "epub" | "rtf" | "text";

export type Extracted =
  | { readonly ok: true; readonly format: FileFormat; readonly text: string; readonly pages?: number; readonly truncated: boolean }
  | { readonly ok: false; readonly code: FailureCode };

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(
  (
    "txt md markdown csv tsv json jsonl yaml yml toml xml html htm log ini cfg conf js ts tsx jsx py rb go rs java kt swift c h cpp hpp cs php sh sql " +
    "css scss tex srt vtt ics vcf"
  ).split(" "),
);
// Formats that are recognised by their bytes only: a file that claims one of these but is not that format is not text either.
const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set(["pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "rtf"]);
const SNIFF_BYTES = 8192;
const PDF_HEADER_REACH = 1024;

// --- output rules ----------------------------------------------------------------------------------------------------------------------

function isStrippedControl(code: number): boolean {
  return (code < 32 && code !== 10 && code !== 9) || (code >= 127 && code <= 159) || code === 0xfeff;
}

// What hides or reorders text, or breaks its line, other than the two joiners that scripts and emoji are written with: the zero-width and soft characters,
// the bidirectional marks, overrides and isolates, the word joiner and the invisible operators, and the tag characters (a surrogate pair in UTF-16).
const HIDDEN_FORMAT = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u180E]|\uDB40[\uDC00-\uDC7F]/g;
const LINE_SEPARATORS = /[\u2028\u2029\u0085]/g;

function stripControls(text: string): string {
  let out = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (isStrippedControl(text.charCodeAt(i))) {
      out += text.slice(start, i);
      start = i + 1;
    }
  }
  const bare = start === 0 ? text : out + text.slice(start);
  return bare.replace(LINE_SEPARATORS, "\n").replace(HIDDEN_FORMAT, "");
}

function squeezeLines(text: string): string {
  const out: string[] = [];
  let blank = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trimEnd();
    if (trimmed.length === 0) {
      blank = out.length > 0;
    } else {
      if (blank) {
        out.push("");
      }
      blank = false;
      out.push(trimmed);
    }
  }
  return out.join("\n");
}

/** The text cut to `max` code points on a code point boundary, or undefined if it already fits. */
function cutPoints(text: string, max: number): string | undefined {
  if (text.length <= max) {
    return undefined;
  }
  let at = 0;
  for (let points = 0; points < max && at < text.length; points++) {
    const code = text.charCodeAt(at);
    at += code >= 0xd800 && code <= 0xdbff ? 2 : 1;
  }
  return at < text.length ? text.slice(0, at).trimEnd() : undefined;
}

/** Applies the output rules: no control characters but newline and tab, one blank line at most, no trailing spaces, capped on a code point. */
/** The most of a file's raw text that is cleaned: 10 times what is kept, so a file that is mostly blank lines is never split into millions of them. */
const CLEAN_WINDOW = EXTRACT_TEXT_MAX * 10;

function cleanText(rawText: string): { readonly text: string; readonly truncated: boolean } {
  const windowed = rawText.length > CLEAN_WINDOW;
  const raw = windowed ? rawText.slice(0, CLEAN_WINDOW) : rawText;
  const wellFormed = stripControls(raw.replace(/\r\n?/g, "\n")).toWellFormed();
  const squeezed = squeezeLines(wellFormed);
  const cut = cutPoints(squeezed, EXTRACT_TEXT_MAX);
  return cut === undefined ? { text: squeezed, truncated: windowed } : { text: cut, truncated: true };
}

function finish(format: FileFormat, part: Gathered): Extracted {
  const { text, truncated } = cleanText(part.text);
  if (text.length === 0) {
    return { ok: false, code: "no_text" };
  }
  const base = { ok: true, format, text, truncated: truncated || part.overflowed } as const;
  return part.pages === undefined ? base : { ...base, pages: part.pages };
}

// --- format detection ------------------------------------------------------------------------------------------------------------------

function hasAscii(bytes: Uint8Array, text: string, at: number): boolean {
  if (at < 0 || at + text.length > bytes.length) {
    return false;
  }
  for (let i = 0; i < text.length; i++) {
    if (bytes[at + i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const reach = Math.min(bytes.length, PDF_HEADER_REACH + 5);
  for (let at = 0; at + 5 <= reach; at++) {
    if (hasAscii(bytes, "%PDF-", at)) {
      return true;
    }
  }
  return false;
}

function baseName(name: string): string {
  return name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1).toLowerCase();
}

function extensionOf(name: string): string {
  const base = baseName(name);
  return base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
}

/** Environment files carry secrets; they are never read, whatever their declared type. */
function isEnvFile(name: string): boolean {
  const base = baseName(name);
  return base === ".env" || base.startsWith(".env.") || base.endsWith(".env");
}

/** UTF-8 (BOM stripped) or BOM-marked UTF-16, strictly; undefined for anything else, including bytes with NULs near the start. */
function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeStrict(bytes.subarray(2), "utf-16le");
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeStrict(bytes.subarray(2), "utf-16be");
  }
  return bytes.subarray(0, SNIFF_BYTES).includes(0) ? undefined : decodeStrict(bytes, "utf-8");
}

const DECLARED_TYPES: ReadonlyMap<string, ArchiveFormat> = new Map([
  ["application/vnd.oasis.opendocument.text", "odt"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"],
  ["application/vnd.oasis.opendocument.presentation", "odp"],
  ["application/epub+zip", "epub"],
]);

async function archiveFormat(zip: Zip): Promise<ArchiveFormat | undefined> {
  if (zip.has("word/document.xml")) {
    return "docx";
  }
  if (zip.has("xl/workbook.xml")) {
    return "xlsx";
  }
  if (zip.has("ppt/presentation.xml")) {
    return "pptx";
  }
  const declared = DECLARED_TYPES.get(((await zip.readText("mimetype")) ?? "").trim());
  if (declared === "epub" ? zip.has("META-INF/container.xml") : declared !== undefined && zip.has("content.xml")) {
    return declared;
  }
  return zip.has("META-INF/container.xml") && zip.names.some((entry) => /\.xhtml$/i.test(entry)) ? "epub" : undefined;
}

type Detected = { readonly format: "pdf" | "rtf" | "text" } | { readonly format: ArchiveFormat; readonly zip: Zip };

function looksLikeText(name: string, mime: string): boolean {
  const extension = extensionOf(name);
  if (isEnvFile(name) || DOCUMENT_EXTENSIONS.has(extension)) {
    return false;
  }
  return TEXT_EXTENSIONS.has(extension) || mime.toLowerCase().startsWith("text/");
}

async function detect(bytes: Uint8Array, name: string, mime: string, zipBudget: ReturnType<typeof newBudget>): Promise<Detected | undefined> {
  if (hasPdfHeader(bytes)) {
    return { format: "pdf" };
  }
  if (hasAscii(bytes, "{\\rtf", 0)) {
    return { format: "rtf" };
  }
  if (hasAscii(bytes, "PK\x03\x04", 0)) {
    const zip = openZip(bytes, zipBudget);
    const format = await archiveFormat(zip);
    return format === undefined ? undefined : { format, zip };
  }
  return looksLikeText(name, mime) && decodeText(bytes) !== undefined ? { format: "text" } : undefined;
}

/** Decides the format from the bytes first; the name or type only counts for plain text, and then only if the bytes really are text. */
export async function fileFormat(bytes: Uint8Array, name: string, mime: string): Promise<FileFormat | undefined> {
  if (bytes.length > EXTRACT_INPUT_MAX) {
    return undefined;
  }
  try {
    return (await detect(bytes, name, mime, newBudget()))?.format;
  } catch {
    return undefined;
  }
}

// --- entry point -----------------------------------------------------------------------------------------------------------------------

/** Whether a file is a web page by its name: what is kept of one as words drops its markup and CSS, which `pageSource` gives. */
export function isPageName(name: string): boolean {
  const extension = extensionOf(name);
  return extension === "html" || extension === "htm";
}

/** A kept page as it was written, its markup and CSS among it, under the same output rules as words but whole and with its blank lines; undefined when it is no text. */
export function pageSource(bytes: Uint8Array): string | undefined {
  const decoded = decodeText(bytes);
  return decoded === undefined ? undefined : stripControls(decoded.replace(/\r\n?/g, "\n")).toWellFormed();
}

function extractPlain(bytes: Uint8Array, name: string, mime: string): Gathered {
  const decoded = decodeText(bytes) ?? "";
  const isHtml = isPageName(name) || (extensionOf(name) === "" && mime.toLowerCase().startsWith("text/html"));
  if (!isHtml) {
    return { text: decoded, overflowed: false };
  }
  const sink = newSink();
  htmlText(decoded, sink);
  return gathered(sink);
}

async function run(bytes: Uint8Array, name: string, mime: string): Promise<Extracted> {
  const budget = newBudget();
  const detected = await detect(bytes, name, mime, budget);
  if (detected === undefined) {
    return { ok: false, code: "not_allowed_type" };
  }
  if ("zip" in detected) {
    return finish(detected.format, await extractArchive(detected.format, detected.zip));
  }
  if (detected.format === "pdf") {
    return finish("pdf", await extractPdf(bytes, budget));
  }
  return finish(detected.format, detected.format === "rtf" ? extractRtf(bytes) : extractPlain(bytes, name, mime));
}

export async function extractText(bytes: Uint8Array, name: string, mime: string): Promise<Extracted> {
  if (bytes.length > EXTRACT_INPUT_MAX) {
    return { ok: false, code: "too_big" };
  }
  try {
    return await run(bytes, name, mime);
  } catch (error) {
    return { ok: false, code: error instanceof ExtractFail ? error.code : "unreadable" };
  }
}
