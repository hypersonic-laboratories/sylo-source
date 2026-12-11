/**
 * A reply's sources as one pill. A list or a paragraph of only links (and the separators between them) that closes the reply is a source run: each
 * link becomes a source with the site its address is at. The site is read from the address (never from the words the link was written with), so a
 * chip can never say a place the tap does not go to; the written words stay as the source's title. No word such as "Source" or "References" is
 * read: the shape of the block is.
 */
import { plural, t } from "@lingui/core/macro";

import { isWebAddress } from "@/core/links/new-tab";
import { type Block, hostOf, isTextBlock, type Span, type TextBlock } from "@/fx/markdown";

export type Source = { host: string; site: string; title: string; href: string; n: number };
export type SourceRun = { lead: string; sources: Source[] };

// a second-level public suffix is part of the registrable name (securitybrief.com.au): the site name is the label before it
const SECOND = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

/** The short name of a site: its main label, "thenewstack.io" -> "thenewstack", "news.bbc.co.uk" -> "bbc". */
export function siteName(host: string): string {
  const labels = host.replace(/^www\./u, "").split(".");
  // an address or a name ending in a dot has no main label to speak of: the host as written
  if (labels.some((l) => l === "") || /^\d+$/u.test(labels[labels.length - 1] ?? "")) return host;
  if (labels.length < 2) return host;
  const top = labels[labels.length - 1] ?? "";
  const mid = labels[labels.length - 2] ?? "";
  const at = labels.length >= 3 && top.length === 2 && SECOND.has(mid) ? labels.length - 3 : labels.length - 2;
  return labels[at] ?? host;
}

/** The links of spans that are only links and the separators between them, as sources numbered from `from`; null when other words are there or none is a link. */
function linksOnly(spans: Span[], seen: Set<string>, from: number): Source[] | null {
  const sources: Source[] = [];
  // links come as runs of spans with one address; the words between them must be only separators
  for (let i = 0; i < spans.length; ) {
    const span = spans[i] as Span;
    if (span.href === undefined) {
      if (span.text.replace(/[\s,;·|&–—-]+/gu, "") !== "") return null;
      i++;
      continue;
    }
    const href = span.href;
    let title = "";
    while (i < spans.length && spans[i]?.href === href) title += spans[i++]?.text ?? "";
    const host = hostOf(href);
    if (host === undefined) return null;
    if (seen.has(addressKey(href))) continue;
    seen.add(addressKey(href));
    sources.push({ host, site: siteName(host), title: title.trim(), href, n: from + sources.length + 1 });
  }
  return sources.length === 0 ? null : sources;
}

const capital = (word: string) => word.replace(/^./u, (c) => c.toUpperCase());

/** The links of one list item or one paragraph of only links, else null. */
function listLinks(b: Block, seen: Set<string>, from: number): Source[] | null {
  if (!isTextBlock(b) || b.kind === "h" || (b.kind === "li" && b.task === true) || (b.kind === "p" && b.quote)) return null;
  return linksOnly(b.spans, seen, from);
}

export type SourceGroup = { run: SourceRun; start: number; end: number };

/**
 * The source run of a whole reply, with the blocks it takes (start to end, end excluded): the links-only list or paragraph that closes the reply.
 * Nothing while it streams.
 */
export function sourceGroups(blocks: Block[], streaming: boolean): SourceGroup[] {
  if (streaming) return [];
  const groups: SourceGroup[] = [];
  let start = blocks.length;
  const seen = new Set<string>();
  const tail: Source[] = [];
  while (start > 0) {
    const b = blocks[start - 1] as Block;
    if (b.kind !== "li") break;
    const found = listLinks(b, new Set(), 0);
    if (found === null) break;
    start--;
  }
  if (start === blocks.length && blocks.length > 0) {
    const last = blocks[blocks.length - 1] as Block;
    if (last.kind === "p" && listLinks(last, new Set(), 0) !== null) start = blocks.length - 1;
  }
  for (let i = start; i < blocks.length; i++) tail.push(...(listLinks(blocks[i] as Block, seen, tail.length) ?? []));
  // a closing paragraph or list of only links is the pill, one link or more: the shape is read, never a word
  if (start > 0 && start < blocks.length && tail.length >= 1) groups.push({ run: { lead: "Sources", sources: tail }, start, end: blocks.length });
  return groups.sort((x, y) => x.start - y.start);
}

/** A page's address as a source is told apart by it: the scheme, `www.`, a trailing slash and the fragment do not count. */
export function addressKey(href: string): string {
  try {
    const url = new URL(href);
    return `${url.hostname.toLowerCase().replace(/^www\./u, "")}${url.port === "" ? "" : `:${url.port}`}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
  } catch {
    return href;
  }
}

const folded = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The last words of a page's path, "/en/download" -> "Download", "/docs/getting-started.html" -> "Getting started"; "" for a path with none. */
function pathWords(href: string): string {
  try {
    const last =
      new URL(href).pathname
        .split("/")
        .filter((part) => part !== "")
        .pop() ?? "";
    const words = decodeURIComponent(last)
      .replace(/\.[a-z0-9]{1,5}$/iu, "")
      .replace(/[-_+]+/gu, " ")
      .trim();
    return words === "" || /^\d+$/u.test(words) ? "" : capital(words);
  } catch {
    return "";
  }
}

export type SourceRow = { title: string; sub: string };

/**
 * The two lines of a source's row: its title and the host the tap goes to. A title that only repeats the site ("nodejs", "nodejs.org", "www.nodejs.org") says nothing the host does not,
 * so the host is the first line and the second is the page's own words from its path, or nothing.
 */
export function sourceRowLines(s: Source): SourceRow {
  const same = [s.host, s.site, s.host.replace(/^www\./u, "")].map(folded);
  if (s.title === "" || same.includes(folded(s.title))) {
    const words = pathWords(s.href);
    return { title: s.host, sub: folded(words) === folded(s.host) ? "" : words };
  }
  return { title: s.title, sub: s.host };
}

/** The rows of a run's list: no row has two lines that read the same, and no two rows read alike (the second line then tells the pages apart by their path). */
export function sourceRows(sources: Source[]): SourceRow[] {
  const rows = sources.map(sourceRowLines);
  const key = (r: SourceRow) => `${folded(r.title)}|${folded(r.sub)}`;
  const count = new Map<string, number>();
  for (const r of rows) count.set(key(r), (count.get(key(r)) ?? 0) + 1);
  return rows.map((r, i) => {
    if ((count.get(key(r)) ?? 0) < 2) return r;
    const path = pathWords(sources[i]?.href ?? "") || (sources[i]?.href ?? "").replace(/^https?:\/\/(?:www\.)?/iu, "");
    return { title: r.title, sub: folded(path) === folded(r.title) ? (sources[i]?.href ?? "").replace(/^https?:\/\/(?:www\.)?/iu, "") : path };
  });
}

/** What a source is called to a screen reader: its row's two lines. */
export function sourceLabel(s: Source): string {
  const row = sourceRowLines(s);
  return row.sub === "" ? row.title : `${row.title}, ${row.sub}`;
}

/** The pill's label to a screen reader: "4 sources". */
export function pillLabel(run: SourceRun): string {
  return plural(run.sources.length, { one: "# source", other: "# sources" });
}

/** Whether the pill opens a list of its sources: every run does, one source too (a lone chip would read differently at the end of each reply). */
export const opensList = (run: SourceRun): boolean => run.sources.length > 0;

/** The pill's words, "Sources · 4"; one source reads "Sources · 1". */
export function pillText(run: SourceRun): string {
  const n = run.sources.length;
  return t`Sources · ${n}`;
}

// ---- the lift: no link is drawn inside a reply's words ----

type Run = { from: number; to: number; href: string; words: string };

/** The runs of consecutive spans sharing an address, for the addresses that open as web pages (others are not sources and stay as they are). */
function linkRuns(spans: Span[]): Run[] {
  const runs: Run[] = [];
  for (let i = 0; i < spans.length; ) {
    const href = spans[i]?.href;
    if (href === undefined) {
      i++;
      continue;
    }
    let to = i;
    let words = "";
    while (to < spans.length && spans[to]?.href === href) words += spans[to++]?.text ?? "";
    if (isWebAddress(href)) runs.push({ from: i, to, href, words });
    i = to;
  }
  return runs;
}

/** Whether the spans from `from` up to `to` (end excluded) are only the marks between sources: spaces, commas, "and". */
function onlySeparators(spans: Span[], from: number, to: number): boolean {
  const between = spans
    .slice(from, to)
    .map((x) => x.text)
    .join("");
  return between.replace(/[\s,;·|&–—-]+/gu, "") === "";
}

export type Lifted = { block: TextBlock | null; found: { href: string; title: string; host: string }[] };
const lifted = new WeakMap<TextBlock, Lifted>();

/**
 * One block with its web links taken out of the words: a link is drawn as its own words, so no word is ever lost, and the one thing removed is a parenthesis that holds nothing but links
 * (and the marks between them), whole, with its brackets and the space before it. The pages the links named are returned for the pill. Memoized per block, so a streamed reply's finished
 * blocks are the same objects each time.
 */
export function liftBlock(b: TextBlock): Lifted {
  const known = lifted.get(b);
  if (known !== undefined) return known;
  const runs = linkRuns(b.spans);
  let out: Lifted;
  if (runs.length === 0) out = { block: b, found: [] };
  else {
    const spans = b.spans.map((x) => ({ ...x }));
    const found: Lifted["found"] = [];
    const drop = new Set<number>();
    for (let g = 0; g < runs.length; ) {
      // the runs that follow each other with only separators between them: one parenthesis may hold them all
      let last = g;
      while (last + 1 < runs.length && onlySeparators(spans, (runs[last] as Run).to, (runs[last + 1] as Run).from)) last++;
      const first = runs[g] as Run;
      const end = runs[last] as Run;
      const opens = spans
        .slice(0, first.from)
        .map((x) => x.text)
        .join("")
        .trimEnd()
        .endsWith("(");
      const closes = spans
        .slice(end.to)
        .map((x) => x.text)
        .join("")
        .trimStart()
        .startsWith(")");
      for (let k = g; k <= last; k++) {
        const r = runs[k] as Run;
        found.push({ href: r.href, title: r.words.trim(), host: hostOf(r.href) ?? r.href });
        if (!(opens && closes)) for (let i = r.from; i < r.to; i++) spans[i] = { ...(spans[i] as Span), href: undefined };
      }
      if (opens && closes) {
        for (let i = first.from; i < end.to; i++) drop.add(i);
        // the brackets go with it: the "(" and the space before it, the ")" after
        for (let k = first.from - 1; k >= 0; k--) {
          const x = spans[k] as Span;
          if (drop.has(k) || x.text.trim() === "") continue;
          spans[k] = { ...x, text: x.text.trimEnd().slice(0, -1).trimEnd() };
          break;
        }
        for (let k = end.to; k < spans.length; k++) {
          const x = spans[k] as Span;
          if (x.text.trim() === "") continue;
          spans[k] = { ...x, text: x.text.trimStart().slice(1) };
          break;
        }
      }
      g = last + 1;
    }
    const spansOut = spans.filter((_, i) => !drop.has(i));
    const text = spansOut.map((x) => x.text).join("");
    out =
      text.trim() === "" || /^\s*[:\-•*]*\s*$/u.test(text)
        ? { block: null, found }
        : { block: { ...b, spans: spansOut, length: text.length } as TextBlock, found };
  }
  lifted.set(b, out);
  return out;
}

export type Lift = { blocks: Block[]; from: number[]; run: SourceRun | null };

/**
 * A reply's blocks with its closing list or paragraph of only links taken out: the sources it cites, in order and one each, are returned as one run
 * for the pill under the whole message (null: none). Links in the words stay links, never lifted. `from` is each block's index in `blocks`;
 * no word of the reply is read for a heading.
 */
export function liftSources(blocks: Block[], _streaming = false): Lift {
  const groups = sourceGroups(blocks, false);
  const out: Block[] = [];
  const from: number[] = [];
  const seen = new Set<string>();
  const sources: Source[] = [];
  const add = (href: string, title: string, host: string) => {
    if (seen.has(addressKey(href))) return;
    seen.add(addressKey(href));
    sources.push({ host, site: siteName(host), title, href, n: sources.length + 1 });
  };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i] as Block;
    const group = groups.find((g) => i >= g.start && i < g.end);
    if (group !== undefined) {
      if (i === group.start) for (const s of group.run.sources) add(s.href, s.title, s.host);
      continue;
    }
    // a link in the words is the person's to follow where it stands: only the closing links-only list or paragraph makes the pill
    out.push(b);
    from.push(i);
  }
  return { blocks: out, from, run: sources.length === 0 ? null : { lead: "Sources", sources } };
}

/** The end of streamed words with a link still arriving (`[label` or `[label](addr`, and the bracket before it): held back until it is whole. */
export function holdBackLink(words: string): string {
  const m = /\(?\s*\[[^\]\n]{0,160}(?:\]\([^)\s]{0,400})?$/u.exec(words);
  return m === null ? words : words.slice(0, m.index).trimEnd();
}
