// A document laid out as a page (the client protocol, rules 427 to 446 for the document; the commands spec's `sylo doc show` for the format): a
// document whose Markdown opens with one block of `key: value` lines between a line `:::sylo-page` and a line `:::` (no backticks, so a command line
// can carry it in either kind of quote), and whose rest is Markdown with a `##` for each section. A client that knows the format draws the header as a page's head (kicker, title, lede, numbers, sources) and the sections under it; one
// that doesn't shows a document with a small code block on top, so nothing breaks and nothing is lost.
//
// The header is data, never markup. There is no HTML, no style, no script and no address to fetch: the only addresses are the sources, which a
// reader shows as links and opens after asking. The template and the tone are words from fixed lists, and the page's look is the app's own. The
// reading here is the one every client and the `sylo doc write` check share: a line that doesn't fit is dropped, an unknown key is ignored (a
// later minor may add one), every limit is in Unicode code points, and every walk is over a bounded text.

/** The block's name: the document opens with a line of `:::` and exactly this, and the block ends with a line of `:::`. */
export const PAGE_FENCE = "sylo-page";

/** The page shapes, which differ only in how a client numbers the sections and draws the head's art. `story` is the default. */
export const pageTemplates = ["story", "explain", "compare", "guide"] as const;
export type PageTemplate = (typeof pageTemplates)[number];

/** The accent colours a page may ask for, by name; a page that names none gets one from its title. */
export const pageTones = ["coral", "ocean", "forest", "plum", "gold", "slate"] as const;
export type PageTone = (typeof pageTones)[number];

export const PAGE_LIMITS = Object.freeze({
  /** The header between its fences, in code points. */
  header: 3000,
  kicker: 60,
  title: 80,
  accent: 40,
  lede: 400,
  credits: 200,
  stats: 5,
  statValue: 14,
  statLabel: 40,
  asks: 3,
  ask: 80,
  sources: 8,
  sourceTitle: 80,
  url: 500,
  /** The `##` sections of the body. */
  sections: 12,
  sectionTitle: 60,
});

export interface PageStat {
  readonly value: string;
  readonly label: string;
}

export interface PageSource {
  readonly title: string;
  readonly url: string;
  /** The address's host without a leading `www.`, which is what the reader shows. */
  readonly host: string;
}

export interface Page {
  readonly template: PageTemplate;
  readonly title: string;
  readonly kicker?: string;
  /** The last words of the title, drawn in the accent colour. Only when the title ends with it. */
  readonly accent?: string;
  readonly lede?: string;
  readonly credits?: string;
  readonly tone?: PageTone;
  readonly stats: readonly PageStat[];
  /** Words the reader offers to send into the conversation to go further. */
  readonly asks: readonly string[];
  readonly sources: readonly PageSource[];
}

export interface PageRead {
  readonly page: Page;
  /** The Markdown after the header. */
  readonly body: string;
  /** What didn't fit, in words a writer can act on; empty when the header is whole. */
  readonly problems: readonly string[];
  /** The header had no closing fence yet (a card's excerpt, or a page still being written). */
  readonly open: boolean;
}

import { uiUrlHost } from "./ui.ts";

const OPEN = new RegExp(`^\\s*:::${PAGE_FENCE}[ \\t]*\\r?\\n`);
const SINGULAR = ["template", "kicker", "title", "accent", "lede", "credits", "tone"] as const;

const length = (text: string): number => [...text].length;
const clean = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** A source's address read as one the reader may show: the Hub's and the blocks' own rule for an https address (`uiUrlHost`); else undefined. */
function readUrl(raw: string): { url: string; host: string } | undefined {
  const host = length(raw) > PAGE_LIMITS.url ? undefined : uiUrlHost(raw);
  return host === undefined ? undefined : { url: raw, host: host.replace(/^www\./u, "") };
}

interface Collected {
  readonly one: Map<string, string>;
  readonly seen: Set<string>;
  readonly stats: PageStat[];
  readonly asks: string[];
  readonly sources: PageSource[];
  readonly problems: string[];
}

/** One `stat: value | label` line. */
function takeStat(value: string, into: Collected): void {
  const cut = value.indexOf("|");
  const v = clean(cut < 0 ? value : value.slice(0, cut));
  const label = cut < 0 ? "" : clean(value.slice(cut + 1));
  if (v === "" || length(v) > PAGE_LIMITS.statValue || length(label) > PAGE_LIMITS.statLabel) {
    into.problems.push(`a stat is "value | label", with a value of up to ${PAGE_LIMITS.statValue} characters and a label of up to ${PAGE_LIMITS.statLabel}`);
  } else if (into.stats.length >= PAGE_LIMITS.stats) {
    into.problems.push(`more than ${PAGE_LIMITS.stats} stats`);
  } else {
    into.stats.push({ value: v, label });
  }
}

/** One `ask: words` line. */
function takeAsk(value: string, into: Collected): void {
  if (value === "" || length(value) > PAGE_LIMITS.ask) {
    into.problems.push(`an ask is 1 to ${PAGE_LIMITS.ask} characters`);
  } else if (into.asks.length >= PAGE_LIMITS.asks) {
    into.problems.push(`more than ${PAGE_LIMITS.asks} asks`);
  } else {
    into.asks.push(value);
  }
}

/** One `source: title | https://address` line. */
function takeSource(value: string, into: Collected): void {
  const cut = value.lastIndexOf("|");
  const title = clean(cut < 0 ? "" : value.slice(0, cut));
  const read = readUrl(cut < 0 ? "" : value.slice(cut + 1).trim());
  if (title === "" || length(title) > PAGE_LIMITS.sourceTitle || read === undefined) {
    into.problems.push(`a source is "title | https://address", with a title of up to ${PAGE_LIMITS.sourceTitle} characters and an https address`);
  } else if (into.sources.length >= PAGE_LIMITS.sources) {
    into.problems.push(`more than ${PAGE_LIMITS.sources} sources`);
  } else {
    into.sources.push({ title, ...read });
  }
}

/** One `key: value` line of the header. */
function takeLine(key: string, value: string, into: Collected): void {
  if ((SINGULAR as readonly string[]).includes(key)) {
    if (into.seen.has(key)) {
      into.problems.push(`${key} is given twice`);
    } else if (value !== "") {
      into.seen.add(key);
      into.one.set(key, value);
    }
  } else if (key === "stat") {
    takeStat(value, into);
  } else if (key === "ask") {
    takeAsk(value, into);
  } else if (key === "source") {
    takeSource(value, into);
  }
}

const LIMITED: readonly (readonly [string, number])[] = [
  ["title", PAGE_LIMITS.title],
  ["kicker", PAGE_LIMITS.kicker],
  ["accent", PAGE_LIMITS.accent],
  ["lede", PAGE_LIMITS.lede],
  ["credits", PAGE_LIMITS.credits],
];

/** A word that must be one of a list: the word, or undefined and a problem when it is given but isn't on the list. */
function choose<T extends string>(name: string, list: readonly T[], word: string | undefined, problems: string[]): T | undefined {
  const found = list.find((item) => item === word);
  if (word !== undefined && found === undefined) {
    problems.push(`${name} is one of ${list.join(", ")}`);
  }
  return found;
}

/** The accent when the title ends with it, whatever the case; else undefined and a problem. */
function accentOf(title: string, wanted: string | undefined, problems: string[]): string | undefined {
  if (wanted === undefined) {
    return undefined;
  }
  if (title.toLowerCase().endsWith(wanted.toLowerCase())) {
    return wanted;
  }
  problems.push("accent is the last words of the title");
  return undefined;
}

/** The singular parts held to their lengths: an over-long one is named and dropped, a title cut to its limit. */
function holdLimits(one: Map<string, string>, problems: string[]): void {
  for (const [key, max] of LIMITED) {
    const value = one.get(key) ?? "";
    if (length(value) > max) {
      problems.push(`${key} is over ${max} characters`);
      // a title is the one part a page cannot do without: the reader shows its first words
      if (key === "title") {
        one.set(key, [...value].slice(0, max).join(""));
      } else {
        one.delete(key);
      }
    }
  }
}

/** The singular parts as a page's: over-long ones named and dropped, a template, tone or accent that doesn't fit named and set aside. */
function settle(title: string, got: Collected): Page {
  const { one, problems } = got;
  holdLimits(one, problems);
  const template = choose("template", pageTemplates, one.get("template"), problems) ?? "story";
  const tone = choose("tone", pageTones, one.get("tone"), problems);
  const accent = accentOf(one.get("title") ?? title, one.get("accent"), problems);
  const part = (key: string): string | undefined => one.get(key);
  const kicker = part("kicker");
  const lede = part("lede");
  const credits = part("credits");
  return {
    template,
    title: part("title") ?? title,
    ...(kicker === undefined ? null : { kicker }),
    ...(accent === undefined ? null : { accent }),
    ...(lede === undefined ? null : { lede }),
    ...(credits === undefined ? null : { credits }),
    ...(tone === undefined ? null : { tone }),
    stats: got.stats,
    asks: got.asks,
    sources: got.sources,
  };
}

/** The text cut at its closing fence: the header, the body, and whether there was no closing fence. */
function cutHeader(rest: string): { header: string; body: string; open: boolean } {
  const close: RegExpExecArray | null = /^:::[ \t]*$/mu.exec(rest);
  if (!close) {
    return { header: rest, body: "", open: true };
  }
  return { header: rest.slice(0, close.index), body: rest.slice(close.index + close[0].length).replace(/^\s*\n/u, ""), open: false };
}

/**
 * The page a text holds, or undefined when it doesn't open with a `sylo-page` block or the block has no title. A line that doesn't fit is left
 * out and named in `problems`. `open` accepts a header with no closing fence, for an excerpt cut inside it.
 */
export function readPage(text: string): PageRead | undefined {
  const start: RegExpExecArray | null = OPEN.exec(text);
  if (!start) {
    return undefined;
  }
  const { header, body, open } = cutHeader(text.slice(start[0].length));
  const got: Collected = { one: new Map(), seen: new Set(), stats: [], asks: [], sources: [], problems: [] };
  if (length(header) > PAGE_LIMITS.header) {
    got.problems.push(`the header is over ${PAGE_LIMITS.header} characters`);
  }
  for (const line of header.slice(0, PAGE_LIMITS.header * 4).split(/\r?\n/u)) {
    const match: RegExpExecArray | null = /^([a-z]+):[ \t]*(.*)$/u.exec(line.trim());
    if (match) {
      takeLine(match[1] ?? "", clean(match[2] ?? ""), got);
    } else if (line.trim() !== "" && !open) {
      got.problems.push(`a line is not "key: value": ${clean(line).slice(0, 40)}`);
    }
  }
  const title = got.one.get("title");
  if (title === undefined) {
    return undefined;
  }
  const page = settle(title, got);
  return { page, body, problems: got.problems, open };
}

export interface PageSection {
  readonly title: string;
  /** The Markdown under the heading, without it. */
  readonly text: string;
}

/** The longest heading line read: a title over the limit is refused anyway, and a longer line must not cost more to read. */
const HEADING_LINE = PAGE_LIMITS.sectionTitle * 4 + 16;

/** The words of a `##` heading line (closing `#`s only after a space, as CommonMark has it), or undefined for any other line. */
function headingOf(line: string): string | undefined {
  const match: RegExpExecArray | null = /^\s{0,3}##[ \t]+(.*)$/u.exec(line.slice(0, HEADING_LINE));
  if (!match) {
    return undefined;
  }
  return clean((match[1] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/u, ""));
}

/**
 * A body cut at its `##` headings, outside code fences: the words before the first (a lead-in, usually none) and each section with its title.
 * The sections are the page's index and its numbered parts.
 */
export function pageParts(body: string): { readonly intro: string; readonly sections: readonly PageSection[] } {
  const intro: string[] = [];
  const sections: { title: string; lines: string[] }[] = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/u)) {
    if (/^\s{0,3}(```|~~~)/u.test(line)) {
      fenced = !fenced;
    }
    const heading = fenced ? undefined : headingOf(line);
    if (heading !== undefined) {
      sections.push({ title: heading, lines: [] });
    } else {
      (sections.at(-1)?.lines ?? intro).push(line);
    }
  }
  return { intro: intro.join("\n").trim(), sections: sections.map((section) => ({ title: section.title, text: section.lines.join("\n").trim() })) };
}

/** The `##` headings of a body, in order, outside code fences: a page's sections and the index of them. */
export function pageSections(body: string): string[] {
  return pageParts(body).sections.map((section) => section.title);
}

/** A lede cut at its `*italic*` marks: the parts in order, each with whether it is drawn in the accent's italic. */
export function ledeParts(lede: string): { text: string; em: boolean }[] {
  return lede
    .split(/\*([^*]+)\*/u)
    .map((text, index) => ({ text, em: index % 2 === 1 }))
    .filter((part) => part.text !== "");
}

/**
 * What `sylo doc write` holds a page to: undefined when the text isn't a page at all (a plain document passes), else the first thing a writer
 * should fix, in words, when it is one that doesn't read cleanly.
 */
export function pageProblem(text: string): string | undefined {
  if (!OPEN.test(text)) {
    return undefined;
  }
  const read = readPage(text);
  if (read === undefined) {
    return "A page needs a title: line in its sylo-page block.";
  }
  if (read.open) {
    return "The sylo-page block has no closing line: end it with a line of :::.";
  }
  if (read.problems.length > 0) {
    return `The sylo-page block: ${read.problems[0]}.`;
  }
  const sections = pageSections(read.body);
  if (sections.length === 0) {
    return "A page needs sections: start each with a ## heading after the block.";
  }
  if (sections.length > PAGE_LIMITS.sections) {
    return `A page holds at most ${PAGE_LIMITS.sections} sections.`;
  }
  if (sections.some((title) => length(title) > PAGE_LIMITS.sectionTitle)) {
    return `A section's title is at most ${PAGE_LIMITS.sectionTitle} characters.`;
  }
  return undefined;
}

/** A `key: value` line of the head: what a writer who forgot the closing line leaves above the body. */
const HEAD_LINE = /^[a-z]+:[ \t]*\S/u;

/** The text with the block it opens closed where its `key: value` lines end, or undefined when it has a closing line already. */
function closedBlock(text: string): string | undefined {
  const start: RegExpExecArray | null = OPEN.exec(text);
  if (!start || /^:::[ \t]*$/mu.test(text.slice(start[0].length))) {
    return undefined;
  }
  const rest = text.slice(start[0].length).split(/\r?\n/u);
  let end = 0;
  while (end < rest.length && HEAD_LINE.test((rest[end] ?? "").trim())) {
    end += 1;
  }
  return `${text.slice(0, start[0].length)}${rest.slice(0, end).join("\n")}\n:::\n\n${rest
    .slice(end)
    .join("\n")
    .replace(/^\s*\n/u, "")}`;
}

const cutTo = (words: string, max: number): string => [...words].slice(0, max).join("").trimEnd();

/** The code fence a line opens or closes, or undefined for any other line. */
const fenceOf = (line: string): string | undefined => (/^\s{0,3}(?:```|~~~)/u.test(line) ? line.trimStart().slice(0, 3) : undefined);

/** A body's lines with each `##` heading held to the reader's limits, and what that took. */
function fitHeadings(body: string): {
  readonly lines: string[];
  readonly sections: number;
  readonly cut: number;
  readonly merged: number;
  readonly open: string | undefined;
} {
  let fenced: string | undefined;
  let sections = 0;
  let cut = 0;
  let merged = 0;
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/u)) {
    const fence = fenceOf(line);
    if (fence !== undefined) {
      fenced = fenced === undefined ? fence : undefined;
    }
    const heading = fenced === undefined ? headingOf(line) : undefined;
    if (heading === undefined) {
      lines.push(line);
      continue;
    }
    sections += 1;
    if (sections > PAGE_LIMITS.sections) {
      merged += 1;
      lines.push(`### ${cutTo(heading, PAGE_LIMITS.sectionTitle)}`);
    } else if (length(heading) > PAGE_LIMITS.sectionTitle) {
      cut += 1;
      lines.push(`## ${cutTo(heading, PAGE_LIMITS.sectionTitle)}`);
    } else {
      lines.push(line);
    }
  }
  return { lines, sections, cut, merged, open: fenced };
}

/**
 * A body fitted to what the reader keeps: a `##` title over its limit is cut, the sections past the limit are merged into the last (their headings kept as `###`),
 * a body with no section is one, titled from the page's title, and a code fence left open is closed. What was done is added to `trimmed`.
 */
function fitBody(body: string, pageTitle: string, trimmed: string[]): string {
  const { lines, sections, cut, merged, open } = fitHeadings(body);
  if (open !== undefined) {
    lines.push(open);
    trimmed.push("a code fence was left open, so it was closed");
  }
  if (sections === 0) {
    trimmed.push("the text had no ## section, so it is one, titled from the page title");
    return `## ${cutTo(pageTitle, PAGE_LIMITS.sectionTitle)}\n\n${lines.join("\n").trim()}\n`;
  }
  if (cut > 0) {
    trimmed.push(`${cut} section ${cut === 1 ? "title was" : "titles were"} cut to ${PAGE_LIMITS.sectionTitle} characters`);
  }
  if (merged > 0) {
    trimmed.push(`${merged} ${merged === 1 ? "section" : "sections"} past the ${PAGE_LIMITS.sections} were merged into the last`);
  }
  // a body that fits is as written, line ends and all
  return cut === 0 && merged === 0 && open === undefined ? body : lines.join("\n");
}

/**
 * A page's text fitted to what the reader keeps, as the reader reads it (lab's page writes; `pageProblem` is what the other modes refuse for): a head with no closing
 * line is closed; every head line the reader would leave out (over its limit, a fourth ask, an unknown template, a duplicate) is dropped and named in `trimmed`; a
 * title over its limit is cut, and a head with no title gets `fallbackTitle`; the body is fitted too (`fitBody`). The same text when it is not a page, has no title
 * and no `fallbackTitle`, or its head is still over what is read after all that (`pageProblem` then says so); `trimmed` names each thing done.
 */
export function fitPage(text: string, fallbackTitle?: string): { readonly text: string; readonly trimmed: readonly string[] } {
  if (!OPEN.test(text)) {
    return { text, trimmed: [] };
  }
  const trimmed: string[] = [];
  let source = text;
  const closed = closedBlock(source);
  if (closed !== undefined) {
    source = closed;
    trimmed.push("the sylo-page block had no closing line, so it was closed");
  }
  let read = readPage(source);
  const title = clean(fallbackTitle ?? "");
  if (read === undefined && title !== "") {
    source = source.replace(OPEN, (open) => `${open}title: ${cutTo(title, PAGE_LIMITS.title)}\n`);
    trimmed.push("the sylo-page block had no title: line, so the document's title is used");
    read = readPage(source);
  }
  if (read === undefined || read.open) {
    return { text, trimmed: [] };
  }
  const { page } = read;
  const head = [
    `template: ${page.template}`,
    ...(page.kicker === undefined ? [] : [`kicker: ${page.kicker}`]),
    `title: ${page.title}`,
    ...(page.accent === undefined ? [] : [`accent: ${page.accent}`]),
    ...(page.lede === undefined ? [] : [`lede: ${page.lede}`]),
    ...(page.credits === undefined ? [] : [`credits: ${page.credits}`]),
    ...(page.tone === undefined ? [] : [`tone: ${page.tone}`]),
    ...page.stats.map((stat) => `stat: ${stat.value} | ${stat.label}`),
    ...page.asks.map((ask) => `ask: ${ask}`),
    ...page.sources.map((src) => `source: ${src.title} | ${src.url}`),
  ];
  const prefix = read.problems.length === 0 ? source.slice(0, source.length - read.body.length) : `:::${PAGE_FENCE}\n${head.join("\n")}\n:::\n\n`;
  trimmed.push(...new Set(read.problems));
  const fitted = `${prefix}${fitBody(read.body, page.title, trimmed)}`;
  // a head that is still over what is read (the whole of it too long) is left as it was, for `pageProblem` to refuse
  return trimmed.length > 0 && readPage(fitted)?.problems.length === 0 ? { text: fitted, trimmed } : { text, trimmed: [] };
}

/**
 * Whether `text` begins as a web page does: a doctype or an `<html>` tag, after a byte order mark, white space and comments.
 * The one definition the app (what a stored document or file is drawn as) and `sylo doc write` / `computer files --take` (what is kept as a page) share.
 */
export function startsAsPage(text: string): boolean {
  const start = text
    .slice(0, 4096)
    .replace(/^\uFEFF/u, "")
    .replace(/^(?:\s|<!--[\s\S]*?-->)*/u, "");
  return /^<!doctype\s+html[\s>]/iu.test(start) || /^<html[\s>]/iu.test(start);
}
