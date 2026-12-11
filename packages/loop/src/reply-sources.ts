// Lab's sources of a reply come from the pages the work read, never from the words (reply format). The model is told to write no link or source name; what it writes anyway is
// read as plain words, and only a whole citation parenthetical or a whole closing source block is ever taken out. The pages the work saw (`PageSeen`, held by the host for the
// turn or task) are added under the last message by code, as the one paragraph "[Title](address), ..." of only links that every client already draws as its pill.
// Everything here is pure: the same function reads the deltas and the committed message, so what was shown is never taken away.

import type { Committed } from "./store.ts";

/** A page the work saw: its address, the page's own title, whether it was read (a search result alone is not a source). */
export interface PageSeen {
  readonly url: string;
  readonly title: string;
  readonly host: string;
  readonly read: boolean;
}

/** Code (a fence, open or closed, or an inline span) is a link's text to nobody: its words are left as they are. */
export const CODE_SPAN = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/u;
/**
 * A Markdown link or image: its text (a link's may hold one image, as a linked picture does) and its address (between angle brackets or not) with an optional title. The text is
 * read as an image or one character at a time, never both, so a long run of images cannot make the match search for ever.
 */
export const MARKDOWN_LINK = /(!?)\[((?:!\[[^\]\n]*\]\([^)\n]*\)|[^\]\n!]|!(?!\[))*)\]\(\s*(?:<([^>\n]*)>|([^)\s]*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/gu;

/** The most pages a reply's sources name, and the longest title shown. */
export const SOURCES_MOST = 8;
const TITLE_MOST = 80;
/** A parenthetical is a citation only up to this many words, and an open one waits this many characters (links counted by their words) before it is taken as content. */
const CITATION_WORDS = 12;
export const PAREN_HOLD_CHARS = 120;
/** A closing source block longer than this is content: it is neither held while it streams nor taken out. */
const SOURCE_BLOCK_MOST = 1500;

const WEB_ADDRESS = /^https?:\/\//iu;
const BARE_ADDRESS = /https?:\/\/[^\s<>()[\]"']+/giu;

/** An address as a page is told apart by it: scheme, `www.`, a trailing slash and the fragment do not count. Undefined for anything but http and https. */
export function addressKey(address: string): string | undefined {
  try {
    const url = new URL(address.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return undefined;
    }
    return `${url.hostname.toLowerCase().replace(/^www\./u, "")}${url.port === "" ? "" : `:${url.port}`}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
  } catch {
    return undefined;
  }
}

/** The host of a web address without `www.`, lower case; undefined for anything else. */
export function hostOfAddress(address: string): string | undefined {
  try {
    const url = new URL(address.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname.toLowerCase().replace(/^www\./u, "") : undefined;
  } catch {
    return undefined;
  }
}

// ---- citations: removed by position, not kept as words ----

/** The words a sentence's last link or name may follow without being the sentence's own, and the marks that stand for one. A citation takes one of these directly before it with it. */
const CONNECTOR_BEFORE = /(?:(?<![\p{L}\p{N}'’-])(?:according to|per|via|from|see|sources?:|on|at|in|by)[ \t]+|[ \t]*(?:—|:)[ \t]*|[ \t]+-[ \t]*)$/iu;
/** How long the connector that ends `text` is, with the blanks around it: 0 when none does. */
const connectorLength = (text: string): number => text.length - text.replace(CONNECTOR_BEFORE, "").length;
const CONNECTOR_WORDS = ["according to", "per", "via", "from", "see", "source", "sources", "on", "at", "in", "by"];
/** What introduces an unlinked source name at a sentence's end as a citation: a connector (with an optional "the") or a dash. */
const NAME_INTRO = /(?:(?<![\p{L}\p{N}'’-])(?:according to|per|via|from|sources?:)[ \t]+(?:the[ \t]+)?|(?:on|at)[ \t]+|[ \t]*—[ \t]*|[ \t]+-[ \t]*)$/iu;
const TERMINATORS = /[.!?…]/u;
const NAME_SPAN_WORDS = 6;
const NAME_SPAN_CHARS = 60;
/** Each word of a name span, a domain or an apostrophe-and-dash word counted as one. */
const NAME_WORD = /[\p{L}\p{N}](?:[\p{L}\p{N}'’.-]*[\p{L}\p{N}])?/gu;

/** `text` with `[from, to)` taken out and the join repaired: the one place a removal's debris is cleaned (no space before a mark, no `:.`, `,.`, `()`; a colon left at an end becomes a full stop). */
function cutJoin(text: string, from: number, to: number, colon = false): string {
  let left = text.slice(0, from).replace(/[ \t]+$/u, "");
  const right = text.slice(to).replace(/^[ \t]+/u, "");
  const first = right[0] ?? "";
  if (left.endsWith("(") && first === ")") {
    return cutJoin(`${left}${right}`, left.length - 1, left.length + 1);
  }
  const atEnd = right === "" || first === "\n";
  if (/[:,;]$/u.test(left) && (TERMINATORS.test(first) || /^[”’"')\]]*[.!?…]/u.test(right))) {
    left = left.slice(0, -1);
  } else if (/[:,;]$/u.test(left) && atEnd) {
    left = `${left.slice(0, -1)}.`;
  } else if (colon && atEnd && left !== "" && !/[.!?…:]["'”’)\]]*$/u.test(left)) {
    left = `${left}.`;
  }
  const glued = left === "" || left.endsWith("\n") || left.endsWith("(") || atEnd || /^[.,;:!?)\]”’"'…]/u.test(first);
  return `${left}${glued ? "" : " "}${right}`;
}

/** Whether what follows a link ends its sentence: a stop, a line end or the end, past closing quotes and brackets. */
function endsSentence(rest: string): boolean {
  const r = rest.replace(/^[ \t"'”’)\]*_>]*/u, "");
  if (r === "" || r.startsWith("\n")) {
    return true;
  }
  return /^[.!?…]+(?![.!?…\p{L}\p{N}])/u.test(r);
}

interface WebLink {
  readonly start: number;
  readonly end: number;
}

/** Whether the words after a web link and before the next are only a comma, "and" or "&". */
const CHAIN = /^[ \t]*(?:[,;][ \t]*)?(?:and|&)?[ \t]*$/iu;

/** The web links of `part` (code left out by the caller), in order. */
function webLinks(part: string): WebLink[] {
  const found: WebLink[] = [];
  for (const match of part.matchAll(MARKDOWN_LINK)) {
    const address = (match[3] ?? match[4] ?? "").trim();
    if (match[1] === "" && WEB_ADDRESS.test(address)) {
      found.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  return found;
}

/** Words a link follows when the sentence needs it ("Open it or see [the site](u).", "Book it at [Moxy](u)."): the link is woven and keeps its words. */
const LINK_NEEDED_AFTER = new Set(["the", "a", "an", "of", "for", "to", "in", "on", "at", "by", "with", "from", "and", "or", "see", "visit", "open"]);

/** Whether the word just before a link is one the sentence needs the link after. */
function needsLink(before: string): boolean {
  // "and" or a comma that joins this link to the one before it is a run of citations, not a word the sentence needs
  if (/\)[ \t]*(?:[,;][ \t]*)?(?:and|&)?[ \t]*$/iu.test(before)) {
    return false;
  }
  const word = before.match(/([\p{L}]+)[ \t]*$/u)?.[1]?.toLowerCase();
  return word !== undefined && LINK_NEEDED_AFTER.has(word);
}

/** Which of `links` are citations: at a sentence's end, alone in parentheses, or in a run joined by commas and "and" that is. */
function citationFlags(part: string, links: readonly WebLink[]): boolean[] {
  const flags = new Array<boolean>(links.length).fill(false);
  for (let at = links.length - 1; at >= 0; at -= 1) {
    const link = links[at] as WebLink;
    const next = links[at + 1];
    const between = next === undefined ? undefined : part.slice(link.end, next.start);
    const chained = between !== undefined && between.trim() !== "" && CHAIN.test(between) && flags[at + 1] === true;
    const alone =
      /\([ \t]*(?:(?:according to|per|via|see|sources?:|from)[ \t]+)?$/iu.test(part.slice(0, link.start)) && /^[ \t]*\)/u.test(part.slice(link.end));
    flags[at] = chained || alone || (endsSentence(part.slice(link.end)) && !needsLink(part.slice(0, link.start)));
  }
  return flags;
}

/** `part` with each citation link taken out whole, with its connector (or, in a run, its separator), the joins repaired. */
function withoutCitationLinks(part: string): string {
  const links = webLinks(part);
  if (links.length === 0) {
    return part;
  }
  const flags = citationFlags(part, links);
  let out = part;
  for (let at = links.length - 1; at >= 0; at -= 1) {
    if (flags[at] !== true) {
      continue;
    }
    const link = links[at] as WebLink;
    const before = links[at - 1];
    const joined =
      before !== undefined && flags[at - 1] === true && CHAIN.test(out.slice(before.end, link.start)) && out.slice(before.end, link.start).trim() !== "";
    const from = joined ? (before as WebLink).end : link.start - connectorLength(out.slice(0, link.start));
    out = cutJoin(out, from, link.end, out.slice(from, link.start).includes(":"));
  }
  // a reply that is only its link keeps it as its words: code's empty-reply line is for nothing, not for this
  return /[\p{L}\p{N}]/u.test(out.replace(MARKDOWN_LINK, "")) ? out : part;
}

/** The names a seen page goes by, word by word: its host's labels and each word of its title. */
function nameWords(seen: readonly PageSeen[]): { readonly words: Set<string>; readonly hosts: Set<string> } {
  const words = new Set<string>();
  const hosts = new Set<string>();
  for (const page of seen) {
    const host = page.host.replace(/^www\./u, "").toLowerCase();
    hosts.add(host);
    words.add(mainLabel(host));
    for (const label of host.split(".")) {
      words.add(label);
    }
    for (const word of page.title.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      words.add(word);
    }
  }
  words.delete("");
  return { words, hosts };
}

/** One word of a name span (a possessive's ending folded) is a name the work saw: a word of a seen page's title or host, or a seen host written whole. */
function isNameWord(word: string, names: ReturnType<typeof nameWords>): boolean {
  const folded = word.toLowerCase().replace(/['’]s$/u, "");
  if (names.hosts.has(folded.replace(/^www\./u, ""))) {
    return true;
  }
  return folded.split(/[.-]/u).every((part) => part === "" || names.words.has(part)) && folded !== "";
}

/**
 * The last 1 to 6 words before a sentence's stop that name a page the work saw ("...spout Nespresso guide.") go, with the connector before them, when they start with a capital (or are a
 * domain), follow no comma and no function word, and leave the sentence a word. The same function reads each part of the stream and the whole message.
 */
function withoutNameTails(part: string, seen: readonly PageSeen[]): string {
  if (seen.length === 0 || !TERMINATORS.test(part)) {
    return part;
  }
  const names = nameWords(seen);
  let out = part;
  const stops = [...out.matchAll(/[.!?…]+(?![\p{L}\p{N}])/gu)].map((match) => match.index).reverse();
  for (const stop of stops) {
    const span = nameTailAt(out, stop, names);
    if (span !== undefined) {
      out = cutJoin(out, span.from, span.to, out.slice(span.from, span.start).includes(":"));
    }
  }
  return out;
}

/** The start of the sentence whose end is the stop at `stop`: after the last stop and its blanks, or the last line break. */
function sentenceStartOf(body: string): number {
  return Math.max(body.lastIndexOf("\n") + 1, ...[...body.matchAll(/[.!?…]+["'”’)\]]*\s+/gu)].map((match) => match.index + match[0].length));
}

/** The seen-name run that ends the sentence closed by the stop at `stop`, with the connector before it, when it may go; undefined when it may not. */
/** How long the citation connector that ends `before` is; `on` and `at` count only where `siteLike` (a domain, or a "<Name>'s site"). 0 when none does. */
function introLength(before: string, siteLike: boolean): number {
  const introduced = before.match(NAME_INTRO)?.[0] ?? "";
  return /^(?:on|at)\s/iu.test(introduced.trimStart()) && !siteLike ? 0 : introduced.length;
}

function nameTailAt(
  out: string,
  stop: number,
  names: ReturnType<typeof nameWords>,
): { readonly from: number; readonly start: number; readonly to: number } | undefined {
  const body = out.slice(0, stop);
  const sentenceStart = sentenceStartOf(body);
  const words = [...body.slice(sentenceStart).matchAll(NAME_WORD)];
  // "<Name>'s site" is one name with its page's word; the run of seen names ends before it
  const sitely =
    words.length >= 2 &&
    /^(?:site|website|page)$/iu.test((words[words.length - 1] as RegExpMatchArray)[0]) &&
    /['’]s$/iu.test((words[words.length - 2] as RegExpMatchArray)[0]);
  const runWords = sitely ? words.slice(0, -1) : words;
  // the whole run of seen names at the sentence's end, never a shorter end of it ("the Vertuo Next" is not "Next" after "Vertuo")
  let size = 0;
  while (size < runWords.length && size <= NAME_SPAN_WORDS && isNameWord((runWords[runWords.length - 1 - size] as RegExpMatchArray)[0], names)) {
    size += 1;
  }
  if (size === 0 || size > NAME_SPAN_WORDS) {
    return undefined;
  }
  const first = runWords[runWords.length - size] as RegExpMatchArray;
  const last = words[words.length - 1] as RegExpMatchArray;
  const start = sentenceStart + (first.index ?? 0);
  const to = sentenceStart + (last.index ?? 0) + last[0].length;
  const span = out.slice(start, to);
  const named = /^\p{Lu}/u.test(span) || (size === 1 && first[0].includes("."));
  if (span.length > NAME_SPAN_CHARS || !named || /[^\s"'”’)\]*_]/u.test(out.slice(to, stop))) {
    return undefined;
  }
  // only a citation form goes: a name a connector introduces, or one after a dash; a bare name the sentence needs ("The best is Nespresso.", "Dinner at Carbone.") always stays,
  // so `on` and `at` count only before a domain or a "<Name>'s site"
  const intro = introLength(out.slice(0, start), sitely || span.includes("."));
  const from = start - intro;
  const blocked = intro === 0 || !/[\p{L}\p{N}]/u.test(out.slice(sentenceStart, from));
  return blocked ? undefined : { from, start, to };
}

/** The most pages kept over a work's searches and reads: the oldest search result goes first. */
export const PAGES_HELD_MOST = 40;
const PAGE_TITLE_MOST = 200;

/** A page a command noted on its result (`SyloToolDetails.pages`): an address, a title, and whether it was read. */
interface PageRecord {
  readonly url: string;
  readonly title: string;
  readonly read: boolean;
}

function pageRecords(details: unknown): readonly PageRecord[] {
  const pages: unknown = typeof details === "object" && details !== null ? Reflect.get(details, "pages") : undefined;
  if (!Array.isArray(pages)) {
    return [];
  }
  return pages.flatMap((page: unknown) => {
    const url: unknown = typeof page === "object" && page !== null ? Reflect.get(page, "url") : undefined;
    if (typeof url !== "string") {
      return [];
    }
    const title: unknown = Reflect.get(page as object, "title");
    return [{ url, title: typeof title === "string" ? title : "", read: Reflect.get(page as object, "read") === true }];
  });
}

/**
 * The pages a work saw, read from the results of its own commands (`details.pages`, kept in its messages and its checkpoint): those a search listed in the order listed, then those read in
 * the order read; a page read moves to the end and its own title replaces the listing's. Merged over earlier pages (`carried`), such as a task's that a turn tells the result of.
 */
export function pagesOf(messages: readonly { readonly role: string }[], carried: readonly PageSeen[] = []): readonly PageSeen[] {
  const held = new Map<string, PageSeen>();
  for (const page of carried) {
    notePage(held, page.url, page.title, page.read);
  }
  for (const message of messages) {
    if (message.role !== "toolResult" || (message as { isError?: boolean }).isError === true) {
      continue;
    }
    for (const page of pageRecords((message as { details?: unknown }).details)) {
      notePage(held, page.url, page.title, page.read);
    }
  }
  return [...held.values()];
}

/** Adds a page to those held, or updates one: a read page moves to the end with its own title; a listing never replaces what is held; the oldest listing goes first past the cap. */
function notePage(held: Map<string, PageSeen>, url: string, title: string, read: boolean): void {
  const key = addressKey(url);
  const host = hostOfAddress(url);
  if (key === undefined || host === undefined) {
    return;
  }
  const before = held.get(key);
  const shown = title.replace(/\s+/gu, " ").trim().slice(0, PAGE_TITLE_MOST);
  if (read) {
    held.delete(key);
    held.set(key, { url, title: shown === "" ? (before?.title ?? "") : shown, host, read: true });
  } else if (before === undefined) {
    held.set(key, { url, title: shown, host, read: false });
  }
  while (held.size > PAGES_HELD_MOST) {
    const oldest = [...held].find(([, page]) => !page.read)?.[0] ?? held.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    held.delete(oldest);
  }
}

// ---- the words ----

const SECOND = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

/** The main label of a host: "news.bbc.co.uk" -> "bbc", "nodejs.org" -> "nodejs". */
function mainLabel(host: string): string {
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((label) => label === "")) {
    return host;
  }
  const top = labels[labels.length - 1] ?? "";
  const mid = labels[labels.length - 2] ?? "";
  const at = labels.length >= 3 && top.length === 2 && SECOND.has(mid) ? labels.length - 3 : labels.length - 2;
  return labels[at] ?? host;
}

const fold = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^the\s+/u, "")
    .replace(/[\s]+/gu, " ")
    .replace(/^[\s.,:;!?"'“”‘’]+|[\s.,:;!?"'“”‘’]+$/gu, "");

/** The names a seen page goes by: its host, the host's main label, its title and each part of its title. */
function namesOf(pages: readonly PageSeen[]): Set<string> {
  const names = new Set<string>();
  for (const page of pages) {
    const host = page.host.replace(/^www\./u, "").toLowerCase();
    names.add(fold(host));
    names.add(fold(mainLabel(host)));
    names.add(fold(page.title));
    for (const part of page.title.split(/\s+[|–—-]\s+|\s*[|:·]\s*/u)) {
      names.add(fold(part));
    }
  }
  names.delete("");
  return names;
}

/** The words that describe a page in a citation without naming it. */
const DESCRIPTORS = new Set([
  "download",
  "downloads",
  "page",
  "pages",
  "site",
  "website",
  "docs",
  "doc",
  "documentation",
  "guide",
  "release",
  "notes",
  "article",
  "articles",
  "report",
  "reports",
  "homepage",
  "home",
  "official",
  "blog",
  "post",
  "source",
  "sources",
  "via",
  "per",
  "see",
  "from",
  "according",
  "to",
  "the",
  "and",
]);

const LINK_MARK = "\u0001";

/** One item of a parenthetical (links already marked): a link, a seen page's name with at most descriptive words around it, or descriptive words alone. */
function citationItem(item: string, names: ReadonlySet<string>): "link" | "name" | "descriptor" | undefined {
  const text = item.trim();
  if (text === "") {
    return undefined;
  }
  const words = text.split(/\s+/u);
  if (words.every((word) => DESCRIPTORS.has(fold(word)))) {
    return "descriptor";
  }
  const rest = words.filter((word) => !DESCRIPTORS.has(fold(word))).join(" ");
  if (rest === LINK_MARK) {
    return "link";
  }
  return names.has(fold(rest)) ? "name" : undefined;
}

/** Whether the inside of a parenthetical only cites: its links, the names of pages seen, and words that only describe them. */
function isCitation(inside: string, names: ReadonlySet<string>): boolean {
  const marked = inside.replace(MARKDOWN_LINK, (whole, image: string, _label: string, angled: string | undefined, bare: string | undefined) =>
    image === "" && WEB_ADDRESS.test((angled ?? bare ?? "").trim()) ? LINK_MARK : whole,
  );
  if (collapsedLength(inside) > PAREN_HOLD_CHARS || marked.split(/\s+/u).length > CITATION_WORDS * 2) {
    return false;
  }
  const items = marked.split(/\s*(?:[,;&|/·]|\band\b)\s*/iu);
  let cites = false;
  let words = 0;
  for (const item of items) {
    if (item.trim() === "") {
      continue;
    }
    const kind = citationItem(item, names);
    if (kind === undefined) {
      return false;
    }
    words += item.trim().split(/\s+/u).length;
    cites ||= kind !== "descriptor";
  }
  return cites && words <= CITATION_WORDS;
}

/** A parenthetical's length with each link's address left out, which is what the person reads of it. */
const collapsedLength = (text: string): number => text.replace(/\]\([^)\n]*\)?/gu, "]").length;

const PAREN_SOURCE = String.raw`[ \t]*\((?:${MARKDOWN_LINK.source}|[^()\n])*\)`;
const WORDS_AND_PARENS = new RegExp(`${PAREN_SOURCE}|${MARKDOWN_LINK.source}`, "gu");

/** A web link's words, or undefined when the match is an image or any other address. */
function webLinkLabel(whole: string): string | undefined {
  const [match] = [...whole.matchAll(MARKDOWN_LINK)];
  if (match === undefined || match.index !== 0 || match[0].length !== whole.length || match[1] !== "") {
    return undefined;
  }
  const address = (match[3] ?? match[4] ?? "").trim();
  return WEB_ADDRESS.test(address) ? (match[2] ?? "") : undefined;
}

/** `text` with each web link read as its words, never losing one. */
function readLinks(text: string): string {
  return text.replace(MARKDOWN_LINK, (whole) => webLinkLabel(whole) ?? whole);
}

/**
 * The reply's words read for sources: a web link is its visible words, and a parenthetical that only cites (links, the names of `seen` pages, words that describe them) goes whole with its
 * brackets and the space before it. Nothing else is taken out, so no mark is left behind. Code is left as written. The same function reads each streamed part and the whole message.
 */
export function readSources(text: string, seen: readonly PageSeen[], keepsLinks = false): string {
  if (!text.includes("(") && !text.includes("](") && seen.length === 0) {
    return text;
  }
  const names = namesOf(seen);
  return text
    .split(CODE_SPAN)
    .map((part, at) => {
      if (at % 2 === 1) {
        return part;
      }
      return withoutNameTails(
        (keepsLinks ? part : withoutCitationLinks(part)).replace(WORDS_AND_PARENS, (whole) => readWhole(whole, names, keepsLinks)),
        seen,
      );
    })
    .join("");
}

/** One web link or short parenthetical of the words: a link is its words (or stays, when the person asked for links); a parenthetical that only cites goes whole. */
function readWhole(whole: string, names: ReadonlySet<string>, keepsLinks: boolean): string {
  const label = webLinkLabel(whole);
  if (label !== undefined) {
    return keepsLinks ? whole : label;
  }
  const open = whole.indexOf("(");
  if (!whole.trimStart().startsWith("(") || open === -1) {
    return whole;
  }
  const inside = whole.slice(open + 1, -1);
  return isCitation(inside, names) ? "" : `${whole.slice(0, open + 1)}${keepsLinks ? inside : readLinks(inside)})`;
}

// ---- what is held back while it streams ----

/** How many spaces and tabs end `text`. */
function trailingBlanks(text: string): number {
  let end = text.length;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) {
    end -= 1;
  }
  return text.length - end;
}

/**
 * Where the unsent end of a streamed reply must wait: the start of an open parenthetical (with the space before it, which goes with a citation) still within the hold, and trailing spaces,
 * which a citation that follows would take. Undefined when nothing waits.
 */
export function holdFrom(unsent: string): number | undefined {
  let at = unsent.length - trailingBlanks(unsent);
  // A whole link is one word here, so the parentheses of its address are not counted: one still being written waits by the link wait (`LINK_OPEN_AT_END`).
  const masked = unsent.replace(MARKDOWN_LINK, (link) => "x".repeat(link.length));
  let open = masked.lastIndexOf("(");
  while (open > 0 && masked[open - 1] === "]") {
    open = masked.lastIndexOf("(", open - 1);
  }
  if (open !== -1 && !masked.includes(")", open) && !masked.includes("\n", open) && collapsedLength(unsent.slice(open)) <= PAREN_HOLD_CHARS) {
    at = Math.min(at, open - trailingBlanks(unsent.slice(0, open)));
  }
  return at === unsent.length ? undefined : at;
}

/** The connector words and their starts, so a word still being written that may become one waits. */
const CONNECTOR_PREFIXES = new Set(CONNECTOR_WORDS.flatMap((word) => Array.from({ length: word.length }, (_, at) => word.slice(0, at + 1))));

/**
 * Where the unsent end of a lab reply must wait so the next words cannot change what was already shown (`readSources` is read over the whole of what is consumed): everything `holdFrom`
 * holds, a run of links that may still turn out to be a citation (with the connector before it), a connector or a word that may become one, and, where pages were seen, the last words of the
 * sentence in hand (at most a few words and `NAME_SPAN_CHARS` characters) until its stop arrives. `all` is every word consumed and unsent together; the answer is an index into it.
 */
export function holdSources(all: string, seen: readonly PageSeen[]): number | undefined {
  const tail = all.slice(0, all.length - trailingBlanks(all));
  const code = all.lastIndexOf("`");
  const offset = code === -1 ? 0 : code;
  const links = webLinks(all.slice(offset));
  const at = Math.min(holdFrom(all) ?? all.length, connectorHold(tail), linksHold(all, offset, links), seen.length === 0 ? all.length : nameHold(all, tail));
  const settled = outsideConstructs(all, offset, links, at);
  return settled >= all.length ? undefined : settled;
}

/** Where a connector word, or one being written, or a colon or dash that may be one, ends `tail` (with the blank before it); the end of `tail` when none does. */
function connectorHold(tail: string): number {
  const [last] = [...tail.matchAll(/(?<![\p{L}\p{N}'’-])(?:according(?: to?)?|\p{L}+)$/giu)];
  const word = last?.[0].toLowerCase();
  if (last !== undefined && word !== undefined && (CONNECTOR_PREFIXES.has(word) || "according to".startsWith(word))) {
    return trimBlanks(tail, last.index);
  }
  return /(?:—|:|[ \t]-)$/u.test(tail) ? trimBlanks(tail, tail.length - 1) : tail.length;
}

/** Where the links at the end of `all` that may yet turn out to be a citation (or a run with one) start, with their connector; the end of `all` when none. */
function linksHold(all: string, offset: number, links: readonly WebLink[]): number {
  let at = all.length;
  const open = all.search(LINK_OPEN);
  if (open !== -1 && open >= offset) {
    const before = [...links].reverse().find((link) => offset + link.end <= open && CHAIN_TEXT.test(all.slice(offset + link.end, open)));
    if (before !== undefined) {
      at = chainStart(all, offset, links, before);
    }
  }
  const last = links[links.length - 1];
  return last !== undefined && UNDECIDED.test(all.slice(offset + last.end)) ? Math.min(at, chainStart(all, offset, links, last)) : at;
}

/** Where the last words of the sentence in hand start (a few words, `NAME_SPAN_CHARS` characters at most), held until its stop arrives. */
function nameHold(all: string, tail: string): number {
  const stop = tail.replace(/[.!?…]+["'”’)\]]*$/u, "");
  const boundary = sentenceStartOf(stop);
  const words = [...stop.slice(boundary).matchAll(NAME_WORD)];
  const first = words[Math.max(0, words.length - NAME_SPAN_WORDS)];
  const start = Math.max(first === undefined ? stop.length : boundary + (first.index ?? 0), stop.length - NAME_SPAN_CHARS - 1);
  return trimBlanks(all, Math.min(start, stop.length));
}

/** `at` moved back out of a link or a short parenthetical it falls inside, so a cut is never made through one that may yet be taken out whole. */
function outsideConstructs(all: string, offset: number, links: readonly WebLink[], from: number): number {
  let at = from;
  const masked = all.replace(MARKDOWN_LINK, (link) => "x".repeat(link.length));
  for (let guard = 0; guard < 8; guard += 1) {
    const inside = links.find((link) => offset + link.start < at && at < offset + link.end);
    const enclosing = inside === undefined ? parenAround(masked, at) : undefined;
    if (inside === undefined && enclosing === undefined) {
      break;
    }
    at = inside === undefined ? trimBlanks(all, enclosing ?? at) : chainStart(all, offset, links, inside);
  }
  return at;
}

/** The ")" that closes the "(" at `open`, within a short stretch of one line; undefined when none does. */
function closeOf(masked: string, open: number): number | undefined {
  let depth = 0;
  for (let index = open; index < masked.length && masked[index] !== "\n" && index - open <= 1200; index += 1) {
    if (masked[index] === "(") {
      depth += 1;
    } else if (masked[index] === ")") {
      depth -= 1;
    }
    if (depth === 0) {
      return index;
    }
  }
  return undefined;
}

/** The start of the nearest short parenthetical of `masked` that is still open at `at` (it closes at or after it), if any. */
function parenAround(masked: string, at: number): number | undefined {
  for (let open = masked.lastIndexOf("(", at - 1); open !== -1; open = open === 0 ? -1 : masked.lastIndexOf("(", open - 1)) {
    const close = closeOf(masked, open);
    if (close !== undefined && close >= at) {
      return open;
    }
  }
  return undefined;
}

/** What may follow a link while it is not yet known whether it ends its sentence or goes on in a run: nothing, closers, a separator, the start of "and", or stops with nothing after them. */
const UNDECIDED = /^(?:[ \t"'”’)\]*_]*(?:[,;][ \t]*)?(?:a|an|and|&)?[ \t]*|[ \t"'”’)\]*_]*[.!?…]+)$/iu;
const LINK_OPEN = /(?<!!)\[[^\]\n]{0,200}(?:\](?:\([^)\n]{0,2000})?)?$/u;
const CHAIN_TEXT = /^[ \t]*(?:[,;][ \t]*)?(?:and|&)?[ \t]*$/iu;

/** `index` moved back over the blanks before it. */
function trimBlanks(text: string, index: number): number {
  let at = index;
  while (at > 0 && (text[at - 1] === " " || text[at - 1] === "\t")) {
    at -= 1;
  }
  return at;
}

/** Where the chain of links ending in `link` starts, with the connector and blanks before it. */
function chainStart(all: string, offset: number, links: readonly WebLink[], link: WebLink): number {
  let first = link;
  for (let at = links.indexOf(link); at > 0; at -= 1) {
    const before = links[at - 1] as WebLink;
    const between = all.slice(offset + before.end, offset + (links[at] as WebLink).start);
    if (between.trim() === "" || !CHAIN_TEXT.test(between)) {
      break;
    }
    first = before;
  }
  const start = offset + first.start;
  return trimBlanks(all, start - connectorLength(all.slice(0, start)));
}

// ---- a model-written source block, at the reply's end ----

const LEAD_WORDS = /\b(?:sources?|references?|links?|further reading|read more|learn more|more info(?:rmation)?|see also|via|citations?)\b/giu;
const LEAD_PREFIXES = [
  "sources",
  "source",
  "references",
  "reference",
  "links",
  "link",
  "further reading",
  "read more",
  "learn more",
  "more info",
  "see also",
  "via",
  "citation",
];
const LINK_ONLY = /\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+/gu;
const OPEN_LINK_AT_END = /\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/u;

/** Whether a paragraph is only a lead word, links and the marks between them (a final one that may still be written may be the start of one). */
function sourcePara(paragraph: string, final: boolean): boolean {
  const text = paragraph.trim();
  if (text === "") {
    return true;
  }
  let links = 0;
  let rest = text.replace(LINK_ONLY, () => {
    links += 1;
    return " ";
  });
  if (!final) {
    rest = rest.replace(OPEN_LINK_AT_END, () => {
      links += 1;
      return " ";
    });
  }
  let lead = false;
  rest = rest.replace(LEAD_WORDS, () => {
    lead = true;
    return " ";
  });
  rest = rest
    .replace(/^[ \t]*(?:\d+[.)]|[-*•>#]+)[ \t]+/gmu, " ")
    .replace(/\band\b/giu, " ")
    .replace(/[\s*_#>\-–—•·|,;:()[\]]+/gu, "")
    .toLowerCase();
  if (rest !== "") {
    return !final && /^[a-z ]{1,16}$/u.test(rest) && LEAD_PREFIXES.some((word) => word.startsWith(rest) && lead === false && links === 0);
  }
  const listed = /^[ \t]*(?:\d+[.)]|[-*•])[ \t]/u.test(text);
  return lead || links >= 2 || (links >= 1 && listed);
}

/** Where the closing run of source paragraphs of `text` starts: one a model wrote, never all of the reply. Undefined when the reply does not end in one. */
export function sourceBlockAt(text: string, final: boolean): number | undefined {
  const paragraphs = [...text.matchAll(/[^\n]+(?:\n(?!\n)[^\n]*)*/gu)];
  let start: number | undefined;
  for (let index = paragraphs.length - 1; index >= 0; index -= 1) {
    const paragraph = paragraphs[index];
    if (paragraph === undefined) {
      break;
    }
    // only the last paragraph can still be growing
    if (!sourcePara(paragraph[0], final || index !== paragraphs.length - 1)) {
      break;
    }
    start = paragraph.index;
  }
  if (start === undefined || text.length - start > SOURCE_BLOCK_MOST || text.slice(0, start).trim() === "") {
    return undefined;
  }
  return start;
}

/** `text` without the closing run of source paragraphs a model wrote (`sourceBlockAt`), and the blank line before it. */
export function withoutSourceBlock(text: string): string {
  const at = sourceBlockAt(text, true);
  return at === undefined ? text : text.slice(0, at).trimEnd();
}

// ---- the sources code adds ----

/** The web addresses written in `text`, in the order written. */
export function writtenAddresses(text: string): string[] {
  const found: string[] = [];
  for (const part of text.split(CODE_SPAN).filter((_, at) => at % 2 === 0)) {
    for (const match of part.matchAll(BARE_ADDRESS)) {
      found.push(match[0].replace(/[.,;:!?]+$/u, ""));
    }
  }
  return found;
}

const escaped = (title: string): string => title.replace(/[[\]()\\]/gu, (mark) => `\\${mark}`);

function titleOf(page: PageSeen): string {
  const title = page.title.replace(/\s+/gu, " ").trim();
  if (title === "") {
    return escaped(page.host);
  }
  return escaped(title.length > TITLE_MOST ? `${title.slice(0, TITLE_MOST - 1).trimEnd()}…` : title);
}

/** How many listed pages are named when the work read none: the top of what its searches found. */
const LISTED_NAMED = 3;

/**
 * The paragraph that names a reply's sources, `"\n\n[Title](address), ..."`, or "" when the work saw no page to name: the pages it read, in the order read; when it read none, the first
 * three its searches listed; at most eight, one each. Pages of one host under one title are one source, at the last address read. A page the work never saw is never named, and an
 * address the model wrote only moves a page it saw to the front.
 */
export function sourcesTrailer(written: readonly string[], seen: readonly PageSeen[]): string {
  const byKey = new Map<string, PageSeen>();
  for (const page of seen) {
    const key = addressKey(page.url);
    if (key !== undefined && !byKey.has(key)) {
      byKey.set(key, page);
    }
  }
  const read = [...byKey].filter(([, page]) => page.read);
  const named = read.length > 0 ? read : [...byKey].slice(0, LISTED_NAMED);
  // A site's search pages differ in their query alone and share a title: listed once each they would fill the sources with one page.
  const byName = new Map<string, { readonly page: PageSeen; readonly keys: readonly string[] }>();
  for (const [key, page] of named) {
    const title = page.title.replace(/\s+/gu, " ").trim().toLowerCase();
    const name = title === "" ? key : `${page.host.toLowerCase().replace(/^www\./u, "")} ${title}`;
    byName.set(name, { page, keys: [...(byName.get(name)?.keys ?? []), key] });
  }
  const sources = [...byName.values()];
  const writtenKeys = written.map((address) => addressKey(address)).filter((key): key is string => key !== undefined);
  const first = writtenKeys.flatMap((key) => sources.filter((source) => source.keys.includes(key)));
  const links = [...new Set([...first, ...sources])]
    .map((source) => source.page)
    .slice(0, SOURCES_MOST)
    .map((page) => `[${titleOf(page)}](${page.url.trim().replace(/\(/gu, "%28").replace(/\)/gu, "%29").replace(/\s/gu, "%20")})`);
  return links.length === 0 ? "" : `\n\n${links.join(", ")}`;
}

const TRAILER_PARAGRAPH = /(?:^|\n\n)(?:\[(?:\\.|[^\]\\\n])*\]\([^)\s]*\)(?:, |$))+$/gu;

/** The messages as the model reads them in lab: the sources paragraph code wrote under Sylo's own is cut (`withoutSourcesTrailer`); the one function turns and task runs share. */
export function withoutSourcesInHistory(messages: readonly Committed[]): Committed[] {
  return messages.map((message) => (message.from === "sylo" ? { ...message, text: withoutSourcesTrailer(message.text) } : message));
}

/** A past message of Sylo's without the sources paragraph code wrote under it, so the model never learns to write one. */
export function withoutSourcesTrailer(text: string): string {
  const [match] = [...text.matchAll(TRAILER_PARAGRAPH)];
  return match === undefined ? text : text.slice(0, match.index).trimEnd();
}
