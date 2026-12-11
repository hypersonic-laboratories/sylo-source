/**
 * The articles your Sylo keeps, as Mepedia's pages hold them: the one place the pages worked out from notes (./noted) meet the pages your
 * Sylo writes (./live). A page your Sylo keeps is a subject's, found by the subject's name as names are compared (or the person's own), so
 * the page drawn from that subject's notes carries its article; a page with no article is drawn from its notes alone, as before.
 *
 *   const articles = new ArticlePages(liveArticles, { idOf: livePageId });   // ../noted/live-link makes the app's one
 *   new NotedPages(liveNoted, { idOf: livePageId, articles });              // the pages carry each article (`PageEntry.article`)
 *   articles.show(pageId)                                                   // a screen shows a page: its article is read, and kept current
 *   articles.save(page, read, text);  articles.remove(read);                // the person's own edit, and its removal
 *
 * WHAT IT READS, AND WHEN
 * While anything watches (the pages a screen shows), every page your Sylo keeps is listed, fifty at a time until none is left, so a page's
 * article is never missed for being listed late. A page's article is read whole while a screen shows that page, and read again whenever
 * your Sylo says it changed (./live does that). With `readAhead`, the first that many pages listed (the latest changed) are read too while
 * the list is ready, a few at a time, so the globe's card, the index and the panel carry each article's lead before its page is opened,
 * and an article your Sylo writes in the background (a `page` frame, no turn) shows wherever its page is drawn without a restart. One read
 * ahead that came back without its article is asked again only when its page changes or the pages are ready again. Nothing is kept on the
 * device: the articles read are the session's, in memory, and go with it.
 *
 * THE PERSON'S DRAFT
 * What the person writes in a page's edit box is held here, in memory, until they save it or discard it: an edit your Sylo turned down,
 * or one the page moved on from meanwhile (`changed`), keeps every word for them to try again. Drafts go when the store they were written
 * against is let go (a sign-out, another account, a store read back), never to the device's storage.
 *
 * Nothing here is logged or reported: a page's article and the person's draft are theirs.
 */
import type { ListedPage } from "@sylo/protocol/client/frames";

import { YOU } from "../types";

import type { PageArticles } from "./noted";
import type { ArticleDoing, ArticleRead, ArticlesSource, ArticlesState, PagesArticles, WrittenStanding, WrittenTarget } from "./source";
import { keyOfPage, YOU_ADDRESS, YOU_KEY } from "./written";

export type ArticlePagesOptions = {
  /** A page's id for a subject's compared name: the very ids the pages worked out from notes have. */
  idOf: (key: string) => string;
  /** How many of the pages listed first (the latest changed) are read before a screen shows them: none unless said. */
  readAhead?: number;
};

/** The most reads on their way at once, those a screen asked for included, before another is read ahead. */
export const READS_AHEAD_AT_ONCE = 4;

type Index = {
  from: readonly ListedPage[];
  byId: ReadonlyMap<string, ListedPage>;
  byKey: ReadonlyMap<string, ListedPage>;
  byAddress: ReadonlyMap<string, ListedPage>;
};

const EMPTY: Index = { from: [], byId: new Map(), byKey: new Map(), byAddress: new Map() };

/** What the person's edit of a page not made yet is known by while it goes (./live `start`): `you`, or `kind:name`. */
const startKey = (page: WrittenTarget): string => (page.id === YOU ? "you" : `${page.kind}:${page.name}`);

export class ArticlePages implements PageArticles, PagesArticles {
  readonly screens: PagesArticles = this;
  readonly #source: ArticlesSource;
  readonly #idOf: (key: string) => string;
  readonly #readAhead: number;
  /** The pages read ahead, by your Sylo's id, at the version they were listed at when asked: asked again only at another. */
  readonly #aheadAsked = new Map<string, number>();
  readonly #listeners = new Set<() => void>();
  #unsource: (() => void) | undefined;
  /** A page's id here for each subject's compared name: the same function, worked out once a name. */
  readonly #ids = new Map<string, string>();
  #index: Index = EMPTY;
  /** The pages a screen shows now, by id, and how many screens show each. */
  readonly #shown = new Map<string, number>();
  /** The person's drafts, by page, each with the article it was written over (none for a page that had none). */
  readonly #drafts = new Map<string, { text: string; over?: ArticleRead }>();
  /** The person's edits of pages not made yet, by the page's id here: what ./live knows each by while it goes. */
  readonly #starts = new Map<string, string>();
  /** The page your Sylo keeps that the person's last edit or removal of each page here was of, by the page's id here: its answer stays theirs if the page goes. */
  readonly #asked = new Map<string, string>();
  /** Pages whose article is read once more however its last read went: one just shown, or every one shown once the pages are ready again. */
  readonly #retry = new Set<string>();
  #store: string | undefined;
  #status: ArticlesState["status"] | undefined;
  #asking = false;
  #version = 0;
  #unwatching: ReturnType<typeof setTimeout> | undefined;

  constructor(source: ArticlesSource, options: ArticlePagesOptions) {
    this.#source = source;
    this.#idOf = options.idOf;
    this.#readAhead = Math.max(0, options.readAhead ?? 0);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (this.#unsource === undefined) {
      clearTimeout(this.#unwatching);
      this.#unwatching = undefined;
      this.#unsource = this.#source.subscribe(() => this.#changed());
      this.#source.watch();
      this.#changed();
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0 || this.#unsource === undefined) return;
      // a screen that goes and another that comes in the same moment (a route replaced) keeps the list: let go only once nothing watches
      clearTimeout(this.#unwatching);
      this.#unwatching = setTimeout(() => {
        this.#unwatching = undefined;
        if (this.#listeners.size > 0 || this.#unsource === undefined) return;
        this.#unsource();
        this.#unsource = undefined;
        this.#aheadAsked.clear();
        this.#source.unwatch();
      }, 0);
    };
  };

  // ───────────────────────────────────────── what the pages worked out from notes read (./noted `PageArticles`)

  /** The article your Sylo keeps for the subject `key` names, as last read; none where it keeps none, or it hasn't been read. */
  written(key: string): ArticleRead | undefined {
    const listed = this.#indexed().byKey.get(key);
    return listed === undefined ? undefined : this.#source.getState().articles.get(listed.page);
  }

  /** The id your Sylo gave the page for the subject `key` names, where it keeps one: what its picture is kept under. */
  pageId(key: string): string | undefined {
    return this.#indexed().byKey.get(key)?.page;
  }

  /** Whether the list of pages has been read in full: a subject with no page in it then has none, and before then it may have one not read yet. */
  complete(): boolean {
    const state = this.#source.getState();
    return state.status === "ready" && !state.more;
  }

  /** Whether the person has a stake in the page kept for the subject `key` names: not written by your Sylo, rated by them, or pinned. */
  kept(key: string): { readonly theirs: boolean } | undefined {
    const listed = this.#indexed().byKey.get(key);
    if (listed === undefined) return undefined;
    return { theirs: listed.by !== "sylo" || listed.importanceBy === "you" || (this.#source.getState().articles.get(listed.page)?.pins ?? 0) > 0 };
  }

  /** How much the page kept for the subject `key` names matters, as listed. */
  weight(key: string): { importance: number; by?: "you" } | undefined {
    const listed = this.#indexed().byKey.get(key);
    if (listed?.importance === undefined) return undefined;
    return { importance: listed.importance, ...(listed.importanceBy === undefined ? {} : { by: listed.importanceBy }) };
  }

  /** The subject's compared name a page's address names, where your Sylo keeps that page (the person's own whether or not it does). */
  keyOf(address: string): string | undefined {
    if (address === YOU_ADDRESS) return YOU_KEY;
    const listed = this.#indexed().byAddress.get(address);
    return listed === undefined ? undefined : keyOfPage(listed);
  }

  // ───────────────────────────────────────── what a screen does (./source `PagesArticles`)

  show(page: string): () => void {
    this.#shown.set(page, (this.#shown.get(page) ?? 0) + 1);
    this.#retry.add(page);
    this.#readShown();
    let shown = true;
    return () => {
      if (!shown) return;
      shown = false;
      const count = (this.#shown.get(page) ?? 1) - 1;
      if (count > 0) this.#shown.set(page, count);
      else this.#shown.delete(page);
    };
  }

  standing(page: string): WrittenStanding {
    const state = this.#source.getState();
    // a Sylo that keeps no pages: every page is its notes, as before
    if (state.status === "unavailable") return { kind: "none" };
    const listed = this.#indexed().byId.get(page);
    if (listed === undefined) {
      if (state.status === "ready" && !state.more) return { kind: "none" };
      if (state.status === "offline") return { kind: "unread", why: "offline" };
      if (state.status === "locked") return { kind: "unread", why: "locked" };
      if (state.status === "busy") return { kind: "unread", why: "busy" };
      return { kind: "looking" };
    }
    const held = state.articles.get(listed.page);
    // an article read before it changed again stays drawn while the newer one is read: never bones over words already there
    if (held !== undefined) return { kind: "read", read: held };
    const unread = state.unread.get(listed.page);
    if (unread === "unavailable") return { kind: "none" };
    if (unread !== undefined) return { kind: "unread", why: unread };
    if (state.reading.has(listed.page) || this.#shown.has(page)) return { kind: "reading" };
    return { kind: "unread", why: "unknown" };
  }

  doing(page: string): ArticleDoing | undefined {
    const { doing } = this.#source.getState();
    const start = this.#starts.get(page);
    const started = start === undefined ? undefined : doing.get(start);
    if (started !== undefined) return started;
    const listed = this.#indexed().byId.get(page);
    const asked = this.#asked.get(page);
    return (listed === undefined ? undefined : doing.get(listed.page)) ?? (asked === undefined ? undefined : doing.get(asked));
  }

  save(page: WrittenTarget, base: ArticleRead | undefined, article: string): void {
    if (base !== undefined) {
      this.#starts.delete(page.id);
      this.#asked.set(page.id, base.page);
      this.#source.edit(base, article);
      return;
    }
    const start = startKey(page);
    this.#starts.set(page.id, start);
    const store = this.#source.getState().store;
    this.#source.start(store ?? "", page.id === YOU ? "you" : { name: page.name, kind: page.kind }, article);
  }

  remove(read: ArticleRead): void {
    const key = keyOfPage(read);
    this.#asked.set(key === YOU_KEY ? YOU : this.#idFor(key), read.page);
    this.#source.remove(read);
  }

  setImportance(page: string, importance: number): void {
    const listed = this.#indexed().byId.get(page);
    if (listed === undefined) return;
    this.#asked.set(page, listed.page);
    this.#source.setImportance(listed, importance);
  }

  settle(page: string): void {
    const start = this.#starts.get(page);
    if (start !== undefined) this.#source.settle(start);
    this.#starts.delete(page);
    const listed = this.#indexed().byId.get(page);
    if (listed !== undefined) this.#source.settle(listed.page);
    const asked = this.#asked.get(page);
    if (asked !== undefined) this.#source.settle(asked);
    this.#asked.delete(page);
  }

  messageAt(seq: number): number | undefined {
    return this.#source.messageAt?.(seq);
  }

  draft(page: string): string | undefined {
    return this.#drafts.get(page)?.text;
  }

  draftOver(page: string): ArticleRead | undefined {
    return this.#drafts.get(page)?.over;
  }

  keepDraft(page: string, text: string | undefined, over?: ArticleRead): void {
    const held = this.#drafts.get(page);
    if (text === undefined ? !this.#drafts.delete(page) : held?.text === text && held.over === over) return;
    if (text !== undefined) this.#drafts.set(page, over === undefined ? { text } : { text, over });
    this.#tell();
  }

  /** Lets go of every draft and every edit asked: a sign-out, or the session's chat let go. */
  letGo(): void {
    this.#drafts.clear();
    this.#starts.clear();
    this.#asked.clear();
    this.#tell();
  }

  // ─────────────────────────────────────────

  /** The pages listed, by the ids they have here, by subject and by address: worked out again only when the list changes. */
  #indexed(): Index {
    const { pages } = this.#source.getState();
    if (this.#index.from === pages) return this.#index;
    const byId = new Map<string, ListedPage>();
    const byKey = new Map<string, ListedPage>();
    const byAddress = new Map<string, ListedPage>();
    for (const listed of pages) {
      const key = keyOfPage(listed);
      byKey.set(key, listed);
      byAddress.set(listed.address, listed);
      byId.set(key === YOU_KEY ? YOU : this.#idFor(key), listed);
    }
    this.#index = { from: pages, byId, byKey, byAddress };
    return this.#index;
  }

  #idFor(key: string): string {
    const known = this.#ids.get(key);
    if (known !== undefined) return known;
    const id = this.#idOf(key);
    this.#ids.set(key, id);
    return id;
  }

  #changed(): void {
    const state: ArticlesState = this.#source.getState();
    // the store the drafts were written against was let go (signed out, another account, read back): so are they
    if (state.store !== this.#store) {
      if (this.#store !== undefined) {
        this.#drafts.clear();
        this.#starts.clear();
        this.#asked.clear();
      }
      this.#aheadAsked.clear();
      this.#store = state.store;
    }
    // ready again (connected, unsealed, no longer busy): a page shown whose read came back without its article is read again, and so is
    // every page read ahead
    if (state.status === "ready" && this.#status !== "ready") {
      for (const page of this.#shown.keys()) this.#retry.add(page);
      this.#aheadAsked.clear();
    }
    this.#status = state.status;
    this.#readShown();
    this.#tell();
  }

  /**
   * Lists on to the end, reads each page a screen shows that isn't read or being read, and reads ahead (`readAhead`); never from inside the
   * source's own step.
   */
  #readShown(): void {
    if (this.#asking) return;
    this.#asking = true;
    queueMicrotask(() => {
      this.#asking = false;
      if (this.#unsource === undefined) return;
      const state = this.#source.getState();
      if (state.status === "ready" && state.more) this.#source.loadMore();
      const { byId } = this.#indexed();
      for (const page of this.#shown.keys()) {
        const listed = byId.get(page);
        if (listed === undefined) continue;
        const again = this.#retry.delete(page);
        if (state.reading.has(listed.page) || state.articles.has(listed.page)) continue;
        if (state.unread.has(listed.page) && !again) continue;
        this.#source.read(listed.page);
      }
      this.#readAheadOf(this.#source.getState());
    });
  }

  /** Reads the first `readAhead` pages listed that aren't read, being read, or asked at their version, while the list is ready. */
  #readAheadOf(state: ArticlesState): void {
    if (this.#readAhead === 0 || state.status !== "ready") return;
    let going = state.reading.size;
    for (const listed of state.pages.slice(0, this.#readAhead)) {
      if (going >= READS_AHEAD_AT_ONCE) return;
      if (state.reading.has(listed.page) || state.articles.has(listed.page)) continue;
      if (this.#aheadAsked.get(listed.page) === listed.version) continue;
      this.#aheadAsked.set(listed.page, listed.version);
      going += 1;
      this.#source.read(listed.page);
    }
  }

  readonly version = (): number => this.#version;

  #tell(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }
}
