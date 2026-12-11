/**
 * What a file or a document is, in one place: the Library, the chat's cards, the reader and the export all ask here, so a page is a page everywhere.
 *
 *   fileType({ name, media, head? })   // "html" | "svg" | "markdown" | "json" | "csv" | "text" | "pdf" | "image" | "other"
 *   fileMedia({ name, media })         // the media type a name makes of a vague one ("text/csv" for a .csv filed as octet-stream); never an active type
 *   documentName(title, type)          // a document's file name: the title as it is when it already ends in an extension, else .md or .html
 *
 * Order of evidence: the name's extension (a file called hello.html is HTML whatever it was filed as), then a page's first markup in the first
 * bytes (a download with no name), then the media type. A name with two extensions (`hello.html.md`, as a page kept as Markdown was named) is a page
 * when its words are one. A title alone never makes a document a page: its words must begin as one (`startsAsPage`, shared with `sylo doc write`).
 * Nothing here reads more than the head it is given and nothing here draws; how each type is shown is the caller's. The type picks a renderer; it
 * never changes what a blob is served as (`fileMedia` does not upgrade a guess to HTML or SVG, which a browser runs in the app's own origin).
 */

import { startsAsPage } from "@sylo/protocol/client/doc-page";

export type FileType = "html" | "svg" | "markdown" | "json" | "csv" | "text" | "pdf" | "image" | "other";

const BY_EXTENSION: Readonly<Record<string, FileType>> = {
  html: "html",
  htm: "html",
  xhtml: "html",
  svg: "svg",
  md: "markdown",
  markdown: "markdown",
  json: "json",
  csv: "csv",
  tsv: "csv",
  txt: "text",
  text: "text",
  log: "text",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  heic: "image",
};

const BY_MEDIA: Readonly<Record<string, FileType>> = {
  "text/html": "html",
  "application/xhtml+xml": "html",
  "image/svg+xml": "svg",
  "text/markdown": "markdown",
  "application/json": "json",
  "text/csv": "csv",
  "text/tab-separated-values": "csv",
  "text/plain": "text",
  "application/pdf": "pdf",
};

/** The media type each type is. */
const MEDIA_OF: Readonly<Partial<Record<FileType, string>>> = {
  html: "text/html",
  svg: "image/svg+xml",
  markdown: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  text: "text/plain",
  pdf: "application/pdf",
};

const extensionOf = (name: string): string => {
  const ext = name.slice(name.lastIndexOf(".") + 1);
  return name.includes(".") && /^[A-Za-z0-9]{1,8}$/u.test(ext) ? ext.toLowerCase() : "";
};

export { startsAsPage };

/** The elements a fragment of a page begins with: blocks and styles, never an inline tag that a sentence of Markdown could open with. */
const FRAGMENT_START = /^<(?:h[1-6]|p|div|section|article|main|header|footer|nav|aside|ul|ol|table|figure|blockquote|pre|style|form)[\s/>]/iu;
/** A line of Markdown's own marks: a heading, a list item, a quote, a fence or a table row, which a note that is only a fragment never has outside its tags. */
const MARKDOWN_MARK = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|~~~|\|.*\|\s*$)/mu;

/**
 * Whether text is only a fragment of a page (`<h1>Hello</h1><p>...</p>`, no `<html>`): it begins with a block element and, with its tags taken out, holds none
 * of Markdown's own marks. Such a note is drawn as the page it is (a fragment inside our frame, under the same policy), never as Markdown with its tags
 * stripped; a Markdown note that merely opens with a tag (a README's `<h1 align=center>` over `## Install`) stays Markdown.
 */
export function startsAsFragment(text: string): boolean {
  const start = text
    .slice(0, 4096)
    .replace(/^\uFEFF/u, "")
    .replace(/^(?:\s|<!--[\s\S]*?-->)*/u, "");
  if (!FRAGMENT_START.test(start)) {
    return false;
  }
  return !MARKDOWN_MARK.test(start.replace(/<[^>]*>/gu, "\n"));
}

/** Whether text is a page or a fragment of one: the words a document is drawn as a page by, whatever format it was kept under. */
export function readsAsPage(text: string): boolean {
  return startsAsPage(text) || startsAsFragment(text);
}

/** Whether text, all of it, is one JSON object or array: a note filed as Markdown that is really data. */
export function isJsonDocument(text: string): boolean {
  const start = text.replace(/^\uFEFF/u, "").trimStart();
  if (start[0] !== "{" && start[0] !== "[") {
    return false;
  }
  try {
    JSON.parse(text.replace(/^\uFEFF/u, ""));
    return true;
  } catch {
    return false;
  }
}

export type DocumentKind = "html" | "svg" | "json" | "csv" | "markdown";

/** Whether `text` begins as an SVG does: an `<svg` root, after a byte order mark, white space, comments and an XML declaration. Reads the head only. */
export function startsAsSvg(text: string): boolean {
  return beginsAsSvg(text.slice(0, 4096));
}

/**
 * Whether text ends where an SVG does: its root closes (`</svg>`), or it is one root that closes itself (`<svg .../>`, alone after a declaration and
 * comments). White space and comments after the root are not part of the drawing. A bounded pass from the end, no backtracking.
 */
export function endsAsSvg(text: string): boolean {
  let end = text.length;
  for (;;) {
    while (end > 0 && /\s/u.test(text.charAt(end - 1))) {
      end -= 1;
    }
    const open = end >= 3 && text.startsWith("-->", end - 3) ? text.lastIndexOf("<!--", end - 3) : -1;
    if (open < 0) {
      break;
    }
    end = open;
  }
  const tail = text.slice(Math.max(0, end - 16), end);
  if (/<\/svg\s*>$/iu.test(tail)) {
    return true;
  }
  // a root that closes itself is the whole drawing: nothing before it but a declaration and comments (one tag, so a Markdown note ending in `<br/>` is not it)
  return end <= 4096 && /\/>$/u.test(tail) && beginsAsSvg(text) && selfClosingRoot(text.slice(0, end));
}

/** Whether text, a declaration and comments aside, is exactly one `<svg .../>` element. */
function selfClosingRoot(text: string): boolean {
  const at = text.search(/<svg[\s/>]/iu);
  if (at < 0) {
    return false;
  }
  const rest = text.slice(at);
  const close = rest.indexOf(">");
  return close === rest.length - 1 && rest.endsWith("/>") && !rest.slice(1, close).includes("<");
}

/** Whether text, however much of it there is, begins as one JSON object or array does. */
function beginsAsJson(text: string): boolean {
  return /^\uFEFF?\s*(?:\{\s*(?:"|\}|$)|\[\s*(?:["\d{[\-tfn\]]|$))/u.test(text.slice(0, 256));
}

/** The delimiter that splits every one of the first rows into the same number of cells (more than `min`), else undefined. */
function tableDelimiter(text: string, min: number, lines: number, rowsAtLeast: number): "," | "\t" | undefined {
  const rows = text
    .split(/\r?\n/u)
    .filter((l) => l.trim() !== "")
    .slice(0, lines);
  if (rows.length < rowsAtLeast) {
    return undefined;
  }
  for (const d of [",", "\t"] as const) {
    const n = rows[0]?.split(d).length ?? 0;
    if (n > min && rows.every((r) => r.split(d).length === n)) {
      return d;
    }
  }
  return undefined;
}

/**
 * What a document your Sylo saved is: one function for the list, the tile, the opened view, the chat's card and the export, so it reads the same on every
 * surface. It comes from the document's words together with its name, never from the name alone:
 *   svg       its words begin as an SVG root (any name): only ever drawn as an image, never inline, never with its script, never as a page
 *   html      the document's format says page, or its words begin as a page or a fragment of one
 *   json      all of it is one JSON value, or its name says .json and it begins as one
 *   csv       its name says .csv or .tsv and its first rows split into the same two cells or more, or its rows are plainly a table (three rows or more, three
 *             cells or more, and no comma followed by a space, which prose has and a table does not)
 *   markdown  anything else
 * A name never makes a document a page or an SVG (`index.html` over Markdown stays Markdown); its words must. `head` is the head the list holds (its
 * excerpt); `whole` says it is all of the document, which a check of all of it (JSON, rows) needs.
 */
export function documentKind({ title, format, head, whole }: { title: string; format: string; head: string; whole: boolean }): DocumentKind {
  // a drawing that is all of the document ends where the drawing does; a note that opens with an inline SVG and goes on in words is not one
  if (startsAsSvg(head) && (!whole || endsAsSvg(head))) {
    return "svg";
  }
  if (format === "html" || readsAsPage(head)) {
    return "html";
  }
  const named = BY_EXTENSION[extensionOf(title)];
  if (named === "json" ? beginsAsJson(head) : whole && isJsonDocument(head)) {
    return "json";
  }
  if (
    named === "csv"
      ? tableDelimiter(head, 1, 6, 1) !== undefined
      : whole && !MARKDOWN_MARK.test(head) && !/,[ \t]/u.test(head) && tableDelimiter(head, 2, 6, 3) !== undefined
  ) {
    return "csv";
  }
  return "markdown";
}

/** A file's type: its name's extension, else a page by its first markup, else its media type. */
export function fileType({ name, media, head }: { name: string; media: string; head?: string }): FileType {
  const byName = BY_EXTENSION[extensionOf(name)];
  // `hello.html.md`: a name that ends .md over another type's extension is the other type when its words are (a page kept as Markdown)
  const inner = BY_EXTENSION[extensionOf(name.replace(/\.(?:md|markdown)$/iu, ""))];
  if (byName === "markdown" && inner === "html" && head !== undefined && readsAsPage(head)) {
    return "html";
  }
  if (byName !== undefined) {
    return byName;
  }
  if (head !== undefined && readsAsPage(head)) {
    return "html";
  }
  const type = (media.split(";")[0] ?? "").trim().toLowerCase();
  if (type.startsWith("image/") && BY_MEDIA[type] === undefined) {
    return "image";
  }
  return BY_MEDIA[type] ?? "other";
}

/**
 * The media type of a file whose own is only a guess: a name that says CSV, JSON, Markdown, text or PDF makes it that. Never HTML or SVG: a blob of
 * either, opened or dragged out of the app, would be a document of the app's own origin, so a file kept as text/plain stays text/plain.
 */
export function fileMedia({ name, media }: { name: string; media: string }): string {
  const byName = BY_EXTENSION[extensionOf(name)];
  const own = byName === undefined || byName === "image" || byName === "html" || byName === "svg" ? undefined : MEDIA_OF[byName];
  return own ?? media;
}

/**
 * The type a blob made for a download is given: an active type (a page, an SVG, any XML, which a browser runs as a document of the app's own origin if the
 * blob is ever navigated to) is `application/octet-stream`, so it can only be saved. The file keeps its own name and extension.
 */
export function downloadType(media: string): string {
  const type = (media.split(";")[0] ?? "").trim().toLowerCase();
  return /^(?:text\/(?:html|xml)|application\/(?:xhtml\+xml|xml)|image\/svg\+xml|.+\+xml)$/u.test(type) ? "application/octet-stream" : media;
}

/**
 * A document's file name: the title when it already ends in the extension of the kind it is (`hello.html`, `logo.svg`, `data.csv`), else the kind's
 * extension on the end (`.md` for Markdown, which keeps any other extension a note was titled with: `hello.html.md`).
 */
export function documentName(title: string, type: DocumentKind): string {
  const ext = BY_EXTENSION[extensionOf(title)];
  switch (type) {
    case "html":
      return ext === "html" ? title : `${title}.html`;
    case "svg":
      return ext === "svg" ? title : `${title}.svg`;
    case "json":
      return ext === "json" ? title : `${title}.json`;
    case "csv":
      return ext === "csv" ? title : `${title}.csv`;
    default:
      return ext === "markdown" || ext === "csv" || ext === "json" || ext === "svg" || ext === "text" ? title : `${title}.md`;
  }
}

/** The media type of an SVG: what a document read as one is filed under in the Library (its viewer and its tile draw it as an image, by this). */
export const SVG_MEDIA = "image/svg+xml";

/** Whether the item is an SVG your Sylo wrote as a document (not a stored file): its words, asked for by the document's id or held with it, are the drawing. */
export function isSvgDocument(item: { remote?: { kind: string }; file: { mime: string } }): boolean {
  return item.remote?.kind !== "file" && item.file.mime === SVG_MEDIA;
}

/** The most an SVG may be to be drawn: its decoder runs in the app's process (the phone's image view), so a big one is not handed to it. */
export const SVG_MAX_BYTES = 512_000;

/**
 * Whether an SVG's bytes may be handed to an image decoder: plain UTF-8 text that begins as an SVG does (after a byte order mark, white space, an XML
 * declaration and comments), within `SVG_MAX_BYTES`, with no DOCTYPE or entity (entity expansion), not gzipped (a decoder may inflate it itself) and with
 * no NUL (UTF-16 and binary). Anything else is not drawn: the sheet says there is no preview and offers the file.
 */
export function drawableSvg(bytes: Uint8Array): boolean {
  if (bytes.length > SVG_MAX_BYTES || (bytes[0] === 0x1f && bytes[1] === 0x8b) || bytes.includes(0)) {
    return false;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (/<!(?:DOCTYPE|ENTITY)/iu.test(text)) {
    return false;
  }
  return beginsAsSvg(text);
}

/** Whether `text` begins with `<svg`, after a byte order mark, white space, comments and an XML declaration in UTF-8 or ASCII: one pass, no backtracking. */
function beginsAsSvg(text: string): boolean {
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (at < text.length && /\s/u.test(text.charAt(at))) {
      at += 1;
    }
    const next = skipPrologue(text, at);
    if (next === undefined) {
      return /^<svg[\s/>]/iu.test(text.slice(at, at + 5));
    }
    if (next < 0) {
      return false;
    }
    at = next;
  }
}

/** Where a comment or XML declaration at `at` ends: `undefined` when there is none there, -1 when it is not closed or names another encoding. */
function skipPrologue(text: string, at: number): number | undefined {
  if (text.startsWith("<!--", at)) {
    const end = text.indexOf("-->", at + 4);
    return end < 0 ? -1 : end + 3;
  }
  if (!/^<\?xml[\s?]/iu.test(text.slice(at, at + 6))) {
    return undefined;
  }
  const end = text.indexOf("?>", at);
  // a declaration naming another encoding (UTF-7, say) could spell what the check above looked for in a way only the decoder reads
  if (end < 0 || /\bencoding\s*=\s*["'](?!(?:utf-8|us-ascii)["'])/iu.test(text.slice(at, end))) {
    return -1;
  }
  return end + 2;
}
