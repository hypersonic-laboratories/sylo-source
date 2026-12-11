/**
 * The pages Mepedia draws over the lines kept about you: one interface, and whoever fills it.
 *
 *   sample    the sample-data build's encyclopedia: the sample store's pages, with every part a page can have (./sample)
 *   derived   pages worked out on the device from notes that say who or what they are about (./derived over ./derive): a page is the
 *             notes that name a subject, and it has no part beyond them. The sample-data build's dev worlds stand on it as it is
 *   noted     the same pages over the list of notes itself (./noted): a build with a backend's, over the notes your Sylo keeps, with
 *             every note read as the list loads them, and what is done to a note done through the list (`notes`)
 *
 * The globe, the index, the card, the panel, the page, the article, a line's source and a page's history read a `PagesState` and ask
 * the `PagesSource` what it `has`; they never ask which source they were handed. What a screen may draw of a page is worked out in
 * one place (./view), from the page and from `has`.
 *
 * A PART is something a page can have beyond its name, its kind, its place on the globe, its lines and what it is connected to: a
 * lead, an infobox, a picture, a line's source. A source says which parts it has, once, for every page. A part it hasn't is not
 * drawn, and nothing is drawn where it would be that says it could be there: no heading over nothing, no count of none, no way in to
 * a screen that would be empty. The fields a part fills are optional on a page for the same reason: a screen can't read one without
 * saying what it does when it isn't there.
 *
 * What can be done to a page and its lines is `does`. A source that only reads has none, and nothing is offered to press.
 */
import type { DerivedArticle } from "@sylo/mepedia/article";
import type { ListedPage, NoteSubject } from "@sylo/protocol/client/frames";
import type { PageRead, PagesStatus } from "@sylo/protocol/client/pages";

import type { Thing } from "@/features/things/types";

import type { NotedSource } from "../noted/source";
import type { Relation } from "../relationship";
import type { Fact, Kind, Photo, Sentence, Source, Use } from "../types";

/**
 * The parts a source may have, each for every page or for none.
 *
 * - `lead`: the paragraph about a page in your Sylo's words, and the Overview drawn from it
 * - `infobox`: the box of a page at a glance, and what is said about the page itself under it
 * - `photos`: a picture from memory
 * - `roles`: what a page is to you, in a few words ("Your daughter")
 * - `relationLabels`: what a connected page is to this one ("Her other parent"). Without it a connection is only that two pages are
 *   connected
 * - `sources`: where each line was learned: citations, a line's receipt, the Sources list and References, the source's own screen,
 *   and the newest lines with where they came from (Recently learned)
 * - `citations`: a written article's references (`article`): each `[^ref]` it cites, numbered, a note opening that note and a message of
 *   the person's saying which conversation it was. Not where a line was learned: a source can cite without saying that (`sources`)
 * - `history`: how a page came to be and how it read before, on a screen of its own
 * - `sensitive`: lines that stay hidden until you show them
 * - `relevance`: the figure for how much current, sure context there is, and its bar
 * - `loops`: the things in Things a page is about (`things` are read through the source too)
 * - `talk`: a line to start a chat about the page with
 * - `export`: a page, or every page, as a file
 */
export const PAGES_PARTS = [
  "lead",
  "infobox",
  "photos",
  "roles",
  "relationLabels",
  "sources",
  "citations",
  "history",
  "sensitive",
  "relevance",
  "loops",
  "talk",
  "export",
] as const;
export type PagesPart = (typeof PAGES_PARTS)[number];
export type PagesHas = Readonly<Record<PagesPart, boolean>>;

/** A source with no part at all: pages, their lines and their connections. */
export const NO_PARTS: PagesHas = Object.freeze({
  lead: false,
  infobox: false,
  photos: false,
  roles: false,
  relationLabels: false,
  sources: false,
  citations: false,
  history: false,
  sensitive: false,
  relevance: false,
  loops: false,
  talk: false,
  export: false,
});

/** One line on a page: a fact about its subject, or a note that names it. */
export type PageLine = {
  /** The line's name on its page while the source holds it. */
  id: string;
  /** The line, whole. */
  text: string;
  /**
   * The line as said to you, where it says you by your name ("Lena Hart is Sam's wife" is "Lena Hart is your wife"): how the readings of what a
   * page is to you take it (../connections), since a fact is kept of you in the third person. Never shown. None where the line says no one by your name.
   */
  toYou?: string;
  /** When it was learned or last written (ms). */
  at: number;
  /** Where it was learned (`sources`), and where it was used since. */
  source?: Source;
  used?: Use[];
  /** How sure of it your Sylo is, 0 to 1 (`relevance`). */
  confidence?: number;
  /** Hidden until you show it (`sensitive`). */
  sensitive?: boolean;
  /** Its row in the infobox (`infobox`). */
  box?: Fact["box"];
  /** What the page is to you, where the note writer states it as a field (`../relationship`). Never read out of the words of `text`. */
  relation?: Relation;
};

/** A connection to another page: `label` is what that page is to this one, where the source says (`relationLabels`). */
export type PageLink = { to: string; label?: string; relation?: Relation };

/** One page, as every screen reads it. */
export type PageEntry = {
  /** Its name in a route. Opaque: never shown. */
  id: string;
  kind: Kind;
  name: string;
  /** A shorter name for the globe, when the name is long. */
  short?: string;
  /** How close it sits to you on the globe: 1 is the inner ring, 3 the far side. */
  ring: 1 | 2 | 3;
  /** In the index, and not drawn on the globe: there are more pages than the globe draws. */
  indexOnly?: boolean;
  /** Its lines, in the source's order. */
  lines: readonly PageLine[];
  /** The pages it is connected to. */
  links: readonly PageLink[];
  /** When anything last happened with it (ms). */
  at: number;
  /** Under its name on a card or a row ("Your daughter · 5 lines", "Person · 3 notes"), and on a card the line after it. */
  second: string;
  preview: string;
  /** `roles` */
  role?: string;
  /** What the page is to you as a field the source states (`../relationship`), where it does; `role` is only words to show. */
  relation?: Relation;
  /** `lead`: the paragraph, and when you rewrote it yourself */
  lead?: Sentence[];
  leadBy?: { at: number; was: string };
  /** The id your Sylo gave the page when it wrote it, where it has: the key its picture is kept under. None until the page has an article. */
  serverId?: string;
  /** Your Sylo's own page (the subject `Your Sylo`): drawn under its given name and its creature, never under the label it is kept by. */
  own?: "sylo";
  /** `photos` */
  photo?: Photo;
  /** `loops`: the ids of its things in Things */
  things?: string[];
  /** `infobox`: when the page was started */
  createdAt?: number;
  /** `infobox` or `lead`: when the page was last written (the box's Updated, and when its lead was refreshed) */
  updatedAt?: number;
  /** `relevance` */
  relevance?: number;
  /** How much the page matters, 0 to 100, and `you` when the person set it: where your Sylo keeps the page (a screen shows it as a bar, never as a number). */
  importance?: number;
  importanceBy?: "you";
  /** `talk`: what goes in Chat's message box, never sent for you */
  draft?: string;
  /**
   * `lead`, where the source's pages are written articles (`PagesSource.articles`): the page's article as your Sylo keeps it, read whole
   * by the one parser the store reads it with. Its lead, sections, infobox rows, references and connection labels are all drawn from
   * this and from nothing else; a page without one has none of them.
   */
  article?: WrittenArticle;
};

/** A page's written article, as a screen draws it: what your Sylo sent, what the one parser reads in it, and where its links lead. */
export type WrittenArticle = {
  read: ArticleRead;
  derived: DerivedArticle;
  /** The pages its rows and wikilinks name that are drawn here, by address (`person/ana-souza`): each one's id. */
  targets: ReadonlyMap<string, string>;
};

/** The last change that can be taken back, for a toast to offer. */
export type PagesUndo = { id: number; pageId: string; message: string };

export type PagesState = {
  /** Every page, yours among them when there is one. */
  pages: readonly PageEntry[];
  /** The pages' first read is still on its way: the screens show their bones, never that there are none. */
  loading: boolean;
  undoable?: PagesUndo;
  /**
   * The read stopped before every line was in (not connected, your Sylo sealed or busy): the pages are drawn from the `read` lines held,
   * of `total` where the source knows. Absent while the read goes on, and once every line is in.
   */
  partial?: { read: number; total?: number };
};

/** What can be done to a page and its lines. Each happens at once and can be taken back (`undo`) while `PagesState.undoable` says so. */
export interface PagesDoes {
  forget(pageId: string, lineId: string): void;
  forgetPage(pageId: string): void;
  undo(): void;
  dismissUndo(): void;
}

/** The things in Things, for a source whose pages have open loops among them. */
export interface PagesThings {
  subscribe(listener: () => void): () => void;
  getThings(): readonly Thing[];
}

export interface PagesSource {
  subscribe(listener: () => void): () => void;
  getState(): PagesState;
  /** Which parts its pages have. */
  readonly has: PagesHas;
  /** What a line is called where it is counted: a sample page's "lines", or the "notes" a derived page is made of. */
  readonly noun: "line" | "fact";
  /** Its pages are samples, and each screen says so under them. */
  readonly samples: boolean;
  /** The things its pages' open loops are; there where it has `loops`. */
  readonly things?: PagesThings;
  /** What can be done to a page and its lines; absent where a source only reads. */
  readonly does?: PagesDoes;
  /** Dev, where the source has other sets of pages to stand on (the sample store's "empty" and "imported"). */
  readonly devLoad?: (set: string) => void;
  /**
   * Where the pages are articles your Sylo keeps (a build with a backend's): reading a page's article when a screen shows it, the
   * person's own edit of it, and its removal. Absent for pages that have no article (the samples', a dev world's).
   */
  readonly articles?: PagesArticles;
  /**
   * Where the pages' lines are the notes of a list: each line is the list's note of the same id, and what can be done to one (correct in chat,
   * forget, put back, and forget a page's notes) is done through the list, with its own words for what happened and what didn't.
   * A screen draws such a line as the list draws it (../noted/PageNotes). Absent for pages whose lines are their own (the samples').
   */
  readonly notes?: NotedSource;
}

/**
 * The pages your Sylo keeps, as a signed-in build reads them (./live): each page's written article, whole, and nothing derived from it.
 * A screen derives the parts above (lead, infobox, links) from the article with `@sylo/mepedia`, the one parser the store uses, so what it
 * draws is what your Sylo reads (./articles turns them into `PageEntry.article` and `PagesArticles`).
 */

/** One page's article as your Sylo sent it, with the version and the store marker an edit of it names. */
export type ArticleRead = PageRead;

/**
 * Why something asked of a page didn't happen. `offline`, `locked`, `busy`: nothing changed. `changed`: the page moved on since it was read;
 * it is in `articles` as it is now. `gone`: no such page now. `reread`: your Sylo's store started again since the page was read.
 * `unknown`: sent and never answered. `unsendable`: too long, or not text. `refused`: the store's gate turned it down, with its `code`
 * and the article's `line` or the citation `ref` it names.
 */
export type ArticleWhy = "offline" | "locked" | "busy" | "changed" | "gone" | "reread" | "unknown" | "unsendable" | "refused";

/** What is being done to a page, or what became of the last thing asked of it. */
/** Why a page's article wasn't read: not connected, your Sylo sealed or busy, no such page now, or a Sylo that keeps no pages. */
export type ArticleUnread = "offline" | "locked" | "busy" | "gone" | "unavailable";

export type ArticleDoing =
  | { kind: "saving" }
  | { kind: "done"; page?: string }
  | { kind: "failed"; why: ArticleWhy; code?: string; line?: number; ref?: string };

export type ArticlesState = {
  status: PagesStatus;
  /** Most recently changed first: who and what each page is, and how long its article is, as far as they are paged in. */
  pages: readonly ListedPage[];
  more: boolean;
  /** The marker of the store the pages were read under: what a new page's edit names. */
  store?: string;
  total?: number;
  /** The articles read, by page id. */
  articles: ReadonlyMap<string, ArticleRead>;
  /** The pages whose article is being read now, by id. */
  reading: ReadonlySet<string>;
  /** The pages whose last read wasn't answered with the article, by id, and why: until the next read of each. */
  unread: ReadonlyMap<string, ArticleUnread>;
  /** What is being done to a page, by its id (a page not made yet: `you`, or `kind:name`). */
  doing: ReadonlyMap<string, ArticleDoing>;
};

export interface ArticlesSource {
  subscribe(listener: () => void): () => void;
  getState(): ArticlesState;
  /** A screen shows the pages: listed, and kept current. */
  watch(): void;
  unwatch(): void;
  loadMore(): void;
  /** Reads a page's article whole, into `articles`. */
  read(page: string): void;
  /** The person's own article for a page, whole, from the page as they read it. */
  edit(read: ArticleRead, article: string): void;
  /** The person's article for a subject's page, or theirs, not made yet. */
  start(store: string, subject: NoteSubject | "you", article: string): void;
  remove(read: ArticleRead): void;
  /** The person sets how much a listed page matters, at the version listed. */
  setImportance(listed: Pick<ListedPage, "page" | "version">, importance: number): void;
  settle(page: string): void;
  /** When the person's message `seq` was sent, where the chat holds it. */
  messageAt?(seq: number): number | undefined;
}

/**
 * How a page's written article stands for a screen that shows the page.
 *
 * - `none`: your Sylo keeps no article for it (or keeps no pages at all): the page is drawn from its notes, as ever
 * - `looking`: the list of pages your Sylo keeps is still being read, so whether it has one can't be told yet
 * - `reading`: it has one, and it is being read
 * - `read`: it is on the page (`PageEntry.article`)
 * - `unread`: it has one, or may have, and it couldn't be read: not connected, your Sylo sealed or busy, gone meanwhile
 */
export type WrittenStanding =
  | { kind: "none" }
  | { kind: "looking" }
  | { kind: "reading" }
  | { kind: "read"; read: ArticleRead }
  | { kind: "unread"; why: "offline" | "locked" | "busy" | "gone" | "unknown" };

/** A page as the person's edit names it: by its id here, and by who it is about where your Sylo keeps no article for it yet. */
export type WrittenTarget = Pick<PageEntry, "id" | "kind" | "name">;

/** What a screen does with a page's written article (./articles has it). */
export interface PagesArticles {
  subscribe(listener: () => void): () => void;
  /** Moves on whenever anything below may read otherwise: what a screen subscribes to. */
  version(): number;
  /** The id your Sylo gave the page for the subject `key` names, where it keeps a page for it. */
  pageId(key: string): string | undefined;
  /** A screen shows the page: its article is read, and read again whenever it changes, until the returned function is called. */
  show(page: string): () => void;
  standing(page: string): WrittenStanding;
  /** What is being done to the page's article from here, or what became of the last thing asked. */
  doing(page: string): ArticleDoing | undefined;
  /** The person's own article for the page, whole: over `base`, the article as they read it, or as the page's first where it has none. */
  save(page: WrittenTarget, base: ArticleRead | undefined, article: string): void;
  /** Removes the page's article, as the person read it. The notes it cites stay. */
  remove(read: ArticleRead): void;
  /** The person sets how much the page matters: a bar of five steps, never a number. Nothing happens where your Sylo keeps no such page. */
  setImportance(page: string, importance: number): void;
  /** Lets go of what became of the last thing asked of the page. */
  settle(page: string): void;
  /** The person's draft of the page's article, held in this device's memory until they save or discard it. */
  draft(page: string): string | undefined;
  /** The article the draft was written over (../written-view `editOver`): what a save of it goes over, so a write meanwhile isn't lost. */
  draftOver(page: string): ArticleRead | undefined;
  keepDraft(page: string, text: string | undefined, over?: ArticleRead): void;
  /** When the person's message `seq` was sent, where this device holds it: what a reference to it says. */
  messageAt(seq: number): number | undefined;
}
