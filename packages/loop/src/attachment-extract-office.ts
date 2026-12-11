// Text out of the zip-based document formats (OOXML, OpenDocument, EPUB). Entries are read by fixed names from the central directory only.

import { ExtractFail, type Gathered, gathered, newSink, type Sink, softSpace } from "./attachment-extract-core.ts";
import { attr, drive, type Handler, htmlText, localName, type Rules, xmlEvents } from "./attachment-extract-xml.ts";
import type { Zip } from "./attachment-extract-zip.ts";

const SHEETS_MAX = 100;
const SLIDES_MAX = 500;
const CHAPTERS_MAX = 500;
const SHEET_ROWS_MAX = 5_000;
const SHEET_COLUMNS_MAX = 200;
const SPACES_MAX = 100;

export type ArchiveFormat = "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "epub";

function bump<K extends string>(key: K, delta: number): Handler<Record<K, number>> {
  return (state) => {
    state[key] = Math.max(0, state[key] + delta);
  };
}

const never = (): boolean => false;

/** Resolves a relationship or manifest target against the directory of the part that names it; undefined if it would leave the archive. */
export function resolvePath(directory: string, target: string): string | undefined {
  const clean = target.split("#")[0] ?? "";
  const parts = clean.startsWith("/") ? clean.slice(1).split("/") : [...directory.split("/"), ...clean.split("/")];
  const out: string[] = [];
  for (const part of parts) {
    if (part === ".." && out.pop() === undefined) {
      return undefined;
    }
    if (part !== ".." && part !== "." && part !== "") {
      out.push(part);
    }
  }
  return out.length > 0 ? out.join("/") : undefined;
}

function parentDirectory(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

function firstAttribute(xml: string, element: string, attribute: string): string | undefined {
  for (const event of xmlEvents(xml, false)) {
    if (event.kind === "open" && localName(event.name) === element) {
      return attr(event.attrs, attribute);
    }
  }
  return undefined;
}

async function relationshipTargets(zip: Zip, path: string): Promise<ReadonlyMap<string, { readonly type: string; readonly target: string }>> {
  const xml = await zip.readText(path);
  const out = new Map<string, { readonly type: string; readonly target: string }>();
  for (const event of xmlEvents(xml ?? "", false)) {
    if (event.kind === "open" && localName(event.name) === "Relationship") {
      out.set(attr(event.attrs, "Id") ?? "", { type: attr(event.attrs, "Type") ?? "", target: attr(event.attrs, "Target") ?? "" });
    }
  }
  return out;
}

function numbered(names: readonly string[], pattern: RegExp): readonly string[] {
  const found: { name: string; n: number }[] = [];
  for (const name of names) {
    const digits = name.match(pattern)?.[1];
    if (digits !== undefined) {
      found.push({ name, n: Number(digits) });
    }
  }
  return found.sort((a, b) => a.n - b.n).map((entry) => entry.name);
}

// --- docx ------------------------------------------------------------------------------------------------------------------------------

interface WordState {
  readonly sink: Sink;
  text: number;
  tabStops: number;
  cells: number;
}

const WORD_RULES: Rules<WordState> = {
  local: true,
  open: new Map<string, Handler<WordState>>([
    ["t", bump("text", 1)],
    ["tabs", bump("tabStops", 1)],
    ["tab", (state) => (state.tabStops === 0 ? state.sink.add("\t") : undefined)],
    ["br", (state) => state.sink.add("\n")],
    ["cr", (state) => state.sink.add("\n")],
    ["tc", bump("cells", 1)],
    ["p", (state) => (state.cells > 0 ? softSpace(state.sink) : undefined)],
  ]),
  close: new Map<string, Handler<WordState>>([
    ["t", bump("text", -1)],
    ["tabs", bump("tabStops", -1)],
    [
      "tc",
      (state) => {
        bump("cells", -1)(state, "");
        state.sink.add("\t");
      },
    ],
    ["tr", (state) => state.sink.add("\n")],
    ["p", (state) => (state.cells > 0 ? undefined : state.sink.add("\n"))],
  ]),
  text: (state, text) => (state.text > 0 ? state.sink.add(text) : undefined),
  stop: (state) => state.sink.full(),
  // The fallback copy of a drawing's text duplicates the choice before it.
  skip: (open) => localName(open.name) === "Fallback",
};

async function extractDocx(zip: Zip): Promise<Gathered> {
  const main = await zip.readText("word/document.xml");
  if (main === undefined) {
    throw new ExtractFail("unreadable");
  }
  const sink = newSink();
  drive(main, { sink, text: 0, tabStops: 0, cells: 0 }, WORD_RULES);
  for (const part of ["word/footnotes.xml", "word/endnotes.xml"]) {
    const xml = await zip.readText(part);
    if (xml !== undefined) {
      sink.add("\n\n");
      drive(xml, { sink, text: 0, tabStops: 0, cells: 0 }, WORD_RULES);
    }
  }
  return gathered(sink);
}

// --- xlsx ------------------------------------------------------------------------------------------------------------------------------

interface StringsState {
  readonly out: string[];
  current: string;
  text: number;
}

const STRINGS_RULES: Rules<StringsState> = {
  local: true,
  open: new Map<string, Handler<StringsState>>([
    ["t", bump("text", 1)],
    [
      "si",
      (state) => {
        state.current = "";
      },
    ],
  ]),
  close: new Map<string, Handler<StringsState>>([
    ["t", bump("text", -1)],
    ["si", (state) => state.out.push(state.current)],
  ]),
  text: (state, text) => {
    state.current += state.text > 0 ? text : "";
  },
  stop: never,
  skip: (open) => localName(open.name) === "rPh",
};

async function sharedStrings(zip: Zip): Promise<readonly string[]> {
  const xml = await zip.readText("xl/sharedStrings.xml");
  const state: StringsState = { out: [], current: "", text: 0 };
  drive(xml ?? "", state, STRINGS_RULES);
  return state.out;
}

interface SheetRef {
  readonly name: string;
  readonly path: string;
}

function sheetEntries(workbook: string): readonly { readonly name: string; readonly id: string }[] {
  const found: { name: string; id: string }[] = [];
  for (const event of xmlEvents(workbook, false)) {
    if (event.kind === "open" && localName(event.name) === "sheet") {
      found.push({ name: attr(event.attrs, "name") ?? "", id: attr(event.attrs, "id") ?? "" });
    }
  }
  return found.slice(0, SHEETS_MAX);
}

async function sheetRefs(zip: Zip): Promise<readonly SheetRef[]> {
  const workbook = await zip.readText("xl/workbook.xml");
  const rels = await relationshipTargets(zip, "xl/_rels/workbook.xml.rels");
  const fallback = numbered(zip.names, /^xl\/worksheets\/sheet(\d+)\.xml$/);
  const out: SheetRef[] = [];
  for (const [index, sheet] of sheetEntries(workbook ?? "").entries()) {
    const target = rels.get(sheet.id)?.target;
    const path = (target === undefined ? undefined : resolvePath("xl/", target)) ?? fallback[index];
    if (path !== undefined) {
      out.push({ name: sheet.name, path });
    }
  }
  return out;
}

function columnIndex(ref: string): number {
  let index = 0;
  for (const char of ref) {
    const code = char.charCodeAt(0) & 0xdf;
    if (code < 65 || code > 90 || index > 100_000) {
      break;
    }
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

interface SheetState {
  readonly shared: readonly string[];
  readonly rows: string[];
  cells: string[];
  next: number;
  column: number;
  type: string;
  value: string;
  capturing: number;
  inline: number;
}

function cellText(state: SheetState): string {
  const raw = state.value;
  let text = raw;
  if (state.type === "s") {
    text = state.shared[Number.parseInt(raw, 10)] ?? "";
  } else if (state.type === "b") {
    text = raw.trim() === "1" ? "TRUE" : "FALSE";
  }
  return text.replace(/[\t\r\n]+/g, " ");
}

function startCell(state: SheetState, attrs: string): void {
  const ref = attr(attrs, "r");
  state.column = ref === undefined ? state.next : columnIndex(ref);
  state.type = attr(attrs, "t") ?? "";
  state.value = "";
}

function endCell(state: SheetState): void {
  state.next = state.column + 1;
  if (state.column < 0 || state.column >= SHEET_COLUMNS_MAX) {
    return;
  }
  while (state.cells.length < state.column) {
    state.cells.push("");
  }
  state.cells[state.column] = cellText(state);
}

function endRow(state: SheetState): void {
  while (state.cells.length > 0 && state.cells[state.cells.length - 1] === "") {
    state.cells.pop();
  }
  if (state.cells.length > 0) {
    state.rows.push(state.cells.join("\t"));
  }
}

const SHEET_RULES: Rules<SheetState> = {
  local: true,
  open: new Map<string, Handler<SheetState>>([
    [
      "row",
      (state) => {
        state.cells = [];
        state.next = 0;
      },
    ],
    ["c", startCell],
    ["is", bump("inline", 1)],
    ["v", bump("capturing", 1)],
    ["t", (state) => (state.inline > 0 ? bump("capturing", 1)(state, "") : undefined)],
  ]),
  close: new Map<string, Handler<SheetState>>([
    ["row", endRow],
    ["c", endCell],
    ["is", bump("inline", -1)],
    ["v", bump("capturing", -1)],
    ["t", (state) => (state.inline > 0 ? bump("capturing", -1)(state, "") : undefined)],
  ]),
  text: (state, text) => {
    state.value += state.capturing > 0 ? text : "";
  },
  stop: (state) => state.rows.length >= SHEET_ROWS_MAX,
  skip: (open) => localName(open.name) === "rPh",
};

function sheetRows(xml: string, shared: readonly string[]): readonly string[] {
  const state: SheetState = { shared, rows: [], cells: [], next: 0, column: 0, type: "", value: "", capturing: 0, inline: 0 };
  drive(xml, state, SHEET_RULES);
  return state.rows;
}

async function extractXlsx(zip: Zip): Promise<Gathered> {
  const shared = await sharedStrings(zip);
  const sheets = await sheetRefs(zip);
  const sink = newSink();
  for (const sheet of sheets) {
    const xml = sink.full() ? undefined : await zip.readText(sheet.path);
    const rows = xml === undefined ? [] : sheetRows(xml, shared);
    if (rows.length > 0) {
      sink.add(`## ${sheet.name}\n${rows.join("\n")}\n\n`);
    }
  }
  return gathered(sink, sheets.length);
}

// --- pptx ------------------------------------------------------------------------------------------------------------------------------

interface SlideState {
  readonly sink: Sink;
  text: number;
}

const SLIDE_RULES: Rules<SlideState> = {
  local: true,
  open: new Map<string, Handler<SlideState>>([
    ["t", bump("text", 1)],
    ["br", (state) => state.sink.add("\n")],
  ]),
  close: new Map<string, Handler<SlideState>>([
    ["t", bump("text", -1)],
    ["p", (state) => state.sink.add("\n")],
    ["tc", (state) => state.sink.add("\t")],
    ["tr", (state) => state.sink.add("\n")],
  ]),
  text: (state, text) => (state.text > 0 ? state.sink.add(text) : undefined),
  stop: (state) => state.sink.full(),
  // A slide-number field repeats a number the heading already carries.
  skip: (open) => localName(open.name) === "fld" && (attr(open.attrs, "type") ?? "").startsWith("slidenum"),
};

async function notesFor(zip: Zip, slide: string, number: number): Promise<string | undefined> {
  const directory = parentDirectory(slide);
  const rels = await relationshipTargets(zip, `${directory}_rels/${slide.slice(directory.length)}.rels`);
  const rel = [...rels.values()].find((candidate) => candidate.type.endsWith("/notesSlide"));
  const path = (rel === undefined ? undefined : resolvePath(directory, rel.target)) ?? `ppt/notesSlides/notesSlide${number}.xml`;
  return zip.readText(path);
}

async function slideBlock(zip: Zip, slide: string, number: number): Promise<string> {
  const sink = newSink();
  sink.add(`## Slide ${number}\n`);
  drive((await zip.readText(slide)) ?? "", { sink, text: 0 }, SLIDE_RULES);
  const notes = newSink();
  drive((await notesFor(zip, slide, number)) ?? "", { sink: notes, text: 0 }, SLIDE_RULES);
  const noteText = notes.text().trim();
  sink.add(noteText.length > 0 ? `Notes: ${noteText}\n\n` : "\n");
  return sink.text();
}

async function extractPptx(zip: Zip): Promise<Gathered> {
  const slides = numbered(zip.names, /^ppt\/slides\/slide(\d+)\.xml$/).slice(0, SLIDES_MAX);
  const sink = newSink();
  for (const [index, slide] of slides.entries()) {
    if (!sink.full()) {
      sink.add(await slideBlock(zip, slide, index + 1));
    }
  }
  return gathered(sink, slides.length);
}

// --- OpenDocument ----------------------------------------------------------------------------------------------------------------------

interface OpenDocumentState {
  readonly sink: Sink;
  readonly sheets: boolean;
  readonly slides: boolean;
  paragraphs: number;
  cells: number;
  sections: number;
}

function startParagraph(state: OpenDocumentState): void {
  state.paragraphs++;
  if (state.cells > 0) {
    softSpace(state.sink);
  }
}

function endParagraph(state: OpenDocumentState): void {
  bump("paragraphs", -1)(state, "");
  if (state.cells === 0) {
    state.sink.add("\n");
  }
}

function addSpaces(state: OpenDocumentState, attrs: string): void {
  const count = Number.parseInt(attr(attrs, "c") ?? "1", 10);
  state.sink.add(" ".repeat(Math.min(SPACES_MAX, Math.max(1, count || 1))));
}

function startSection(state: OpenDocumentState, attrs: string, enabled: boolean, label: string): void {
  if (!enabled) {
    return;
  }
  state.sections++;
  state.sink.add(`\n## ${attr(attrs, "name") ?? `${label} ${state.sections}`}\n`);
}

const OPEN_DOCUMENT_RULES: Rules<OpenDocumentState> = {
  local: false,
  open: new Map<string, Handler<OpenDocumentState>>([
    ["text:p", startParagraph],
    ["text:h", startParagraph],
    ["text:tab", (state) => state.sink.add("\t")],
    ["text:line-break", (state) => state.sink.add("\n")],
    ["text:s", addSpaces],
    ["table:table", (state, attrs) => startSection(state, attrs, state.sheets, "Sheet")],
    ["draw:page", (state) => startSection(state, "", state.slides, "Slide")],
    ["table:table-cell", bump("cells", 1)],
  ]),
  close: new Map<string, Handler<OpenDocumentState>>([
    ["text:p", endParagraph],
    ["text:h", endParagraph],
    [
      "table:table-cell",
      (state) => {
        bump("cells", -1)(state, "");
        state.sink.add("\t");
      },
    ],
    ["table:table-row", (state) => state.sink.add("\n")],
  ]),
  text: (state, text) => (state.paragraphs > 0 ? state.sink.add(text) : undefined),
  stop: (state) => state.sink.full(),
  skip: (open) => open.name === "office:annotation" || open.name === "text:tracked-changes",
};

async function extractOpenDocument(zip: Zip, format: "odt" | "ods" | "odp"): Promise<Gathered> {
  const xml = await zip.readText("content.xml");
  if (xml === undefined) {
    throw new ExtractFail("unreadable");
  }
  const state: OpenDocumentState = { sink: newSink(), sheets: format === "ods", slides: format === "odp", paragraphs: 0, cells: 0, sections: 0 };
  drive(xml, state, OPEN_DOCUMENT_RULES);
  return gathered(state.sink, format === "odt" ? undefined : state.sections);
}

// --- epub ------------------------------------------------------------------------------------------------------------------------------

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function packageOrder(opf: string): { readonly manifest: ReadonlyMap<string, string>; readonly order: readonly string[] } {
  const manifest = new Map<string, string>();
  const order: string[] = [];
  for (const event of xmlEvents(opf, false)) {
    const name = event.kind === "open" ? localName(event.name) : "";
    if (event.kind === "open" && name === "item") {
      manifest.set(attr(event.attrs, "id") ?? "", attr(event.attrs, "href") ?? "");
    } else if (event.kind === "open" && name === "itemref") {
      order.push(attr(event.attrs, "idref") ?? "");
    }
  }
  return { manifest, order };
}

async function spineChapters(zip: Zip): Promise<readonly string[]> {
  const container = await zip.readText("META-INF/container.xml");
  const target = container === undefined ? undefined : firstAttribute(container, "rootfile", "full-path");
  const packagePath = target === undefined ? undefined : resolvePath("", decoded(target));
  const opf = packagePath === undefined ? undefined : await zip.readText(packagePath);
  if (packagePath === undefined || opf === undefined) {
    return [];
  }
  const { manifest, order } = packageOrder(opf);
  const paths = order.map((id) => manifest.get(id)).map((href) => (href === undefined ? undefined : resolvePath(parentDirectory(packagePath), decoded(href))));
  return paths.filter((path): path is string => path !== undefined && zip.has(path));
}

async function extractEpub(zip: Zip): Promise<Gathered> {
  const spine = await spineChapters(zip);
  const chapters = spine.length > 0 ? spine : zip.names.filter((name) => /\.(xhtml|html|htm)$/i.test(name)).sort();
  const sink = newSink();
  for (const chapter of chapters.slice(0, CHAPTERS_MAX)) {
    const html = sink.full() ? undefined : await zip.readText(chapter);
    if (html !== undefined) {
      htmlText(html, sink);
      sink.add("\n\n");
    }
  }
  return gathered(sink);
}

export function extractArchive(format: ArchiveFormat, zip: Zip): Promise<Gathered> {
  switch (format) {
    case "docx":
      return extractDocx(zip);
    case "xlsx":
      return extractXlsx(zip);
    case "pptx":
      return extractPptx(zip);
    case "epub":
      return extractEpub(zip);
    default:
      return extractOpenDocument(zip, format);
  }
}
