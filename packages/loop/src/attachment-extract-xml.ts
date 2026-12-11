// A small tolerant XML and HTML tokenizer for the attachment extractor, plus a rule-driven walk over its events. It never builds a tree,
// never expands entities declared in a DTD (a declaration is skipped whole, so there is nothing to expand) and makes one linear pass.

import { ExtractFail, type Sink } from "./attachment-extract-core.ts";

export type XmlEvent =
  | { readonly kind: "open"; readonly name: string; readonly attrs: string }
  | { readonly kind: "close"; readonly name: string }
  | { readonly kind: "text"; readonly text: string };

const XML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);

const HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ...XML_ENTITIES,
  ["nbsp", " "],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
  ["hellip", "…"],
  ["mdash", "—"],
  ["ndash", "–"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["bull", "•"],
  ["middot", "·"],
  ["euro", "€"],
  ["pound", "£"],
  ["yen", "¥"],
  ["cent", "¢"],
  ["deg", "°"],
  ["plusmn", "±"],
  ["times", "×"],
  ["divide", "÷"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["sect", "§"],
  ["para", "¶"],
  ["eacute", "é"],
  ["egrave", "è"],
  ["agrave", "à"],
  ["aacute", "á"],
  ["uuml", "ü"],
  ["ouml", "ö"],
  ["auml", "ä"],
  ["ntilde", "ñ"],
  ["ccedil", "ç"],
]);

const ENTITY_REACH = 32;
const SPACE = " \t\r\n";

function codePointText(value: number): string {
  const valid = Number.isInteger(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
  return valid ? String.fromCodePoint(value) : "�";
}

function entityText(body: string, table: ReadonlyMap<string, string>): string | undefined {
  if (/^#[xX][0-9a-fA-F]{1,6}$/.test(body)) {
    return codePointText(Number.parseInt(body.slice(2), 16));
  }
  if (/^#[0-9]{1,7}$/.test(body)) {
    return codePointText(Number.parseInt(body.slice(1), 10));
  }
  return table.get(body);
}

/** Decodes the five XML entities and numeric references (and common named ones for HTML); anything else stays literal. */
export function decodeEntities(text: string, html: boolean): string {
  const table = html ? HTML_ENTITIES : XML_ENTITIES;
  let out = "";
  let from = 0;
  for (let at = text.indexOf("&"); at >= 0; at = text.indexOf("&", from > at ? from : at + 1)) {
    // Only a short window is searched for the `;`, so a long run of ampersands stays linear.
    const reach = text.slice(at + 1, at + 1 + ENTITY_REACH).indexOf(";");
    const decoded = reach >= 0 ? entityText(text.slice(at + 1, at + 1 + reach), table) : undefined;
    if (decoded !== undefined) {
      out += text.slice(from, at) + decoded;
      from = at + reach + 2;
    }
  }
  return from === 0 ? text : out + text.slice(from);
}

function skipWhile(raw: string, from: number, chars: string): number {
  let i = from;
  while (i < raw.length && chars.includes(raw.charAt(i))) {
    i++;
  }
  return i;
}

/** The first place from `from` that holds one of `chars`, or `limit` when none does before it: a scan never runs past the thing it is reading. */
function skipUntil(raw: string, from: number, chars: string, limit: number = raw.length): number {
  let i = from;
  while (i < limit && !chars.includes(raw.charAt(i))) {
    i++;
  }
  return i;
}

function tagEnd(src: string, from: number): number {
  let quote = "";
  for (let i = from; i < src.length; i++) {
    const c = src.charAt(i);
    if (quote !== "") {
      quote = c === quote ? "" : quote;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === ">") {
      return i;
    }
  }
  return -1;
}

interface Step {
  readonly events: readonly XmlEvent[];
  readonly next: number;
}

const stopAt = (src: string): Step => ({ events: [], next: src.length });

function commentStep(src: string, lt: number): Step {
  const end = src.indexOf("-->", lt + 4);
  return end < 0 ? stopAt(src) : { events: [], next: end + 3 };
}

function cdataStep(src: string, lt: number): Step {
  const end = src.indexOf("]]>", lt + 9);
  const stop = end < 0 ? src.length : end;
  return { events: [{ kind: "text", text: src.slice(lt + 9, stop) }], next: end < 0 ? src.length : end + 3 };
}

function instructionStep(src: string, lt: number): Step {
  const end = src.indexOf("?>", lt + 2);
  return end < 0 ? stopAt(src) : { events: [], next: end + 2 };
}

/** Skips a `<!...>` declaration, including a DOCTYPE's bracketed internal subset where entities would be declared. */
function declarationStep(src: string, lt: number): Step {
  let depth = 0;
  for (let i = lt + 2; i < src.length; i++) {
    const c = src.charAt(i);
    if (c === "[") {
      depth++;
    } else if (c === "]") {
      depth = Math.max(0, depth - 1);
    } else if (c === ">" && depth === 0) {
      return { events: [], next: i + 1 };
    }
  }
  return stopAt(src);
}

const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "wbr", "col", "area", "base", "source", "track", "embed"]);
const RAW_TEXT = new Set(["script", "style"]);

function rawTextEnd(src: string, name: string, from: number): number {
  for (let at = src.indexOf("</", from); at >= 0; at = src.indexOf("</", at + 2)) {
    if (src.slice(at + 2, at + 2 + name.length).toLowerCase() === name) {
      return at;
    }
  }
  return src.length;
}

function startsName(c: string): boolean {
  return /^[A-Za-z_:/]$/.test(c);
}

function openStep(src: string, name: string, attrs: string, html: boolean, next: number): Step {
  const open: XmlEvent = { kind: "open", name, attrs };
  const selfClosing = attrs.endsWith("/") || (html && VOID.has(name));
  if (selfClosing) {
    return { events: [open, { kind: "close", name }], next };
  }
  return { events: [open], next: html && RAW_TEXT.has(name) ? rawTextEnd(src, name, next) : next };
}

function tagStep(src: string, lt: number, html: boolean): Step {
  if (!startsName(src.charAt(lt + 1))) {
    return { events: [{ kind: "text", text: "<" }], next: lt + 1 };
  }
  const closing = src.charAt(lt + 1) === "/";
  const gt = tagEnd(src, lt + 1);
  if (gt < 0) {
    return stopAt(src);
  }
  const start = lt + (closing ? 2 : 1);
  const stop = skipUntil(src, start, `${SPACE}/`, gt);
  const rawName = src.slice(start, stop);
  const name = html ? rawName.toLowerCase() : rawName;
  if (name.length === 0) {
    return { events: [], next: gt + 1 };
  }
  return closing ? { events: [{ kind: "close", name }], next: gt + 1 } : openStep(src, name, src.slice(stop, gt), html, gt + 1);
}

const MARKUP: readonly (readonly [string, (src: string, lt: number) => Step])[] = [
  ["<!--", commentStep],
  ["<![CDATA[", cdataStep],
  ["<?", instructionStep],
  ["<!", declarationStep],
];

function markupStep(src: string, lt: number, html: boolean): Step {
  for (const [opening, step] of MARKUP) {
    if (src.startsWith(opening, lt)) {
      return step(src, lt);
    }
  }
  return tagStep(src, lt, html);
}

function scanStep(src: string, from: number, html: boolean): Step {
  const lt = src.indexOf("<", from);
  if (lt < 0) {
    return { events: [{ kind: "text", text: decodeEntities(src.slice(from), html) }], next: src.length };
  }
  const markup = markupStep(src, lt, html);
  if (lt === from) {
    return markup;
  }
  return { events: [{ kind: "text", text: decodeEntities(src.slice(from, lt), html) }, ...markup.events], next: markup.next };
}

/** The most steps (a tag, a comment or a run of text) one document is read in: far above any real file, so no shape of bytes keeps the pass busy for long. */
export const XML_STEPS_MAX = 4_000_000;

export function* xmlEvents(src: string, html: boolean): Generator<XmlEvent> {
  let at = 0;
  let steps = 0;
  while (at < src.length) {
    steps += 1;
    if (steps > XML_STEPS_MAX) {
      throw new ExtractFail("too_complex");
    }
    const step = scanStep(src, at, html);
    yield* step.events;
    at = step.next;
  }
}

/** The part of a name after its prefix: `w:t` is `t`. */
export function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1);
}

interface Attribute {
  readonly key: string;
  readonly value: string | undefined;
  readonly next: number;
}

function readAttribute(raw: string, from: number): Attribute {
  const keyStart = skipWhile(raw, from, `${SPACE}/`);
  const keyEnd = skipUntil(raw, keyStart, `${SPACE}=/`);
  const key = raw.slice(keyStart, keyEnd);
  const equals = skipWhile(raw, keyEnd, SPACE);
  if (raw.charAt(equals) !== "=") {
    return { key, value: undefined, next: equals };
  }
  const valueStart = skipWhile(raw, equals + 1, SPACE);
  const quote = raw.charAt(valueStart);
  if (quote === '"' || quote === "'") {
    const end = raw.indexOf(quote, valueStart + 1);
    return { key, value: raw.slice(valueStart + 1, end < 0 ? raw.length : end), next: end < 0 ? raw.length : end + 1 };
  }
  const end = skipUntil(raw, valueStart, SPACE);
  return { key, value: raw.slice(valueStart, end), next: end };
}

/** The value of an attribute by name or local name; a linear scan of the raw attribute text. */
export function attr(raw: string, name: string): string | undefined {
  for (let at = 0; at < raw.length; ) {
    const found = readAttribute(raw, at);
    at = Math.max(found.next, at + 1);
    if (found.value !== undefined && (found.key === name || found.key.endsWith(`:${name}`))) {
      return decodeEntities(found.value, false);
    }
  }
  return undefined;
}

// --- rule-driven walk ------------------------------------------------------------------------------------------------------------------

export type Handler<S> = (state: S, attrs: string) => void;

export interface Rules<S> {
  /** Match on local names (`w:p` is `p`) rather than full names. */
  readonly local: boolean;
  readonly open: ReadonlyMap<string, Handler<S>>;
  readonly close: ReadonlyMap<string, Handler<S>>;
  readonly text: (state: S, text: string) => void;
  readonly stop: (state: S) => boolean;
  /** An element this picks is dropped with everything inside it. */
  readonly skip?: (open: { readonly name: string; readonly attrs: string }) => boolean;
}

function depthChange(event: XmlEvent): number {
  if (event.kind === "open") {
    return 1;
  }
  return event.kind === "close" ? -1 : 0;
}

function dispatch<S>(state: S, rules: Rules<S>, event: XmlEvent): void {
  if (event.kind === "text") {
    rules.text(state, event.text);
    return;
  }
  const name = rules.local ? localName(event.name) : event.name;
  if (event.kind === "open") {
    rules.open.get(name)?.(state, event.attrs);
  } else {
    rules.close.get(name)?.(state, "");
  }
}

/** Feeds the events of a document to the rules' handlers, in order, until the document ends or the rules say stop. */
export function drive<S>(xml: string, state: S, rules: Rules<S>, html = false): void {
  let skipping = 0;
  for (const event of xmlEvents(xml, html)) {
    if (rules.stop(state)) {
      return;
    }
    if (skipping > 0) {
      skipping += depthChange(event);
    } else if (event.kind === "open" && rules.skip?.(event) === true) {
      skipping = 1;
    } else {
      dispatch(state, rules, event);
    }
  }
}

// --- html ------------------------------------------------------------------------------------------------------------------------------

interface HtmlState {
  readonly sink: Sink;
  pre: number;
}

const BLOCK = [
  "p",
  "div",
  "br",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "header",
  "footer",
  "blockquote",
  "pre",
  "table",
  "ul",
  "ol",
  "dt",
  "dd",
  "hr",
  "nav",
  "aside",
  "main",
  "figure",
  "figcaption",
  "form",
  "fieldset",
  "address",
  "details",
  "summary",
];
const HIDDEN = new Set(["script", "style", "head", "template"]);

/** Starts a new line unless one just started, so a paragraph inside a list item or a cell adds no blank line. */
const lineBreak = (state: HtmlState): void => {
  if (state.sink.last() !== "\n") {
    state.sink.add("\n");
  }
};

const HTML_OPEN = new Map<string, Handler<HtmlState>>(BLOCK.map((name) => [name, lineBreak]));
HTML_OPEN.set("br", (state) => state.sink.add("\n"));
HTML_OPEN.set("pre", (state) => {
  state.pre++;
  lineBreak(state);
});

const HTML_CLOSE = new Map<string, Handler<HtmlState>>(BLOCK.filter((name) => name !== "br").map((name) => [name, lineBreak]));
HTML_CLOSE.set("pre", (state) => {
  state.pre = Math.max(0, state.pre - 1);
  lineBreak(state);
});
for (const cell of ["td", "th"]) {
  HTML_CLOSE.set(cell, (state) => state.sink.add("\t"));
}

function htmlTextPiece(state: HtmlState, text: string): void {
  if (state.pre > 0) {
    state.sink.add(text);
    return;
  }
  const piece = text.replace(/\s+/g, " ");
  const last = state.sink.last();
  const atLineStart = last === " " || last === "\n" || last === "\t";
  state.sink.add(atLineStart && piece.startsWith(" ") ? piece.slice(1) : piece);
}

const HTML_RULES: Rules<HtmlState> = {
  local: true,
  open: HTML_OPEN,
  close: HTML_CLOSE,
  text: htmlTextPiece,
  stop: (state) => state.sink.full(),
  skip: (open) => HIDDEN.has(open.name),
};

/** Visible text of an HTML or XHTML document: block elements break lines, cells are tab separated, whitespace collapses outside `pre`. */
export function htmlText(src: string, sink: Sink): void {
  drive(src, { sink, pre: 0 }, HTML_RULES, true);
}
