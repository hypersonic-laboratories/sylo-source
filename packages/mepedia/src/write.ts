// Writing an article, without ever rewriting it whole: append, replace one `##` section, merge rows, remove a row, rename a page a link
// points at, and cut whatever cites a forgotten note. Each takes an article and answers the new one in canonical form, or a refusal; none
// keeps the old words anywhere.

import { formatAddress, type PageAddress, parseAddress, sameAddress } from "./address.ts";
import {
  composeArticle,
  type DerivedArticle,
  deriveArticle,
  type Fact,
  type Link,
  type ParsedArticle,
  type Problem,
  parseArticle,
  rowsOf,
  sameSpan,
  spanConflict,
  type WebSource,
} from "./article.ts";
import { isListKind, mergeFactItems } from "./fact-keys.ts";
import { cutCitation, type ForgetResult } from "./forget.ts";
import { fencedLines, sectionHeadingIndexes, unclosedFence } from "./markdown.ts";
import { splitSentences } from "./sentences.ts";

export type WriteRefusalCode =
  | "article_refused"
  | "patch_refused"
  | "result_refused"
  | "not_rows"
  | "fact_not_stated"
  | "link_not_stated"
  | "lead_with_heading"
  | "span_conflict";

export type WriteResult =
  | { readonly ok: true; readonly article: string; readonly derived: DerivedArticle }
  | { readonly ok: false; readonly code: WriteRefusalCode; readonly message: string; readonly problems: readonly Problem[] };

export interface WriteOptions {
  /** Stamped on an incoming row that cites nothing, so the stored article names a source for every row. */
  readonly citation?: string;
}

type Parsed = ParsedArticle & { readonly ok: true };
type ParsedFact = ParsedArticle["facts"][number];

const SECTION_HEADING = /^##\s+\S/;
const HEADING_PREFIX = /^##\s+/;
/** A heading line of any level, as Markdown writes one. */
const SECTION_LINE = /^ {0,3}#{1,6}(?:\s|$)/;
// The lead has no heading to name it by, so these words name it: without them a writer asked to fix the opening rewrites a section instead.
const LEAD_NAMES = new Set(["lead", "introduction", "intro", "opening", "(lead)", "the lead", "lede"]);

function refuse(code: WriteRefusalCode, message: string, problems: readonly Problem[] = []): WriteResult {
  return { ok: false, code, message, problems };
}

function refusals(parsed: ParsedArticle): Problem[] {
  return parsed.problems.filter((problem) => problem.kind === "refusal");
}

/** The current article, read, or the refusal saying it no longer parses. */
function readCurrent(article: string): Parsed | WriteResult {
  const parsed = parseArticle(article);
  return parsed.ok ? (parsed as Parsed) : refuse("article_refused", "The stored article does not parse; nothing was written.", refusals(parsed));
}

function readPatch(text: string): Parsed | WriteResult {
  const parsed = parseArticle(text);
  return parsed.ok ? (parsed as Parsed) : refuse("patch_refused", "The text to write does not parse; nothing was written.", refusals(parsed));
}

function isRefusal(value: Parsed | WriteResult): value is WriteResult {
  return "code" in value;
}

/**
 * The composed article, derived once more: what is answered is exactly what derives. Its web sources ride along whatever the write was (a
 * source the prose no longer cites goes as the article is read).
 */
function finish(facts: readonly Fact[], links: readonly Link[], prose: string, sources: readonly WebSource[]): WriteResult {
  const derived = deriveArticle(composeArticle(rowsOf({ facts, links, sources }), prose));
  if (derived.canonical === null) {
    return refuse("result_refused", "The article this write would make does not parse; nothing was written.", derived.problems);
  }
  return { ok: true, article: derived.canonical, derived };
}

function stamped<T extends { readonly citations: readonly string[] }>(row: T, citation: string | undefined): T {
  return row.citations.length > 0 || citation === undefined ? row : { ...row, citations: [citation] };
}

/**
 * One incoming fact over the stored ones: a new value for a predicate replaces the old row where it stood; a new predicate is added. Answers
 * the refusal when an addition to a list kind states a different span from the items it would join.
 */
function mergeFact(facts: Fact[], index: Map<string, number>, incoming: ParsedFact, citation: string | undefined): WriteResult | undefined {
  const { addition, ...fact } = stamped(incoming, citation);
  const at = index.get(fact.predicate) ?? -1;
  const prior = facts[at];
  if (prior === undefined) {
    index.set(fact.predicate, facts.length);
    facts.push(fact);
    return undefined;
  }
  // A key that named an item of a list kind was written as an addition: it joins the items already stated instead of replacing them. The
  // row keeps every citation it had, since the items they support are still in it (dropped, forgetting their note would leave them), and
  // joins only items with the same span (see `settleFacts`).
  if (addition && isListKind(fact.predicate)) {
    if (!sameSpan(prior, fact)) {
      return refuse("span_conflict", spanConflict(fact.predicate));
    }
    const citations = [...new Set([...prior.citations, ...fact.citations])];
    facts[at] = { ...fact, citations, value: mergeFactItems(prior.value, fact.value) };
    return undefined;
  }
  facts[at] = fact;
  return undefined;
}

/** A link row's identity: one row per relation and page. */
function linkIdentity(link: Pick<Link, "relation" | "target">): string {
  return `${link.relation} ${formatAddress(link.target)}`;
}

function mergeLink(links: Link[], index: Map<string, number>, incoming: Link, citation: string | undefined): void {
  const link = stamped(incoming, citation);
  const at = index.get(linkIdentity(link));
  if (at === undefined) {
    index.set(linkIdentity(link), links.length);
    links.push(link);
  } else {
    links[at] = link;
  }
}

/** The current article's web sources, with the patch's in their place where both have a ref. */
function mergeSources(current: Parsed, patch: Parsed): WebSource[] {
  const refs = new Set(patch.sources.map((source) => source.ref));
  return [...current.sources.filter((source) => !refs.has(source.ref)), ...patch.sources];
}

function mergeRows(current: Parsed, patch: Parsed, citation: string | undefined): { facts: Fact[]; links: Link[]; sources: WebSource[] } | WriteResult {
  const facts: Fact[] = current.facts.map(({ addition: _addition, ...fact }) => fact);
  const links = [...current.links];
  const factIndex = new Map(facts.map((fact, at) => [fact.predicate, at]));
  const linkIndex = new Map(links.map((link, at) => [linkIdentity(link), at]));
  for (const fact of patch.facts) {
    const refused = mergeFact(facts, factIndex, fact, citation);
    if (refused !== undefined) {
      return refused;
    }
  }
  for (const link of patch.links) {
    mergeLink(links, linkIndex, link, citation);
  }
  return { facts, links, sources: mergeSources(current, patch) };
}

/** Rows merged in (see `mergeMetaRows`) and prose added after what is there. Prose the article already says word for word, as whole paragraphs or whole sentences, is not added again. */
export function appendToArticle(article: string, addition: string, options: WriteOptions = {}): WriteResult {
  const current = readCurrent(article);
  const patch = readPatch(addition);
  if (isRefusal(current)) {
    return current;
  }
  if (isRefusal(patch)) {
    return patch;
  }
  const merged = mergeRows(current, patch, options.citation);
  if ("ok" in merged) {
    return merged;
  }
  const { facts, links, sources } = merged;
  return finish(facts, links, appendProse(current.prose, patch.prose), sources);
}

const spaced = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * Whether the article already says the addition: as whole paragraphs, or as whole sentences each written somewhere in it. A substring test
 * (Sylo 3's) dropped words that only happened to sit inside a longer sentence ("Porto" in "She moved to Porto"), which the article never said.
 */
function alreadySaid(current: string, addition: string): boolean {
  if (`\n\n${current}\n\n`.includes(`\n\n${addition}\n\n`)) {
    return true;
  }
  const said = new Set(sentencesOf(current));
  const adding = sentencesOf(addition);
  return adding.length > 0 && adding.every((sentence) => said.has(sentence));
}

/**
 * The sentences of prose, read block by block with its headings left out: a sentence ends at a blank line and never takes a heading or the
 * paragraph before it, which has no full stop to end it, so the first sentence of a section is one sentence as a reader sees it.
 */
function sentencesOf(prose: string): string[] {
  return prose
    .split(/\n[ \t]*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => !SECTION_LINE.test(line))
        .join("\n"),
    )
    .flatMap(splitSentences)
    .map(spaced);
}

/**
 * The addition after the prose. A code fence the prose never closed runs to the end of the text, so it is closed first, as long as it opened:
 * the code reads as it did, and what is added is prose, not code.
 */
function appendProse(current: string, addition: string): string {
  if (addition === "" || alreadySaid(current, addition)) {
    return current;
  }
  const closing = unclosedFence(current.split("\n"));
  const before = closing === undefined ? current : `${current}\n${closing}`;
  return current === "" ? addition : `${before}\n\n${addition}`;
}

/**
 * Metadata rows merged into the article's: a fact for a predicate already stated replaces that row where it stood, a new predicate is added
 * after the others, a link already stated takes the incoming citations. A row whose key named an item of a list kind joins the items stated.
 */
export function mergeMetaRows(article: string, rows: string, options: WriteOptions = {}): WriteResult {
  const current = readCurrent(article);
  const patch = readPatch(rows);
  if (isRefusal(current)) {
    return current;
  }
  if (isRefusal(patch)) {
    return patch;
  }
  if (patch.prose !== "") {
    return refuse("not_rows", "Only metadata rows can be merged; say anything else with an append or a section.");
  }
  const merged = mergeRows(current, patch, options.citation);
  if ("ok" in merged) {
    return merged;
  }
  const { facts, links, sources } = merged;
  return finish(facts, links, current.prose, sources);
}

/**
 * A section name as a heading's own text: `## Career` and `Career` are the same heading. A writer reading Markdown all turn hands back either,
 * and taken literally the first would make a `## ## Career` heading that the next replace could no longer find.
 */
export function sectionTitle(section: string): string {
  return section.replace(/^\s*#+\s*/, "").trim();
}

function headingTitle(line: string): string | undefined {
  return SECTION_HEADING.test(line) ? line.replace(HEADING_PREFIX, "").trim() : undefined;
}

function sameTitle(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The body of one `##` section replaced, every other part kept; a section the article lacks is added at the end. A body that starts with
 * its own heading replaces the old heading too. "Lead", "introduction" and the like name the lead (the prose before the first heading),
 * unless the article has a section of that name. Rows in the body are merged as `mergeMetaRows` does; a body of rows alone leaves the prose.
 */
export function replaceSection(article: string, section: string, body: string, options: WriteOptions = {}): WriteResult {
  const current = readCurrent(article);
  const patch = readPatch(body);
  if (isRefusal(current)) {
    return current;
  }
  if (isRefusal(patch)) {
    return patch;
  }
  const merged = mergeRows(current, patch, options.citation);
  if ("ok" in merged) {
    return merged;
  }
  const { facts, links, sources } = merged;
  const title = sectionTitle(section);
  if (patch.prose === "") {
    return finish(facts, links, current.prose, sources);
  }
  if (title === "") {
    return finish(facts, links, appendProse(current.prose, patch.prose), sources);
  }
  if (namesLead(current.prose, title)) {
    if (patch.prose.split("\n").some((line) => SECTION_HEADING.test(line))) {
      return refuse("lead_with_heading", "The lead is the prose before the first `##` heading: send it without a heading.");
    }
    return finish(facts, links, replaceLead(current.prose, patch.prose), sources);
  }
  return finish(facts, links, replaceSectionProse(current.prose, title, patch.prose), sources);
}

/** Where the section of that title starts among the lines (the first, if two share it), or -1; a heading inside a code fence is code. */
function sectionIndex(lines: readonly string[], heads: readonly number[], title: string): number {
  return heads.find((index) => sameTitle(headingTitle(lines[index] ?? "") ?? "", title)) ?? -1;
}

function namesLead(prose: string, title: string): boolean {
  if (!LEAD_NAMES.has(title.toLowerCase())) {
    return false;
  }
  const lines = prose.split("\n");
  return sectionIndex(lines, sectionHeadingIndexes(lines), title) < 0;
}

function replaceLead(prose: string, lead: string): string {
  const lines = prose.split("\n");
  const first = sectionHeadingIndexes(lines)[0] ?? -1;
  const rest = first < 0 ? "" : lines.slice(first).join("\n").trim();
  return [lead.trim(), rest].filter((part) => part !== "").join("\n\n");
}

function replaceSectionProse(prose: string, title: string, body: string): string {
  const lines = prose.split("\n");
  const heads = sectionHeadingIndexes(lines);
  const start = sectionIndex(lines, heads, title);
  // Found, the section keeps its own heading as written; only a body that brings a heading of its own changes it.
  const heading = start < 0 ? `## ${title}` : (lines[start] ?? "");
  // Only a `##` heading is the section's own: `#hashtag` or `### Detail` opening a body is part of it, and taken for a heading it replaced
  // `## Career` and the section ran into the one before.
  const block = SECTION_HEADING.test(body.split("\n")[0] ?? "") ? body : `${heading}\n\n${body}`;
  if (start < 0) {
    return appendProse(prose, block);
  }
  const next = heads.find((index) => index > start) ?? -1;
  const end = next < 0 ? lines.length : next;
  return [...lines.slice(0, start), block, "", ...lines.slice(end)].join("\n");
}

/** The fact row for a predicate taken out; the prose is untouched. */
export function removeFactRow(article: string, predicate: string): WriteResult {
  const current = readCurrent(article);
  if (isRefusal(current)) {
    return current;
  }
  const facts = current.facts.filter((fact) => fact.predicate !== predicate);
  if (facts.length === current.facts.length) {
    return refuse("fact_not_stated", `This article states no \`${predicate}\` fact.`);
  }
  return finish(facts, current.links, current.prose, current.sources);
}

/** The `[link]` row for a relation and a page taken out. A wikilink to the page in the prose stays, and with it a `relates-to` link. */
export function removeLinkRow(article: string, relation: string, target: PageAddress): WriteResult {
  const current = readCurrent(article);
  if (isRefusal(current)) {
    return current;
  }
  const links = current.links.filter((link) => link.relation !== relation || !sameAddress(link.target, target));
  if (links.length === current.links.length) {
    return refuse("link_not_stated", `This article has no \`${relation}\` link to \`${formatAddress(target)}\`.`);
  }
  return finish(current.facts, links, current.prose, current.sources);
}

const WIKILINK = /\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|[^[\]]*)?\]\]/g;

/**
 * The wikilinks to `from` pointed at `to`, outside code fences: inside one a wikilink is code, links nothing, and is left as written. They are
 * found as the reader finds them (`wikilinksIn`), in the lines outside fences read as one text, so a label that runs onto the next line is
 * still a link renamed. A link's `type/slug` holds no space, so it lies on one line, and only that part changes.
 */
function renameWikilinks(text: string, from: PageAddress, to: PageAddress): string {
  const lines = text.split("\n");
  const fenced = fencedLines(lines);
  const readable = lines.flatMap((_, index) => (fenced[index] ? [] : [index]));
  const starts: number[] = [];
  let offset = 0;
  for (const index of readable) {
    starts.push(offset);
    offset += (lines[index] ?? "").length + 1;
  }
  const renamed = [...lines];
  const matches = [
    ...readable
      .map((index) => lines[index])
      .join("\n")
      .matchAll(WIKILINK),
  ];
  // From the last, so a change on a line leaves the columns of the ones before it where they were, and each line is found walking back once.
  let row = starts.length - 1;
  for (const match of matches.reverse()) {
    const [, type = "", slug = ""] = match;
    const address = parseAddress(`${type}/${slug}`);
    if (address === undefined || !sameAddress(address, from)) {
      continue;
    }
    const at = match.index + 2;
    while (row > 0 && (starts[row] ?? 0) > at) {
      row -= 1;
    }
    const index = readable[row] ?? 0;
    const column = at - (starts[row] ?? 0);
    const line = renamed[index] ?? "";
    renamed[index] = `${line.slice(0, column)}${formatAddress(to)}${line.slice(column + type.length + 1 + slug.length)}`;
  }
  return renamed.join("\n");
}

/**
 * Every place the article points at one page made to point at another: link rows and wikilinks, in the prose and in fact values. Two link
 * rows that become the same are one, keeping the first's place and both rows' citations.
 */
export function renameTarget(article: string, from: PageAddress, to: PageAddress): WriteResult {
  const current = readCurrent(article);
  if (isRefusal(current)) {
    return current;
  }
  const links: Link[] = [];
  const index = new Map<string, number>();
  for (const link of current.links) {
    const renamed = sameAddress(link.target, from) ? { ...link, target: to } : link;
    const at = index.get(linkIdentity(renamed)) ?? -1;
    const have = links[at];
    if (have === undefined) {
      index.set(linkIdentity(renamed), links.length);
      links.push(renamed);
    } else {
      links[at] = { ...have, citations: [...new Set([...have.citations, ...renamed.citations])] };
    }
  }
  const facts = current.facts.map(({ addition: _addition, ...fact }) => ({ ...fact, value: renameWikilinks(fact.value, from, to) }));
  return finish(facts, links, renameWikilinks(current.prose, from, to), current.sources);
}

export type { ForgetResult };

/**
 * Every sentence, row and block that cites `ref`, or leans on one that does, cut from the article, so forgetting a note takes what it said
 * with it in the same write. The rules are at the top of `forget.ts`. Never refuses and never throws: what parses is answered in canonical
 * form, and an article that no longer parses is still cut, block by block, and answered as cut.
 */
export function forgetCitation(article: string, ref: string): ForgetResult {
  return cutCitation(article, ref);
}
