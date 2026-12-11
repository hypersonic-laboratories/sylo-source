// Readable text from a fetched body: HTML and XML lose every tag, JSON is indented, plain text passes. A body is outside content up to the
// fetch's byte cap, so the scanner is one forward pass and no regex here can backtrack across the whole body.

export type BodyKind = "html" | "xml" | "json" | "text";

export interface Readable {
  /** The page's own title, when it has one. */
  readonly title: string | undefined;
  readonly text: string;
}

/** The media type of a `content-type` header, lowercased, without its parameters; "" when there is none. */
export function mediaType(contentType: string | undefined): string {
  return (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/** The `charset` parameter of a `content-type` header, if any. */
export function charsetOf(contentType: string | undefined): string | undefined {
  const match = (contentType ?? "").match(/;\s*charset\s*=\s*"?([\w.:-]{1,40})/i);
  return match?.[1]?.toLowerCase();
}

/** What a body is by its content type, sniffed only when it has none; undefined for one that isn't text, such as an image or a PDF. */
export function bodyKind(contentType: string | undefined, body: string): BodyKind | undefined {
  const type = mediaType(contentType);
  if (type === "") {
    return sniff(body);
  }
  if (type === "text/html" || type === "application/xhtml+xml") {
    return "html";
  }
  if (type === "application/json" || type.endsWith("+json")) {
    return "json";
  }
  if (type === "application/xml" || type === "text/xml" || type.endsWith("+xml")) {
    return "xml";
  }
  return type.startsWith("text/") ? "text" : undefined;
}

/**
 * Asks `readable` to show where an HTML page's links go: `base` is the page's own address, which a relative link is read against, and `max` the most
 * links whose address is shown.
 */
export interface ShownLinks {
  readonly base: string;
  readonly max: number;
}

/**
 * The readable text of a body. With `links`, an HTML page's text also carries where its links go: after a link's words, its address in round brackets,
 * for a link to an http or https address other than the page's own, each address once and at most `links.max` of them. The addresses are outside
 * content like the words around them.
 */
export function readable(kind: BodyKind, body: string, links?: ShownLinks): Readable {
  switch (kind) {
    case "html":
      return markupText(body, kind, links === undefined ? undefined : new LinkTargets(links));
    case "xml":
      return markupText(body, kind);
    case "json":
      return { title: undefined, text: indentJson(body) };
    case "text":
      return { title: undefined, text: plainText(body) };
  }
}

/** One anchor of an HTML page: the words it shows and where it goes. */
export interface Anchor {
  readonly label: string;
  readonly target: string;
}

/** The most anchors of a message's HTML the look for an emailed link reads. */
export const MAX_HTML_ANCHORS = 40;

/** Elements whose content a page never shows, as for `readable` but for the menus and footers around the content, whose anchors are still anchors. */
const HIDDEN: ReadonlySet<string> = new Set(["script", "style", "noscript", "template", "svg", "math", "iframe", "object", "canvas"]);

/**
 * The anchors of an HTML page that go to an `https` address, as the same scanner that reads its text finds them (never a pattern over the raw source): each target
 * once, in the order they stand, at most `max`, each with the words it shows. A target is taken after its character references are decoded and held to one
 * address with no white space, quote or angle bracket in it.
 */
export function anchorsIn(source: string, max: number): Anchor[] {
  const anchors = new AnchorList(max);
  let at = 0;
  while (at < source.length && !anchors.full) {
    const next = source.indexOf("<", at);
    anchors.words(decode(source.slice(at, next < 0 ? source.length : next)));
    if (next < 0) {
      break;
    }
    const tag = readTag(source, next);
    at = tag.end;
    if (tag.kind === "open" && !tag.selfClosing && (HIDDEN.has(tag.name) || tag.name === "title")) {
      at = closingTag(source, tag.name, at).end;
    } else {
      anchors.tag(tag, source.slice(next, tag.end));
    }
  }
  anchors.close();
  return anchors.list();
}

/** One element of an HTML page as its opening tag gives it: its name and the attributes asked for, each value with its character references decoded. */
export interface Element {
  readonly name: string;
  readonly attributes: Readonly<Partial<Record<string, string>>>;
}

/** Elements whose content is raw text to a browser that runs scripts: no tag inside them is an element. */
const RAW_TEXT: ReadonlySet<string> = new Set(["script", "style", "noscript", "template", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);

/**
 * The opening tags of an HTML page, as the same scanner that reads its text finds them (never a pattern over the raw source): every element, with the
 * attributes of `names` it carries, in the order they stand. A comment or the content of a script, a style or another raw-text element holds none.
 */
export function elementsIn(source: string, names: readonly string[]): Element[] {
  const found: Element[] = [];
  let at = 0;
  while (at < source.length) {
    const next = source.indexOf("<", at);
    if (next < 0) {
      break;
    }
    const tag = readTag(source, next);
    at = tag.end;
    if (tag.kind !== "open") {
      continue;
    }
    const own = source.slice(next, tag.end);
    const attributes: Record<string, string> = {};
    for (const name of names) {
      const value = attributeOf(own, name);
      if (value !== undefined) {
        attributes[name] = decode(value).trim();
      }
    }
    found.push({ name: tag.name, attributes });
    if (!tag.selfClosing && RAW_TEXT.has(tag.name)) {
      at = closingTag(source, tag.name, at).end;
    }
  }
  return found;
}

/** What an HTML page's markup says about its scripts, as the same scanner that reads its text finds it (never a pattern over the raw source). */
export interface ScriptMarks {
  readonly scripts: number;
  /** A noscript element holds text: words the page shows only where its scripts don't run. */
  readonly noscriptText: boolean;
  /** An element a script app mounts into (`#root`, `#app`, `#__next`, `#__nuxt` or `<app-root>`) holds nothing but white space. */
  readonly emptyMount: boolean;
}

// The mount points the common script frameworks' starter pages give their app, by id or by element.
const MOUNT_IDS: ReadonlySet<string> = new Set(["root", "app", "__next", "__nuxt"]);
const MOUNT_ELEMENT = "app-root";

export function scriptMarks(source: string): ScriptMarks {
  let scripts = 0;
  let noscriptText = false;
  let emptyMount = false;
  let at = 0;
  while (at < source.length) {
    const next = source.indexOf("<", at);
    if (next < 0) {
      break;
    }
    const tag = readTag(source, next);
    at = tag.end;
    if (tag.kind !== "open") {
      continue;
    }
    if (tag.name === "script") {
      scripts++;
    }
    if (!tag.selfClosing && RAW_TEXT.has(tag.name)) {
      const closing = closingTag(source, tag.name, at);
      // A browser that runs no scripts reads a noscript's content as markup, so its text is read as a page's is.
      noscriptText ||= tag.name === "noscript" && markupText(source.slice(at, closing.start), "html").text !== "";
      at = closing.end;
    } else if (!emptyMount && isMount(tag.name, source.slice(next, tag.end))) {
      emptyMount = closesAt(source, tag.name, at);
    }
  }
  return { scripts, noscriptText, emptyMount };
}

function isMount(name: string, tag: string): boolean {
  const id = attributeOf(tag, "id");
  return name === MOUNT_ELEMENT || (id !== undefined && MOUNT_IDS.has(decode(id).trim()));
}

// Whether the element's own closing tag follows `from`, with nothing but white space before it.
function closesAt(source: string, name: string, from: number): boolean {
  const at = pastAll(source, from, (char) => BLANK.has(char));
  return source.startsWith("</", at) && closingTag(source, name, at).start === at;
}

/** The most characters of the words an anchor shows; an anchor with more is dropped, not cut (it is no button's own words). */
const MAX_ANCHOR_LABEL = 300;
/** The longest address an anchor may go to; a longer one is dropped. */
const MAX_ANCHOR_TARGET = 2048;

/**
 * The anchors found so far, and the one still open: its target (none when it goes nowhere the look takes) and the words shown so far. Every bound is held where the
 * words and the target are collected, so a message of any size gives at most `max` anchors of at most 300 characters of words and 2048 of address.
 */
class AnchorList {
  readonly #found = new Map<string, string>();
  readonly #max: number;
  #target: string | undefined;
  #label: string | undefined;
  #over = false;

  constructor(max: number) {
    this.#max = max;
  }

  get full(): boolean {
    return this.#found.size >= this.#max;
  }

  /** A tag read: an anchor opens one, its closing tag ends it. */
  tag(tag: Tag, source: string): void {
    if (tag.kind === "open" && tag.name === "a") {
      this.close();
      const target = httpsTarget(hrefOf(source));
      this.#target = target !== undefined && target.length <= MAX_ANCHOR_TARGET ? target : undefined;
      this.#label = "";
      this.#over = false;
    } else if (tag.kind === "close" && tag.name === "a") {
      this.close();
    }
  }

  words(text: string): void {
    if (this.#label === undefined || this.#over) {
      return;
    }
    // Cut before anything reads it: an anchor left open over a whole body never holds more than the bound, and one that passes it is dropped (fails closed).
    const piece = collapse(text.slice(0, 4 * MAX_ANCHOR_LABEL), false);
    this.#label += piece;
    if (text.length > 4 * MAX_ANCHOR_LABEL || this.#label.length > MAX_ANCHOR_LABEL) {
      this.#over = true;
      this.#label = "";
    }
  }

  close(): void {
    if (this.#target !== undefined && !this.#over && !this.#found.has(this.#target) && !this.full) {
      this.#found.set(this.#target, collapse(this.#label ?? ""));
    }
    this.#target = undefined;
    this.#label = undefined;
    this.#over = false;
  }

  list(): Anchor[] {
    return [...this.#found].map(([target, label]) => ({ label, target }));
  }
}

const BLANK: ReadonlySet<string> = new Set([" ", "\t", "\n", "\r", "\f"]);

/** `from`, moved past every character of `skipped` in `text`. */
function pastAll(text: string, from: number, skipped: (char: string) => boolean): number {
  let at = from;
  while (at < text.length && skipped(text.charAt(at))) {
    at++;
  }
  return at;
}

/** One attribute of a tag's source at `from`: its name, its value ("" for none), and where the next begins. A quote opens a value only right after `=`. */
function attributeAt(tag: string, from: number): { readonly name: string; readonly value: string; readonly next: number } {
  const nameEnd = pastAll(tag, from, (char) => !BLANK.has(char) && !"=/>".includes(char));
  const name = tag.slice(from, nameEnd).toLowerCase();
  const equals = pastAll(tag, nameEnd, (char) => BLANK.has(char));
  if (tag.charAt(equals) !== "=") {
    // A stray character no name starts with is stepped over, so the scan always moves on.
    return { name, value: "", next: equals === from ? from + 1 : equals };
  }
  const start = pastAll(tag, equals + 1, (char) => BLANK.has(char));
  const quote = tag.charAt(start);
  if (quote === '"' || quote === "'") {
    const end = tag.indexOf(quote, start + 1);
    return { name, value: tag.slice(start + 1, end < 0 ? tag.length : end), next: end < 0 ? tag.length : end + 1 };
  }
  const end = pastAll(tag, start, (char) => !BLANK.has(char) && char !== ">");
  return { name, value: tag.slice(start, end), next: end };
}

/** The value of the first `href` attribute of one tag's source, undefined for none: attributes are read one by one as a browser reads them, so a value that holds the word `href` is never one. */
function hrefOf(tag: string): string | undefined {
  return attributeOf(tag, "href");
}

/** The value of the first attribute `name` of one tag's source, undefined for none, read as `hrefOf` reads. */
function attributeOf(tag: string, name: string): string | undefined {
  let at = pastAll(tag, 1, (char) => !BLANK.has(char) && char !== "/" && char !== ">");
  while (at < tag.length) {
    at = pastAll(tag, at, (char) => BLANK.has(char) || char === "/");
    const attribute = attributeAt(tag, at);
    if (attribute.name === name) {
      return attribute.value;
    }
    at = attribute.next;
  }
  return undefined;
}

function httpsTarget(value: string | undefined): string | undefined {
  const target = decode(value ?? "").trim();
  return /^https:\/\/[^\s<>"']+$/i.test(target) ? target : undefined;
}

function sniff(body: string): BodyKind {
  const start = body.slice(0, 1024).trimStart();
  if (start.startsWith("<?xml")) {
    return "xml";
  }
  if (start.startsWith("<")) {
    return "html";
  }
  return start.startsWith("{") || start.startsWith("[") ? "json" : "text";
}

// Every control character but line feed and tab.
const CONTROL = /[^\P{Cc}\n\t]/gu;

function plainText(body: string): string {
  return body.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();
}

function indentJson(body: string): string {
  try {
    return plainText(JSON.stringify(JSON.parse(body), null, 2));
  } catch {
    // Not JSON after all, or nested deeper than the parser goes: shown as text.
    return plainText(body);
  }
}

// Elements whose content is never text the page shows as text: code, styles, graphics, frames, and the menus around the content.
const SKIPPED: ReadonlySet<string> = new Set(["script", "style", "noscript", "template", "svg", "math", "iframe", "object", "canvas", "nav", "footer"]);

const BLOCKS: ReadonlySet<string> = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "caption",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "form",
  "header",
  "hr",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "ul",
]);

const HEADING = /^h[1-6]$/;

/** The longest address shown after a link's words; a longer one is mostly tracking, and its link reads as words alone. */
const MAX_LINK_TARGET = 500;

/** Which links of a page get their address shown: http and https ones that lead off the page, each once, up to a count. */
class LinkTargets {
  readonly #page: string;
  readonly #max: number;
  readonly #seen = new Set<string>();
  /** What a relative link is read against: the page's address, or its first `<base href>`; undefined when that base is no web address, and no relative link is shown. */
  #base: string | undefined;
  /** The first `<base href>` the page gave, once it has: a later one changes nothing. */
  readonly #given = new Set<string>();

  constructor(links: ShownLinks) {
    this.#page = links.base;
    this.#base = links.base;
    this.#max = links.max;
    this.#seen.add(withoutFragment(links.base));
  }

  /** A `<base>` tag's `href`: the first one a page gives moves what relative links are read against, as in a browser; later ones change nothing. */
  rebase(href: string | undefined): void {
    const written = decode(href ?? "").trim();
    if (this.#given.size > 0 || written === "") {
      return;
    }
    this.#given.add(written);
    try {
      const base = new URL(written, this.#page);
      this.#base = (base.protocol === "https:" || base.protocol === "http:") && base.href.length <= MAX_LINK_TARGET ? base.href : undefined;
    } catch {
      this.#base = undefined;
    }
  }

  /** An address was written after its link's words: it is not shown a second time, and counts toward the most shown. */
  keep(address: string): void {
    this.#seen.add(withoutFragment(address));
  }

  /** The address an anchor's `href` goes to, read against the page's base; undefined for none to show (another scheme, the page itself, one shown already, past the count). */
  take(href: string | undefined): string | undefined {
    const written = decode(href ?? "").trim();
    if (written === "" || written.length > MAX_LINK_TARGET || this.#seen.size > this.#max) {
      return undefined;
    }
    let target: URL;
    try {
      target = new URL(written, this.#base);
    } catch {
      return undefined;
    }
    const address = target.href;
    const page = withoutFragment(address);
    if ((target.protocol !== "https:" && target.protocol !== "http:") || address.length > MAX_LINK_TARGET || this.#seen.has(page)) {
      return undefined;
    }
    return address;
  }
}

function withoutFragment(address: string): string {
  const hash = address.indexOf("#");
  return hash < 0 ? address : address.slice(0, hash);
}

/**
 * Tells the text of an anchor that opens (with the address to show for it, if any) or closes, of a picture's `alt` words inside one, and the link reader of
 * the page's `<base>`; nothing where no addresses are shown.
 */
function showLink(text: TextOut, links: LinkTargets | undefined, source: string, open: number, tag: Tag): void {
  if (links === undefined || (tag.kind !== "open" && tag.kind !== "close")) {
    return;
  }
  if (tag.name === "a") {
    // The anchor before ends first, so its address counts as shown before the next one's is taken: an anchor left open and repeated shows its address once.
    const written = text.link(undefined);
    if (written !== undefined) {
      links.keep(written);
    }
    if (tag.kind === "open") {
      text.link(links.take(hrefOf(source.slice(open, tag.end))));
    }
  } else if (tag.kind === "open" && tag.name === "base") {
    links.rebase(hrefOf(source.slice(open, tag.end)));
  } else if (tag.kind === "open" && tag.name === "img") {
    text.pictured(attributeOf(source.slice(open, tag.end), "alt"));
  }
}

function markupText(source: string, kind: "html" | "xml", links?: LinkTargets): Readable {
  const text = new TextOut(kind);
  let title: string | undefined;
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf("<", at);
    text.run(source.slice(at, open < 0 ? source.length : open));
    if (open < 0) {
      break;
    }
    const tag = readTag(source, open);
    at = tag.end;
    // Script, style and title content is raw text up to the element's own closing tag, whatever it holds; so is everything skipped.
    if (kind === "html" && tag.kind === "open" && !tag.selfClosing && (SKIPPED.has(tag.name) || tag.name === "title")) {
      const closing = closingTag(source, tag.name, at);
      if (tag.name === "title") {
        title ??= collapse(decode(source.slice(at, closing.start)));
      }
      at = closing.end;
    } else {
      showLink(text, links, source, open, tag);
      text.markup(source, tag);
    }
  }
  return { title: title === "" ? undefined : title, text: text.done() };
}

type Tag =
  | { readonly kind: "text" | "skip"; readonly end: number }
  | { readonly kind: "cdata"; readonly end: number; readonly contentStart: number; readonly contentEnd: number }
  | { readonly kind: "open"; readonly end: number; readonly name: string; readonly selfClosing: boolean }
  | { readonly kind: "close"; readonly end: number; readonly name: string };

// Reads the markup starting at `open`, a "<": a comment, a CDATA section, a declaration, a tag, or a lone "<" that is text.
function readTag(source: string, open: number): Tag {
  if (source.startsWith("<!--", open)) {
    return { kind: "skip", end: after(source, "-->", open + 4) };
  }
  if (source.startsWith("<![CDATA[", open)) {
    const close = source.indexOf("]]>", open + 9);
    const contentEnd = close < 0 ? source.length : close;
    return { kind: "cdata", end: close < 0 ? source.length : close + 3, contentStart: open + 9, contentEnd };
  }
  const next = source.charAt(open + 1);
  if (next === "!" || next === "?") {
    return { kind: "skip", end: after(source, ">", open + 2) };
  }
  const closing = next === "/";
  const nameStart = open + (closing ? 2 : 1);
  let nameEnd = nameStart;
  while (nameEnd < source.length && isNameChar(source.charCodeAt(nameEnd), nameEnd === nameStart)) {
    nameEnd++;
  }
  if (nameEnd === nameStart) {
    return { kind: "text", end: open + 1 };
  }
  const name = source.slice(nameStart, nameEnd).toLowerCase();
  const end = tagEnd(source, nameEnd);
  return closing ? { kind: "close", end, name } : { kind: "open", end, name, selfClosing: source.charAt(end - 2) === "/" };
}

function after(source: string, marker: string, from: number): number {
  const found = source.indexOf(marker, from);
  return found < 0 ? source.length : found + marker.length;
}

// A letter starts a tag name; letters, digits, "-" and ":" continue it.
function isNameChar(code: number, first: boolean): boolean {
  const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  return first ? letter : letter || (code >= 48 && code <= 57) || code === 45 || code === 58;
}

// The index after the tag's ">". A quote opens a value only right after "=", as in a browser, so an apostrophe in an unquoted value or a
// stray quote can't swallow the rest of the page; an unclosed tag runs to the end.
function tagEnd(source: string, from: number): number {
  let quote = "";
  let previous = "";
  for (let at = from; at < source.length; at++) {
    const char = source.charAt(at);
    if (quote !== "") {
      quote = char === quote ? "" : quote;
    } else if ((char === '"' || char === "'") && previous === "=") {
      quote = char;
    } else if (char === ">") {
      return at + 1;
    }
    if (char !== " " && char !== "\t" && char !== "\n" && char !== "\r") {
      previous = char;
    }
  }
  return source.length;
}

// The element's closing tag from `from` on, compared without case; past the end when there's none, as a browser reads an unclosed script.
function closingTag(source: string, name: string, from: number): { readonly start: number; readonly end: number } {
  let at = from;
  for (;;) {
    const start = source.indexOf("</", at);
    if (start < 0) {
      return { start: source.length, end: source.length };
    }
    const nameEnd = start + 2 + name.length;
    if (source.slice(start + 2, nameEnd).toLowerCase() === name && !isNameChar(source.charCodeAt(nameEnd), false)) {
      return { start, end: tagEnd(source, nameEnd) };
    }
    at = start + 2;
  }
}

/** A link's address as `TextOut.link` writes it after the link's words. */
const SHOWN_TARGET = /^ \(https?:\S+\)$/;

/** Collects text runs and the line breaks markup implies: a line per block, "- " for a list item, "#" for a heading, " | " between cells. */
class TextOut {
  readonly #kind: "html" | "xml";
  readonly #parts: string[] = [];
  #cells = 0;
  #target: string | undefined;
  #from = 0;

  constructor(kind: "html" | "xml") {
    this.#kind = kind;
  }

  markup(source: string, tag: Tag): void {
    switch (tag.kind) {
      case "text":
        this.run("<");
        break;
      case "cdata":
        this.#parts.push(collapse(source.slice(tag.contentStart, tag.contentEnd), false));
        break;
      case "open":
        this.#open(tag.name);
        break;
      case "close":
        this.#close(tag.name);
        break;
      case "skip":
        break;
    }
  }

  run(raw: string): void {
    if (raw !== "") {
      const words = collapse(decode(raw), false);
      // Words that run straight on from a link's address are set apart from it, so the address ends where it ends.
      const afterTarget = SHOWN_TARGET.test(this.#parts.at(-1) ?? "");
      this.#parts.push(afterTarget && /^[^\s.,;:!?)\]]/u.test(words) ? ` ${words}` : words);
    }
  }

  /**
   * An anchor opened (with the address to show for it, if any) or closed: the address of the one before is written after its words, in round brackets, and
   * answered. A link that showed no words shows no address either: an address alone is words the page chose with nothing a reader would see beside them.
   */
  link(target: string | undefined): string | undefined {
    const before = this.#target;
    const worded = before !== undefined && this.#parts.slice(this.#from).some((part) => part.trim() !== "");
    if (before !== undefined && worded) {
      this.#parts.push(` (${before})`);
    }
    this.#target = target;
    this.#from = this.#parts.length;
    return worded ? before : undefined;
  }

  /** A picture's `alt` words, which stand as the words of a link that holds nothing else; outside a link whose address is shown they are not text. */
  pictured(alt: string | undefined): void {
    const words = collapse(decode(alt ?? ""));
    if (this.#target !== undefined && words !== "") {
      this.#parts.push(` ${words} `);
    }
  }

  #open(name: string): void {
    if (this.#kind === "xml") {
      this.#parts.push("\n");
      return;
    }
    if (HEADING.test(name)) {
      this.#parts.push(`\n${"#".repeat(Number(name.slice(1)))} `);
    } else if (name === "li") {
      this.#parts.push("\n- ");
    } else if (name === "tr") {
      this.#cells = 0;
      this.#parts.push("\n");
    } else if (name === "td" || name === "th") {
      this.#parts.push(this.#cells > 0 ? " | " : "");
      this.#cells++;
    } else if (BLOCKS.has(name)) {
      this.#parts.push("\n");
    }
  }

  #close(name: string): void {
    if (this.#kind === "xml" || BLOCKS.has(name) || HEADING.test(name) || name === "li" || name === "tr") {
      this.#parts.push("\n");
    }
  }

  done(): string {
    this.link(undefined);
    return this.#parts
      .join("")
      .split("\n")
      .map((line) => line.replace(/ {2,}/g, " ").trim())
      .filter((line) => line !== "" && line !== "-" && !/^#{1,6}$/.test(line))
      .join("\n")
      .replace(CONTROL, "");
  }
}

/** Runs of white space as one space; trimmed unless `trim` is false. */
function collapse(text: string, trim = true): string {
  const collapsed = text.replace(/\s+/g, " ");
  return trim ? collapsed.trim() : collapsed;
}

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["ensp", " "],
  ["emsp", " "],
  ["thinsp", " "],
  ["shy", ""],
  ["zwnj", ""],
  ["zwj", ""],
  ["lrm", ""],
  ["rlm", ""],
  ["hellip", "…"],
  ["mdash", "—"],
  ["ndash", "–"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["sbquo", "‚"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["bdquo", "„"],
  ["laquo", "«"],
  ["raquo", "»"],
  ["lsaquo", "‹"],
  ["rsaquo", "›"],
  ["bull", "•"],
  ["middot", "·"],
  ["dagger", "†"],
  ["copy", "©"],
  ["reg", "®"],
  ["trade", "™"],
  ["euro", "€"],
  ["pound", "£"],
  ["yen", "¥"],
  ["cent", "¢"],
  ["deg", "°"],
  ["plusmn", "±"],
  ["times", "×"],
  ["divide", "÷"],
  ["frac12", "½"],
  ["frac14", "¼"],
  ["frac34", "¾"],
  ["sup2", "²"],
  ["sup3", "³"],
  ["micro", "µ"],
  ["para", "¶"],
  ["sect", "§"],
  ["iexcl", "¡"],
  ["iquest", "¿"],
  ["ordf", "ª"],
  ["ordm", "º"],
  ["szlig", "ß"],
  ["aelig", "æ"],
  ["AElig", "Æ"],
  ["oelig", "œ"],
  ["OElig", "Œ"],
  ["oslash", "ø"],
  ["Oslash", "Ø"],
  ["eth", "ð"],
  ["ETH", "Ð"],
  ["thorn", "þ"],
  ["THORN", "Þ"],
  ["larr", "←"],
  ["rarr", "→"],
  ["uarr", "↑"],
  ["darr", "↓"],
]);

const ACCENTS: ReadonlyMap<string, string> = new Map([
  ["grave", "\u0300"],
  ["acute", "\u0301"],
  ["circ", "\u0302"],
  ["tilde", "\u0303"],
  ["uml", "\u0308"],
  ["ring", "\u030A"],
  ["cedil", "\u0327"],
]);

const ENTITY = /&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;
const ACCENTED = /^([A-Za-z])(grave|acute|circ|tilde|uml|ring|cedil)$/;

/** Decodes character references; an unknown name stays as written, and a number that names no character becomes U+FFFD. */
export function decode(text: string): string {
  return text.replace(ENTITY, (whole, entity: string) => (entity.startsWith("#") ? numbered(entity) : (named(entity) ?? whole)));
}

function numbered(entity: string): string {
  const hex = entity[1] === "x" || entity[1] === "X";
  return character(Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10));
}

function named(entity: string): string | undefined {
  const known = ENTITIES.get(entity) ?? ENTITIES.get(entity.toLowerCase());
  if (known !== undefined) {
    return known;
  }
  const [, letter, accent] = entity.match(ACCENTED) ?? [];
  const mark = accent === undefined ? undefined : ACCENTS.get(accent);
  return letter === undefined || mark === undefined ? undefined : `${letter}${mark}`.normalize("NFC");
}

function character(code: number): string {
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
  return valid ? String.fromCodePoint(code) : "\uFFFD";
}
