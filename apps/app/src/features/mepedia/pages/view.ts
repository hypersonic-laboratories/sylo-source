/**
 * What Mepedia's pages screens may draw, worked out from a page and from what its source has (./source `PagesHas`): one place that
 * decides, so no screen draws a part its source can't fill or says a word that implies one.
 *
 *   const pages = held(state.pages, source.has);                    // every page with only the parts the source has (./use-pages does it)
 *   const front = frontView(pages, loading, source, now, name);      // the globe's lede and status line, Recently learned, Export, the footnote
 *   const card = cardView(page, source);                             // the phone's peek
 *   const panel = panelView(page, pages, source, things, now);       // the wide web's panel beside the globe
 *   const view = pageView(page, pages, source, things, shown, now, name);   // the phone's page and the wide web's article
 *
 * Every word a screen says that only some sources can stand behind comes from here, and is absent where the source can't: "Overview",
 * "Sources", "History", "Relevance", a line being sensitive, where a line was learned, that the pages are samples. The screens draw
 * what they are handed and name none of these themselves (tools/src/mepedia-pages.test.ts holds them to it). A part that is absent
 * leaves nothing in its place: its heading, its count and the way in to its screen go with it.
 *
 * Pure: the same pages, source and clock always read the same.
 */

import { plural, t } from "@lingui/core/macro";
import { dayWords, short } from "../../things/time";
import type { Thing } from "../../things/types";
import { type Connection, type ConnectionGroup, type Loop, openLoops, relatedGroups } from "../connections";
import { GROUPS, type Group, groupOf } from "../groups";
import type { NotedStatus } from "../noted/source";
import { cantWords } from "../noted/view";
import { history, PHOTO_LINE, type Ref, references, sourceHref } from "../refs";
import { relevanceFigure, relevanceWords } from "../relevance";
import { type Photo, type Source, YOU } from "../types";
import { ago, factCount, kindWordOf, noteCount, previewNote, referenceWords, summary, syloKindWord } from "../words";
import type { PageEntry, PageLine, PagesHas, PagesSource, PagesState, PagesThings } from "./source";

// ───────────────────────────────────────────── the pages, held to what the source has

const heldPages = new WeakMap<PageEntry, { has: PagesHas; page: PageEntry }>();

/**
 * `page` with only the parts `has` allows. A source hands over what it has, so this changes nothing of a page from a source that
 * says the truth about itself (it is the same object back); it is here so a part a source says it hasn't can never be drawn from a
 * field that came along anyway.
 */
export function heldPage(page: PageEntry, has: PagesHas): PageEntry {
  const keep =
    (has.roles || page.role === undefined) &&
    (has.lead || (page.lead === undefined && page.leadBy === undefined)) &&
    (has.lead || has.infobox || has.citations || page.article === undefined) &&
    (has.photos || page.photo === undefined) &&
    (has.loops || page.things === undefined) &&
    (has.infobox || page.createdAt === undefined) &&
    (has.infobox || has.lead || page.updatedAt === undefined) &&
    (has.relevance || page.relevance === undefined) &&
    (has.talk || page.draft === undefined) &&
    (has.relationLabels || page.links.every((link) => link.label === undefined)) &&
    page.lines.every(
      (line) =>
        (has.sources || (line.source === undefined && line.used === undefined)) &&
        (has.relevance || line.confidence === undefined) &&
        (has.sensitive || line.sensitive === undefined) &&
        (has.infobox || line.box === undefined),
    );
  if (keep) return page;
  const known = heldPages.get(page);
  if (known?.has === has) return known.page;
  const out: PageEntry = {
    id: page.id,
    kind: page.kind,
    name: page.name,
    ...(page.short === undefined ? {} : { short: page.short }),
    ...(page.own === undefined ? {} : { own: page.own }),
    // what names the page to your Sylo is no part: without it the page's picture, kept under that id, is looked for under the route id and not found
    ...(page.serverId === undefined ? {} : { serverId: page.serverId }),
    ...(page.importance === undefined ? {} : { importance: page.importance }),
    ...(page.importanceBy === undefined ? {} : { importanceBy: page.importanceBy }),
    ring: page.ring,
    ...(page.indexOnly ? { indexOnly: true } : {}),
    lines: page.lines.map((line): PageLine => {
      const kept: PageLine = { id: line.id, text: line.text, at: line.at };
      if (has.sources && line.source !== undefined) kept.source = line.source;
      if (has.sources && line.used !== undefined) kept.used = line.used;
      if (has.relevance && line.confidence !== undefined) kept.confidence = line.confidence;
      if (has.sensitive && line.sensitive !== undefined) kept.sensitive = line.sensitive;
      if (has.infobox && line.box !== undefined) kept.box = line.box;
      return kept;
    }),
    links: has.relationLabels ? page.links : page.links.map((link) => ({ to: link.to })),
    at: page.at,
    second: page.second,
    preview: page.preview,
  };
  if (has.roles && page.role !== undefined) out.role = page.role;
  if (has.lead && page.lead !== undefined) out.lead = page.lead;
  if (has.lead && page.leadBy !== undefined) out.leadBy = page.leadBy;
  // a written article carries the lead, the box's rows and the references: kept for whichever of them the source has (./written-view)
  if ((has.lead || has.infobox || has.citations) && page.article !== undefined) out.article = page.article;
  if (has.photos && page.photo !== undefined) out.photo = page.photo;
  if (has.loops && page.things !== undefined) out.things = page.things;
  if (has.infobox && page.createdAt !== undefined) out.createdAt = page.createdAt;
  // when a page was last written: the infobox's Updated, and when a lead was refreshed
  if ((has.infobox || has.lead) && page.updatedAt !== undefined) out.updatedAt = page.updatedAt;
  if (has.relevance && page.relevance !== undefined) out.relevance = page.relevance;
  if (has.talk && page.draft !== undefined) out.draft = page.draft;
  heldPages.set(page, { has, page: out });
  return out;
}

const heldLists = new WeakMap<readonly PageEntry[], { has: PagesHas; pages: readonly PageEntry[] }>();

/** Every page held to `has` (`heldPage`): the same list back where nothing had to go, and the same list for the same list after. */
export function held(pages: readonly PageEntry[], has: PagesHas): readonly PageEntry[] {
  const known = heldLists.get(pages);
  if (known?.has === has) return known.pages;
  const out = pages.map((page) => heldPage(page, has));
  const same = out.every((page, at) => page === pages[at]) ? pages : out;
  heldLists.set(pages, { has, pages: same });
  return same;
}

// ───────────────────────────────────────────── words every screen shares

/** What a page is called on screen. */
export function titleOf(page: Pick<PageEntry, "id" | "name">): string {
  return page.name;
}

/** How many lines, in the source's own word for them ("5 lines", "3 notes"). */
export function countOf(source: Pick<PagesSource, "noun">, count: number): string {
  return source.noun === "line" ? factCount(count) : noteCount(count);
}

/** Your place on a globe whose pages have no page of yours (the sample pages' empty set): a page with nothing on it, never in the index. */
const YOURS_ALONE: PageEntry = Object.freeze({
  id: YOU,
  kind: "person",
  name: "You",
  ring: 1,
  lines: [],
  links: [],
  at: 0,
  second: "",
  preview: "",
}) as PageEntry;

const drawnLists = new WeakMap<readonly PageEntry[], readonly PageEntry[]>();

/**
 * The pages the globe draws: all of them but the ones kept to the index, and you, always. You are the globe's centre with nothing else
 * on it, so pages that have no page of yours draw one with nothing on it (`YOURS_ALONE`), never in the index. The same list back where
 * nothing is left out or added, and the same list for the same list after.
 */
export function drawnPages(pages: readonly PageEntry[]): readonly PageEntry[] {
  const known = drawnLists.get(pages);
  if (known !== undefined) return known;
  const kept = pages.some((page) => page.indexOnly) ? pages.filter((page) => !page.indexOnly) : pages;
  const out = kept.some((page) => page.id === YOU) ? kept : [YOURS_ALONE, ...kept];
  drawnLists.set(pages, out);
  return out;
}

/**
 * What a page's route shows (the phone's page and the wide web's article): the page; its bones while the pages' first read is still on
 * its way and the page isn't among the notes read so far (a link from Chat opens the page before Mepedia has read anything); that it
 * couldn't be read, where the notes weren't (`unread`: offline, unanswered, sealed, busy, or a read stopped part-way), since a page
 * among the notes not read may well be there; or, once read, that the page isn't here anymore (forgotten, renamed, or a route made with
 * another device key).
 */
export function pageShows(page: PageEntry | undefined, loading: boolean, unread: boolean): "page" | "waits" | "unread" | "missing" {
  if (page !== undefined) return "page";
  if (loading) return "waits";
  return unread ? "unread" : "missing";
}

/** Whether the notes a page route reads weren't all read: none came (`status` short of a list held), or a read stopped part-way. */
export function notesUnread(status: NotedStatus, lines: number, partial: PagesState["partial"]): boolean {
  if (partial !== undefined) return true;
  const held = status === "ready" || status === "loadingMore" || status === "checking";
  return !held && lines === 0;
}

/** The things a source's open loops are: none where its pages have no loops, whatever it carries. */
export function pageThings(source: Pick<PagesSource, "has" | "things">): PagesThings | undefined {
  return source.has.loops ? source.things : undefined;
}

/**
 * Whether a page's lines start open (a phone's sections start closed): where a link or a dev state asks for them, and always where
 * the lines are all a page has, with no Sources beside them to keep closed.
 */
export function linesStartOpen(has: PagesHas, asked: boolean): boolean {
  return asked || !has.sources;
}

/** A line is hidden until shown: only where the source has such lines. */
export function isSensitive(line: PageLine, has: PagesHas): boolean {
  return has.sensitive && line.sensitive === true;
}

// ───────────────────────────────────────────── the tab's front: the globe's words and the index

export type IndexSection = { id: Group; label: string; pages: readonly PageEntry[] };

/**
 * A page the index lists: any but yours, which it lists once it has a written article of its own (the seed gives every person one), never as
 * the empty place on the globe, nor for notes alone.
 */
export function inIndex(page: Pick<PageEntry, "id"> & { lead?: unknown; article?: unknown }): boolean {
  return page.id !== YOU || page.article !== undefined || page.lead !== undefined;
}

/** The index: every page by group, as the chips group them. You lead People; then closest first, then by name. */
export function indexSections(pages: readonly PageEntry[], focus: Group | null = null): IndexSection[] {
  return GROUPS.filter((group) => !focus || group.id === focus)
    .map((group) => ({
      id: group.id,
      label: group.label,
      pages: pages
        .filter((page) => groupOf(page) === group.id)
        .sort((a, b) => Number(b.id === YOU) - Number(a.id === YOU) || a.ring - b.ring || a.name.localeCompare(b.name)),
    }))
    .filter((group) => group.pages.some(inIndex));
}

/**
 * The group chip that is lit: the one picked while it still has a page beside yours, else none. A chip is drawn only for a group with pages, so a
 * pick whose last page was forgotten would leave an index that reads "No pages yet" with pages in it, and no chip to tap to clear it.
 */
export function indexFocus(
  pages: readonly (Pick<PageEntry, "id" | "kind" | "name"> & { lead?: unknown; article?: unknown })[],
  focus: Group | null,
): Group | null {
  return focus !== null && pages.some((page) => inIndex(page) && groupOf(page) === focus) ? focus : null;
}

/** A newest line with where it came from. */
export type RecentLine = { page: PageEntry; line: PageLine; source: Source };

/** The newest line on each page that says where it came from, newest pages first: what was learned lately, across your life. */
export function recentLines(pages: readonly PageEntry[], has: PagesHas, count: number): RecentLine[] {
  if (!has.sources) return [];
  const lines: RecentLine[] = [];
  for (const page of pages) {
    let newest: RecentLine | undefined;
    for (const line of page.lines) {
      if (isSensitive(line, has) || line.source === undefined) continue;
      // the first of the newest, as a stable sort leaves it
      if (newest === undefined || line.source.at > newest.source.at) newest = { page, line, source: line.source };
    }
    if (newest) lines.push(newest);
  }
  return lines.sort((a, b) => b.source.at - a.source.at).slice(0, count);
}

export type FrontView = {
  /** Every page but yours. */
  others: readonly PageEntry[];
  /** No page but yours, and the read has answered: the globe is you alone, with nothing over or under it but the way to add a memory. */
  none: boolean;
  /** The sentence under the title, where the pages can stand behind it (their lines say where each was learned). Absent anywhere else. */
  lede?: string;
  /** The globe's status line, before its hint: "21 pages". */
  counts: string;
  /** What a screen reader hears for the globe (a picture; the list has every page). */
  globeLabel: string;
  /** Recently learned: its heading and the newest lines with where each came from. Absent where lines have no source. */
  recent?: { title: string; lines: RecentLine[]; hint: string };
  /** Exporting every page: absent where the source can't. `hint` is the phone's (it shares), `saves` the wide web's (it downloads). */
  exportAll?: { title: string; hint: string; saves: string };
  /** Under the index: that the pages are samples. Absent anywhere they are not. */
  footnote?: string;
  /** The read of the lines stopped part-way: how many the pages are drawn from, in a sentence. Absent once every line is in. */
  behind?: string;
};

const RECENT = 4;

/**
 * The front's shape: "alone" (you alone on the quiet globe, the field straight over it) or "world" (the lede and chips over the globe,
 * its status line under it). Once the first read has answered, it is what the read found (`none`). While the read is on its way the
 * front draws no placeholders, only the quiet globe, in the shape it had last time (`wasWorld`, ./last-front), so nothing moves when
 * the read lands; on a first open, with nothing remembered, it is you alone.
 */
export function frontShape({ loading, none, wasWorld }: { loading: boolean; none: boolean; wasWorld: boolean | undefined }): "alone" | "world" {
  if (!loading) return none ? "alone" : "world";
  return wasWorld === true ? "world" : "alone";
}

/**
 * Over the globe of you alone where the notes weren't read (none came: not connected, sealed, busy, a Sylo that can't list them), the
 * reason in a word or two (../noted/view `cantWords`), so an unread Mepedia never passes for an empty one; All notes beside it has the
 * list's own notice and Try again. Nothing while the first read is on its way, or where the list was read or notes are held.
 */
export function frontUnread(status: NotedStatus, lines: number, name: string): string | undefined {
  if (status === "loading" || !notesUnread(status, lines, undefined)) return undefined;
  return cantWords(status, name);
}

export function frontView(
  pages: readonly PageEntry[],
  loading: boolean,
  source: PagesSource,
  now: number,
  name: string,
  partial?: PagesState["partial"],
): FrontView {
  const { has } = source;
  const others = pages.filter((page) => page.id !== YOU);
  const none = !loading && others.length === 0;
  const drawn = drawnPages(pages);
  // every page there is, yours included: the Pages tab lists it, so the caption agrees with the list
  const shown = drawn.filter((page) => page !== YOURS_ALONE).length;
  // the sample world always had many; a world of one page says one
  const total = pages.length;
  const count = shown === total ? plural(total, { one: "# page", other: "# pages" }) : t`${shown} of ${total} pages`;
  const recent = recentLines(pages, has, RECENT);
  const view: FrontView = {
    others,
    none,
    counts: count,
    globeLabel:
      others.length === 0
        ? t`Graph of your life: you, at its centre`
        : plural(others.length, {
            one: "Graph of your life: you at the front, # page round you",
            other: "Graph of your life: you at the front, # pages round you",
          }),
  };
  // "each line with where I learned it" is said only of lines that have a source, and only of pages there are: the globe of you alone
  // explains nothing
  if (has.sources && !none) view.lede = summary(pages, now, name);
  if (recent.length) view.recent = { title: t`Recently learned`, lines: recent, hint: t`Opens the page at this line` };
  if (has.export) {
    view.exportAll = has.sensitive
      ? {
          title: t`Export all pages`,
          hint: t`Shares every page as Markdown. Sensitive lines stay out.`,
          saves: t`Saves every page as Markdown. Sensitive lines stay out.`,
        }
      : { title: t`Export all pages`, hint: t`Shares every page as Markdown.`, saves: t`Saves every page as Markdown.` };
  }
  if (source.samples) {
    const note = previewNote(name);
    view.footnote = none ? note : t`These pages are samples, so you can see how Mepedia works. ${note}`;
  }
  if (partial !== undefined && !loading) view.behind = behindWords(source, partial, name);
  return view;
}

/** What the pages are drawn from when the read stopped part-way: the lines held, of how many there are where that is known. */
export function behindWords(source: Pick<PagesSource, "noun">, partial: NonNullable<PagesState["partial"]>, _name: string): string {
  const { read, total } = partial;
  const held = total !== undefined && total > read ? `${read} of ${countOf(source, total)}` : countOf(source, read);
  return t`Showing the ${held} loaded so far. The rest are on their way.`;
}

/** Under a page's name in the index. Yours says what the page is for, where pages say what they are to you. */
export function rowSecond(page: PageEntry, source: PagesSource): string {
  if (page.id === YOU && source.has.roles) {
    const count = countOf(source, page.lines.length);
    return t`What I keep in mind for you · ${count}`;
  }
  return page.second;
}

// ───────────────────────────────────────────── the phone's peek

export type CardView = { title: string; second: string; preview: string; label: string };

export function cardView(page: PageEntry, source: PagesSource): CardView {
  const title = titleOf(page);
  const said = page.role === undefined ? [title, page.second, page.preview] : [title, page.role, countOf(source, page.lines.length), page.preview];
  return { title, second: page.second, preview: page.preview, label: said.filter((each) => each !== "").join(". ") };
}

// ───────────────────────────────────────────── connections

export type LinkedPage = { page: PageEntry; title: string; label?: string; said: string };
export type LinkedGroup = { id: string; label: string; pages: LinkedPage[] };

function linked(found: Connection): LinkedPage {
  const title = titleOf(found.page);
  return {
    page: found.page,
    title,
    ...(found.label === undefined ? {} : { label: found.label }),
    said: found.label === undefined ? title : `${title}. ${found.label}`,
  };
}

/** Every page this one is connected to, grouped by what each is to it (a person's) or by kind, each with what it is to this page where the source says. */
export function linkedGroups(page: PageEntry, pages: readonly PageEntry[], has: PagesHas): LinkedGroup[] {
  return relatedGroups(page, pages, has.relationLabels).map((group: ConnectionGroup) => ({ id: group.id, label: group.label, pages: group.pages.map(linked) }));
}

// ───────────────────────────────────────────── the panel beside the globe

export type RelevanceView = { value: number; about: string };

/**
 * The figure and what it is made of, in words. Absent where the source has no figure. The panel keeps the count and its word
 * together (`factCount`); the page has always written them with a plain space, and still does.
 */
function relevanceOf(page: PageEntry, source: PagesSource, on: "panel" | "page"): RelevanceView | undefined {
  if (!source.has.relevance || page.relevance === undefined) return undefined;
  const lines = page.lines.length;
  const panel = on === "panel";
  const count = factCount(lines);
  const subject = page.id === YOU ? "you" : page.name;
  const about =
    lines === 0
      ? t`Nothing is kept here yet.`
      : panel
        ? plural(lines, {
            one: `From how new and how sure my ${count} about ${subject} is.`,
            other: `From how new and how sure my ${count} about ${subject} are.`,
          })
        : plural(lines, {
            one: `From how new and how sure my # line about ${subject} is.`,
            other: `From how new and how sure my # lines about ${subject} are.`,
          });
  return { value: page.relevance, about };
}

export type PanelView = {
  title: string;
  /** The chip beside the kind's dot. */
  kind: string;
  /** Over the page: when anything last happened with it. Absent for a page with nothing on it yet. */
  last?: string;
  /** What it is to you. */
  role?: string;
  /** The Overview card's heading and when it was last written; the paragraph is the page's lead. */
  overview?: { title: string; refreshed: string };
  loops?: { title: string; items: Loop[]; hint: string };
  connections?: { title: string; total: number; groups: LinkedGroup[] };
  relevance?: RelevanceView;
  read: { label: string; hint: string };
};

export function panelView(page: PageEntry, pages: readonly PageEntry[], source: PagesSource, things: readonly Thing[], now: number): PanelView {
  const { has } = source;
  const you = page.id === YOU;
  const view: PanelView = {
    title: titleOf(page),
    kind: page.own === "sylo" ? syloKindWord(page.name) : kindWordOf(page),
    read: { label: t`Read article`, hint: you ? t`Opens your page` : t`Opens ${{ name: page.name }}’s page` },
  };
  // a sample page's last moment counts a line being used; a page of notes has only when it was last noted
  const lastAgo = ago(page.at, now);
  if (source.noun === "line") view.last = t`Last interaction ${lastAgo}`;
  else if (page.lines.length) view.last = t`Last noted ${lastAgo}`;
  if (page.role !== undefined) view.role = page.role;
  if (has.lead && page.lead !== undefined)
    view.overview = { title: t`Overview`, refreshed: page.updatedAt === undefined ? "" : `Refreshed ${ago(page.updatedAt, now)}` };
  const loops = has.loops ? openLoops(page, things, now) : [];
  if (loops.length) view.loops = { title: t`Open loops`, items: loops, hint: t`Opens it in Tasks` };
  const groups = linkedGroups(page, pages, has);
  if (groups.length) view.connections = { title: t`Connections`, total: groups.reduce((sum, group) => sum + group.pages.length, 0), groups };
  const relevance = relevanceOf(page, source, "panel");
  if (relevance) view.relevance = relevance;
  return view;
}

// ───────────────────────────────────────────── a page: the phone's, and the wide web's article

/** A line as a page draws it: with its receipt where it has a source, hidden where it is sensitive, and its citation's number. */
export type LineRow = { line: PageLine; source?: Source; sensitive: boolean; cite?: number; citeLabel?: string };

export type RefRow = { n: number; ref: Ref; words: string; label: string; hint: string };

export type PageView = {
  you: boolean;
  title: string;
  /** Under the title: the kind's word, and what the page is to you where the source says. */
  kind: string;
  kindLine: string;
  kindLabel: string;
  /** Talk: what goes in Chat's message box. */
  talk?: { word: string; label: string; hint: string; draft: string };
  /** Exporting this page. */
  exports?: { label: string; hint: string; share: string; save: string; copy: string; copied: string };
  /** The lead is drawn, with its citations. */
  lead: boolean;
  /** Your own words for the lead, and that your Sylo's are in the page's history. */
  leadBy?: string;
  /** The infobox is drawn: its picture, its rows, the page's open loops. */
  infobox?: { photo?: Photo; rows: PageLine[]; loops: Thing[] };
  /** Under the article's box: what is known about the page itself. */
  about?: { title: string; rows: { label: string; value: string; help?: boolean }[] };
  /** What stands in for a sensitive line until it is shown. */
  hidden?: { words: string; show: string; hint: string; label: string };
  /** The lines' heading and the lines. */
  linesTitle: string;
  rows: LineRow[];
  /** The article's two sections of lines (how things are, and what is under way), or one where lines say nothing of how sure they are. */
  sections: { title: string; rows: LineRow[] }[];
  /** What stands where a page has no line. */
  none: string;
  /** How many lines stay hidden, in a sentence. */
  hiddenNote?: string;
  /** A line is drawn or counted only if this says so (a hidden sensitive line takes no citation). */
  visible: (line: string) => boolean;
  numberOf: (line: string) => number | undefined;
  /** The Sources list (the article's References). Absent where lines have no source: no heading, no count. */
  sources?: { title: string; references: string; refs: RefRow[]; count: string };
  /** The way in to the page's history (its route, its words), and when it last changed. Absent where the source keeps none. */
  history?: { href: string; word: string; about: string; hint: string; latest?: { strong: string; rest: string; label: string } };
  relevance?: RelevanceView;
  /** The article's line under its title. */
  meta?: string;
  /** What the page is connected to, grouped by what each is to it (../connections `relatedGroups`). */
  connections: LinkedGroup[];
  /** Changing the page: a line corrected in chat or forgotten, the lead rewritten in chat, the page forgotten. Absent where the source only reads. */
  edits?: {
    /** The article's Edit, and what it says it does. */
    edit: { hint: string };
    /** A line pressed while editing, and what Forget does. */
    line: { press: string; pressHint: string; forget: string; forgetHint: string };
    rewrite?: { label: string; hint: string };
    forgetPage?: { label: string; action: string; hint: string; ask: string; body: string };
  };
  /** Under the page: that it is a sample. */
  footnote?: string;
  /**
   * Forgetting a page whose lines are a list's notes (`source.notes`): every note that names it goes, each with its own put-back, and
   * `body` says so with the count, and which other pages lose a note with it, before anything goes. `lines`: the ids it forgets.
   */
  forgetNotes?: ForgetNotesView;
};

export type ForgetNotesView = { label: string; action: string; hint: string; ask: string; body: string; lines: readonly string[] };

/** "Ana", "Ana and Rui", "Ana, Rui and 3 more": up to two names, then a count. */
function namesOf(names: readonly string[]): string {
  const [first = "", second = ""] = names;
  if (names.length <= 1) return first;
  if (names.length === 2) return t`${first} and ${second}`;
  const rest = names.length - 2;
  return plural(rest, { one: `${first}, ${second} and # more`, other: `${first}, ${second} and # more` });
}

/**
 * What forgetting `page` of notes takes: its notes, and of those, how many name another subject too (they leave that page as well).
 * Nothing for You (your page is the notes that name no one, and is never forgotten as a page) or a page with no notes.
 */
export function forgetNotesView(
  page: PageEntry,
  pages: readonly PageEntry[],
  source: PagesSource,
  partial?: PagesState["partial"],
): ForgetNotesView | undefined {
  if (source.notes?.does === undefined || page.id === YOU || page.lines.length === 0) return undefined;
  const mine = new Set(page.lines.map((line) => line.id));
  const shared = new Set<string>();
  // the other pages a note of this one names, closest first, as the pages come
  const also: string[] = [];
  for (const other of pages) {
    if (other.id === page.id || other.id === YOU) continue;
    let named = false;
    for (const line of other.lines) {
      if (!mine.has(line.id)) continue;
      shared.add(line.id);
      named = true;
    }
    if (named) also.push(other.name);
  }
  const count = page.lines.length;
  const pageName = page.name;
  const read = partial === undefined ? "" : noteCount(partial.read);
  // the read stopped part-way: only the notes held go, and an older one not read yet that names it keeps the page
  const goes =
    partial !== undefined
      ? plural(count, {
          one: `Of the ${read} read so far, the one that names ${pageName} goes. Facts not read yet stay, so this page may stay too.`,
          other: `Of the ${read} read so far, the # that name ${pageName} go. Facts not read yet stay, so this page may stay too.`,
        })
      : plural(count, {
          one: `The one fact that names ${pageName} goes, and so does this page.`,
          other: `The # facts that name ${pageName} go, and so does this page.`,
        });
  const others = plural(also.length, { one: "that page", other: "those pages" });
  const names = namesOf(also);
  const alsoWords =
    shared.size === 0
      ? ""
      : count === 1
        ? ` ${t`It also names ${names}, so it leaves ${others} too.`}`
        : ` ${plural(shared.size, { one: `One of them also names ${names}, so it leaves ${others} too.`, other: `# of them also name ${names}, so they leave ${others} too.` })}`;
  return {
    label: t`Hold to forget ${pageName}`,
    action: t`Forget ${pageName}`,
    hint: plural(count, { one: `Forgets the fact that names ${pageName}.`, other: `Forgets the # facts that name ${pageName}.` }),
    ask: t`Forget ${pageName}?`,
    body: `${goes}${alsoWords}`,
    lines: page.lines.map((line) => line.id),
  };
}

/** The article's two sections: how things are, and what is under way or unsure (read on an errand, or kept with less than a sure footing). */
function sectionsOf(rows: LineRow[], source: PagesSource, you: boolean): { title: string; rows: LineRow[] }[] {
  const { has } = source;
  if (!has.sources || !has.relevance) return rows.length ? [{ title: linesTitle(source, you), rows }] : [];
  const everyday: LineRow[] = [];
  const current: LineRow[] = [];
  for (const row of rows) (row.line.source?.kind === "errand" || (row.line.confidence ?? 1) < 0.8 ? current : everyday).push(row);
  return [
    { title: t`Everyday context`, rows: everyday },
    { title: t`Current facts`, rows: current },
  ].filter((section) => section.rows.length > 0);
}

function linesTitle(source: PagesSource, you: boolean): string {
  if (source.noun === "fact") return t`Facts`;
  return you ? t`What I keep in mind` : t`What I know`;
}

/** The way in to what a page holds of its own changes, where it has any (pages the person's Sylo keeps notes for): the sheet's words, here with the rest. */
export const HISTORY_SHEET = { word: t`History`, about: t`Opens who changed this page, and when` } as const;

export function pageView(
  page: PageEntry,
  pages: readonly PageEntry[],
  source: PagesSource,
  things: readonly Thing[],
  shown: ReadonlySet<string>,
  now: number,
  name: string,
  partial?: PagesState["partial"],
): PageView {
  const { has } = source;
  const you = page.id === YOU;
  const title = titleOf(page);
  const kind = page.own === "sylo" ? syloKindWord(page.name) : kindWordOf(page);
  const byId = new Map(page.lines.map((line) => [line.id, line]));
  const visible = (id: string): boolean => {
    if (id === PHOTO_LINE) return true;
    const line = byId.get(id);
    return line === undefined || !isSensitive(line, has) || shown.has(id);
  };
  const cited = has.sources ? references(page, visible) : { refs: [], numberOf: () => undefined };
  const rows: LineRow[] = page.lines.map((line) => {
    const cite = cited.numberOf(line.id);
    return {
      line,
      ...(has.sources && line.source !== undefined ? { source: line.source } : {}),
      sensitive: isSensitive(line, has),
      ...(cite === undefined ? {} : { cite, citeLabel: citeLabel(cite) }),
    };
  });
  const hidden = page.lines.filter((line) => !visible(line.id)).length;
  const view: PageView = {
    you,
    title,
    kind,
    kindLine: page.role === undefined ? kind : you ? page.role : `${kind} · ${page.role}`,
    kindLabel: page.role === undefined ? kind : you ? page.role : `${kind}. ${page.role}`,
    // a written article draws its own lead, whole, with its citations (./written-view): this is the samples' lead
    lead: has.lead && page.lead !== undefined && page.article === undefined,
    linesTitle: linesTitle(source, you),
    rows,
    sections: sectionsOf(rows, source, you),
    none:
      source.noun === "line"
        ? t`Nothing kept here anymore. Talk to ${name} and it lands on this page.`
        : you
          ? t`No fact here: every fact names someone or something.`
          : t`No facts here.`,
    visible,
    numberOf: cited.numberOf,
    connections: linkedGroups(page, pages, has),
  };
  if (has.talk && page.draft !== undefined) {
    view.talk = {
      word: t`Talk`,
      label: t`Talk to ${name} about this page`,
      hint: t`Opens Chat with “${{ draft: page.draft.trim() }}” in the message box. Nothing is sent until you send it.`,
      draft: page.draft,
    };
  }
  const factLine = source.noun === "line";
  const pageName = page.name;
  if (has.export) {
    const lines = page.lines.length - hidden;
    const out =
      hidden === 0
        ? ""
        : ` ${plural(hidden, { one: "One sensitive line stays out, with its source.", other: "# sensitive lines stay out, with their sources." })}`;
    // what goes out, from the parts there are: an overview only with a lead, where each line came from only with sources
    const overview = has.lead && page.lead !== undefined;
    const count = factLine ? plural(lines, { one: "one line", other: "# lines" }) : plural(lines, { one: "one fact", other: "# facts" });
    const goes = has.sources
      ? overview
        ? t`the overview, ${count} and where each came from`
        : t`${count} and where each came from`
      : overview
        ? t`the overview, ${count}`
        : count;
    view.exports = {
      label: t`Export as Markdown`,
      hint: has.sensitive ? t`Shares this page as Markdown. Hidden sensitive lines stay out.` : t`Shares this page as Markdown.`,
      share: you ? t`Share your page` : t`Share ${pageName}’s page`,
      save: overview
        ? t`The article as you see it: ${goes}, as Markdown any notes app reads.${out} Nothing leaves this browser until you save or paste it.`
        : t`The page as you see it: ${goes}, as Markdown any notes app reads.${out} Nothing leaves this browser until you save or paste it.`,
      copy: t`Save or copy this page as Markdown`,
      copied: t`Copied as text`,
    };
  }
  if (has.lead && page.leadBy !== undefined) {
    const when = ago(page.leadBy.at, now);
    view.leadBy = t`In your words, ${when}. ${name}’s overview is in its history.`;
  }
  // where the pages are written articles, the box is the article's own (./written-view), and a page without one has none
  if (has.infobox && source.articles === undefined) {
    const loops: Thing[] = [];
    if (has.loops)
      for (const id of page.things ?? []) {
        const thing = things.find((each) => each.id === id);
        if (thing) loops.push(thing);
      }
    view.infobox = {
      ...(page.photo === undefined ? {} : { photo: page.photo }),
      rows: page.lines.filter((line) => line.box !== undefined && visible(line.id)),
      loops,
    };
  }
  if (has.sensitive)
    view.hidden = { words: t`A sensitive line, hidden`, show: t`Show`, hint: t`Shows the sensitive line, here only`, label: t`Show the sensitive line` };
  if (hidden) {
    view.hiddenNote = plural(hidden, {
      one: `One line is sensitive, so it stays hidden until you show it.`,
      other: `# lines are sensitive, so they stay hidden until you show them.`,
    });
  }
  if (has.sources) {
    view.sources = {
      title: t`Sources`,
      references: t`Sources`,
      count: plural(cited.refs.length, { one: `1 source`, other: `# sources` }),
      refs: cited.refs.map((ref) => ({
        n: ref.n,
        ref,
        words: referenceWords(ref.source, now),
        label: t`Source ${{ n: ref.n }}. ${{ words: referenceWords(ref.source, now) }}`,
        hint: ref.source.kind === "errand" && ref.source.thingId ? t`Opens it in Tasks` : t`Opens the source`,
      })),
    };
  }
  if (has.history) {
    const latest = history(page, visible)[0];
    view.history = {
      href: `/mepedia/${page.id}/history`,
      word: t`History`,
      about: t`How the page came to be, and how it read before`,
      hint: t`Opens the page’s history`,
    };
    if (latest) {
      const who = latest.who === "you" ? t`you` : name;
      const when = short(latest.at, now);
      view.history.latest = { strong: t`Last changed ${when}`, rest: ` ${t`by ${who}`}`, label: t`Last changed ${when} by ${who}` };
    }
  }
  const relevance = relevanceOf(page, source, "page");
  if (relevance) view.relevance = relevance;
  if (has.infobox && source.articles === undefined) {
    const rows: { label: string; value: string; help?: boolean }[] = [];
    if (page.createdAt !== undefined) rows.push({ label: t`Created`, value: dayWords(page.createdAt, now) });
    if (page.updatedAt !== undefined) rows.push({ label: t`Updated`, value: dayWords(page.updatedAt, now) });
    if (view.sources) rows.push({ label: t`Sources`, value: String(cited.refs.length) });
    if (relevance)
      rows.push({ label: t`Relevance`, value: `${relevanceFigure(relevance.value)} · ${relevanceWords(relevance.value).toLowerCase()}`, help: true });
    view.about = { title: t`About this page`, rows };
  }
  if (page.updatedAt !== undefined && view.sources) {
    const updated = ago(page.updatedAt, now);
    const sources = view.sources.count;
    view.meta = t`Updated ${updated} · ${sources}`;
  } else if (page.lines.length && source.noun === "fact") {
    const noted = ago(page.at, now);
    view.meta = t`Last noted ${noted}`;
  }
  if (source.does) {
    view.edits = {
      edit: { hint: has.lead ? t`Rewrite the overview or correct a line in chat, or forget a line` : t`Correct a line in chat, or forget it` },
      line: {
        press: factLine ? t`Correct or forget this line` : t`Correct or forget this fact`,
        pressHint: factLine ? t`Shows how to correct or forget the line` : t`Shows how to correct or forget the fact`,
        forget: factLine ? t`Forget this line` : t`Forget this fact`,
        forgetHint: factLine ? t`Removes the line. You can undo it.` : t`Removes the fact. You can undo it.`,
      },
    };
    if (has.lead) view.edits.rewrite = { label: t`Rewrite the overview`, hint: t`Opens Chat with this article over the message, to say what to change` };
    if (!you) {
      const n = page.lines.length;
      view.edits.forgetPage = {
        label: t`Hold to forget ${pageName}`,
        action: t`Forget ${pageName}`,
        hint: factLine ? t`Removes this page and its lines. You can undo it on the map.` : t`Removes this page and its facts. You can undo it on the map.`,
        ask: t`Forget ${pageName}?`,
        body: factLine
          ? plural(n, {
              one: `${name} forgets this page and its line, and every link to it. You can undo it on the map right after.`,
              other: `${name} forgets this page and its # lines, and every link to it. You can undo it on the map right after.`,
            })
          : plural(n, {
              one: `${name} forgets this page and its fact, and every link to it. You can undo it on the map right after.`,
              other: `${name} forgets this page and its # facts, and every link to it. You can undo it on the map right after.`,
            }),
      };
    }
  }
  if (source.samples) {
    const note = previewNote(name);
    view.footnote = t`A sample page, so you can see how Mepedia works. ${note}`;
  }
  const forget = forgetNotesView(page, pages, source, partial);
  if (forget) view.forgetNotes = forget;
  return view;
}

/** What a screen reader hears for citation `n`. */
export function citeLabel(n: number): string {
  return `Source ${n}`;
}

/** Where a reference opens: the thing itself. */
export function refHref(ref: Ref) {
  return sourceHref(ref.source);
}
