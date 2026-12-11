// The article grammar, and the one pure function that reads an article into everything a page shows.
//
// An article is Markdown: metadata rows, then a lead, then `##` sections. The rows are shaped as CommonMark link reference definitions so a
// renderer shows nothing for them:
//
//   [fact based_in]: <Lisbon [^n4]> {2024-08..}       a fact: a snake_case predicate, one value, its citations, when it held
//   [link owns]: <pet/biscuit [^n4]>                  a typed link to another page
//   [web w1]: <https://www.sickkids.ca/about> "About SickKids | sickkids.ca | 2026-10-19"
//                                                     a web source: an https address, its title, its site and the day it was read
//
// Prose links pages with `[[type/slug|Label]]` (each a weaker `relates-to` link) and cites with `[^ref]`. Facts, links, the infobox, the
// sections and the summary are all derived from the text, so throwing them away and deriving again gives the same page.
//
// A web source is cited `[^w1]` as a note is `[^n4]`. It is what your Sylo read on the web about a public subject (a place, an organisation,
// a work, an interest or a concept: `WEB_SOURCE_KINDS`), and what the store's gate lets it be cited by is narrow: sentences of the `## About`
// section (`ABOUT_SECTION_TITLE`) alone, never beside a note, on such a page. Its row is a CommonMark link reference definition with a title,
// so a renderer shows nothing for it either; and a source no row or sentence cites any more goes from the article when it is read
// (`source_unused`), so cutting the sentences that cited it (forgetting, an edit) takes its row too.
//
// Strict: a line that means to be a row (it starts `[fact ` or `[link `) parses or is refused, naming the line, because a silently dropped
// fact can't be told from one never written. Where the meaning is unambiguous the row is repaired instead, and the repair is reported.

import { formatAddress, type PageAddress, parseAddress } from "./address.ts";
import { canonicalFact, isListKind, mergeFactItems } from "./fact-keys.ts";
import { INFOBOX_ROW_LIMIT } from "./limits.ts";
import { fencedLines, sectionHeadingIndexes } from "./markdown.ts";
import { isRelation, isRelationPredicate, RELATES_TO } from "./relations.ts";
import { citationsIn, plainSentence, sentenceSpans, withoutCitations } from "./sentences.ts";

export interface Fact {
  readonly predicate: string;
  readonly value: string;
  /** The `[^ref]` tokens on the row, in order. */
  readonly citations: readonly string[];
  /** When it held: a year, a year and month, or a date. Absent for an open end, both absent when the row says nothing about time. */
  readonly validFrom?: string;
  readonly validTo?: string;
}

export interface Link {
  readonly relation: string;
  readonly target: PageAddress;
  readonly citations: readonly string[];
  /** A `[link]` row, or a wikilink in the prose (always `relates-to`, never cited). */
  readonly origin: "row" | "wikilink";
}

export interface Wikilink {
  readonly target: PageAddress;
  /** The text after `|`, when there is any. */
  readonly label?: string;
}

/** A web source an article cites as `[^w<n>]`: an https address, the page's title and site as they were read, and the day it was read. */
export interface WebSource {
  /** `w1` to `w999`, what the article cites it by. */
  readonly ref: string;
  /** An https address, exactly as kept: a host of lower-case letters, digits, dots and hyphens, and no space, quote or angle bracket. */
  readonly url: string;
  readonly title: string;
  readonly site: string;
  /** The day it was read, `YYYY-MM-DD`. */
  readonly fetchedAt: string;
}

/** The kinds of page a web source may be cited on: subjects anyone may look up. Never a person, a pet, a project or a decision of theirs. */
export const WEB_SOURCE_KINDS: readonly string[] = Object.freeze(["place", "org", "work", "interest", "concept"]);

/** The one section a web source may be cited in. */
export const ABOUT_SECTION_TITLE = "About";

/** The most code points of a web source's title and of its site. */
export const WEB_TITLE_MAX = 120;
export const WEB_SITE_MAX = 60;
/** The longest web address kept, in code points as every length of the grammar is (a path may hold letters past ASCII). */
export const WEB_URL_MAX = 600;

export interface InfoboxRow {
  readonly predicate: string;
  readonly label: string;
  readonly value: string;
  readonly validFrom?: string;
  readonly validTo?: string;
  /** How this subject relates to the person: the app draws it above the other rows. */
  readonly callout?: true;
}

export interface Section {
  readonly title: string;
  /** Everything under the heading, up to the next one, trimmed. */
  readonly text: string;
}

export type RefusalCode =
  | "row_unparseable"
  | "predicate_invalid"
  | "relation_as_fact"
  | "fact_empty"
  | "fact_repeated"
  | "relation_unknown"
  | "link_target_invalid"
  | "link_repeated"
  | "link_with_span"
  | "span_invalid"
  | "source_invalid"
  | "source_repeated";

export type RepairCode = "citation_folded" | "brackets_added" | "row_spacing" | "row_moved" | "key_rewritten" | "rows_folded" | "source_unused";

export type Problem =
  | { readonly kind: "refusal"; readonly code: RefusalCode; readonly line: number; readonly text: string; readonly message: string }
  | { readonly kind: "repair"; readonly code: RepairCode; readonly line: number; readonly from: string; readonly to: string };

export interface DerivedArticle {
  /** No refusal: the article may be stored, as `canonical`. */
  readonly ok: boolean;
  /** The article with every repair made and the rows on top (facts, then links); null when anything was refused. */
  readonly canonical: string | null;
  readonly facts: readonly Fact[];
  /** Typed rows first, then a `relates-to` link for each wikilinked page no row already links. */
  readonly links: readonly Link[];
  /** Every page the prose links, once, in order. */
  readonly wikilinks: readonly Wikilink[];
  readonly infobox: readonly InfoboxRow[];
  /** The prose before the first `##` heading. */
  readonly lead: string;
  /** The lead's first sentence, without footnotes or wikilink brackets. Empty when there is no lead. */
  readonly summary: string;
  readonly sections: readonly Section[];
  /** Every `[^ref]` the article uses, once, rows first. */
  readonly citations: readonly string[];
  /** The web sources it cites, in the order of their rows. */
  readonly sources: readonly WebSource[];
  /** Refusals and repairs, in the order of the lines they name. */
  readonly problems: readonly Problem[];
}

const ROW = /^\[(fact|link) ([^\]]+)\]:\s*<([^<>]*)>(?:\s*\{([^{}]*)\})?\s*$/;
// Any case: CommonMark matches a reference label without regard to case, so `[Fact role]: <x>` renders as nothing just as a row does, and
// left as prose it would be a fact nobody can see and nothing reads.
const ROW_INTENT = /^\[(?:fact|link|web)\s/i;
const WEB_INTENT = /^\[web\s/i;
const WEB_ROW = /^\[web (w[1-9][0-9]{0,2})\]: <([^<>\s]+)> "([^"]*)"$/;
const WEB_URL = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/?#][^\s<>"'`\\{}|^[\]]*)?$/;
/** A host's label that starts or ends with a hyphen, or a top level that is all digits: no name of a host on the web. */
const BAD_HOST = /(?:^|\.)-|-(?:\.|$)|\.[0-9]+$/;
const WEB_DAY = /^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])$/;
/** What a web source's title and site never hold: the row's own delimiters, a control character, or a citation's or a link's brackets. */
const WEB_TEXT_FORBIDDEN = /["|<>[\]\p{Cc}\p{Cf}\u2028\u2029]/u;
// The key starts at its first non-space character, so the white space before it is read one way only (`\s+` beside a key that could itself
// be spaces backtracked over every space of `[fact` and a long run of them).
const ROW_INTENT_PARTS = /^\[(fact|link)\s+([^\]\s][^\]]*)\]:\s*([\s\S]*)$/i;
const ROW_VALUE = /^<([^<>]*)>((?:\s*\[\^[^[\]\s]+\])*)$/;
const VALIDITY_DATE = /^[0-9]{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?)?$/;
const PREDICATE = /^[a-z][a-z0-9_]*$/;
// No part of a wikilink holds a bracket, so `[[[[person/ann]]` links Ann and every reading stays linear (see `CITATION` in sentences.ts).
const WIKILINK = /\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|([^[\]]*))?\]\]/g;
const HEADING_PREFIX = /^##\s+/;

/** Whether a line means to be a metadata row: it is one, or it is refused. */
export function isRowLine(line: string): boolean {
  return ROW_INTENT.test(line.trimStart());
}

interface CanonicalRow {
  readonly row: string;
  readonly repair?: RepairCode;
}

/**
 * The canonical spelling of a line that means to be a row, or undefined when nothing recoverable is there. Two things are repaired, because
 * both are unambiguous and a refusal at a grammar the writer can't see costs the fact:
 *
 * 1. A citation after the closing `>` is folded back inside it. Every other line of an article puts a footnote after what it marks, so a
 *    writer does it here too; same predicate, same value, same citation.
 * 2. A value with no angle brackets at all is wrapped in them. They only keep the row off the rendered page.
 *
 * Spacing, and the case of `fact` or `link`, are respelled too (`row_spacing`).
 *
 * Still refused: a value that itself holds `<` or `>`, where the row's own delimiters are ambiguous and guessing would change what was said.
 * A validity span rides through untouched, so a malformed one is refused for what it is.
 */
export function canonicalRow(line: string): CanonicalRow | undefined {
  const trimmed = line.trim();
  const intent = trimmed.match(ROW_INTENT_PARTS);
  const key = intent?.[2]?.trim() ?? "";
  if (intent === null || key === "") {
    return undefined;
  }
  const head = `[${(intent[1] ?? "").toLowerCase()} ${key}]: `;
  let body = (intent[3] ?? "").trim();
  let suffix = "";
  const span = validitySuffix(body);
  if (span !== undefined) {
    body = span.before;
    suffix = ` {${span.inside}}`;
  }
  const delimited = body.match(ROW_VALUE);
  if (delimited !== null) {
    const trailing = (delimited[2] ?? "").trim();
    const row = `${head}<${`${(delimited[1] ?? "").trim()} ${trailing}`.trim()}>${suffix}`;
    return { row, ...repairOf(trimmed, row, trailing === "" ? undefined : "citation_folded") };
  }
  if (body === "" || body.includes("<") || body.includes(">")) {
    return undefined;
  }
  return { row: `${head}<${body}>${suffix}`, repair: "brackets_added" };
}

/**
 * A trailing `{…}` with no brace inside, split from what comes before it; undefined when the body does not end with one. Read by hand: the
 * pattern it replaces (`^([\s\S]*?)\s*\{([^{}]*)\}$`) backtracked over every space inside a row, seconds on a long one.
 */
function validitySuffix(body: string): { before: string; inside: string } | undefined {
  if (!body.endsWith("}")) {
    return undefined;
  }
  const open = body.lastIndexOf("{");
  const inside = open < 0 ? "" : body.slice(open + 1, -1);
  if (open < 0 || inside.includes("}")) {
    return undefined;
  }
  return { before: body.slice(0, open).trim(), inside: inside.trim() };
}

function repairOf(written: string, row: string, named: RepairCode | undefined): { repair?: RepairCode } {
  if (named !== undefined) {
    return { repair: named };
  }
  return written === row ? {} : { repair: "row_spacing" };
}

function rowRejection(line: string): string {
  return (
    `\`${line}\` is not a metadata row. Each row is \`[fact <predicate>]: <value>\` or \`[link <relation>]: <type/slug>\`, like ` +
    "`[fact role]: <Product designer [^n1]>`. A value may not contain `<` or `>`: those are the row's own delimiters. Rewrite the value " +
    "without them, or say it in the prose instead."
  );
}

interface Span {
  readonly from?: string;
  readonly to?: string;
}

/** `from..to`, each end a year, a year and month or a date, either open but not both; the reason, as a string, when it is not one. */
export function parseValidity(raw: string): Span | string {
  const separator = raw.indexOf("..");
  if (separator < 0) {
    return "separate the two ends with `..`";
  }
  const from = raw.slice(0, separator).trim();
  const to = raw.slice(separator + 2).trim();
  if (from === "" && to === "") {
    return "give at least one end";
  }
  for (const end of [from, to]) {
    if (end !== "" && (!VALIDITY_DATE.test(end) || !onCalendar(end))) {
      return `\`${end}\` is not a date`;
    }
  }
  if (from !== "" && to !== "" && widenEnd(to) < from) {
    return "it ends before it starts";
  }
  return { ...(from === "" ? {} : { from }), ...(to === "" ? {} : { to }) };
}

/** Whether a date's day is one its month has (a leap day only in a leap year); a year or a year and month always is. */
function onCalendar(date: string): boolean {
  if (date.length < 10) {
    return true;
  }
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return Number(date.slice(8, 10)) <= days;
}

/** A partial date widened to the last day it names, so `{2021-03..2021}` ends after it starts. */
function widenEnd(date: string): string {
  if (date.length === 4) {
    return `${date}-12-31`;
  }
  return date.length === 7 ? `${date}-31` : date;
}

function validityText(from: string | undefined, to: string | undefined): string {
  return from === undefined && to === undefined ? "" : ` {${from ?? ""}..${to ?? ""}}`;
}

function citationText(citations: readonly string[]): string {
  return citations.map((citation) => ` [^${citation}]`).join("");
}

export function formatFactRow(fact: Fact): string {
  return `[fact ${fact.predicate}]: <${fact.value}${citationText(fact.citations)}>${validityText(fact.validFrom, fact.validTo)}`;
}

export function formatLinkRow(link: Pick<Link, "relation" | "target" | "citations">): string {
  return `[link ${link.relation}]: <${formatAddress(link.target)}${citationText(link.citations)}>`;
}

/** An article's rows, as written but canonically spelled, each with the line it came from, and the prose around them. */
interface Split {
  readonly rows: readonly { readonly row: string; readonly line: number }[];
  readonly prose: string;
  readonly problems: Problem[];
}

function refusal(code: RefusalCode, line: number, text: string, message: string): Problem {
  return { kind: "refusal", code, line, text, message };
}

function tidyProse(lines: readonly string[]): string {
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Rows are taken from wherever they appear: they render as nothing anywhere, and the canonical article puts them back on top. Except inside
 * a fenced code block, where a reader sees the line as code: there it is prose, kept where it is (see `markdown.ts`).
 */
function splitArticle(article: string): Split {
  const rows: { row: string; line: number }[] = [];
  const prose: string[] = [];
  const problems: Problem[] = [];
  let proseSeen = false;
  const all = article.split("\n");
  const fenced = fencedLines(all);
  all.forEach((text, index) => {
    const line = index + 1;
    if (fenced[index] || !isRowLine(text)) {
      prose.push(text);
      proseSeen ||= text.trim() !== "";
      return;
    }
    if (WEB_INTENT.test(text.trimStart())) {
      // A web source's row is read strictly as written: nothing in it is repaired, since an address respelled is another address.
      if (proseSeen) {
        problems.push({ kind: "repair", code: "row_moved", line, from: text.trim(), to: text.trim() });
      }
      rows.push({ row: text.trim(), line });
      return;
    }
    const canonical = canonicalRow(text);
    if (canonical === undefined) {
      problems.push(refusal("row_unparseable", line, text.trim(), rowRejection(text.trim())));
      return;
    }
    if (canonical.repair !== undefined) {
      problems.push({ kind: "repair", code: canonical.repair, line, from: text.trim(), to: canonical.row });
    }
    if (proseSeen) {
      problems.push({ kind: "repair", code: "row_moved", line, from: canonical.row, to: canonical.row });
    }
    rows.push({ row: canonical.row, line });
  });
  return { rows, prose: tidyProse(prose), problems };
}

interface ParsedFact extends Fact {
  readonly line: number;
  /** The key named its value, so this row was written as an addition to its kind. */
  readonly embedded: boolean;
  /** The row as written, when its key was rewritten into a kind. */
  readonly writtenAs?: string;
}

interface ParsedLink extends Link {
  readonly line: number;
}

interface ParsedSource extends WebSource {
  readonly line: number;
}

type ParsedRow = { readonly fact: ParsedFact } | { readonly link: ParsedLink } | { readonly source: ParsedSource } | { readonly problem: Problem };

/** Whether a web address is one an article keeps: https, a host name of lower-case letters, digits, dots and hyphens (no port, no address
 * written as numbers), and no space, quote, bracket or angle bracket after it, at most `WEB_URL_MAX` code points. A code point is at most two
 * UTF-16 units, so a longer string is refused before it is counted. */
export function isWebUrl(url: string): boolean {
  const short = url.length <= 2 * WEB_URL_MAX && Array.from(url).length <= WEB_URL_MAX;
  const host = short ? url.match(WEB_URL)?.[1] : undefined;
  return host !== undefined && !BAD_HOST.test(host);
}

/** A web source's title or site as a row holds it: one line, trimmed, short, holding none of the row's delimiters. */
function isWebText(text: string, most: number): boolean {
  return text !== "" && text === text.trim() && !WEB_TEXT_FORBIDDEN.test(text) && Array.from(text).length <= most;
}

/** A title or a site as a row may hold it: what it may not hold taken out, white space made single, cut to `most` code points. */
export function webText(text: string, most: number): string {
  const plain = text.replace(new RegExp(WEB_TEXT_FORBIDDEN.source, "gu"), " ").replace(/\s+/g, " ").trim();
  return Array.from(plain).slice(0, most).join("").trim();
}

function sourceRejection(row: string): string {
  return (
    `\`${row}\` is not a web source. A source is \`[web w<n>]: <https://address> "Title | site | YYYY-MM-DD"\`: an https address, the ` +
    "page's title and site (no quote, bar or bracket in either) and the day it was read."
  );
}

function parseWebRow(row: string, line: number): ParsedRow {
  const [, ref = "", url = "", described = ""] = row.match(WEB_ROW) ?? [];
  const [title = "", site = "", fetchedAt = "", ...rest] = described.split(" | ");
  const valid =
    ref !== "" &&
    isWebUrl(url) &&
    rest.length === 0 &&
    isWebText(title, WEB_TITLE_MAX) &&
    isWebText(site, WEB_SITE_MAX) &&
    WEB_DAY.test(fetchedAt) &&
    onCalendar(fetchedAt);
  if (!valid) {
    return { problem: refusal("source_invalid", line, row, sourceRejection(row)) };
  }
  return { source: { ref, url, title, site, fetchedAt, line } };
}

export function formatWebRow(source: WebSource): string {
  return `[web ${source.ref}]: <${source.url}> "${source.title} | ${source.site} | ${source.fetchedAt}"`;
}

function parseFact(key: string, rest: string, span: Span, line: number, text: string): ParsedRow {
  if (!PREDICATE.test(key)) {
    return { problem: refusal("predicate_invalid", line, text, `\`${key}\` is not a predicate. Use a short snake_case key: role, based_in, prefers.`) };
  }
  // A predicate that names a relation parses as a phrase and connects nothing; refused by name with the row that was meant.
  if (isRelationPredicate(key)) {
    const relation = key.replaceAll("_", "-");
    const message =
      `\`${key}\` is a relation, not a predicate. A relation connects two pages, so write \`[link ${relation}]: <type/slug>\`, giving ` +
      `the other thing its own page, rather than \`[fact ${key}]\`, which only stores a phrase.`;
    return { problem: refusal("relation_as_fact", line, text, message) };
  }
  const value = withoutCitations(rest);
  if (value === "") {
    return { problem: refusal("fact_empty", line, text, `Fact \`${key}\` has no value.`) };
  }
  const rewrite = canonicalFact(key, value);
  const fact: ParsedFact = {
    predicate: rewrite.predicate,
    value: rewrite.value,
    citations: citationsIn(rest),
    ...(span.from === undefined ? {} : { validFrom: span.from }),
    ...(span.to === undefined ? {} : { validTo: span.to }),
    line,
    embedded: rewrite.embedded,
    ...(rewrite.changed ? { writtenAs: text } : {}),
  };
  return { fact };
}

function parseLink(key: string, rest: string, line: number, text: string): ParsedRow {
  if (!isRelation(key)) {
    return { problem: refusal("relation_unknown", line, text, `\`${key}\` is not a relation. Use one of the relations, or ${RELATES_TO}.`) };
  }
  const written = withoutCitations(rest);
  const target = parseAddress(written);
  if (target === undefined) {
    return { problem: refusal("link_target_invalid", line, text, `Link \`${key}\` must point at a page as \`<type/slug>\`, not \`${written}\`.`) };
  }
  return { link: { relation: key, target, citations: citationsIn(rest), origin: "row", line } };
}

function spanRejection(raw: string, why: string): string {
  return (
    `\`{${raw}}\` is not a validity span: ${why}. Write it after the value, like \`[fact based_in]: <Lisbon [^n1]> {2019-04..2021}\`, ` +
    "each end a year, a year and month, or a date, and either end may be left open."
  );
}

function parseRow(row: string, line: number): ParsedRow {
  if (WEB_INTENT.test(row)) {
    return parseWebRow(row, line);
  }
  const match = row.match(ROW);
  if (match === null) {
    return { problem: refusal("row_unparseable", line, row, rowRejection(row)) };
  }
  const [, kind = "", rawKey = "", rest = "", rawSpan] = match;
  const key = rawKey.trim();
  if (rawSpan !== undefined && kind === "link") {
    const message = `Link \`${key}\` has a validity span, and only a fact can: state when a connection held as a fact, or say it in the prose.`;
    return { problem: refusal("link_with_span", line, row, message) };
  }
  const span = rawSpan === undefined ? {} : parseValidity(rawSpan);
  if (typeof span === "string") {
    return { problem: refusal("span_invalid", line, row, spanRejection(rawSpan ?? "", span)) };
  }
  return kind === "fact" ? parseFact(key, rest, span, line, row) : parseLink(key, rest, line, row);
}

/** Facts in written order, rows that land on one list kind through value-naming keys folded into one; one value per predicate otherwise. */
function settleFacts(parsed: readonly ParsedFact[], problems: Problem[]): ParsedFact[] {
  const settled: ParsedFact[] = [];
  const index = new Map<string, number>();
  for (const fact of parsed) {
    const at = index.get(fact.predicate) ?? -1;
    const have = settled[at];
    if (have === undefined) {
      index.set(fact.predicate, settled.length);
      settled.push(fact);
      continue;
    }
    // Folding is unambiguous only for a list kind where a key named an item: that row was written as an addition beside the others. And
    // only when both rows say the same about time: one row has one span, so folded, one item would take a span nobody gave it (an allergy
    // beside `{..2019}` would be said to have ended).
    if (!isListKind(fact.predicate) || !(have.embedded || fact.embedded)) {
      const message = `Fact \`${fact.predicate}\` is stated twice in one article. A page holds one value per predicate: keep one row.`;
      problems.push(refusal("fact_repeated", fact.line, formatFactRow(fact), message));
      continue;
    }
    if (!sameSpan(have, fact)) {
      problems.push(refusal("fact_repeated", fact.line, formatFactRow(fact), spanConflict(fact.predicate)));
      continue;
    }
    settled[at] = foldFacts(have, fact);
    problems.push({ kind: "repair", code: "rows_folded", line: fact.line, from: formatFactRow(fact), to: formatFactRow(settled[at]) });
  }
  return settled;
}

/** Whether two facts say the same about when they held: the same ends, or no span at all. */
export function sameSpan(a: Pick<Fact, "validFrom" | "validTo">, b: Pick<Fact, "validFrom" | "validTo">): boolean {
  return a.validFrom === b.validFrom && a.validTo === b.validTo;
}

/** Why two items of one list kind can't share a row. */
export function spanConflict(predicate: string): string {
  return (
    `Fact \`${predicate}\` is stated twice with different spans, and one row has one span. State the whole list in one row with the span ` +
    "that holds for all of it, or leave the span off and say in the prose when each began or ended."
  );
}

/** Two rows of one list kind, with one span, as one, where the first stood: a row that states the kind itself leads, items named in keys follow. */
function foldFacts(have: ParsedFact, next: ParsedFact): ParsedFact {
  const [lead, follow] = have.embedded && !next.embedded ? [next, have] : [have, next];
  return {
    predicate: have.predicate,
    value: mergeFactItems(lead.value, follow.value),
    citations: [...new Set([...have.citations, ...next.citations])],
    ...(have.validFrom === undefined ? {} : { validFrom: have.validFrom }),
    ...(have.validTo === undefined ? {} : { validTo: have.validTo }),
    line: have.line,
    embedded: have.embedded && next.embedded,
  };
}

function settleLinks(parsed: readonly ParsedLink[], problems: Problem[]): ParsedLink[] {
  const seen = new Set<string>();
  const settled: ParsedLink[] = [];
  for (const link of parsed) {
    const identity = `${link.relation} ${formatAddress(link.target)}`;
    if (seen.has(identity)) {
      problems.push(refusal("link_repeated", link.line, formatLinkRow(link), `Link \`${identity}\` is stated twice in one article.`));
      continue;
    }
    seen.add(identity);
    settled.push(link);
  }
  return settled;
}

/**
 * The web sources kept: each ref once (a second row for it is refused), and only those a row or the prose cites. A source nothing cites
 * stands for nothing, and goes (`source_unused`), so whatever cuts the sentences that cited it takes its row as well.
 */
function settleSources(parsed: readonly ParsedSource[], cited: ReadonlySet<string>, problems: Problem[]): ParsedSource[] {
  const seen = new Set<string>();
  const settled: ParsedSource[] = [];
  for (const source of parsed) {
    if (seen.has(source.ref)) {
      const message = `Web source \`${source.ref}\` is stated twice in one article. Give each source its own ref.`;
      problems.push(refusal("source_repeated", source.line, formatWebRow(source), message));
      continue;
    }
    seen.add(source.ref);
    if (!cited.has(source.ref)) {
      problems.push({ kind: "repair", code: "source_unused", line: source.line, from: formatWebRow(source), to: "" });
      continue;
    }
    settled.push(source);
  }
  return settled;
}

/**
 * Every wikilink to a page that exists in the grammar, once, in order; one the reader could not click (a bad type or slug, or one inside a
 * code fence, shown as code) is not a link.
 */
export function wikilinksIn(prose: string): Wikilink[] {
  const found: Wikilink[] = [];
  const seen = new Set<string>();
  const lines = prose.split("\n");
  const fenced = fencedLines(lines);
  const readable = lines.filter((_, index) => !fenced[index]).join("\n");
  for (const match of readable.matchAll(WIKILINK)) {
    const target = parseAddress(`${match[1]}/${match[2]}`);
    if (target === undefined || seen.has(formatAddress(target))) {
      continue;
    }
    seen.add(formatAddress(target));
    const label = match[3]?.trim() ?? "";
    found.push(label === "" ? { target } : { target, label });
  }
  return found;
}

/** The prose as its lead and `##` sections; a `##` line inside a code fence is code. */
export function outline(prose: string): { lead: string; sections: Section[] } {
  const lines = prose.split("\n");
  const heads = sectionHeadingIndexes(lines);
  const sections = heads.map((start, order) => ({
    title: (lines[start] ?? "").replace(HEADING_PREFIX, "").trim(),
    text: lines
      .slice(start + 1, heads[order + 1] ?? lines.length)
      .join("\n")
      .trim(),
  }));
  return {
    lead: lines
      .slice(0, heads[0] ?? lines.length)
      .join("\n")
      .trim(),
    sections,
  };
}

/** The lead's first sentence, as a preview shows it. */
export function summaryOf(lead: string): string {
  const first = sentenceSpans(lead)[0];
  return first === undefined ? "" : plainSentence(lead.slice(first.start, first.end));
}

/** A predicate as its rail label: `based_in` reads "Based in". */
export function predicateLabel(predicate: string): string {
  const spaced = predicate.replace(/[-_]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function infoboxOf(facts: readonly Fact[]): InfoboxRow[] {
  return facts.slice(0, INFOBOX_ROW_LIMIT).map((fact) => ({
    predicate: fact.predicate,
    label: predicateLabel(fact.predicate),
    value: fact.value,
    ...(fact.validFrom === undefined ? {} : { validFrom: fact.validFrom }),
    ...(fact.validTo === undefined ? {} : { validTo: fact.validTo }),
    ...(fact.predicate === "subject_connection" ? { callout: true as const } : {}),
  }));
}

function publicFact({ line: _line, embedded: _embedded, writtenAs: _writtenAs, ...fact }: ParsedFact): Fact {
  return fact;
}

function publicLink({ line: _line, ...link }: ParsedLink): Link {
  return link;
}

function publicSource({ line: _line, ...source }: ParsedSource): WebSource {
  return source;
}

function linksOf(rows: readonly Link[], wikilinks: readonly Wikilink[]): Link[] {
  const typed = new Set(rows.map((link) => formatAddress(link.target)));
  const untyped = wikilinks
    .filter((wikilink) => !typed.has(formatAddress(wikilink.target)))
    .map((wikilink): Link => ({ relation: RELATES_TO, target: wikilink.target, citations: [], origin: "wikilink" }));
  return [...rows, ...untyped];
}

/** Rows on top (facts, links, web sources), then the prose. */
export function composeArticle(rows: readonly string[], prose: string): string {
  const body = prose.trim();
  if (rows.length === 0) {
    return body;
  }
  return body === "" ? rows.join("\n") : `${rows.join("\n")}\n\n${body}`;
}

/** An article read into its rows and prose: facts after key rewrites and folding, link rows, the problems found. */
export interface ParsedArticle {
  readonly ok: boolean;
  /** `addition` marks a fact whose key named its value: written as an addition to its kind, so a merge joins it to a list kind's items. */
  readonly facts: readonly (Fact & { readonly addition: boolean })[];
  /** The `[link]` rows alone. */
  readonly links: readonly Link[];
  /** The `[web]` rows something in the article cites. */
  readonly sources: readonly WebSource[];
  readonly prose: string;
  readonly problems: readonly Problem[];
}

export function parseArticle(article: string): ParsedArticle {
  const split = splitArticle(article);
  const problems = [...split.problems];
  const parsed = split.rows.map(({ row, line }) => parseRow(row, line));
  const rawFacts = parsed.flatMap((row) => ("fact" in row ? [row.fact] : []));
  for (const fact of rawFacts) {
    if (fact.writtenAs !== undefined) {
      problems.push({ kind: "repair", code: "key_rewritten", line: fact.line, from: fact.writtenAs, to: formatFactRow(fact) });
    }
  }
  for (const row of parsed) {
    if ("problem" in row) {
      problems.push(row.problem);
    }
  }
  const facts = settleFacts(rawFacts, problems).map((fact) => ({ ...publicFact(fact), addition: fact.embedded }));
  const links = settleLinks(
    parsed.flatMap((row) => ("link" in row ? [row.link] : [])),
    problems,
  ).map(publicLink);
  const sourceRows = parsed.flatMap((row) => ("source" in row ? [row.source] : []));
  // Read only when there is a source to keep: the prose is read for its citations once more, and most articles cite no web page.
  const cited = sourceRows.length === 0 ? new Set<string>() : new Set([...facts, ...links].flatMap((row) => row.citations).concat(citationsIn(split.prose)));
  const sources = settleSources(sourceRows, cited, problems).map(publicSource);
  return {
    ok: !problems.some((problem) => problem.kind === "refusal"),
    facts,
    links,
    sources,
    prose: split.prose,
    problems: problems.toSorted((a, b) => a.line - b.line),
  };
}

/** The rows of a parsed article in canonical order: facts, then links, then web sources. */
export function rowsOf(parsed: { readonly facts: readonly Fact[]; readonly links: readonly Link[]; readonly sources?: readonly WebSource[] }): string[] {
  return [...parsed.facts.map(formatFactRow), ...parsed.links.map(formatLinkRow), ...(parsed.sources ?? []).map(formatWebRow)];
}

/** Everything an article says about itself. Pure: the same article always derives the same page, which is what makes a rebuild exact. */
export function deriveArticle(article: string): DerivedArticle {
  const parsed = parseArticle(article);
  const facts = parsed.facts.map(({ addition: _addition, ...fact }) => fact);
  const wikilinks = wikilinksIn(parsed.prose);
  const { lead, sections } = outline(parsed.prose);
  const rows = rowsOf(parsed);
  return {
    ok: parsed.ok,
    canonical: parsed.ok ? composeArticle(rows, parsed.prose) : null,
    facts,
    links: linksOf(parsed.links, wikilinks),
    wikilinks,
    infobox: infoboxOf(facts),
    lead,
    summary: summaryOf(lead),
    sections,
    citations: [...new Set([...rows, parsed.prose].flatMap(citationsIn))],
    sources: parsed.sources,
    problems: parsed.problems,
  };
}
