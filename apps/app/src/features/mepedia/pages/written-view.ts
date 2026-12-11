/**
 * What a page's screens draw of its written article (./source `WrittenArticle`), worked out from the article as the store reads it and
 * from nothing else: the lead and the sections as blocks of prose with their links and citations, the infobox's rows from the article's
 * facts, the references its citations make, what of the page is the person's own, and every word of the person's edit and its answers.
 *
 *   const view = writtenView(page, pages, source, { note, messageAt, notesWhole }, now, name);   // undefined for a page with no article
 *   standingWords(standing)          // what stands where the article is being read, or couldn't be
 *   editWords, refusalOf(doing, draft), insertCitation(text, at, note)
 *
 * The rules it keeps, each tested (./written-view.test.ts):
 * - Nothing is drawn that the article doesn't say. Rows come from its facts alone, in its order (the one that says what the subject is to
 *   the person first, as the parser marks it); a link to a page not drawn here is plain words; an uncited sentence carries no number.
 * - Sources are numbered in the order the parser lists the article's citations (rows first, then the prose, each once), a number to each
 *   distinct origin: every source of every fact a citation names (not only the first), and the message a `[^t<seq>]` names. Facts that came
 *   from one conversation or import share its number, so the list never says again what the facts say. A fact's footnote is the numbers of
 *   its origins ("[1][2]"). A fact with no source is no source: it has no number, and no row. A number means the same on the phone, the
 *   wide web and in the box.
 * - A source's row says what it is and where from (the same words as the Sources list, ../sources/view `sourceRow`) and opens that source.
 *   Nothing opens that can't.
 * - A web page cited (an About your Sylo read, `[^w1]`) names its title and site, as the article's row keeps them, and opens its address
 *   only after asking; the references put what is from the web apart from the person's own, under "From the web".
 * - Each part is drawn only where the source has it (`infobox`, `citations`); a page without an article has no view at all.
 *
 * Pure: the same page, pages and clock always read the same.
 */

import { plural, t } from "@lingui/core/macro";
import type { WebSource } from "@sylo/mepedia/article";
import { type BoxRow, formatDate, infoboxView, parseDate, type TemplateKind } from "@sylo/mepedia/infobox";
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import { citationsIn } from "@sylo/mepedia/sentences";
import type { ListedSource } from "@sylo/protocol/client/frames";
import { dayWords } from "../../things/time";
import { SEPARATOR, sourceEmoji, sourceRow, type ThreadTitle } from "../sources/view";
import { YOU } from "../types";
import { ago, factWords, noteCount } from "../words";
import { noteOf } from "./cited";
import type { ArticleDoing, ArticleRead, PageEntry, PagesSource, WrittenArticle, WrittenStanding } from "./source";
import { wikilinkWords } from "./written";

/** A run of prose: plain, bold, a link to a page drawn here, or a citation's number (`refs`: the citations it stands for, as written, `n12`). */
export type WrittenRun = { text: string; bold?: boolean; page?: string; cite?: number; refs?: string[] };

/** A block of an article's prose, as Markdown writes it: a paragraph, a list item, a heading under a section, a quote, or code. */
export type WrittenBlock =
  | { kind: "para"; runs: WrittenRun[] }
  | { kind: "item"; depth: number; mark: string; runs: WrittenRun[] }
  | { kind: "heading"; runs: WrittenRun[] }
  | { kind: "quote"; runs: WrittenRun[] }
  | { kind: "code"; text: string };

/** A row of the article's infobox: a fact's label, its value, when it held, the numbers of what it cites and the notes (`facts`) it rests on. */
export type WrittenBoxRow = {
  key: string;
  label: string;
  runs: WrittenRun[];
  when?: string;
  cites: number[];
  facts?: string[];
  callout: boolean;
  said: string;
};

/** A reference: what the citation is, in words, and where pressing it goes, where it can go anywhere. A fact's footnote opens the fact and has none. */
export type WrittenRef = {
  n: number;
  /** The citation as written (`n12`, `t40`): the first that stands for this origin. */
  ref: string;
  /** What the source is called ("Main chat", "Side chat · Lisbon trip", "Sylo guide"): no emoji, which is `emoji`'s. */
  words: string;
  /** What the person said, where the source is a message of theirs: the row leads with it and `words` goes under it. */
  quote?: string;
  /** The source's emoji, the same as everywhere else a source is drawn. */
  emoji: string;
  /** Under the words, in pieces: what kind of source, when, and how many of the page's facts rest on it. */
  pieces: string[];
  /** `pieces` as one line. */
  detail?: string;
  label: string;
  hint?: string;
  /** A web page: its address, opened only after the person says so, and its site. */
  web?: { url: string; site: string };
  /** A source the cited facts came from (a conversation, an import): its id, which opens its own screen. Absent for a deleted one, which opens nothing. */
  source?: string;
  /** A message of the person's the article cites that this device's sources list doesn't hold as a source: its seq in the main chat. */
  message?: number;
  /** An origin of the page's facts that no footnote of a message or a page stands for: listed with no number (`n` only keeps its place). */
  plain?: true;
};

/** References in groups: the person's own (notes and messages) first, untitled, then what is from the web, under its title. */
export type WrittenRefGroup = { title?: string; rows: WrittenRef[] };

export type WrittenView = {
  lead: WrittenBlock[];
  sections: { title: string; blocks: WrittenBlock[] }[];
  /** `infobox`: the box's rows, the article's facts; `hidden` are the private ones, out of sight until shown. Absent where the article states none. */
  box?: { title: string; rows: WrittenBoxRow[]; hidden: WrittenBoxRow[] };
  /** `citations`: the references, every one in number order, and in their groups. Absent where the article cites nothing. */
  refs?: { title: string; rows: WrittenRef[]; groups: WrittenRefGroup[] /** Said under the list where private facts are left out of it. */; leftOut?: string };
  /** The footnote number of each fact the article cites (note id -> its number), where it numbers its citations: the chooser between a sentence's facts lists them by it. */
  marks?: Record<string, number>;
  /** The line at the article's very end, as an encyclopedia's "This page was last edited": when it last changed, no byline. */
  meta: string;
  /** What of the page the person wrote, where anything is (the counts your Sylo keeps; no word of what was proposed). */
  yours?: { text: string; label: string };
  /** The article as kept no longer reads whole (a later change of the grammar): said once, over what still reads. */
  unreadable?: string;
  /** `infobox`: about the page itself. */
  about?: { title: string; rows: { label: string; value: string }[] };
};

/** What a page's references read of the notes and the conversation this device holds. */
export type WrittenContext = {
  /** A note by its id, as the list holds it now, and where it came from, the first being where it was first learned. */
  note: (id: string) => { text: string; at: number; sources?: readonly { readonly source: string }[]; sensitive?: boolean } | undefined;
  /** The ids of the facts the page lists (its Facts section): where it has them, the Sources section is every origin of those, not only of the facts the article cites. */
  pageNoteIds?: readonly string[];
  /** A source by its id, as the sources list holds it: absent while it is read, or where this build has none. */
  source?: (id: string) => ListedSource | undefined;
  /** The source the sources list holds for the person's message `seq` of the main chat, where it holds one. */
  messageSource?: (seq: number) => ListedSource | undefined;
  /** The title of a side chat by its thread id, where this device holds it. */
  threadTitle?: ThreadTitle;
  /** The person's own words by source (../sources/use-source-quotes): a message's row leads with them, as it does in the Sources list. */
  quotes?: ReadonlyMap<string, string>;
  /** When the person's message `seq` was sent, where this device holds it. */
  messageAt: (seq: number) => number | undefined;
  /** Every note has been read: a note not held is not kept. */
  notesWhole: boolean;
};

type HeldNote = { text: string; at: number; sources?: readonly { readonly source: string; readonly quote?: string }[]; sensitive?: boolean };
const contexts = new WeakMap<object, { byId: Map<string, HeldNote> }>();

/** What references read of the notes a list holds (`lines`, every one read where `whole`) and of the conversation (`messageAt`). */
export function contextOf(
  lines: readonly {
    readonly id: string;
    readonly text: string;
    readonly at: number;
    readonly sources?: readonly { readonly source: string; readonly quote?: string }[];
    readonly sensitive?: boolean;
  }[],
  whole: boolean,
  messageAt: ((seq: number) => number | undefined) | undefined,
  source?: (id: string) => ListedSource | undefined,
  more: {
    messageSource?: (seq: number) => ListedSource | undefined;
    threadTitle?: ThreadTitle;
    quotes?: ReadonlyMap<string, string>;
    pageNoteIds?: readonly string[];
  } = {},
): WrittenContext {
  let held = contexts.get(lines);
  if (held === undefined) {
    held = {
      byId: new Map(
        lines.map((line) => [
          line.id,
          {
            text: line.text,
            at: line.at,
            ...(line.sources === undefined ? {} : { sources: line.sources }),
            ...(line.sensitive === undefined ? {} : { sensitive: line.sensitive }),
          },
        ]),
      ),
    };
    contexts.set(lines, held);
  }
  const { byId } = held;
  return {
    note: (id) => byId.get(id),
    messageAt: messageAt ?? (() => undefined),
    notesWhole: whole,
    ...(source === undefined ? {} : { source }),
    ...(more.messageSource === undefined ? {} : { messageSource: more.messageSource }),
    ...(more.threadTitle === undefined ? {} : { threadTitle: more.threadTitle }),
    ...(more.quotes === undefined ? {} : { quotes: more.quotes }),
    ...(more.pageNoteIds === undefined ? {} : { pageNoteIds: more.pageNoteIds }),
  };
}

/** The ids of every source the notes a page cites, or lists, came from, all of each note's: what a screen asks the sources list to name. */
export function citedSourceIds(
  written: Pick<WrittenArticle, "derived"> | undefined,
  note: WrittenContext["note"],
  pageNoteIds: readonly string[] = [],
): string[] {
  const ids = new Set<string>();
  const ofNote = (id: string) => {
    for (const from of note(id)?.sources ?? []) ids.add(from.source);
  };
  for (const ref of written?.derived.citations ?? []) if (ref[0] === "n") ofNote(ref.slice(1));
  for (const id of pageNoteIds) ofNote(id);
  return [...ids];
}

/** The origins of the facts a page lists (not the private ones, whose words a source's row could give away), in order: `s:<id>`. */
function listedOrigins(context: WrittenContext): Set<string> {
  const keys = new Set<string>();
  for (const id of context.pageNoteIds ?? []) {
    const held = context.note(id);
    if (held === undefined || held.sensitive === true) continue;
    for (const from of held.sources ?? []) keys.add(`s:${from.source}`);
  }
  return keys;
}

// ───────────────────────────────────────────── prose

/** The names of the other pages, for the plain words of an article that name one: a page named twice is not guessed at. */
export type Mentions = { readonly byName: ReadonlyMap<string, string>; readonly find: RegExp };

/**
 * The names of `pages` other than `page`, and the person's own (`person`, once they have said it: their page is drawn under "You" before), as the
 * words of an article may mention them: each page of a name only one page has. None where no other page has a name to find.
 */
export function mentionsOf(page: Pick<PageEntry, "id">, pages: readonly Pick<PageEntry, "id" | "name">[], person = ""): Mentions | undefined {
  const byName = new Map<string, string>();
  const twice = new Set<string>();
  for (const other of pages) {
    const name = other.name.trim();
    if (other.id === YOU || other.id === page.id || name.length < 3) continue;
    if (byName.has(name)) twice.add(name);
    byName.set(name, other.id);
  }
  for (const name of twice) byName.delete(name);
  // the person's own name is their page's, once they have said it
  const you = person.trim();
  if (page.id !== YOU && you.length >= 3 && !byName.has(you) && !twice.has(you)) byName.set(you, YOU);
  if (byName.size === 0) return undefined;
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return { byName, find: new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "gu") };
}

const INLINE = /\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|([^[\]]*))?\]\]|\[\^([^[\]\s]+)\]|\*\*([^*\n]+)\*\*/g;

/**
 * What one article has linked so far and what is left to bold, shared by its lead and its sections (Wikipedia's rules, MOS:REPEATLINK and MOS:BOLDTITLE):
 * a page is linked where it is first mentioned and once more at its first mention in a later part, never again; the page itself is never linked; and
 * the page's own title is bold where the lead first says it, in the words the lead uses, never one put in.
 */
export type Linking = {
  /** The part being drawn: 0 for the lead, 1 for the first section, and so on. */
  section: number;
  /** The part each linked page was first linked in. */
  readonly first: Map<string, number>;
  /** The pages linked a second time, in a later part. */
  readonly again: Set<string>;
  /** The page itself: it is never linked. */
  readonly self: string | undefined;
  /** The page's title, as the lead says it; undefined once it is bold or when the page has none to find. */
  title: RegExp | undefined;
};

/** The words a lead says a title with: the title without a disambiguating tail, "Sylo (Product)" as "Sylo". */
export function titleWords(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim();
}

/** A fresh account of the links of one article: of `self`, whose `title` is bold where the lead first says it (3+ letters, as a mention is). */
export function newLinking(self?: string, title = ""): Linking {
  const words = titleWords(title);
  return {
    section: 0,
    first: new Map(),
    again: new Set(),
    self,
    title: words.length >= 3 ? new RegExp(`(?<![\\p{L}\\p{N}])${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u") : undefined,
  };
}

/** Whether a link to `page` may stand here: at its first mention, and once more at the first after that in a later part; the page itself never. */
function mayLink(linking: Linking, page: string): boolean {
  if (page === linking.self) return false;
  const was = linking.first.get(page);
  if (was === undefined) {
    linking.first.set(page, linking.section);
    return true;
  }
  if (linking.section > was && !linking.again.has(page)) {
    linking.again.add(page);
    return true;
  }
  return false;
}

/**
 * One line of prose as runs: its wikilinks (a link where the page is drawn), its citations (their numbers) and its bold. With `now`, a date the
 * model wrote in it ("born 12 May 1990", "October 20, 2026") is said the app's way, as a fact's words are (`factWords`). A page its words
 * name is a link where they first do (`Linking`): `linking` is the article's, shared by every line of it; without one the line stands alone.
 * `false` draws no link at all, as a heading is (MOS:LINKSTYLE).
 */
export function runsOf(
  prose: string,
  written: Pick<WrittenArticle, "targets">,
  numberOf: (ref: string) => readonly number[] | undefined,
  now?: number,
  mentions?: Mentions,
  linking: Linking | false = newLinking(),
): WrittenRun[] {
  const text = now === undefined ? prose : factWords(prose, now);
  const runs: WrittenRun[] = [];
  const joined = (words: string) => {
    if (words === "") return;
    const last = runs.at(-1);
    if (last !== undefined && last.page === undefined && last.cite === undefined && !last.bold) last.text += words;
    else runs.push({ text: words });
  };
  // a page the words name is a link where they first do (as an encyclopedia links a name once), and the page's own title is bold where the lead first says it
  const linkMentions = (words: string) => {
    if (mentions === undefined || linking === false) return joined(words);
    let from = 0;
    for (const found of words.matchAll(mentions.find)) {
      const id = mentions.byName.get(found[0]);
      if (id === undefined || !mayLink(linking, id)) continue;
      joined(words.slice(from, found.index));
      runs.push({ text: found[0], page: id });
      from = found.index + found[0].length;
    }
    joined(words.slice(from));
  };
  const plain = (words: string) => {
    const title = linking !== false && linking.section === 0 ? linking.title : undefined;
    const found = title === undefined || linking === false ? null : title.exec(words);
    if (found === null || linking === false) return linkMentions(words);
    linking.title = undefined;
    linkMentions(words.slice(0, found.index));
    runs.push({ text: found[0], bold: true });
    linkMentions(words.slice(found.index + found[0].length));
  };
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    plain(text.slice(at, match.index));
    at = match.index + match[0].length;
    const [, type, slug, label, ref, bold] = match;
    if (ref !== undefined) {
      // two facts of one source side by side are one mark, standing for both
      for (const n of numberOf(ref) ?? []) {
        const last = runs.at(-1);
        if (last?.cite === n) last.refs?.push(ref);
        else runs.push({ text: `[${n}]`, cite: n, refs: [ref] });
      }
    } else if (bold !== undefined) {
      // a title the writer made bold is bold already
      if (linking !== false && linking.section === 0 && linking.title?.test(bold) === true) linking.title = undefined;
      runs.push({ text: bold, bold: true });
    } else if (type !== undefined && slug !== undefined) {
      const words = wikilinkWords({ type: type as never, slug }, label);
      const page = written.targets.get(`${type}/${slug}`);
      if (page === undefined || linking === false || !mayLink(linking, page)) plain(words);
      else runs.push({ text: words, page });
    }
  }
  plain(text.slice(at));
  return runs;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

/** Prose as blocks: paragraphs (lines joined), list items with their depth, headings under a section, quotes, and fenced code whole. */
export function blocksOf(
  prose: string,
  written: Pick<WrittenArticle, "targets">,
  numberOf: (ref: string) => readonly number[] | undefined,
  now?: number,
  mentions?: Mentions,
  linking: Linking = newLinking(),
): WrittenBlock[] {
  const blocks: WrittenBlock[] = [];
  const lines = prose.split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "para", runs: runsOf(para.join(" "), written, numberOf, now, mentions, linking) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const fence = FENCE.exec(line);
    if (fence !== null) {
      flush();
      const close = fence[1] ?? "```";
      const code: string[] = [];
      for (i += 1; i < lines.length && !(lines[i] ?? "").trim().startsWith(close); i++) code.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    const heading = HEADING.exec(line.trim());
    const item = ITEM.exec(line);
    const quote = QUOTE.exec(line);
    if (heading !== null) {
      flush();
      blocks.push({ kind: "heading", runs: runsOf(heading[1] ?? "", written, numberOf, now, undefined, false) });
    } else if (item !== null) {
      flush();
      const ordered = /^\d/.test(item[2] ?? "");
      blocks.push({
        kind: "item",
        depth: Math.min(3, Math.floor((item[1] ?? "").replace(/\t/g, "  ").length / 2)),
        mark: ordered ? (item[2] ?? "") : "•",
        runs: runsOf(item[3] ?? "", written, numberOf, now, mentions, linking),
      });
    } else if (quote !== null) {
      flush();
      blocks.push({ kind: "quote", runs: runsOf(quote[1] ?? "", written, numberOf, now, mentions, linking) });
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** What a screen reader hears for citation `n`. */
export function referenceLabel(n: number): string {
  return `Source ${n}`;
}

/** What a list of runs reads as, aloud and in a label: citations as "source 2". */
export function runsSaid(runs: readonly WrittenRun[]): string {
  return runs
    .map((run) => (run.cite === undefined ? run.text : ` reference ${run.cite}`))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

// ───────────────────────────────────────────── the box, the references

/** A note's id, as a citation names one (`[^n12]`), and a message's place in the conversation (`[^t40]`). */
const NOTE_ID = /^[1-9][0-9]{0,14}$/;
const MESSAGE_SEQ = /^(?:0|[1-9][0-9]{0,14})$/;

/** A span's end as a reader says it: "2024", "Aug 2024", "Aug 3, 2024". */
export function spanDate(date: string): string {
  const parts = parseDate(date);
  return parts === undefined ? date : formatDate(parts);
}

/** When a fact held, as its row's span says: "since Aug 2024", "until 2025", "2019 to 2022". */
export function spanWords(from: string | undefined, to: string | undefined): string | undefined {
  if (from !== undefined && to !== undefined) {
    const start = spanDate(from);
    const end = spanDate(to);
    return t`${start} to ${end}`;
  }
  if (from !== undefined) {
    const start = spanDate(from);
    return t`since ${start}`;
  }
  if (to !== undefined) {
    const end = spanDate(to);
    return t`until ${end}`;
  }
  return undefined;
}

/** A web page cited, as the article's row keeps it: its title and site, and its address to open after asking. */
function webReference(ref: string, n: number, source: WebSource): WrittenRef {
  return {
    n,
    ref,
    words: source.title,
    emoji: "🌐",
    pieces: [source.site],
    detail: source.site,
    label: t`Source ${n}. From the web: ${{ title: source.title }}, ${{ site: source.site }}`,
    hint: t`Opens ${{ site: source.site }}, after asking`,
    web: { url: source.url, site: source.site },
  };
}

/** A citation the article holds that names no fact and no message (a later grammar's, or a corrupt one): a row that says so and opens nothing. */
function unfollowedReference(ref: string, n: number): WrittenRef {
  const words = t`A citation this page can’t follow`;
  return { n, ref, words, emoji: "📎", pieces: [], label: t`Source ${n}. ${words}` };
}

/** A message of the person's the sources list holds no source for: the main chat's, said by its day where this device holds the message, and opening it in Chat. */
function messageReference(ref: string, n: number, seq: number, context: WrittenContext, now: number): WrittenRef {
  const at = context.messageAt(seq);
  const words = t`Main chat`;
  const pieces = at === undefined ? [t`Message`] : [t`Message`, dayWords(at, now)];
  const detail = pieces.join(SEPARATOR);
  return { n, ref, words, emoji: sourceEmoji("message"), pieces, detail, label: t`Source ${n}. ${words}. ${detail}`, message: seq };
}

/**
 * What a citation is numbered as, as a key: `f:<id>` for a fact that has a source (each fact is its own footnote), `s:<id>` for the source a
 * message `[^t<seq>]` is held as, else `m:<seq>`; a web page or a citation not followed is its own key. A fact with no source, or not read
 * yet, has no number: it is not a source, and the page's Also noted holds it.
 */
function keysOf(ref: string, context: WrittenContext): string[] {
  const id = ref.slice(1);
  switch (ref[0]) {
    case "n":
      // a fact is its own footnote, so two sentences resting on two facts of one source read [1] and [2], and each opens its own fact
      return NOTE_ID.test(id) ? ((context.note(id)?.sources?.length ?? 0) > 0 ? [`f:${id}`] : []) : [ref];
    case "t": {
      if (!MESSAGE_SEQ.test(id)) return [ref];
      const held = context.messageSource?.(Number(id));
      return [held === undefined ? `m:${id}` : `s:${held.source}`];
    }
    default:
      return [ref];
  }
}

/** One source as a row: what it is and where from, the same words as the Sources list says, opening its own screen. A source not read yet says only "Source". */
function sourceReference(id: string, ref: string, n: number, source: ListedSource | undefined, context: WrittenContext, now: number): WrittenRef {
  if (source === undefined)
    return { n, ref, words: t`Source`, emoji: sourceEmoji("file"), pieces: [], label: t`Source ${n}. Source`, hint: t`Opens this source`, source: id };
  // all the facts the source gave, the number the Sources list says too
  const row = sourceRow(source, now, { threadTitle: context.threadTitle, quotes: context.quotes });
  // a deleted source is read and goes nowhere: no id and no hint, so its row draws no chevron and is no button
  const words = row.title;
  const quote = row.quote === undefined ? {} : { quote: row.quote };
  if (row.deleted) return { n, ref, words, ...quote, emoji: row.emoji, pieces: row.pieces, detail: row.detail, label: t`Source ${n}. ${{ label: row.label }}` };
  return {
    n,
    ref,
    words,
    ...quote,
    emoji: row.emoji,
    pieces: row.pieces,
    detail: row.detail,
    label: t`Source ${n}. ${{ label: row.label }}`,
    hint: t`Opens this source`,
    source: id,
  };
}

// ───────────────────────────────────────────── the view

/** When the page last changed, in a few words. No byline: who changed what is in the page's history, and an encyclopedia page has none. */
function metaOf(read: ArticleRead, now: number): string {
  const when = ago(read.at, now);
  return t`Last updated ${when}`;
}

/** What of the page is the person's, as the counts your Sylo keeps say: no key of which parts, so a count. */
function yoursOf(read: ArticleRead, name: string): WrittenView["yours"] {
  if (read.pins === 0 && read.conflicts === 0) return undefined;
  const parts = read.pins === 0 ? "" : plural(read.pins, { one: `One part of this page is yours.`, other: `# parts of this page are yours.` });
  const held =
    read.conflicts === 0
      ? ""
      : plural(read.conflicts, {
          one: ` Once, ${name} kept to your words where it would have written others.`,
          other: ` # times, ${name} kept to your words where it would have written others.`,
        });
  const text = `${parts}${held}`.trim();
  return { text, label: t`${text} You wrote them, so ${name} keeps your words there until you change them.` };
}

export function writtenView(
  page: PageEntry,
  pages: readonly PageEntry[],
  source: Pick<PagesSource, "has">,
  context: WrittenContext,
  now: number,
  name: string,
  person = "",
): WrittenView | undefined {
  const written = page.article;
  const { has } = source;
  if (written === undefined || !(has.lead || has.infobox || has.citations)) return undefined;
  const { derived, read } = written;
  // numbered in the order the parser lists the citations (rows first, then the prose), a number to each fact, message or web page it cites
  const order = new Map<string, number>();
  const keys = new Map(derived.citations.map((ref) => [ref, keysOf(ref, context)]));
  for (const ref of derived.citations) for (const key of keys.get(ref) ?? []) if (!order.has(key)) order.set(key, order.size + 1);
  // the Sources section also lists the origin of every fact the page lists, numbered by no footnote: after the ones the article cites
  const listed = listedOrigins(context);
  const numbers = new Map(derived.citations.map((ref) => [ref, (keys.get(ref) ?? []).map((key) => order.get(key) ?? 0).sort((a, b) => a - b)]));
  const numberOf = (ref: string): readonly number[] | undefined => (has.citations ? numbers.get(ref) : undefined);
  const mentions = mentionsOf(page, pages, person);
  // one account of the links for the whole article: the lead, then each section in turn
  const linking = newLinking(page.id, page.name);
  const view: WrittenView = {
    lead: has.lead ? blocksOf(derived.lead, written, numberOf, now, mentions, linking) : [],
    sections: has.lead
      ? derived.sections.map((section) => {
          linking.section += 1;
          return { title: section.title, blocks: blocksOf(section.text, written, numberOf, now, mentions, linking) };
        })
      : [],
    meta: metaOf(read, now),
  };
  if (has.citations) {
    const marks: Record<string, number> = {};
    for (const [key, n] of order) if (key.startsWith("f:")) marks[key.slice(2)] = n;
    view.marks = marks;
  }
  const yours = yoursOf(read, name);
  if (yours) view.yours = yours;
  if (!derived.ok && derived.problems.some((problem) => problem.kind === "refusal"))
    view.unreadable = t`Part of this page doesn’t read as the page’s grammar, so it may not all show here.`;
  if (has.infobox && derived.infobox.length) {
    const facts = new Map(derived.facts.map((fact) => [fact.predicate, fact]));
    const rowOf = (row: BoxRow): WrittenBoxRow => {
      const runs = runsOf(row.value, written, numberOf, undefined, mentions);
      const cites = [...new Set((facts.get(row.key)?.citations ?? []).flatMap((ref) => numberOf(ref) ?? []))].sort((a, b) => a - b);
      const noted = [...new Set((facts.get(row.key)?.citations ?? []).flatMap((ref) => noteOf(ref) ?? []))];
      const said = [row.label, runsSaid(runs), row.when, ...cites.map((n) => `footnote ${n}`)].filter((each) => each !== undefined && each !== "").join(". ");
      return {
        key: row.key,
        label: row.label,
        runs,
        cites,
        facts: noted,
        callout: row.callout === true,
        said,
        ...(row.when === undefined ? {} : { when: row.when }),
      };
    };
    // the kind's template sets the order and the words; what the subject is to the person comes first, and private rows wait to be shown
    // (your Sylo's page is drawn among the people but written as the concept it is kept as, so its template is that kind's: its dates read as dates)
    const kind: TemplateKind = page.own === "sylo" ? SYLO_SUBJECT.kind : page.kind;
    const box = infoboxView(page.id === YOU ? "you" : kind, derived.infobox, now);
    view.box = { title: t`At a glance`, rows: box.rows.map(rowOf), hidden: box.private.map(rowOf) };
  }
  if (has.citations && derived.citations.length) {
    // a fact's footnote opens the fact, so it has no row here; a message or a web page the article cites has one, under its number
    const cited = [...order].flatMap(([key, n]): WrittenRef[] => {
      if (key.startsWith("f:")) return [];
      const citing = derived.citations.filter((each) => keys.get(each)?.includes(key));
      const ref = citing[0] ?? key;
      if (key.startsWith("s:")) return [sourceReference(key.slice(2), ref, n, context.source?.(key.slice(2)), context, now)];
      if (key.startsWith("m:")) return [messageReference(ref, n, Number(key.slice(2)), context, now)];
      const web = derived.sources.find((each) => each.ref === ref);
      return [web === undefined ? unfollowedReference(ref, n) : webReference(ref, n, web)];
    });
    // the origin of every fact the page cites or lists (a source it rests on), after the numbered rows: a footnote of a message or a page is no
    // footnote of these, so they carry no number, only a place
    const origins = new Map<string, string>();
    for (const ref of derived.citations) {
      for (const id of new Set(
        (keys.get(ref) ?? []).flatMap((key) => (key.startsWith("f:") ? (context.note(key.slice(2))?.sources ?? []).map((from) => from.source) : [])),
      )) {
        if (!origins.has(`s:${id}`)) origins.set(`s:${id}`, ref);
      }
    }
    for (const key of listed) if (!origins.has(key)) origins.set(key, key);
    const plain = [...origins].flatMap(([key, ref], at): WrittenRef[] => {
      if (order.has(key)) return [];
      const id = key.slice(2);
      const row = sourceReference(id, ref, order.size + at + 1, context.source?.(id), context, now);
      return [{ ...row, label: row.label.replace(/^Source \d+\. /, ""), plain: true }];
    });
    const rows = [...cited, ...plain];
    const kept = (context.pageNoteIds ?? []).some((id) => {
      const held = context.note(id);
      return held?.sensitive === true && (held.sources?.length ?? 0) > 0;
    });
    view.refs = { title: t`Sources`, rows, groups: refGroups(rows), ...(kept ? { leftOut: t`The sources of private facts aren’t listed.` } : {}) };
  }
  if (has.infobox) {
    const rows = [
      { label: t`Address`, value: read.address },
      { label: t`Updated`, value: dayWords(read.at, now) },
      ...(view.refs ? [{ label: t`Sources`, value: String(view.refs.rows.length) }] : []),
    ];
    view.about = { title: t`About this page`, rows };
  }
  return view;
}

/** References in their groups: the person's own first, then the web's under "From the web"; one untitled group where nothing is from the web. */
export function refGroups(rows: readonly WrittenRef[]): WrittenRefGroup[] {
  const web = rows.filter((row) => row.web !== undefined);
  const own = rows.filter((row) => row.web === undefined);
  if (web.length === 0) return [{ rows: own }];
  return own.length === 0 ? [{ title: t`From the web`, rows: web }] : [{ rows: own }, { title: t`From the web`, rows: web }];
}

/** Every ref an article cites, in the order the parser lists them. */
export function citedRefs(written: Pick<WrittenArticle, "derived">): readonly string[] {
  return written.derived.citations;
}

// ───────────────────────────────────────────── where the article is being read, or couldn't be

/** What stands where a page's article would be, while it is read or where it couldn't be: nothing where it has none, or it is read. */
export function standingWords(standing: WrittenStanding, name: string): { bones?: string; says?: string } {
  switch (standing.kind) {
    case "looking":
    case "reading":
      return { bones: t`Reading the page` };
    case "unread": {
      const why =
        standing.why === "offline"
          ? t`not connected`
          : standing.why === "locked"
            ? t`${name} is sealed just now`
            : standing.why === "busy"
              ? t`${name} is busy just now`
              : standing.why === "gone"
                ? t`it was removed meanwhile`
                : t`it didn’t come`;
      return standing.why === "gone"
        ? { says: t`This page’s written article was removed. Its facts are below.` }
        : { says: t`This page’s written article, if it has one, can’t be read just now: ${why}. Its facts are below.` };
    }
    default:
      return {};
  }
}

/**
 * What an article of a line or two says over a page of facts it doesn't (the first one a page gets, before your Sylo has written more): that it is
 * short for what is kept, how many facts it leaves out, and the ask that has your Sylo write it from them, through Chat.
 */
export function thinWords(count: number, name: string): { says: string; ask: string; hint: string; draft: string } {
  const facts = noteCount(count);
  return {
    says: t`This article is short for what is kept: ${facts} below aren’t in it yet.`,
    ask: t`Ask ${name} to write it`,
    hint: t`Opens Chat with a request for you to send`,
    draft: `${t`Write this article from all of its facts:`} `,
  };
}

// ───────────────────────────────────────────── the person's edit

/** The words are getters: each reads the language when a screen draws it. */
export const EDIT = {
  get edit() {
    return { label: t`Edit`, hint: t`Opens ways to change this page, through Chat` };
  },
  get write() {
    return { label: t`Write this page`, hint: t`Opens a field for the page’s words, yours` };
  },
  get field() {
    return { label: t`The page’s words`, hint: t`The whole article, as it is kept` };
  },
  get help() {
    return t`Cite a fact by choosing it below, and its citation goes where the cursor is. A line like [fact based_in]: <Lisbon> is a row of the box.`;
  },
  get cite() {
    return {
      label: t`Cite a fact`,
      hint: t`Lists this page’s facts. Choosing one puts its citation where the cursor is`,
      none: t`This page has no facts to cite.`,
      pick: t`Puts this fact’s citation where the cursor is`,
    };
  },
  get save() {
    return t`Save`;
  },
  get saving() {
    return t`Saving…`;
  },
  get close() {
    return t`Close`;
  },
  get discard() {
    return { label: t`Discard my draft`, hint: t`Lets go of what you wrote here, and shows the page as it is kept` };
  },
  get remove() {
    return {
      label: t`Hold to remove the article`,
      action: t`Remove the article`,
      hint: t`Removes this page’s written article. Its facts stay.`,
      body: t`The article goes: its words, its box and its sources. The facts it cites stay, and so does this page while a fact names it. No copy of the words is kept, so it can’t be put back.`,
      going: t`Removing…`,
    };
  },
  get newer() {
    return t`The page as it is now`;
  },
  get saved() {
    return t`Saved.`;
  },
  get removed() {
    return t`The article is removed. The facts stay.`;
  },
};

/** What a refusal or an answer says, and the line of the draft it is about, where it names one. */
export type RefusalView = { says: string; line?: { n: number; text: string } };

/** The line of `draft` a refusal names: by its number, or the first that holds the citation it names. */
function lineOf(draft: string, line: number | undefined, ref: string | undefined): RefusalView["line"] {
  const lines = draft.split("\n");
  if (line !== undefined && line >= 1 && line <= lines.length) return { n: line, text: lines[line - 1] ?? "" };
  if (ref !== undefined) {
    const at = lines.findIndex((each) => citationsIn(each).includes(ref));
    if (at >= 0) return { n: at + 1, text: lines[at] ?? "" };
  }
  return undefined;
}

/** Each code your Sylo's gate may give the person's edit, in a sentence. */
export function refusalWords(code: string | undefined, ref: string | undefined, name: string): string {
  const cited = ref === undefined ? "" : ` ([^${ref}])`;
  switch (code) {
    case "article_unparsed":
      return t`This line doesn’t read as the page’s grammar, so nothing was saved.`;
    case "citation_malformed":
      return t`A citation here is spelled in a way the page can’t keep. Choose the fact with Cite a fact instead.`;
    case "citation_unknown":
      return ref?.startsWith("t")
        ? t`It cites a message that isn’t in your conversation${cited}, so nothing was saved.`
        : t`It cites a fact ${name} doesn’t keep${cited}, so nothing was saved.`;
    case "citation_foreign":
      return ref?.startsWith("t")
        ? t`It cites a message this page can’t cite${cited}, so nothing was saved.`
        : t`It cites a fact about someone or something else${cited}. A page cites only its own facts, so nothing was saved.`;
    case "article_empty":
      return t`There are no words to keep. To take the article away, remove it instead.`;
    case "article_not_text":
      return t`Part of it isn’t text a page can keep, so nothing was saved.`;
    case "article_too_large":
      return t`It’s longer than a page can be, so nothing was saved.`;
    case "too_many_pins":
      return t`That changes more of the page than can be kept as yours at once. Change fewer parts, then save again.`;
    case "pages_full":
      return t`${name} keeps as many pages as it can, so this one can’t be made.`;
    case "locked":
      return t`This page says what Sylo is, and its text is fixed. Add your own facts under You and Sylo instead.`;
    case "subject_unknown":
      return t`No fact names this page’s subject any more, so it can’t be written.`;
    default:
      return t`${name} didn’t keep it, and nothing on the page changed.`;
  }
}

/** What became of a save, in words, with the line of the draft it is about; nothing while it goes or once it is done. */
export function refusalOf(doing: ArticleDoing | undefined, draft: string, name: string): RefusalView | undefined {
  if (doing?.kind !== "failed") return undefined;
  switch (doing.why) {
    case "refused": {
      const says = refusalWords(doing.code, doing.ref, name);
      const line = lineOf(draft, doing.line, doing.ref);
      return line === undefined ? { says } : { says, line };
    }
    case "changed":
      return {
        says: t`This page changed since you opened it. Its newer words are below, and your draft is kept here: save again to put yours in their place, or discard it.`,
      };
    case "gone":
      return { says: t`This page’s article was removed meanwhile. Your draft is kept: saving writes it as the page’s article again.` };
    case "offline":
      return { says: t`Not connected, so nothing was saved. Your draft is kept here.` };
    case "locked":
      return { says: t`${name} is sealed just now, so nothing was saved. Your draft is kept here.` };
    case "busy":
      return { says: t`${name} is busy just now, so nothing was saved. Try again in a minute.` };
    case "reread":
      return { says: t`${name}’s store started again since you opened this page, so nothing was saved. Your draft is kept here.` };
    case "unknown":
      return { says: t`${name} didn’t answer, so this may or may not have been saved. The page shows what it keeps once it says.` };
    case "unsendable":
      return { says: t`It couldn’t be sent: too long, or not text. Your draft is kept here.` };
  }
}

/**
 * What the one parser says of a draft before it is sent, where it refuses a line: the gate would refuse it the same way, so the person
 * sees it at once, with the line. The parser's own words say how to write it.
 */
export function draftProblem(derived: { problems: readonly { kind: string; line: number; message?: string }[] }, draft: string): RefusalView | undefined {
  const refusal = derived.problems.find((problem) => problem.kind === "refusal");
  if (refusal === undefined) return undefined;
  const line = lineOf(draft, refusal.line, undefined);
  const how = refusal.message ?? t`write it as a row, a heading or prose`;
  const says = t`This line doesn’t read as the page’s grammar: ${how}`;
  return line === undefined ? { says } : { says, line };
}

/** A row, as the grammar reads one: its value's closing bracket is where a citation of the row goes. */
const ROW_VALUE = /^\s*\[(?:fact|link)\s[^\]\n]*\]:\s*<[^>\n]*>/i;
/** What a citation put inside would break: a wikilink, or another citation. */
const WHOLE = /\[\[[^[\]\n]*\]\]|\[\^[^[\]\s]*\]/g;

/**
 * Where a citation can go nearest the cursor without breaking what it sits in: on a row (its start, its label, its value, after it), inside
 * the value's brackets, where the grammar keeps a row's citations; inside a wikilink or another citation, straight after it.
 */
function citationAt(text: string, end: number): number {
  const start = text.lastIndexOf("\n", end - 1) + 1;
  const stop = text.indexOf("\n", end);
  const line = text.slice(start, stop < 0 ? text.length : stop);
  const row = ROW_VALUE.exec(line);
  if (row !== null) return start + row[0].length - 1;
  for (const match of line.matchAll(WHOLE)) {
    const from = start + match.index;
    const to = from + match[0].length;
    if (end > from && end < to) return to;
  }
  return end;
}

/**
 * A note's citation put where the cursor is (`at`, the selection: what is selected is kept, and the citation goes after it). A citation
 * follows the word it supports with no space before it, as the grammar writes them; where the cursor is on a row, or inside a wikilink
 * or another citation, it goes where it breaks nothing (`citationAt`). An id that isn't a note's changes nothing.
 */
export function insertCitation(text: string, at: { start: number; end: number }, note: string): { text: string; cursor: number } {
  if (!NOTE_ID.test(note)) return { text, cursor: at.end };
  const end = citationAt(text, Math.max(0, Math.min(text.length, at.end)));
  const citation = `[^n${note}]`;
  return { text: `${text.slice(0, end)}${citation}${text.slice(end)}`, cursor: end + citation.length };
}

/**
 * The article the person's edit goes over (its version, the store it was read under): what they read when they began, never the page as
 * it is now, so a write of your Sylo's that lands while they edit is refused as `changed` and shown to them, not quietly written over.
 * It moves to the page as it is now only where nothing of theirs is lost: a field still holding the words it was opened with (or empty, for
 * a page that had none), or once a save was refused as changed or under a store read back, which shows them the newer words. A page
 * removed meanwhile leaves it as it was: saving then answers `gone`.
 */
export function editOver(over: ArticleRead | undefined, now: ArticleRead | undefined, text: string, doing: ArticleDoing | undefined): ArticleRead | undefined {
  if (now === undefined || now === over) return over;
  if (over !== undefined && now.store === over.store && now.version === over.version) return over;
  if (text === (over?.article ?? "")) return now;
  if (doing?.kind === "failed" && (doing.why === "changed" || doing.why === "reread")) return now;
  return over;
}

/** The person's own page reads as theirs: the title a removal and an edit say. */
export function writtenTitle(page: Pick<PageEntry, "id" | "name">): string {
  return page.id === YOU ? t`your page` : t`${{ name: page.name }}’s page`;
}
