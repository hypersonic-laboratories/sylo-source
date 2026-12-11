/**
 * Mepedia's pages over the list of notes itself: the pages a build with a backend draws, over the notes your Sylo keeps (../noted/live).
 *
 *   const pages = new NotedPages(liveNoted, { idOf: keyedPageIds(key) });   // ../noted/live-link makes the app's one
 *   pages.getState()      // { pages, loading, partial? }: the pages every note held makes (./derived), you first
 *   pages.notes           // the list: what is done to a page's notes is done through it, in its own words (../noted/PageNotes)
 *
 * WHAT IT READS
 * Every note, not the first page of them: a page is every note that names its subject, and a subject named only by an older note is a
 * page too. While the list holds older notes than the ones read, it asks for them (`readAll`), a page of the list at a time, for as long
 * as a screen shows the pages; your Sylo keeps at most 2000 notes, forty pages of fifty. Until they are all in, `loading` holds the
 * screens on their bones, so the globe never draws a world that is only the newest notes and then grows under the person. A read that
 * stops part-way (not connected, your Sylo sealed or busy, or a page of older notes turned down for a minute) draws the pages of the
 * notes held, and says how many those are (`partial`). Once drawn, the pages never go back to their bones while the same session's notes
 * are read on: they grow, and say from how many notes, until every one is in.
 *
 * WHEN THE PAGES ARE WORKED OUT AGAIN
 * When the list's lines change, and only then: the list hands over the same lines until a note is added, corrected, filed, forgotten or
 * put back, so a draw, a scroll or a tick of the clock works nothing out again. Ranks fall with time all at once (./derive), so the
 * clock alone moves nothing.
 *
 * A PAGE'S ID
 * `idOf` of the subject's name as names are compared: the same for the same subject on every read and after a reload (with the same
 * key), whatever its spelling or the order of its notes. A subject renamed to a name that compares otherwise is another page, with
 * another id. A build with a backend keys the ids with the device's own key (./derive `keyedPageIds`).
 *
 * THE ARTICLES YOUR SYLO KEEPS
 * A source of articles (`articles`: ./articles over ./live, in a build with a backend) turns on the parts an article makes true, `lead`,
 * `infobox`, `relationLabels` and `citations`, and hands each page whose subject has an article that article (`PageEntry.article`, read
 * by the store's own parser), its lead in brief, when it was written, and the labels its rows give its connections. A page whose subject
 * has none is drawn from its notes alone, as before: a part turned on draws nothing for a page without an article (./view).
 */
import { clockNow } from "../../things/time";
import type { NotedSource, NotedState } from "../noted/source";

import { pageId } from "./derive";
import { derivedEntries } from "./derived";
import { type ArticleRead, NO_PARTS, type PagesArticles, type PagesHas, type PagesSource, type PagesState } from "./source";

/** Articles for subjects, from wherever they are kept (./articles): the one for a subject, by its compared name, as last read. */
export interface PageArticles {
  subscribe(listener: () => void): () => void;
  /** The article kept for the subject `key` names (./written `YOU_KEY` for the person's own), as last read. */
  written(key: string): ArticleRead | undefined;
  /** How much the page kept for the subject `key` names matters, as listed (and whether the person set it); none where none is kept. */
  weight?(key: string): { importance: number; by?: "you" } | undefined;
  /**
   * Whether the person has a stake in the page kept for the subject `key` names (they wrote it, set how much it matters, or pinned a claim),
   * so it stays a page though its notes no longer make one; none where no page is kept. Absent where only whether one is kept is known.
   */
  kept?(key: string): { readonly theirs: boolean } | undefined;
  /** The subject's compared name the page at `address` is, where one is kept. */
  keyOf(address: string): string | undefined;
  /** What a screen does with them (read one when shown, the person's edit, a removal); absent where they are only read. */
  readonly screens?: PagesArticles;
}

export type NotedPagesOptions = {
  now?: () => number;
  /** A page's id for a subject's compared name. */
  idOf?: (key: string) => string;
  /** Articles for the pages: with them, a page whose subject has one is drawn from it too. */
  articles?: PageArticles;
  /** Told of an article that couldn't be read, once for each: its page is drawn from its notes alone. */
  unreadable?: (error: unknown) => void;
  /** The name the person gave, which a fact kept of them says them by. */
  person?: () => string | undefined;
};

/** How far the read of every note has got: still going (the bones), stopped part-way, or done. */
export function notesRead(state: Pick<NotedState, "status" | "lines" | "more" | "total" | "moreHeld">): Pick<PagesState, "loading" | "partial"> {
  const { status, lines, more, total } = state;
  // the first page still on its way
  if (lines.length === 0 && status === "loading") return { loading: true };
  if (!more) return { loading: false };
  const partial = { read: lines.length, ...(total === undefined ? {} : { total }) };
  // older notes to read, and a read that can go on: the next page is asked for (or on its way) as soon as the list can ask
  const going = status === "ready" || status === "loadingMore" || status === "checking" || status === "loading";
  if (going && state.moreHeld !== true) return { loading: true };
  return { loading: false, partial };
}

/** What an article makes true of a page: its lead and sections, its infobox's rows, what its connections are, and its references. */
export const ARTICLE_PARTS: PagesHas = Object.freeze({ ...NO_PARTS, lead: true, infobox: true, relationLabels: true, citations: true });

export class NotedPages implements PagesSource {
  readonly has: PagesHas;
  readonly noun = "fact" as const;
  readonly samples = false;
  readonly notes: NotedSource;
  readonly articles?: PagesArticles;
  readonly #now: () => number;
  readonly #idOf: (key: string) => string;
  readonly #articles: PageArticles | undefined;
  readonly #unreadable: ((error: unknown) => void) | undefined;
  readonly #person: (() => string | undefined) | undefined;
  #watching = 0;
  /** The pages were drawn (handed out not loading) from the notes of this session: they don't go back to their bones. */
  #drawn = false;
  #asking = false;
  #from: { lines: NotedState["lines"]; loading: boolean; read?: number; total?: number; articles: number } | undefined;
  #state: PagesState | undefined;
  /** Goes up when the articles change, so the pages are worked out again then too. */
  #articlesSeen = 0;

  constructor(notes: NotedSource, options: NotedPagesOptions = {}) {
    this.notes = notes;
    // the app's clock: today's time, or the day a dev link pins (`?at=`), so a page's name is said for the day it is read on
    this.#now = options.now ?? clockNow;
    this.#idOf = options.idOf ?? pageId;
    this.#articles = options.articles;
    this.#unreadable = options.unreadable;
    this.#person = options.person;
    this.has = options.articles === undefined ? NO_PARTS : ARTICLE_PARTS;
    if (options.articles?.screens !== undefined) this.articles = options.articles.screens;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#watching += 1;
    const unnotes = this.notes.subscribe(() => {
      this.#readOn();
      listener();
    });
    const unarticles = this.#articles?.subscribe(() => {
      this.#articlesSeen += 1;
      listener();
    });
    this.#readOn();
    return () => {
      this.#watching -= 1;
      unnotes();
      unarticles?.();
    };
  };

  readonly getState = (): PagesState => {
    const noted = this.notes.getState();
    const read = notesRead(noted);
    // a session's notes let go of (signed out, another account): its pages were never this one's
    if (noted.lines.length === 0) this.#drawn = false;
    // drawn once, the pages grow as the rest of the notes come, and say from how many
    const regrown = read.loading && this.#drawn && noted.more;
    const loading = regrown ? false : read.loading;
    const partial = regrown ? { read: noted.lines.length, ...(noted.total === undefined ? {} : { total: noted.total }) } : read.partial;
    if (!loading) this.#drawn = true;
    const was = this.#from;
    if (
      this.#state !== undefined &&
      was !== undefined &&
      was.lines === noted.lines &&
      was.loading === loading &&
      was.read === partial?.read &&
      was.total === partial?.total &&
      was.articles === this.#articlesSeen
    )
      return this.#state;
    // the same notes, read further or less far: the pages stay the same list
    const pages =
      this.#state !== undefined && was?.lines === noted.lines && was.articles === this.#articlesSeen
        ? this.#state.pages
        : derivedEntries(
            noted.lines.filter((line) => line.faded !== true),
            this.#now(),
            this.#idOf,
            this.#articles,
            this.#unreadable,
            this.#person?.(),
          );
    this.#from = { lines: noted.lines, loading, articles: this.#articlesSeen, ...(partial === undefined ? {} : { read: partial.read, total: partial.total }) };
    this.#state = { pages, loading, ...(partial === undefined ? {} : { partial }) };
    return this.#state;
  };

  /** While a screen shows the pages and older notes can be read, asks the list for every one; never from inside the list's own step. */
  #readOn(): void {
    const state = this.notes.getState();
    if (this.#watching === 0 || this.#asking || !state.more || state.status !== "ready" || state.readingAll) return;
    this.#asking = true;
    queueMicrotask(() => {
      this.#asking = false;
      const now = this.notes.getState();
      if (this.#watching > 0 && now.more && now.status === "ready" && !now.readingAll) this.notes.does?.readAll();
    });
  }
}
