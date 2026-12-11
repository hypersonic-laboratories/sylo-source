// The link pass of the second writer (`MEPEDIA_WRITER=2`), by code after the writer: writers miss 13 to 62% of the mentions they should link and leave
// links that go nowhere (measured on the team's runs). The rule is the older product's: a link the writer made stays when its page
// is one the article may link; a link to a page that is not one, to the page itself, or a second to a page already linked in the same part, is the
// words it links; and the first mention of each other page that is not yet linked is linked, once in the lead and once more after it.
//
// Nothing here calls a model, reads a store or touches a fact row, a heading or a citation: the same article and pages always give the same answer.

import { isRowLine } from "@sylo/mepedia/article";
import type { RelatedPage } from "./page-articles.ts";

/** A link as the article writes it: `[[type/slug|Label]]`, the label optional. */
const LINK = /\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/g;
/** What a mention is never searched inside: a link, or a citation. */
const PROTECTED = /(\[\[[^[\]]*\]\]|\[\^[^[\]\s]+\])/;
/** The shortest name a mention is looked for by: shorter ones are initials and common words. */
const SHORTEST_NAME = 3;
/** A letter or a digit of any script: a name is found whole, never inside a longer word. */
const WORD = /[\p{L}\p{N}]/u;

/** What the pass changed, as counts. */
export interface LinkReport {
  /** The writer's links it kept. */
  readonly kept: number;
  /** Links turned into their words: to a page that may not be linked, to the page itself, or a repeat in the same part. */
  readonly dropped: number;
  /** Mentions it linked. */
  readonly added: number;
}

/** The article with its links settled, and what that came to. */
export interface Linked {
  readonly article: string;
  readonly report: LinkReport;
}

/** Whether `index` starts a whole word match of `name` in `text`: the characters either side are not letters or digits. */
function wholeAt(text: string, index: number, name: string): boolean {
  const before = index === 0 ? "" : Array.from(text.slice(Math.max(0, index - 2), index)).pop();
  const after = text.slice(index + name.length, index + name.length + 2).codePointAt(0);
  const next = after === undefined ? "" : String.fromCodePoint(after);
  return (before === undefined || before === "" || !WORD.test(before)) && (next === "" || !WORD.test(next));
}

/** "Sylo's main user" names the person with no name of their own, not the guide page: a mention followed by it is no link. */
const OWNER_ALIAS = /^['’]s main user\b/u;

/** The line with the first whole mention of `name` outside links and citations made a link to `address`; undefined where there is none. */
function linkedOnce(line: string, name: string, address: string): string | undefined {
  const parts = line.split(PROTECTED);
  for (const [at, part] of parts.entries()) {
    if (at % 2 === 1) {
      continue;
    }
    for (let from = part.indexOf(name); from !== -1; from = part.indexOf(name, from + 1)) {
      if (wholeAt(part, from, name) && !OWNER_ALIAS.test(part.slice(from + name.length))) {
        parts[at] = `${part.slice(0, from)}[[${address}|${name}]]${part.slice(from + name.length)}`;
        return parts.join("");
      }
    }
  }
  return undefined;
}

/** Which part of an article a line is in. */
type Region = "lead" | "body" | "none";
/** The counts of a pass, while it runs. */
type Counts = { kept: number; dropped: number; added: number };

/** Which lines are the lead's, which are the rest of the prose, and which are neither (fact rows, headings, blank lines). */
function regions(lines: readonly string[]): Region[] {
  const out: Region[] = [];
  let lead: "before" | "in" | "after" = "before";
  for (const line of lines) {
    const text = line.trim();
    if (text === "" || isRowLine(line) || /^#{1,6}\s/.test(text)) {
      if (lead === "in") {
        lead = "after";
      }
      out.push("none");
      continue;
    }
    if (lead === "before") {
      lead = "in";
    }
    out.push(lead === "in" ? "lead" : "body");
  }
  return out;
}

/** What an address says when nothing else does: its slug's words (`person/ana-souza` is `ana souza`), so a dead link with no label still becomes words. */
function wordsOfAddress(address: string): string {
  return (address.split("/").pop() ?? "").replace(/[-_]+/g, " ").trim();
}

/** The links the writer made in one region, kept or turned into their words; the addresses kept are returned. */
function settle(
  lines: string[],
  where: readonly Region[],
  region: Region,
  names: ReadonlyMap<string, string>,
  own: string | undefined,
  report: Counts,
): Set<string> {
  const seen = new Set<string>();
  for (const [at, line] of lines.entries()) {
    if (where[at] !== region) {
      continue;
    }
    lines[at] = line.replace(LINK, (link, address: string, label: string | undefined, offset: number) => {
      const target = address.trim();
      const words = label?.trim() || names.get(target) || wordsOfAddress(target);
      if (target === own || !names.has(target) || seen.has(target) || words === "" || OWNER_ALIAS.test(line.slice(offset + link.length))) {
        report.dropped += 1;
        return words === "" ? link : words;
      }
      seen.add(target);
      report.kept += 1;
      return link;
    });
  }
  return seen;
}

/** The first whole mention of each page not linked yet in the region, longest names first, made a link. */
function mention(lines: string[], where: readonly Region[], region: Region, wanted: readonly (readonly [string, string])[], report: Counts): void {
  for (const [address, name] of wanted) {
    for (const [at, line] of lines.entries()) {
      if (where[at] !== region) {
        continue;
      }
      const linked = linkedOnce(line, name, address);
      if (linked !== undefined) {
        lines[at] = linked;
        report.added += 1;
        break;
      }
    }
  }
}

/**
 * The article with its links settled. `related` is every page it may link (address and name); `own` is the page's own address, never linked.
 * Names are matched whole and exactly as spelled, longest first, so "Ana Souza" is linked before "Ana".
 */
export function linkMentions(article: string, related: readonly RelatedPage[], own?: string): Linked {
  const lines = article.split("\n");
  const where = regions(lines);
  const names = new Map(related.map((page) => [page.address, page.name.trim()]));
  const report: Counts = { kept: 0, dropped: 0, added: 0 };
  for (const region of ["lead", "body"] as const) {
    const seen = settle(lines, where, region, names, own, report);
    const wanted = [...names]
      .filter(([address, name]) => address !== own && !seen.has(address) && Array.from(name).length >= SHORTEST_NAME)
      .sort(([, a], [, b]) => b.length - a.length);
    mention(lines, where, region, wanted, report);
  }
  return { article: lines.join("\n"), report };
}
