/**
 * A signed-in build's Mepedia pages as your Sylo keeps them, beside the notes (../noted/live): the list, each page's article when a screen
 * reads it, and the person's own edit and removal, over the chat's own connection (client protocol, rules 186 to 195). This file turns
 * what the chat's session holds into what a screen will draw (`ArticlesState`, ../pages/source): nothing here opens a connection, keeps
 * anything on the device, or derives anything from an article. A screen derives the infobox, the links and the summary with
 * `@sylo/mepedia`, the one parser the store reads articles with too. No screen reads this yet.
 *
 *   const live = new LivePages({ newId });   // ./live-link's one, linked with the notes to the session's chat
 *   live.link(chat);
 *   live.watch();  live.read(pageId);  live.edit(read, article);  live.remove(read);
 *
 * WHAT IT WILL NOT DO
 * - Ask for a change to a page that isn't the one the person read. An edit and a removal are asked for with the page as it was read
 *   (`ArticleRead`): its version, and the marker of the store it was read under (rule 138). Your Sylo checks both; a page that moved on
 *   comes back as it is now (`shown`), and nothing is merged.
 * - Keep an article longer than a screen wants it, or one that moved on. The articles read are held in memory for the session linked,
 *   dropped with it, and read again when your Sylo says the page changed, or when the list read after a reconnect or under another
 *   store says it did (a `page` frame never reaches a device that was away).
 *
 * Nothing here is logged or reported: a page's article is the person's.
 */
import type { ListedPage, NoteSubject } from "@sylo/protocol/client/frames";
import type { PageRead, PagesView } from "@sylo/protocol/client/pages";

import type { ChatSnapshot, ChatStore, PageEvent } from "@/core/chat/store";

import type { ArticleDoing, ArticleRead, ArticlesSource, ArticlesState, ArticleUnread, ArticleWhy } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type PagesLink = Pick<
  ChatStore,
  "pages" | "listPages" | "morePages" | "forgetPages" | "getPage" | "editPage" | "removePage" | "setPageImportance" | "onPages" | "subscribe"
> & { getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status"> & Partial<Pick<ChatSnapshot, "items">> };

export type LivePagesOptions = {
  /** A fresh random id for each request and op. */
  newId: () => string;
};

/** What your Sylo's answer means for the person, where it wasn't done. */
export function articleWhy(event: Extract<PageEvent, { kind: "page_result" }>): ArticleWhy | undefined {
  if (event.outcome === "done") return undefined;
  if (event.outcome === "offline" || event.outcome === "unknown") return event.outcome;
  switch (event.code) {
    case "no_keys":
      return "locked";
    case "busy":
      return "busy";
    case "stale":
      return "reread";
    case "gone":
      return "gone";
    case "changed":
      return "changed";
    default:
      // the store's gate refused it: its code, with the line or the citation it named, is on `doing`
      return "refused";
  }
}

const NO_PAGES: readonly ListedPage[] = Object.freeze([]);

/** The same lines in the same order: the list the chat holds is copied out on every read, its lines are not. */
const sameList = (a: readonly ListedPage[], b: readonly ListedPage[]): boolean => a === b || (a.length === b.length && a.every((each, i) => each === b[i]));

export class LivePages implements ArticlesSource {
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  #chat: PagesLink | undefined;
  #unhear: (() => void) | undefined;
  /** A screen wants the list: it is asked for whenever a chat is linked, and kept current from then on. */
  #watched = false;
  /** The articles read, by page id, as your Sylo sent them: one session's, in memory only. */
  readonly #articles = new Map<string, ArticleRead>();
  /** The pages a screen asked to read, by the request on its way: read again when they change. */
  readonly #reading = new Map<string, string>();
  /** The pages whose last read came back without the article, and why: until each is read again. */
  readonly #unread = new Map<string, ArticleUnread>();
  /** The ops on their way and what became of each, by page id. */
  readonly #doing = new Map<string, ArticleDoing>();
  /** The page each op on its way is for. */
  readonly #ops = new Map<string, string>();
  #state: ArticlesState = { status: "idle", pages: NO_PAGES, more: false, articles: new Map(), reading: new Set(), unread: new Map(), doing: new Map() };

  constructor(options: LivePagesOptions) {
    this.#newId = options.newId;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): ArticlesState => this.#state;

  /** Links `chat`, for as long as it is the session's. Whatever another session read or asked is let go first. */
  link(chat: PagesLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    // whatever was asked while no session was linked is not this session's to see: the person signing in may be another
    this.#letGo();
    this.#chat = chat;
    const unhear = chat.onPages((event) => this.#heard(event));
    const unwatch = chat.subscribe(() => this.#chatMoved());
    this.#unhear = () => {
      unhear();
      unwatch();
    };
    if (this.#watched) chat.listPages();
    this.#publish();
  }

  /** Lets go of the chat linked, or of `chat` if it is the one: its pages and every article held here go with it. */
  unlink(chat?: PagesLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    const linked = this.#chat;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    linked.forgetPages();
    this.#letGo();
    this.#publish();
  }

  /** Lets go of every article read and everything asked, and what became of it. */
  #letGo(): void {
    this.#articles.clear();
    this.#reading.clear();
    this.#unread.clear();
    this.#doing.clear();
    this.#ops.clear();
  }

  /** A screen shows the pages: they are listed, and kept current. */
  watch(): void {
    this.#watched = true;
    this.#chat?.listPages();
    this.#publish();
  }

  /** No screen shows them: the list and the articles read are let go. Ops on their way stay, and are still told. */
  unwatch(): void {
    this.#watched = false;
    this.#chat?.forgetPages();
    this.#articles.clear();
    this.#reading.clear();
    this.#unread.clear();
    this.#publish();
  }

  loadMore(): void {
    this.#chat?.morePages();
  }

  /** Reads a page's article whole, by its id: it lands in `articles`, and is read again whenever your Sylo says the page changed. */
  read(page: string): void {
    const chat = this.#chat;
    if (chat === undefined) return;
    const requestId = this.#newId();
    this.#reading.set(requestId, page);
    this.#unread.delete(page);
    chat.getPage(requestId, { page });
    this.#publish();
  }

  /** The person's own words for a page, whole, from the page as they read it. */
  edit(read: ArticleRead, article: string): void {
    this.#op(read.page, (chat, opId) => chat.editPage(opId, read.store, { page: read.page, version: read.version }, article));
  }

  /** The person's words for a subject's page, or theirs, not made yet: `store` is the marker the list was read under. */
  start(store: string, subject: NoteSubject | "you", article: string): void {
    this.#op(subject === "you" ? "you" : `${subject.kind}:${subject.name}`, (chat, opId) =>
      chat.editPage(opId, store, subject === "you" ? { you: true } : { subject }, article),
    );
  }

  /** Removes a page's article, as the person read it. The notes it cites stay. */
  remove(read: ArticleRead): void {
    this.#op(read.page, (chat, opId) => chat.removePage(opId, read.store, read.page, read.version));
  }

  /** The person sets how much a listed page matters, at the version listed; the store marker is the list's. */
  setImportance(listed: Pick<ListedPage, "page" | "version">, importance: number): void {
    const store = this.#state.store;
    if (store === undefined) return;
    this.#op(listed.page, (chat, opId) => chat.setPageImportance(opId, store, listed.page, listed.version, importance));
  }

  /**
   * When the person's message `seq` was sent, where the chat holds it: what a page's reference to that message says (a citation
   * `[^t<seq>]`). Read from the chat's own transcript, never asked of your Sylo.
   */
  messageAt(seq: number): number | undefined {
    for (const item of this.#chat?.getSnapshot().items ?? []) {
      if (item.kind === "person" && item.seq === seq && item.thread === undefined) return item.at;
    }
    return undefined;
  }

  /** Lets go of what became of the last thing asked of a page. */
  settle(page: string): void {
    if (this.#doing.get(page)?.kind !== "saving" && this.#doing.delete(page)) this.#publish();
  }

  #op(page: string, send: (chat: PagesLink, opId: string) => boolean): void {
    const chat = this.#chat;
    if (chat === undefined) {
      this.#doing.set(page, { kind: "failed", why: "offline" });
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#ops.set(opId, page);
    this.#doing.set(page, { kind: "saving" });
    if (!send(chat, opId)) {
      this.#ops.delete(opId);
      this.#doing.set(page, { kind: "failed", why: "unsendable" });
    }
    this.#publish();
  }

  #heard(event: PageEvent): void {
    switch (event.kind) {
      case "pages":
        this.#reconcile();
        break;
      case "page": {
        const held = this.#articles.get(event.page.page);
        if (held !== undefined && (event.page.gone !== undefined || event.page.version > held.version)) {
          // gone: let go. Changed: the article held stays drawn while the newer one is read (a change of how much it matters re-reads the
          // page too, and a page that went to bones and back under a finger moved what was being read)
          if (event.page.gone !== undefined) this.#articles.delete(event.page.page);
          else if (this.#watched) this.#readAgain(event.page.page);
        }
        break;
      }
      case "page_article": {
        const page = this.#reading.get(event.requestId);
        this.#reading.delete(event.requestId);
        if (page === undefined) break;
        if (event.outcome === "answered") this.#articles.set(page, articleOf(event.read));
        else {
          // the newer article couldn't be read: the one held is no longer the page, so it is let go with the reason
          this.#articles.delete(page);
          this.#unread.set(page, unreadOf(event));
        }
        break;
      }
      case "page_shown": {
        const page = this.#ops.get(event.opId);
        if (page !== undefined) this.#articles.set(event.read.page, articleOf(event.read));
        break;
      }
      case "page_result": {
        const page = this.#ops.get(event.opId);
        if (page === undefined) break;
        this.#ops.delete(event.opId);
        const why = articleWhy(event);
        const { code, line, ref } = event;
        this.#doing.set(
          page,
          why === undefined
            ? { kind: "done", ...(event.page === undefined ? {} : { page: event.page }) }
            : {
                kind: "failed",
                why,
                ...(why === "refused" && code !== undefined ? { code } : {}),
                ...(line === undefined ? {} : { line }),
                ...(ref === undefined ? {} : { ref }),
              },
        );
        break;
      }
    }
    this.#publish();
  }

  /**
   * What the list says of the articles held. No `page` frame reaches a device that was away, so a page changed meanwhile is learnt from
   * the list read again after it: an article of another store (a history read back), or at an older version than the list's line, is
   * let go and read again; one a whole, current list doesn't hold went, and is let go.
   */
  #reconcile(): void {
    const view = this.#chat?.pages;
    if (view?.store === undefined) return;
    const listed = new Map(view.pages.map((each) => [each.page, each]));
    const whole = view.status === "ready" && !view.more;
    for (const [page, held] of [...this.#articles]) {
      const line = listed.get(page);
      const stale = held.store !== view.store || (line !== undefined && line.version > held.version);
      if (!stale && (line !== undefined || !whole)) continue;
      // another store's article may stand for other words: let go. A newer version of the same store's stays drawn while it is read again
      if (held.store !== view.store || !stale) this.#articles.delete(page);
      if (stale && this.#watched && (line !== undefined || !whole)) this.#readAgain(page);
    }
  }

  /** Reads a page whose article is held at an older version, unless that read is already on its way. */
  #readAgain(page: string): void {
    if ([...this.#reading.values()].includes(page)) return;
    this.read(page);
  }

  /**
   * The chat told of something: every frame of a sync and every word of a reply does, and almost none is about the pages. The readers are told only
   * when what this reads of the chat moved (the list, how far it is read, its store), as each publish draws every screen that reads a page again.
   */
  #chatMoved(): void {
    const view: PagesView | undefined = this.#chat?.pages;
    const was = this.#state;
    const status = view === undefined ? (this.#watched ? "offline" : "idle") : view.status;
    const same =
      status === was.status &&
      (view?.more ?? false) === was.more &&
      view?.store === was.store &&
      view?.count === was.total &&
      sameList(view?.pages ?? NO_PAGES, was.pages);
    if (!same) this.#publish();
  }

  #publish(): void {
    const view: PagesView | undefined = this.#chat?.pages;
    const pages = view?.pages ?? NO_PAGES;
    this.#state = {
      status: view === undefined ? (this.#watched ? "offline" : "idle") : view.status,
      // the chat hands out a copy of its list each time: the one held stays while its lines are the same ones
      pages: sameList(pages, this.#state.pages) ? this.#state.pages : pages,
      more: view?.more ?? false,
      ...(view?.store === undefined ? {} : { store: view.store }),
      ...(view?.count === undefined ? {} : { total: view.count }),
      articles: new Map(this.#articles),
      reading: new Set(this.#reading.values()),
      unread: new Map(this.#unread),
      doing: new Map(this.#doing),
    };
    for (const listener of [...this.#listeners]) listener();
  }
}

/** Why a read came back without the article: your Sylo's code, or that it couldn't be asked. */
function unreadOf(event: Exclude<Extract<PageEvent, { kind: "page_article" }>, { outcome: "answered" }>): ArticleUnread {
  if (event.outcome !== "refused") return event.outcome;
  if (event.code === "no_keys") return "locked";
  if (event.code === "gone") return "gone";
  return "busy";
}

function articleOf(read: PageRead): ArticleRead {
  const { store, page, address, title, article, version, by, at, pins, conflicts } = read;
  return { store, page, address, title, article, version, by, at, pins, conflicts };
}
