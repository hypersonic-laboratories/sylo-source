// Feed pictures, the first half: which image addresses a read page offers for a post, and which of them a post may later fetch. Pure code over
// strings: it fetches nothing, calls no model and logs nothing, so it runs on Workers and Node alike. The model never sees what this returns,
// so it cannot pick, alter or invent a picture address; the post stores an index into its own sources and nothing else.
//
// - Candidates (`imageCandidates`). From the first 256 KiB of a page's HTML and the address that answered (after any redirect), in order:
//   `og:image:secure_url` / `og:image` (with their declared size), `twitter:image`, the `image` of a JSON-LD `Article`, `<link rel="image_src">`,
//   then the first three `<img>` / `<picture>` inside `<article>` or `<main>` that declare a width of 600 or more. At most five.
// - The scanner reads markup as a browser would where that matters here: comments, `<script>`, `<style>`, `<template>`, `<noscript>`,
//   `<textarea>`, `<title>` and foreign content are skipped whole; quoted attribute values can hold `>`; the first of a repeated attribute wins;
//   `<meta>` and `<link>` count only in the head, which ends at `<body>` or the first tag a head cannot hold; `<base>` is ignored, so a relative
//   address always resolves against the address that answered. Work is bounded in the input, the tags, the attributes and every value.
// - Address rules (`checkImageUrl`), applied to the address as the URL parser resolved it, never to the text the page wrote: `https:` only, no
//   user-info, no port, a public-looking DNS name (no IP literal, no `localhost` or other local suffix), at most 2000 characters, not a format
//   the picture pipeline refuses by name, and a host in the page's own registrable domain or in the domain of a host the page declares in a
//   head `<link rel="preconnect">` or `dns-prefetch` (its CDN; at most three, each held to the same name rules). The registrable domain is
//   approximate: there is no public-suffix list here, only the two-part suffixes of country domains and the shared hosts that matter, so a
//   shared host can be read as one site.
// - Site defaults (`SiteImageTracker`). A logo or a site-wide share picture is not an article's picture. It is dropped by name (a path word like
//   `logo` or `default`), by what the page says (its icon links, its JSON-LD `logo`, a declared size under 400 x 200), and by repetition: an
//   address seen on two different pages of one site is that site's default, as is one the person's state already lists.
// - The choice (`chooseImages`). For a post's kept sources in order, each one's best candidate (`og` first); with fewer than two, up to two
//   more in-article pictures of the first source; at most four, no repeat.
//
// What this does not decide: whether the bytes are a picture, how big it is, or whether the address is reachable. The guarded fetch (public
// hosts only, every redirect hop checked) and the byte checks do. That fetch follows redirects to any public http or https address, so the
// caller must also run `checkImageUrl` on every hop's address and refuse one it refuses.

import { registrableDomain } from "@sylo/protocol/box/registrable-domain";

import { canonicalUrl } from "./feed-checks.ts";

/** Where on the page a candidate came from, best first. */
export type CandidateKind = "og" | "twitter" | "jsonld" | "link" | "article";

/** One address a page offers for a picture, already through the address rules. `width` and `height` are what the page declared, if anything. */
export interface ImageCandidate {
  readonly url: string;
  readonly kind: CandidateKind;
  readonly width?: number;
  readonly height?: number;
}

export interface ImageCandidateOptions {
  /** Hosts the caller already trusts as this page's CDN, on top of those the page declares. */
  readonly trustedHosts?: readonly string[];
}

/** The most of a page's HTML read, in code units. */
export const HTML_MAX = 256 * 1024;
/** The longest address kept, in characters. */
export const IMAGE_URL_MAX = 2000;
/** The most candidates one page yields. */
export const PAGE_CANDIDATES_MAX = 5;
/** The most pictures one post carries. */
export const POST_IMAGES_MAX = 4;
/** The narrowest declared width an in-article picture needs to count. */
export const ARTICLE_MIN_WIDTH = 600;
/** A declared size under this is a thumbnail or a logo, whatever the address says. */
export const IMAGE_MIN_WIDTH = 400;
export const IMAGE_MIN_HEIGHT = 200;
/** A declared shape outside this (width over height) is a banner or a strip. */
export const IMAGE_MIN_ASPECT = 0.4;
export const IMAGE_MAX_ASPECT = 3;
/** The most hosts a page may declare as its CDN. */
export const DECLARED_HOSTS_MAX = 3;
/** The site defaults the person's state keeps, and for how many days. */
export const SITE_IMAGES_MAX = 500;
export const SITE_IMAGES_DAYS = 30;

const LEAD_MAX = 3;
const ARTICLE_MAX = 3;
const TAGS_MAX = 20_000;
const ATTRIBUTES_MAX = 48;
const ATTRIBUTE_NAME_MAX = 64;
const VALUE_MAX = 8192;
const RAW_URL_MAX = 4096;
const SRCSET_ENTRIES_MAX = 20;
const SRCSET_TARGET_WIDTH = 1080;
const ARTICLE_RAW_MAX = 16;
const OG_MAX = 6;
const JSON_LD_BLOCKS_MAX = 8;
const JSON_LD_BLOCK_MAX = 128 * 1024;
const JSON_LD_NODES_MAX = 2000;
const JSON_LD_DEPTH_MAX = 6;
const JSON_LD_IMAGES_MAX = 5;
const JSON_LD_REF_DEPTH_MAX = 3;
const DIMENSION_MAX = 100_000;
const TRACKED_MAX = 4000;
const COMPARED_PAGES_MAX = 8;

// ── The markup scanner ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Tag {
  readonly name: string;
  readonly end: boolean;
  readonly attrs: ReadonlyMap<string, string>;
  /** Attributes whose value was cut at `VALUE_MAX`. */
  readonly cut: ReadonlySet<string>;
}

interface ScanHandler {
  tag(tag: Tag): void;
  jsonLd(text: string): void;
}

// Elements whose content is not markup (or, for the foreign and inert ones, not ours), skipped to their closing tag.
const SKIPPED = new Set(["script", "style", "textarea", "title", "template", "noscript", "iframe", "noembed", "noframes", "xmp", "svg", "math"]);

function isSpace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f";
}

function isLetter(char: string | undefined): boolean {
  return char !== undefined && ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z"));
}

function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/gu, (run) => run.toLowerCase());
}

const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gu;
const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Only the references a picture address plausibly holds; one without its semicolon, or any other, stays as written.
function decode(value: string): string {
  if (!value.includes("&")) {
    return value;
  }
  return value.replace(ENTITY, (_whole, decimal: string | undefined, hex: string | undefined, named: string | undefined) => {
    if (named !== undefined) {
      return NAMED[named] ?? "";
    }
    const point = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? "", 16);
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : "�";
  });
}

function skipSpaces(html: string, from: number): number {
  let at = from;
  while (isSpace(html[at])) {
    at += 1;
  }
  return at;
}

// The end of a name that starts before `from`: the first space, `/`, `>` (or, for an attribute, `=`).
function nameEnd(html: string, from: number, attribute: boolean): number {
  let at = from;
  while (at < html.length && !isSpace(html[at]) && html[at] !== "/" && html[at] !== ">" && !(attribute && html[at] === "=")) {
    at += 1;
  }
  return at;
}

// The lower-cased name at `start` to `stop`, or nothing for a name too long to be one we know.
function lowerName(html: string, start: number, stop: number): string {
  return stop - start <= ATTRIBUTE_NAME_MAX ? asciiLower(html.slice(start, stop)) : "";
}

interface Value {
  readonly text: string;
  readonly clipped: boolean;
  readonly end: number;
}

// An attribute's value at `from` (just after its name and any space): empty when there is no `=`; undefined when the input ends inside it.
function readValue(html: string, from: number): Value | undefined {
  if (html[from] !== "=") {
    return { text: "", clipped: false, end: from };
  }
  const start = skipSpaces(html, from + 1);
  const quote = html[start];
  if (quote === '"' || quote === "'") {
    const close = html.indexOf(quote, start + 1);
    if (close < 0) {
      return undefined;
    }
    return { text: html.slice(start + 1, Math.min(close, start + 1 + VALUE_MAX)), clipped: close - (start + 1) > VALUE_MAX, end: close + 1 };
  }
  let stop = start;
  while (stop < html.length && !isSpace(html[stop]) && html[stop] !== ">") {
    stop += 1;
  }
  return { text: html.slice(start, Math.min(stop, start + VALUE_MAX)), clipped: stop - start > VALUE_MAX, end: stop };
}

function keep(attrs: Map<string, string>, cut: Set<string>, name: string, value: Value): void {
  if (name !== "" && attrs.size < ATTRIBUTES_MAX && !attrs.has(name)) {
    attrs.set(name, decode(value.text));
    if (value.clipped) {
      cut.add(name);
    }
  }
}

interface Attributes {
  readonly attrs: Map<string, string>;
  readonly cut: Set<string>;
  readonly end: number;
}

// The attribute list of a tag whose name ended at `from`; undefined when the input ends inside it (such a tag is dropped, as a browser does).
// The first of a repeated attribute wins.
function readAttributes(html: string, from: number): Attributes | undefined {
  const attrs = new Map<string, string>();
  const cut = new Set<string>();
  let at = from;
  while (at < html.length) {
    const char = html[at];
    if (char === ">") {
      return { attrs, cut, end: at + 1 };
    }
    if (isSpace(char) || char === "/") {
      at += 1;
      continue;
    }
    const stop = nameEnd(html, at + 1, true);
    const name = lowerName(html, at, stop);
    const value = readValue(html, skipSpaces(html, stop));
    if (value === undefined) {
      return undefined;
    }
    at = value.end;
    keep(attrs, cut, name, value);
  }
  return undefined;
}

// The start of the end tag that closes the raw-text element `name`, searching from `from`; -1 when there is none.
function closingTag(html: string, name: string, from: number): number {
  let at = html.indexOf("</", from);
  while (at >= 0) {
    const next = html[at + 2 + name.length];
    if (asciiLower(html.slice(at + 2, at + 2 + name.length)) === name && (next === undefined || isSpace(next) || next === "/" || next === ">")) {
      return at;
    }
    at = html.indexOf("</", at + 2);
  }
  return -1;
}

function isJsonLd(type: string | undefined): boolean {
  return type !== undefined && asciiLower(type.split(";")[0]?.trim() ?? "") === "application/ld+json";
}

// Walks markup the way a tokenizer does, calling the handler for each tag. Each step moves forward, and each search that finds nothing ends the
// scan, so the work is linear in the input.
class Scanner {
  readonly #html: string;
  readonly #handler: ScanHandler;
  #at = 0;
  #tags = 0;
  // Where the last `-->` and `--!>` searches landed (-1: there is none left), so a page of many comments is not searched to its end for each one.
  readonly #closers = { plain: -2, bang: -2 };

  constructor(html: string, handler: ScanHandler) {
    this.#html = html;
    this.#handler = handler;
  }

  run(): void {
    while (this.#at < this.#html.length && this.#tags < TAGS_MAX && this.#step()) {
      // Each step reports whether to go on.
    }
  }

  #step(): boolean {
    const html = this.#html;
    const open = html.indexOf("<", this.#at);
    if (open < 0 || open + 1 >= html.length) {
      return false;
    }
    const next = html[open + 1];
    if (next === "!" && html.startsWith("--", open + 2)) {
      return this.#comment(open);
    }
    if (next === "!" || next === "?" || (next === "/" && !isLetter(html[open + 2]))) {
      return this.#bogusComment(open);
    }
    if (next !== "/" && !isLetter(next)) {
      this.#at = open + 1;
      return true;
    }
    return this.#tag(open, next === "/");
  }

  #comment(open: number): boolean {
    const html = this.#html;
    // `<!-->` and `<!--->` are whole, empty comments.
    for (const empty of [">", "->"]) {
      if (html.startsWith(empty, open + 4)) {
        this.#at = open + 4 + empty.length;
        return true;
      }
    }
    const plain = this.#closer("plain", "-->", open + 4);
    const bang = this.#closer("bang", "--!>", open + 4);
    if (plain < 0 && bang < 0) {
      return false;
    }
    this.#at = plain >= 0 && (bang < 0 || plain < bang) ? plain + 3 : bang + 4;
    return true;
  }

  #closer(which: "plain" | "bang", token: string, from: number): number {
    if (this.#closers[which] !== -1 && this.#closers[which] < from) {
      this.#closers[which] = this.#html.indexOf(token, from);
    }
    return this.#closers[which];
  }

  // A doctype, a CDATA section, a processing instruction or a stray `</` is a comment up to the first `>`.
  #bogusComment(open: number): boolean {
    const close = this.#html.indexOf(">", open + 2);
    this.#at = close + 1;
    return close >= 0;
  }

  #tag(open: number, end: boolean): boolean {
    const html = this.#html;
    const start = open + (end ? 2 : 1);
    const stop = nameEnd(html, start, false);
    const name = lowerName(html, start, stop);
    const read = readAttributes(html, stop);
    if (read === undefined) {
      return false;
    }
    this.#at = read.end;
    this.#tags += 1;
    this.#handler.tag({ name, end, attrs: read.attrs, cut: read.cut });
    return end ? true : this.#content(name, read);
  }

  // After a start tag: what follows an element whose content is not markup is skipped to its end tag.
  #content(name: string, read: Attributes): boolean {
    const html = this.#html;
    if (name === "plaintext") {
      return false;
    }
    // `<svg/>` closes itself; any other foreign or raw-text element runs to its end tag.
    if (!SKIPPED.has(name) || ((name === "svg" || name === "math") && html[read.end - 2] === "/")) {
      return true;
    }
    const close = closingTag(html, name, this.#at);
    if (close < 0) {
      return false;
    }
    if (name === "script" && close - this.#at <= JSON_LD_BLOCK_MAX && isJsonLd(read.attrs.get("type"))) {
      this.#handler.jsonLd(html.slice(this.#at, close));
    }
    this.#at = close;
    return true;
  }
}

function scan(html: string, handler: ScanHandler): void {
  new Scanner(html, handler).run();
}

// ── Hosts and addresses ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// Formats the picture pipeline refuses by name; the bytes are checked again later, this only saves the fetch.
const REFUSED_EXTENSION = /\.(?:svgz?|ico|bmp|tiff?|heic|heif|xml|html?|js|json|pdf|mp4|webm)(?:[;%]|$)/u;
// Words in a picture's last two path parts that mark a site's own furniture.
const FURNITURE = new Set([
  "logo",
  "logos",
  "favicon",
  "icon",
  "icons",
  "sprite",
  "sprites",
  "placeholder",
  "default",
  "fallback",
  "avatar",
  "avatars",
  "gravatar",
  "spacer",
  "blank",
  "wordmark",
  "masthead",
  "nameplate",
]);

// Words in the last two parts of a path, split at punctuation and at a lower-to-upper change (`siteLogo` is `site`, `logo`).
function furniture(path: string): boolean {
  const parts = path.split("/").filter((part) => part !== "");
  return parts.slice(-2).some((part) =>
    asciiLower(part.replace(/([a-z])([A-Z])/gu, "$1 $2"))
      .split(/[^a-z0-9]+/u)
      .some((word) => FURNITURE.has(word)),
  );
}

interface Scope {
  readonly site: string;
  /** Registrable domains besides the page's own that a picture may come from. */
  readonly cdns: ReadonlySet<string>;
}

function parseUrl(text: string, base?: string | URL): URL | undefined {
  try {
    return base === undefined ? new URL(text) : new URL(text, base);
  } catch {
    return undefined;
  }
}

function withoutFragment(href: string): string {
  const hash = href.indexOf("#");
  return hash < 0 ? href : href.slice(0, hash);
}

// The checked address: the resolved URL in full, or undefined. Everything is judged on what the parser made of the text.
function resolveImage(raw: string | undefined, base: URL, scope: Scope): string | undefined {
  if (raw === undefined || raw.length > RAW_URL_MAX) {
    return undefined;
  }
  const text = raw.trim();
  if (text === "") {
    return undefined;
  }
  const url = parseUrl(text, base);
  if (url === undefined || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return undefined;
  }
  const domain = registrableDomain(url.hostname);
  if (domain === undefined || (domain !== scope.site && !scope.cdns.has(domain))) {
    return undefined;
  }
  const href = withoutFragment(url.href);
  if (href.length > IMAGE_URL_MAX || REFUSED_EXTENSION.test(asciiLower(url.pathname))) {
    return undefined;
  }
  return href;
}

// A picture that is not the story's: a site's logo or placeholder (its name says so) or a stock library's picture. Its file name or host tells; the
// picture's own pixels are checked as well once it is fetched (`isFlat`).
const NOT_THE_STORY =
  /(?:^|[/_.-])(?:logos?|favicons?|placeholders?|default|defaults|sprites?|avatars?|badges?|icons?|noimage|no-image|fallback)(?:[/_.\d-]|$)/u;
const STOCK_SITES = new Set([
  "shutterstock.com",
  "istockphoto.com",
  "gettyimages.com",
  "depositphotos.com",
  "dreamstime.com",
  "123rf.com",
  "adobestock.com",
  "vecteezy.com",
  "freepik.com",
  "pixabay.com",
  "unsplash.com",
  "pexels.com",
]);

/** Whether an address is a logo, a placeholder or a stock library's picture, by its host and its file name. */
export function notTheStory(address: string): boolean {
  const url = parseUrl(address);
  const domain = url === undefined ? undefined : registrableDomain(url.hostname);
  return url === undefined || (domain !== undefined && STOCK_SITES.has(domain)) || NOT_THE_STORY.test(asciiLower(url.pathname));
}

/** The address `raw` names on the page at `pageUrl`, if the address rules let it through: `https:`, public name, the page's site or a trusted host's. */
export function checkImageUrl(raw: string, pageUrl: string, trustedHosts: readonly string[] = []): string | undefined {
  const page = parseUrl(pageUrl);
  const site = page === undefined ? undefined : registrableDomain(page.hostname);
  if (page === undefined || site === undefined || (page.protocol !== "https:" && page.protocol !== "http:")) {
    return undefined;
  }
  const cdns = new Set<string>();
  for (const host of trustedHosts.slice(0, DECLARED_HOSTS_MAX)) {
    const domain = registrableDomain(asciiLower(host.trim()));
    if (domain !== undefined) {
      cdns.add(domain);
    }
  }
  return resolveImage(raw, page, { site, cdns });
}

const SIZE_PARAMETER_FREE = /\.(?:jpe?g|png|webp|avif|gif)$/u;

/** One picture's one address: https, lower-case host, no fragment, and no query when the path names an image file (a size or quality parameter is not another picture). */
export function canonicalImageUrl(url: string): string | undefined {
  const parsed = parseUrl(url);
  if (parsed === undefined || parsed.protocol !== "https:") {
    return undefined;
  }
  const keepQuery = !SIZE_PARAMETER_FREE.test(asciiLower(parsed.pathname));
  const pairs = keepQuery
    ? parsed.search
        .replace(/^\?/u, "")
        .split("&")
        .filter((pair) => pair !== "")
        .sort()
    : [];
  return `https://${parsed.hostname}${parsed.pathname}${pairs.length === 0 ? "" : `?${pairs.join("&")}`}`;
}

/** The picture's key in the person's state: 16 bytes of the canonical address's SHA-256, in hex (32 characters). Not Sylo protocol crypto. */
export async function imageKey(url: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalImageUrl(url) ?? url.trim()));
  return [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ── Reading a page ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Raw {
  readonly raw: string;
  readonly kind: CandidateKind;
  readonly width?: number;
  readonly height?: number;
}

function sized(raw: string, kind: CandidateKind, width: number | undefined, height: number | undefined): Raw {
  return { raw, kind, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) };
}

function dimension(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 && value <= DIMENSION_MAX ? value : undefined;
  }
  const match = typeof value === "string" ? value.match(/^\s*(\d{1,6})\s*(?:px)?\s*$/iu) : null;
  const parsed = match?.[1] === undefined ? undefined : Number.parseInt(match[1], 10);
  return parsed !== undefined && parsed > 0 && parsed <= DIMENSION_MAX ? parsed : undefined;
}

interface SrcsetEntry {
  readonly url: string;
  readonly width?: number;
}

// The end of the descriptor that starts at `from`, a comma outside parentheses, and the `w` width it holds.
function readDescriptor(value: string, from: number): { end: number; width?: number } {
  let depth = 0;
  let at = from;
  while (at < value.length && (value[at] !== "," || depth > 0)) {
    depth += value[at] === "(" ? 1 : 0;
    depth -= value[at] === ")" ? 1 : 0;
    at += 1;
  }
  const width = value.slice(from, at).match(/(?:^|\s)(\d{1,5})w(?:\s|$)/u)?.[1];
  return width === undefined ? { end: at } : { end: at, width: Number.parseInt(width, 10) };
}

// One entry of a `srcset` as the specification reads it: an address is a run of non-space (so it may hold commas), its descriptor follows up to
// a comma outside parentheses. Returns the entry, if it has an address, and where the next begins.
function readSrcsetEntry(value: string, from: number): { entry?: SrcsetEntry; end: number } {
  let at = from;
  while (at < value.length && (isSpace(value[at]) || value[at] === ",")) {
    at += 1;
  }
  let stop = at;
  while (stop < value.length && !isSpace(value[stop])) {
    stop += 1;
  }
  let urlEnd = stop;
  while (urlEnd > at && value[urlEnd - 1] === ",") {
    urlEnd -= 1;
  }
  const url = value.slice(at, urlEnd);
  const descriptor = value[stop - 1] === "," ? { end: stop } : readDescriptor(value, stop);
  if (url === "") {
    return { end: descriptor.end };
  }
  return { entry: descriptor.width === undefined ? { url } : { url, width: descriptor.width }, end: descriptor.end };
}

// At most `SRCSET_ENTRIES_MAX` entries; a value cut short at `VALUE_MAX` drops its last, possibly partial, entry.
function parseSrcset(value: string | undefined, cut: boolean): SrcsetEntry[] {
  const entries: SrcsetEntry[] = [];
  let at = 0;
  while (value !== undefined && at < value.length && entries.length < SRCSET_ENTRIES_MAX) {
    const read = readSrcsetEntry(value, at);
    at = read.end;
    if (read.entry !== undefined) {
      entries.push(read.entry);
    }
  }
  if (cut && value !== undefined && at >= value.length) {
    entries.pop();
  }
  return entries;
}

function srcsetOf(tag: Tag): SrcsetEntry[] {
  return [...parseSrcset(tag.attrs.get("srcset"), tag.cut.has("srcset")), ...parseSrcset(tag.attrs.get("data-srcset"), tag.cut.has("data-srcset"))];
}

const JUNK_CLASS = /(?:^|[^a-z])(?:avatar|logo|icon|emoji|sprite|badge|advert|sponsor|author|profile|gravatar|promo)(?:$|[^a-z])/iu;

function decorative(attrs: ReadonlyMap<string, string>): boolean {
  return (
    attrs.has("hidden") ||
    attrs.get("aria-hidden") === "true" ||
    /display\s*:\s*none/iu.test(attrs.get("style") ?? "") ||
    JUNK_CLASS.test(`${attrs.get("class") ?? ""} ${attrs.get("id") ?? ""}`)
  );
}

// The entry of a `w`-described set nearest 1080 from above (what the pipeline scales to), or the widest below it.
function bestOfSet(entries: readonly (SrcsetEntry & { width: number })[]): (SrcsetEntry & { width: number }) | undefined {
  const ascending = [...entries].sort((a, b) => a.width - b.width);
  return ascending.find((entry) => entry.width >= SRCSET_TARGET_WIDTH) ?? ascending.at(-1);
}

// An in-article picture that declares 600 or more: from a `w`-described set, or the `src` with a `width` attribute. A width attribute under 600
// means a small picture whatever the set holds.
function articleImage(tag: Tag, pictureEntries: readonly SrcsetEntry[]): Raw | undefined {
  const attrs = tag.attrs;
  const width = dimension(attrs.get("width"));
  const height = dimension(attrs.get("height"));
  if (decorative(attrs) || (width !== undefined && width < ARTICLE_MIN_WIDTH) || (height !== undefined && height < IMAGE_MIN_HEIGHT)) {
    return undefined;
  }
  const set = [...pictureEntries, ...srcsetOf(tag)].filter((entry): entry is SrcsetEntry & { width: number } => entry.width !== undefined);
  if (set.length > 0) {
    const best = bestOfSet(set);
    return best === undefined || best.width < ARTICLE_MIN_WIDTH ? undefined : sized(best.url, "article", best.width, undefined);
  }
  const src = attrs.get("data-src") ?? attrs.get("data-lazy-src") ?? attrs.get("data-original") ?? attrs.get("src");
  return src === undefined || width === undefined ? undefined : sized(src, "article", width, height);
}

interface OgImage {
  url?: string;
  secure?: string;
  width?: number;
  height?: number;
}

interface PageFacts {
  readonly og: OgImage[];
  readonly twitter: string[];
  readonly linked: string[];
  readonly icons: string[];
  readonly declared: string[];
  readonly jsonLd: string[];
  readonly articles: Raw[];
}

function metaKeys(attrs: ReadonlyMap<string, string>): string[] {
  return [attrs.get("property"), attrs.get("name")].flatMap((key) => (key === undefined ? [] : [asciiLower(key.trim())]));
}

// `og:image` starts a structure; its `secure_url`, `width` and `height` follow it. `og:image:url` is another spelling of the same address.
function noteOg(og: OgImage[], key: string, content: string): void {
  const current = og.at(-1);
  if (key === "og:image:secure_url" && current !== undefined && current.secure === undefined) {
    current.secure = content;
  } else if (key === "og:image:width" || key === "og:image:height") {
    const value = dimension(content);
    if (current !== undefined && value !== undefined) {
      current[key === "og:image:width" ? "width" : "height"] = value;
    }
  } else if (key === "og:image:secure_url") {
    og.push({ secure: content });
  } else if (key === "og:image" || (key === "og:image:url" && current?.url !== content)) {
    og.push({ url: content });
  }
}

function noteMeta(facts: PageFacts, attrs: ReadonlyMap<string, string>): void {
  const content = attrs.get("content");
  for (const key of content === undefined ? [] : metaKeys(attrs)) {
    if (key.startsWith("og:image") && facts.og.length < OG_MAX) {
      noteOg(facts.og, key, content ?? "");
    } else if ((key === "twitter:image" || key === "twitter:image:src") && facts.twitter.length < OG_MAX) {
      facts.twitter.push(content ?? "");
    }
  }
}

const ICON_RELS = new Set(["icon", "apple-touch-icon", "apple-touch-icon-precomposed", "mask-icon"]);

function noteLink(facts: PageFacts, attrs: ReadonlyMap<string, string>): void {
  const href = attrs.get("href");
  const rels = asciiLower(attrs.get("rel") ?? "").split(/\s+/u);
  if (href === undefined) {
    return;
  }
  if (rels.includes("image_src")) {
    facts.linked.push(href);
  } else if (rels.some((rel) => ICON_RELS.has(rel))) {
    facts.icons.push(href);
  } else if (rels.includes("preconnect") || rels.includes("dns-prefetch")) {
    facts.declared.push(href);
  }
}

// Tags a head can hold; the first start tag outside this set (or `<body>`) ends it, as in a browser.
const HEAD_TAGS = new Set(["html", "head", "title", "meta", "link", "script", "style", "base", "noscript", "template"]);
// Containers whose pictures are never the article's own.
const FURNITURE_BOXES = new Set(["aside", "nav", "footer", "form"]);
const FACT_LIST_MAX = OG_MAX * 2;

// Collects a page's facts tag by tag, with the little state that needs: whether still in the head, how deep in `<article>`/`<main>` and in
// furniture boxes, and the `<source>` entries of the `<picture>` being read.
class PageReader implements ScanHandler {
  readonly facts: PageFacts = { og: [], twitter: [], linked: [], icons: [], declared: [], jsonLd: [], articles: [] };
  #head: boolean = true;
  #inArticle = 0;
  #boxes = 0;
  #picture: SrcsetEntry[] | undefined;

  jsonLd(text: string): void {
    if (this.facts.jsonLd.length < JSON_LD_BLOCKS_MAX) {
      this.facts.jsonLd.push(text);
    }
  }

  tag(tag: Tag): void {
    if (tag.end) {
      this.#endTag(tag.name);
    } else if (this.#head && !HEAD_TAGS.has(tag.name)) {
      this.#head = false;
      this.#bodyTag(tag);
    } else if (this.#head) {
      this.#headTag(tag);
    } else {
      this.#bodyTag(tag);
    }
  }

  // `<meta>` and `<link>` count only here: one in the body is page content, not the page's own statement.
  #headTag(tag: Tag): void {
    if (tag.name === "meta") {
      noteMeta(this.facts, tag.attrs);
    } else if (tag.name === "link" && this.facts.declared.length + this.facts.icons.length + this.facts.linked.length < FACT_LIST_MAX * 3) {
      noteLink(this.facts, tag.attrs);
    }
  }

  #endTag(name: string): void {
    if (name === "head") {
      this.#head = false;
    } else if (name === "article" || name === "main") {
      this.#inArticle = Math.max(0, this.#inArticle - 1);
    } else if (FURNITURE_BOXES.has(name)) {
      this.#boxes = Math.max(0, this.#boxes - 1);
    } else if (name === "picture") {
      this.#picture = undefined;
    }
  }

  #bodyTag(tag: Tag): void {
    const { name } = tag;
    if (name === "article" || name === "main") {
      this.#inArticle += 1;
    } else if (FURNITURE_BOXES.has(name)) {
      this.#boxes += 1;
    } else if (name === "picture") {
      this.#picture = [];
    } else if (name === "source" && this.#picture !== undefined) {
      this.#picture.push(...srcsetOf(tag).slice(0, SRCSET_ENTRIES_MAX - this.#picture.length));
    } else if (name === "img" && this.#inArticle > 0 && this.#boxes === 0 && this.facts.articles.length < ARTICLE_RAW_MAX) {
      const image = articleImage(tag, this.#picture ?? []);
      if (image !== undefined) {
        this.facts.articles.push(image);
      }
    }
  }
}

function readPage(html: string): PageFacts {
  const reader = new PageReader();
  scan(html, reader);
  return reader.facts;
}

// ── JSON-LD ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own(object: JsonObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

// An `image` or `logo` value: a string, an object with an address, a reference by `@id`, or a short list of those. Each step down (a list, a
// reference) counts, so a value nested a thousand levels deep is nothing rather than a stack overflow.
function imageRefs(value: unknown, byId: ReadonlyMap<string, JsonObject>, depth = 0): Raw[] {
  if (depth > JSON_LD_REF_DEPTH_MAX) {
    return [];
  }
  if (typeof value === "string") {
    return [{ raw: value, kind: "jsonld" }];
  }
  if (Array.isArray(value)) {
    return value.slice(0, JSON_LD_IMAGES_MAX).flatMap((item) => imageRefs(item, byId, depth + 1));
  }
  if (!isObject(value)) {
    return [];
  }
  const url = own(value, "url") ?? own(value, "contentUrl");
  if (typeof url === "string") {
    return [sized(url, "jsonld", dimension(own(value, "width")), dimension(own(value, "height")))];
  }
  const id = own(value, "@id");
  const referred = typeof id === "string" ? byId.get(id) : undefined;
  return referred === undefined || referred === value ? [] : imageRefs(referred, byId, depth + 1);
}

function isArticleType(type: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((each) => typeof each === "string" && /(?:Article|Posting)$/u.test(each));
}

function parseBlock(block: string): unknown {
  try {
    return JSON.parse(block);
  } catch {
    return undefined;
  }
}

function childrenOf(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return isObject(value) ? Object.values(value) : [];
}

// Every object in the blocks, nested ones included, to a bounded depth and count.
function jsonLdObjects(blocks: readonly string[]): JsonObject[] {
  const objects: JsonObject[] = [];
  for (const block of blocks) {
    const stack: [unknown, number][] = [[parseBlock(block), 0]];
    for (let next = stack.pop(); next !== undefined && objects.length < JSON_LD_NODES_MAX; next = stack.pop()) {
      const [value, depth] = next;
      if (isObject(value)) {
        objects.push(value);
      }
      if (depth < JSON_LD_DEPTH_MAX) {
        for (const child of childrenOf(value)) {
          stack.push([child, depth + 1]);
        }
      }
    }
  }
  return objects;
}

// The `image` of every Article-like node in the blocks, and every `logo` the blocks name (so a publisher's logo is never an article's picture).
function readJsonLd(blocks: readonly string[]): { images: Raw[]; logos: string[] } {
  const objects = jsonLdObjects(blocks);
  // A reference by `@id` finds the object that gives an address; a bare `{"@id": ...}` stub met first must not hide it.
  const byId = new Map<string, JsonObject>();
  for (const object of objects) {
    const id = own(object, "@id");
    if (typeof id === "string" && !byId.has(id) && typeof (own(object, "url") ?? own(object, "contentUrl")) === "string") {
      byId.set(id, object);
    }
  }
  const images: Raw[] = [];
  const logos: string[] = [];
  for (const object of objects) {
    logos.push(...imageRefs(own(object, "logo"), byId).map((each) => each.raw));
    if (isArticleType(own(object, "@type"))) {
      images.push(...imageRefs(own(object, "image"), byId));
    }
  }
  return { images, logos };
}

// ── Candidates ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function plausibleSize(width: number | undefined, height: number | undefined): boolean {
  if ((width !== undefined && width < IMAGE_MIN_WIDTH) || (height !== undefined && height < IMAGE_MIN_HEIGHT)) {
    return false;
  }
  if (width !== undefined && height !== undefined) {
    const aspect = width / height;
    return aspect >= IMAGE_MIN_ASPECT && aspect <= IMAGE_MAX_ASPECT;
  }
  return true;
}

// Hosts nearly every page preconnects to for fonts, scripts and measurement: never a page's picture CDN, and they would use up its three places.
const PAGE_FURNITURE_HOSTS = new Set([
  "googleapis.com",
  "gstatic.com",
  "googletagmanager.com",
  "google-analytics.com",
  "doubleclick.net",
  "googlesyndication.com",
  "facebook.net",
  "facebook.com",
  "twitter.com",
  "x.com",
  "jsdelivr.net",
  "cloudflare.com",
  "google.com",
  "adnxs.com",
  "criteo.com",
  "amazon-adsystem.com",
]);

// The registrable domains a page's pictures may also come from: those of the hosts it declares in head `preconnect` / `dns-prefetch` links
// (https, no user-info, no port, a public name, at most three), and of the caller's own trusted hosts.
function cdnDomains(declared: readonly string[], base: URL, trusted: readonly string[]): Set<string> {
  const domains = new Set<string>();
  for (const href of declared) {
    const url = parseUrl(href.trim(), base);
    const domain =
      url === undefined || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== ""
        ? undefined
        : registrableDomain(url.hostname);
    if (domain !== undefined && !PAGE_FURNITURE_HOSTS.has(domain) && domains.size < DECLARED_HOSTS_MAX) {
      domains.add(domain);
    }
  }
  for (const host of trusted.slice(0, DECLARED_HOSTS_MAX)) {
    const domain = registrableDomain(asciiLower(host.trim()));
    if (domain !== undefined) {
      domains.add(domain);
    }
  }
  return domains;
}

interface Context {
  readonly base: URL;
  readonly scope: Scope;
  /** Canonical addresses of the page's own icons and logos. */
  readonly excluded: ReadonlySet<string>;
}

// A raw candidate as a checked one, or undefined: its declared size is plausible, its address passes the rules, and it is not furniture.
function accept(each: Raw, context: Context): ImageCandidate | undefined {
  const url = plausibleSize(each.width, each.height) ? resolveImage(each.raw, context.base, context.scope) : undefined;
  const canonical = url === undefined ? undefined : canonicalImageUrl(url);
  if (url === undefined || canonical === undefined || context.excluded.has(canonical) || furniture(new URL(url).pathname)) {
    return undefined;
  }
  return { url, kind: each.kind, ...(each.width === undefined ? {} : { width: each.width }), ...(each.height === undefined ? {} : { height: each.height }) };
}

// The first `limit` of `raws` that pass, no repeat of one already in `out`, added to `out` (never past five).
function take(raws: readonly Raw[], limit: number, context: Context, out: ImageCandidate[]): void {
  const seen = new Set(out.map((each) => canonicalImageUrl(each.url)));
  let taken = 0;
  for (const each of raws) {
    const candidate = taken >= limit || out.length >= PAGE_CANDIDATES_MAX ? undefined : accept(each, context);
    const canonical = candidate === undefined ? undefined : canonicalImageUrl(candidate.url);
    if (candidate !== undefined && !seen.has(canonical)) {
      seen.add(canonical);
      out.push(candidate);
      taken += 1;
    }
  }
}

function leadImages(facts: PageFacts, jsonLd: readonly Raw[]): Raw[] {
  const og = facts.og.flatMap((image) => [image.secure, image.url].flatMap((raw) => (raw === undefined ? [] : [sized(raw, "og", image.width, image.height)])));
  return [
    ...og,
    ...facts.twitter.map((raw) => sized(raw, "twitter", undefined, undefined)),
    ...jsonLd,
    ...facts.linked.map((raw) => sized(raw, "link", undefined, undefined)),
  ];
}

function excludedImages(hrefs: readonly string[], base: URL): Set<string> {
  const excluded = new Set<string>();
  for (const href of hrefs) {
    const url = parseUrl(href.trim(), base);
    const canonical = url === undefined ? undefined : canonicalImageUrl(url.href);
    if (canonical !== undefined) {
      excluded.add(canonical);
    }
  }
  return excluded;
}

// A page's structured data is the least trusted input here; whatever it does to the reader, the page's other pictures stand.
function readJsonLdSafely(blocks: readonly string[]): { images: Raw[]; logos: string[] } {
  try {
    return readJsonLd(blocks);
  } catch {
    return { images: [], logos: [] };
  }
}

/**
 * The pictures a page offers, best first, at most five: `og`, `twitter`, `jsonld` and `link` ones (three at most, no repeat), then the first
 * in-article ones. Every address in the result passed the address rules; a logo, an icon or a picture declared too small is already left out.
 * `pageUrl` is the address that answered, after any redirect: every picture is judged against its host, so the address first asked for would
 * let a redirect target name the old host's pictures.
 */
export function imageCandidates(html: string, pageUrl: string, options: ImageCandidateOptions = {}): ImageCandidate[] {
  const base = parseUrl(pageUrl);
  const site = base === undefined ? undefined : registrableDomain(base.hostname);
  if (base === undefined || site === undefined || (base.protocol !== "https:" && base.protocol !== "http:")) {
    return [];
  }
  const facts = readPage(html.length > HTML_MAX ? html.slice(0, HTML_MAX) : html);
  const jsonLd = readJsonLdSafely(facts.jsonLd);
  const context: Context = {
    base,
    scope: { site, cdns: cdnDomains(facts.declared, base, options.trustedHosts ?? []) },
    excluded: excludedImages([...facts.icons, ...jsonLd.logos], base),
  };
  const out: ImageCandidate[] = [];
  take(leadImages(facts, jsonLd.images), LEAD_MAX, context, out);
  take(facts.articles, ARTICLE_MAX, context, out);
  return out;
}

// ── Site defaults ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A picture address known to be a site's default: kept in the person's state for 30 days, at most 500. */
export interface SiteImage {
  readonly key: string;
  readonly site: string;
  readonly at: string;
}

function siteOf(pageUrl: string): string | undefined {
  const url = parseUrl(pageUrl);
  return url === undefined ? undefined : registrableDomain(url.hostname);
}

function pageId(pageUrl: string): string {
  return canonicalUrl(pageUrl) ?? withoutFragment(pageUrl);
}

/**
 * Which pictures are a site's defaults, for one run: those the person's state already lists, and those the run sees on two different pages of
 * one site. Feed it every page the run reads, cited or not (`observe`); ask it when choosing (`isDefault`); take what it learned (`learned`).
 */
export class SiteImageTracker {
  readonly #known: ReadonlySet<string>;
  readonly #pages = new Map<string, Set<string>>();
  readonly #learned = new Map<string, { site: string; key: string }>();

  constructor(prior: readonly SiteImage[] = []) {
    this.#known = new Set(prior.map((each) => `${each.site}\0${each.key}`));
  }

  async observe(pageUrl: string, candidates: readonly ImageCandidate[]): Promise<void> {
    const site = siteOf(pageUrl);
    if (site === undefined) {
      return;
    }
    const page = pageId(pageUrl);
    for (const candidate of candidates) {
      const slot = `${site}\0${await imageKey(candidate.url)}`;
      let pages = this.#pages.get(slot);
      if (pages === undefined) {
        if (this.#pages.size >= TRACKED_MAX) {
          continue;
        }
        pages = new Set();
        this.#pages.set(slot, pages);
      }
      pages.add(page);
      if (pages.size >= 2 && !this.#known.has(slot)) {
        this.#learned.set(slot, { site, key: slot.slice(site.length + 1) });
      }
    }
  }

  async isDefault(pageUrl: string, candidate: ImageCandidate): Promise<boolean> {
    const site = siteOf(pageUrl);
    if (site === undefined) {
      return true;
    }
    const slot = `${site}\0${await imageKey(candidate.url)}`;
    return this.#known.has(slot) || (this.#pages.get(slot)?.size ?? 0) >= 2;
  }

  /** The defaults found this run that the prior state did not list, stamped `now` (ISO 8601). */
  learned(now: string): SiteImage[] {
    return [...this.#learned.values()].map((each) => ({ key: each.key, site: each.site, at: now }));
  }
}

const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

function stampOf(text: string): number {
  return ISO_STAMP.test(text) ? Date.parse(text) : Number.NaN;
}

/**
 * The person's state after a run: `prior` and `found` together, one entry per site and key (the newest), none older than 30 days or stamped
 * more than a day ahead of `now`, none with a stamp that is not ISO 8601, at most 500, newest first. A `now` that is not ISO 8601 changes nothing.
 */
export function mergeSiteImages(prior: readonly SiteImage[], found: readonly SiteImage[], now: string): SiteImage[] {
  const clock = stampOf(now);
  if (Number.isNaN(clock)) {
    return [...prior];
  }
  const newest = new Map<string, { image: SiteImage; stamp: number }>();
  for (const image of [...prior, ...found]) {
    const stamp = stampOf(image.at);
    const slot = `${image.site}\0${image.key}`;
    const live = stamp >= clock - SITE_IMAGES_DAYS * 24 * 60 * 60 * 1000 && stamp <= clock + CLOCK_SKEW_MS;
    if (live && stamp > (newest.get(slot)?.stamp ?? Number.NEGATIVE_INFINITY)) {
      newest.set(slot, { image, stamp });
    }
  }
  return [...newest.values()]
    .sort((x, y) => y.stamp - x.stamp)
    .slice(0, SITE_IMAGES_MAX)
    .map((each) => each.image);
}

// ── The choice ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A source of a post: the address of the page, and what `imageCandidates` found on it. */
export interface PostPage {
  readonly url: string;
  readonly candidates: readonly ImageCandidate[];
}

/** A picture chosen for a post: `source` is the index of its page in the `pages` given, which is the post's `sources` order. */
export interface ChosenImage extends ImageCandidate {
  readonly source: number;
}

const KIND_ORDER: Readonly<Record<CandidateKind, number>> = { og: 0, twitter: 1, jsonld: 2, link: 3, article: 4 };

function ranked(candidates: readonly ImageCandidate[]): ImageCandidate[] {
  return [...candidates].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

// The picture's file name without its size or format: "race-start-1024x683.jpg", "race-start_800w.webp" and "race-start@2x.png" are all "race-start". Undefined for a
// name too short or too plain to say which picture it is ("1200", "img"): two of those on one page are not the same picture.
const STEM_SIZE =
  /(?:[-_.@]\d{2,5}x\d{2,5}|[-_.]\d{2,4}w|@\d(?:\.\d)?x|[-_.](?:small|medium|large|thumb|thumbnail|xl|xxl|full|orig|original|scaled|cropped|resized))$/u;
const STEM_MIN = 6;
const SAME_SIZE_TOLERANCE = 0.03;

function imageStem(url: string): string | undefined {
  const parsed = parseUrl(url);
  const name = parsed?.pathname.split("/").pop() ?? "";
  // An address with a query ("image.php?id=7") or a last part that is no picture file names nothing: two of those are not one picture.
  if (parsed === undefined || parsed.search !== "" || !/\.(?:jpe?g|png|webp|avif|gif)$/iu.test(name)) {
    return undefined;
  }
  let stem = asciiLower(name).replace(/\.(?:jpe?g|png|webp|avif|gif)$/u, "");
  for (let again = stem.replace(STEM_SIZE, ""); again !== stem; again = stem.replace(STEM_SIZE, "")) {
    stem = again;
  }
  return stem.length >= STEM_MIN && /\p{L}/u.test(stem) ? stem : undefined;
}

function closeTo(one: number, other: number): boolean {
  return Math.abs(one - other) <= Math.max(one, other) * SAME_SIZE_TOLERANCE;
}

/**
 * Whether `candidate` is, as far as a page declares, the picture `chosen` already holds from the same page: the same file under another size or
 * address (the lead photo again as an in-article image), or the same declared width and height within a few percent. A page's lead image is
 * usually in its text too, under a different address, and two copies of one photo are one picture twice. Another page's pictures are never compared:
 * two sites' share images are often the same size.
 */
function repeatsOnPage(chosen: readonly ChosenImage[], source: number, candidate: ImageCandidate): boolean {
  const stem = imageStem(candidate.url);
  return chosen.some((held) => {
    if (held.source !== source) {
      return false;
    }
    // Sizes are compared only for a lead picture the page named (og, twitter, ld+json, link) against one found in its text: two pictures in the
    // text, or two lead tags, may share a size without being one photo.
    const sameSize =
      (held.kind === "article") !== (candidate.kind === "article") &&
      held.width !== undefined &&
      held.height !== undefined &&
      candidate.width !== undefined &&
      candidate.height !== undefined &&
      closeTo(held.width, candidate.width) &&
      closeTo(held.height, candidate.height);
    return sameSize || (stem !== undefined && stem === imageStem(held.url));
  });
}

// What a post's choice has so far, and whether a candidate may still join it: not a repeat, not a site default.
class Choice {
  readonly chosen: ChosenImage[] = [];
  readonly #keys = new Set<string>();
  readonly #tracker: SiteImageTracker;
  readonly #cap: number;

  constructor(tracker: SiteImageTracker, cap: number) {
    this.#tracker = tracker;
    this.#cap = cap;
  }

  get full(): boolean {
    return this.chosen.length >= this.#cap;
  }

  async add(page: PostPage, source: number, candidate: ImageCandidate): Promise<boolean> {
    const key = await imageKey(candidate.url);
    if (notTheStory(candidate.url)) {
      return false;
    }
    if (this.full || this.#keys.has(key) || repeatsOnPage(this.chosen, source, candidate) || (await this.#tracker.isDefault(page.url, candidate))) {
      return false;
    }
    this.#keys.add(key);
    this.chosen.push({ ...candidate, source });
    return true;
  }
}

// With fewer than two pictures, up to two more of the first page's in-article ones.
async function topUp(choice: Choice, first: PostPage): Promise<void> {
  let more = 0;
  for (const candidate of ranked(first.candidates).filter((each) => each.kind === "article")) {
    more += (await choice.add(first, 0, candidate)) ? 1 : 0;
    if (more >= 2) {
      return;
    }
  }
}

/**
 * The pictures for a post whose kept sources are `pages`, in the post's source order: each page's best candidate that is not a site default and
 * not a repeat, of an address or of a picture the same page already gave (`og` first); with fewer than two, up to two more in-article pictures of the first page; never more than `max` (at most 4).
 */
export async function chooseImages(pages: readonly PostPage[], tracker: SiteImageTracker, max: number = POST_IMAGES_MAX): Promise<ChosenImage[]> {
  const choice = new Choice(tracker, Number.isNaN(max) ? 0 : Math.max(0, Math.min(Math.trunc(max), POST_IMAGES_MAX)));
  const sources = pages.slice(0, COMPARED_PAGES_MAX);
  for (const [source, page] of sources.entries()) {
    for (const candidate of ranked(page.candidates)) {
      if (await choice.add(page, source, candidate)) {
        break;
      }
    }
  }
  const first = sources[0];
  if (first !== undefined && choice.chosen.length < 2) {
    await topUp(choice, first);
  }
  return choice.chosen;
}
