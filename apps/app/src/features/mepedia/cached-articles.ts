/**
 * The pages your Sylo keeps and their articles, drawn at once from what the last launch kept (./cached), until the list is read again.
 *
 *   export const liveArticles = new KeptArticles({ newId });   // ./noted/live-link: a `LivePages` that opens on the kept list and articles
 *
 * A page with an article draws its lead, its infobox and its connections' labels from it (./pages/articles over ./pages/noted), so the front's
 * globe and the index would show those only after the list and the first articles were read. The kept list and articles stand in for them.
 *
 * WHAT THE SCREENS SEE
 * While the live list is not whole (nothing came yet, or the rest of it is still being paged in), the state is the kept one: its pages as listed,
 * the articles kept for the latest changed of them, `ready` and with nothing more to page in, so a page the list doesn't hold is drawn from its
 * notes at once and not held behind a "reading" it would otherwise wait out. Reads asked meanwhile (`read`: a page shown, the latest changed
 * read ahead) are put off until the live list is whole, a few at a time as the pages read ahead are, and the rest of the list is paged in here.
 *
 * When the live list is whole its state is handed out, with the kept articles still in it for each page they are still the article of: the page
 * is listed, under the same store, and no article read this session stands in their place. An article kept at an older version than the list
 * names is drawn while the newer one is read, as a changed article is. So an article never goes to bones and comes back, and a page that
 * changed since the last launch is read again, once.
 *
 * WHAT IS KEPT, AND WHEN
 * Once the list is whole, the list and the articles (the latest changed first, up to the budget) are written, 800 ms after the last change,
 * each only when it differs from what was written last. A list that is only a wait never replaces a kept one, and nothing empty is written:
 * a list your Sylo says is whole and has no page drops what was kept.
 */
import type { ListedPage } from "@sylo/protocol/client/frames";
import type { PageRead } from "@sylo/protocol/client/pages";

import { dropCached, isCacheOpen, onCacheOpen, readCached, WRITE_AFTER_MS, writeCached } from "../../core/cache/cache";

import { isKeptList, isKeptPages, type KeptList, keptList, keptPages, LIST_SLOT, PAGES_SLOT } from "./cached";
import { LivePages, type PagesLink } from "./pages/live";
import type { ArticlesState } from "./pages/source";

/** The most reads a flush of the put-off ones keeps on their way at once (the same as the pages read ahead are held to). */
const AT_ONCE = 4;

type Kept = { readonly list: KeptList; readonly reads: ReadonlyMap<string, PageRead> };

/** Whether the live list is whole: every page paged in and current, or said to be unavailable, so nothing kept stands in for it. */
export function listWhole(state: Pick<ArticlesState, "status" | "more">): boolean {
  return (state.status === "ready" && !state.more) || state.status === "unavailable";
}

/** The state drawn over the kept list: the live state's reads and doings, over the pages and articles kept, as a list that is read to its end. */
export function overlayPages(live: ArticlesState, kept: Kept): ArticlesState {
  const { total: _total, ...rest } = live;
  return {
    ...rest,
    status: "ready",
    pages: kept.list.pages,
    more: false,
    store: kept.list.store,
    ...(kept.list.total === undefined ? {} : { total: kept.list.total }),
    articles: kept.reads,
  };
}

/** The live state with the kept articles still the article of their page added to it: the live state itself when there are none. */
export function mergePages(live: ArticlesState, kept: Kept): ArticlesState {
  if (kept.reads.size === 0) return live;
  const listed = new Map<string, ListedPage>(live.pages.map((each) => [each.page, each]));
  let articles: Map<string, PageRead> | undefined;
  for (const [page, read] of kept.reads) {
    if (live.articles.has(page) || live.store !== read.store || !listed.has(page)) continue;
    articles ??= new Map(live.articles);
    articles.set(page, read);
  }
  return articles === undefined ? live : { ...live, articles };
}

/** The live list's own state and subscription, taken before the class below covers them (a field's initializer sees the one it inherited). */
function covered(live: LivePages): { get: () => ArticlesState; subscribe: (listener: () => void) => () => void } {
  return { get: live.getState, subscribe: live.subscribe };
}

export class KeptArticles extends LivePages {
  /** The live list's own state and subscription, taken before they are covered below. */
  readonly #live = covered(this);
  #kept: Kept | undefined;
  #looked = false;
  readonly #told = new Set<() => void>();
  #memo: { live: ArticlesState; kept: Kept; state: ArticlesState } | undefined;
  /** The pages whose read was asked while the kept list stood in, in the order asked. */
  readonly #deferred = new Set<string>();
  /** The version of each kept article's page that was read again for being newer: asked once each. */
  readonly #refreshed = new Map<string, number>();
  /** What the live list held when last looked at for writing, and the signatures of what was last written. */
  #seenFrom: { pages: ArticlesState["pages"]; articles: ArticlesState["articles"]; store: string | undefined; total: number | undefined } | undefined;
  #wrote: { list?: string; pages?: string } = {};
  #timer: ReturnType<typeof setTimeout> | undefined;
  #paging = false;
  #settling = false;
  #linking = false;

  constructor(options: ConstructorParameters<typeof LivePages>[0]) {
    super(options);
    onCacheOpen(() => {
      // a cache opened is a cache of one account: what was kept for the last, or waited to be written for it, is let go, and this one is looked in
      // once; someone looking already is given it at once
      this.#let();
      this.#looked = false;
      if (this.#told.size > 0) this.#look();
    });
  }

  override readonly getState = (): ArticlesState => {
    this.#look();
    const live = this.#live.get();
    const kept = this.#kept;
    if (kept === undefined) return live;
    if (live.status === "unavailable") {
      // a Sylo that keeps no pages: nothing kept is a page of it
      this.#kept = undefined;
      return live;
    }
    if (this.#memo?.live === live && this.#memo.kept === kept) return this.#memo.state;
    const state = listWhole(live) ? mergePages(live, kept) : overlayPages(live, kept);
    this.#memo = { live, kept, state };
    return state;
  };

  override readonly subscribe = (listener: () => void): (() => void) => {
    this.#told.add(listener);
    const off = this.#live.subscribe(() => {
      this.#seen();
      listener();
    });
    this.#look();
    return () => {
      this.#told.delete(listener);
      off();
    };
  };

  /** Reads a page's article; put off while the kept list stands in for the live one, which has not been read yet. */
  override read(page: string): void {
    if (this.#covering()) {
      this.#deferred.add(page);
      return;
    }
    super.read(page);
  }

  /** Lets go of the chat linked, and with it of what was kept and what waited to be written (a sign-out, or the session's chat let go). */
  override unlink(chat?: PagesLink): void {
    super.unlink(chat);
    if (this.#linking) return;
    this.#let();
    // a sign-out (no chat named: auth/endSession) looks in no cache until one opens for the next account, so a screen drawing between this and the
    // wipe finds nothing; the session's chat let go leaves the same account's cache to be looked in again
    this.#looked = chat === undefined;
    for (const listener of [...this.#told]) listener();
  }

  /** Links `chat` (which lets go of the one linked before, as a link does: no sign-out). */
  override link(chat: PagesLink): void {
    this.#linking = true;
    try {
      super.link(chat);
    } finally {
      this.#linking = false;
    }
  }

  /** Lets go of the kept list and articles, what was asked of them and any write waiting. */
  #let(): void {
    this.#kept = undefined;
    this.#memo = undefined;
    this.#deferred.clear();
    this.#refreshed.clear();
    this.#seenFrom = undefined;
    this.#wrote = {};
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Whether the kept list is what is drawn: it is there, and the live list is not whole yet. */
  #covering(): boolean {
    const live = this.#live.get();
    return this.#kept !== undefined && !listWhole(live);
  }

  /** Reads the kept list and articles, once the cache is open and when someone looks. */
  #look(): void {
    if (this.#looked || !isCacheOpen()) return;
    this.#looked = true;
    if (listWhole(this.#live.get())) return;
    const list = readCached(LIST_SLOT, isKeptList);
    if (list === undefined) return;
    const pages = readCached(PAGES_SLOT, isKeptPages);
    // articles kept under another store than the list's are no articles of it
    const reads = new Map((pages?.store === list.store ? pages.reads : []).map((read) => [read.page, read] as const));
    this.#kept = { list, reads };
    // what is kept is what is written already
    if (this.#told.size > 0) queueMicrotask(() => [...this.#told].forEach((listener) => listener()));
  }

  /** The live list moved: page in the rest of it while the kept one is drawn, read what was put off once it is whole, and keep it. */
  #seen(): void {
    const live = this.#live.get();
    const kept = this.#kept;
    if (kept !== undefined && !listWhole(live)) {
      // the articles' source pages the list in only where the state says there are more, and the kept state says there are none
      if (live.status === "ready" && live.more && !this.#paging) {
        this.#paging = true;
        queueMicrotask(() => {
          this.#paging = false;
          this.loadMore();
        });
      }
      return;
    }
    if (live.status === "unavailable") return;
    // reads are asked from the next step, never from inside the list's own
    if (!this.#settling && (kept !== undefined || this.#deferred.size > 0)) {
      this.#settling = true;
      queueMicrotask(() => {
        this.#settling = false;
        const now = this.#live.get();
        if (!listWhole(now) || now.status === "unavailable") return;
        if (this.#kept !== undefined) this.#refresh(now, this.#kept);
        this.#flush();
      });
    }
    this.#keep(live);
  }

  /** A kept article whose page the list now names at a newer version is read again, once for each version; it is drawn meanwhile. */
  #refresh(live: ArticlesState, kept: Kept): void {
    for (const listed of live.pages) {
      const read = kept.reads.get(listed.page);
      if (read === undefined || read.store !== live.store || listed.version <= read.version) continue;
      if (live.articles.has(listed.page) || live.reading.has(listed.page) || this.#refreshed.get(listed.page) === listed.version) continue;
      this.#refreshed.set(listed.page, listed.version);
      super.read(listed.page);
    }
  }

  /** Reads, a few at a time, the pages asked for while the kept list stood in, unless an article already stands for them. */
  #flush(): void {
    if (this.#deferred.size === 0) return;
    const state = this.getState();
    let going = state.reading.size;
    for (const page of [...this.#deferred]) {
      if (going >= AT_ONCE) return;
      this.#deferred.delete(page);
      if (state.articles.has(page)) continue;
      going += 1;
      super.read(page);
    }
  }

  /** Writes the list and the articles a moment after they last changed, once the list is whole. */
  #keep(live: ArticlesState): void {
    if (live.store === undefined) return;
    const from = this.#seenFrom;
    if (from?.pages === live.pages && from.articles === live.articles && from.store === live.store && from.total === live.total) return;
    this.#seenFrom = { pages: live.pages, articles: live.articles, store: live.store, total: live.total };
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const state = this.getState();
      const store = state.store;
      if (store === undefined || !listWhole(state) || state.status === "unavailable") return;
      // nothing empty is written: a list your Sylo says is whole and has no page (or none with an article) drops what was kept
      if (state.pages.length === 0) {
        dropCached(LIST_SLOT);
        dropCached(PAGES_SLOT);
        this.#wrote = {};
        return;
      }
      const list = keptList(store, state.pages, state.total);
      const listSignature = JSON.stringify([
        store,
        state.total,
        list.pages.map((each) => [each.page, each.version, each.importance, each.importanceBy, each.title]),
      ]);
      if (listSignature !== this.#wrote.list && writeCached(LIST_SLOT, list)) this.#wrote.list = listSignature;
      const pages = keptPages(
        store,
        list.pages.map((each) => each.page),
        (page) => state.articles.get(page),
      );
      if (pages.reads.length === 0) {
        dropCached(PAGES_SLOT);
        this.#wrote.pages = undefined;
        return;
      }
      const pagesSignature = JSON.stringify([store, pages.reads.map((read) => [read.page, read.version])]);
      if (pagesSignature !== this.#wrote.pages && writeCached(PAGES_SLOT, pages)) this.#wrote.pages = pagesSignature;
    }, WRITE_AFTER_MS);
  }
}
