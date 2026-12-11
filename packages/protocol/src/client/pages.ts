// The person's Mepedia pages as a client holds them (docs/specs/client-protocol/v1.md, rules 186 to 195): the list it paged in, kept current
// with every `page` your Sylo sends, one page whole when a screen asks, and the person's edits and removals, each kept and sent again until
// your Sylo answers. The session owns one and hands it frames; a screen reads what it holds. Nothing here derives anything from an article:
// a screen does that with `@sylo/mepedia`, the one parser the store reads articles with too.

import { utf8Length } from "../json.ts";
import { encodeClientFrame, FrameError } from "./codec.ts";
import {
  type ListedPage,
  MAX_ARTICLE_BYTES,
  type NoteAuthor,
  type NoteSubject,
  PAGES_MINOR,
  type PageArticleFrame,
  type PageEditFrame,
  type PageFrame,
  type PageKeptOpFrame,
  type PageResultFrame,
  type PagesFrame,
  type PagesPageFrame,
  SOURCES_MINOR,
} from "./frames.ts";
import type { ChatEvent } from "./session.ts";
import { wireOf } from "./sources.ts";

/**
 * Where a client's list of pages stands, as the notes' list does (rule 188). `idle`: no screen asked for it. `offline`: no connection is
 * open. `unavailable`: the connection's Sylo has no pages, an older one's (rule 193). `locked`: your Sylo holds no keys, and the list comes
 * once a device brings them. `busy`: your Sylo refused the list for now. `loading`: the first page is on its way and nothing is held.
 * `stale`: the pages held may lack a change, and a fresh list is on its way (rule 187). `ready`: the pages held are current, as far as they
 * are paged in.
 */
export type PagesStatus = "idle" | "offline" | "unavailable" | "locked" | "busy" | "loading" | "stale" | "ready";

/** An edit or a removal a device sent that your Sylo hasn't answered: kept, and sent again on each new connection, until it does. */
export interface PendingPageOp {
  /** The op as it was sent, with the article it carries: a screen shows it while it waits. */
  readonly frame: PageKeptOpFrame;
  /** `keys`: your Sylo answered that it holds no keys, and the op goes again once a device brings them. */
  readonly waiting: "result" | "keys";
}

/** What a screen of the person's pages renders: read again after each `pages` event. */
export interface PagesView {
  readonly status: PagesStatus;
  /**
   * The marker of the store the pages belong to (rules 138 and 187): opaque, undefined until your Sylo names one. Whoever keeps a page's
   * version to edit or remove it keeps this with it, and hands it back with the op.
   */
  readonly store: string | undefined;
  /** Most recently changed first, as far as they are paged in: who and what each page is, without its article. */
  readonly pages: readonly ListedPage[];
  readonly more: boolean;
  readonly loadingMore: boolean;
  /** How many pages your Sylo keeps, as it last said; undefined until it has. */
  readonly count: number | undefined;
  /** The edits and removals sent and not yet answered, by `opId`, in the order they were made. */
  readonly ops: ReadonlyMap<string, PendingPageOp>;
}

/** One page whole, as your Sylo read it (rule 189): its article, and nothing derived from it. */
export interface PageRead {
  /** The marker of the store it was read under: what an edit of it names. */
  readonly store: string;
  readonly page: string;
  readonly address: string;
  readonly title: string;
  readonly article: string;
  readonly version: number;
  readonly by: NoteAuthor;
  readonly at: number;
  /** How many claims the person's own edits hold, and how many times a later write was held to one: counts, and no word. */
  readonly pins: number;
  readonly conflicts: number;
}

/** Which page an edit writes: one by its id, from the version the person drew it at; or a subject's page, or the person's, not made yet. */
export type PageEditTarget = { readonly page: string; readonly version: number } | { readonly subject: NoteSubject } | { readonly you: true };

/** Which page a screen reads whole: by its id, or by its address. */
export type PageWhich = { readonly page: string } | { readonly address: string };

/**
 * What became of an edit or a removal this device made (rule 191). `done` and `refused` are your Sylo's answer: a `done` names the page and
 * the version it is at now (or its removal took), with `long` when the article is long enough to say so; a `refused` names a code, the
 * store's own for what its gate refused, with the article's `line` or the citation `ref` it is about where the gate said. `offline`: it
 * wasn't sent, as no connection that takes pages was open. `unknown`: it was sent and never answered; the list says, once it is current.
 */
export interface PageOpResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unknown";
  readonly code?: string;
  readonly page?: string;
  readonly version?: number;
  readonly long?: true;
  readonly line?: number;
  readonly ref?: string;
}

/** What the session tells of the person's pages (`ChatEvent` lists each). */
export type PagesEvent = Extract<ChatEvent, { readonly kind: "pages" | "page" | "page_article" | "page_shown" | "page_result" }>;

/** Why an article can't go as an edit, if it can't: well-formed text within the store's ceiling (rule 191). */
export function articleProblem(article: string): "too_long" | "malformed" | undefined {
  if (!article.isWellFormed()) {
    return "malformed";
  }
  return utf8Length(article) > MAX_ARTICLE_BYTES ? "too_long" : undefined;
}

/** What the session lends its pages: the connection as it stands, ids and the clock, and where frames and events go. */
export interface PagesLink {
  /** Open, and the minor its `welcome` settled. */
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly now: () => number;
  readonly newId: () => string;
  readonly send: (wire: string) => void;
  readonly tell: (event: PagesEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is asked next. */
  readonly signIfNeeded: () => void;
}

/** How long a client goes on sending an op your Sylo hasn't answered: as for the notes' ops (rule 148). */
const GIVE_UP_MS = 12 * 60 * 60_000;

interface KeptPageOp {
  readonly frame: PageKeptOpFrame;
  readonly sentAt: number;
  waiting: "result" | "keys";
  triedSession: boolean;
}

/** The pages a client holds and what it asked of them. */
export class HeldPages {
  readonly #link: PagesLink;
  /** The marker of the store the pages are held under (rule 187); undefined until your Sylo says one. */
  #store: string | undefined;
  /** The `changed` of the `pages` read last. */
  #changed: number | undefined;
  #count: number | undefined;
  #listed: boolean = false;
  #more: boolean = false;
  #pages: ListedPage[] = [];
  #wanted: boolean = false;
  #heard: boolean = false;
  #stale: boolean = false;
  #locked: boolean = false;
  #busy: boolean = false;
  #listRequest: string | undefined;
  #moreRequest: { readonly id: string; readonly before: { readonly at: number; readonly page: string } } | undefined;
  /** The pages asked for whole on this connection: answered once, never asked again on another. */
  readonly #reads = new Set<string>();
  readonly #ops = new Map<string, KeptPageOp>();

  constructor(link: PagesLink) {
    this.#link = link;
  }

  /** Whether your Sylo takes pages on this connection: it is open, and its `welcome` said the minor that added them. */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= PAGES_MINOR;
  }

  view(syncHeld: boolean): PagesView {
    return {
      status: this.#status(syncHeld),
      store: this.#store,
      pages: this.#pages,
      more: this.#more,
      loadingMore: this.#moreRequest !== undefined,
      count: this.#count,
      ops: new Map([...this.#ops].map(([opId, op]) => [opId, { frame: op.frame, waiting: op.waiting }])),
    };
  }

  #status(syncHeld: boolean): PagesStatus {
    if (!this.#wanted) {
      return "idle";
    }
    if (!this.#link.open()) {
      return "offline";
    }
    if (this.#link.minor() < PAGES_MINOR) {
      return "unavailable";
    }
    if (this.#locked || (syncHeld && !this.#heard)) {
      return "locked";
    }
    if (this.#busy) {
      return "busy";
    }
    if (!this.#listed) {
      return "loading";
    }
    return this.#stale || !this.#heard || this.#listRequest !== undefined ? "stale" : "ready";
  }

  /** A screen shows the pages: the newest are asked for now, and again whenever your Sylo says the ones held are stale. */
  list(): void {
    this.#wanted = true;
    this.#busy = false;
    if (this.takes && this.#listRequest === undefined) {
      this.#link.signIfNeeded();
      this.#askList();
    }
    this.#link.tell({ kind: "pages" });
  }

  /** Asks for the pages after the last one held, when more are left and nothing is on its way. */
  more(): void {
    const last = this.#pages.at(-1);
    const idle = this.#moreRequest === undefined && this.#listRequest === undefined;
    if (this.takes && this.#listed && this.#more && idle && last !== undefined) {
      const request = { id: this.#link.newId(), before: { at: last.at, page: last.page } };
      const wire = wireOf({ type: "pages_list", requestId: request.id, before: request.before });
      if (wire !== undefined) {
        this.#moreRequest = request;
        this.#link.send(wire);
      }
      this.#link.tell({ kind: "pages" });
    }
  }

  /** No screen shows the pages any more: the ones held are let go. Ops on their way stay. */
  forget(): void {
    this.#wanted = false;
    this.#stale = false;
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    this.#clear();
    this.#link.tell({ kind: "pages" });
  }

  /** Asks for one page whole, as `requestId` (rule 189). Never kept: one asked on a connection that closes first is told `offline`. */
  get(requestId: string, which: PageWhich): void {
    if (!this.#link.open()) {
      this.#link.tell({ kind: "page_article", requestId, outcome: "offline" });
      return;
    }
    if (this.#link.minor() < PAGES_MINOR) {
      this.#link.tell({ kind: "page_article", requestId, outcome: "unavailable" });
      return;
    }
    let wire: string;
    try {
      wire = encodeClientFrame({ type: "page_get", requestId, ...which });
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#link.tell({ kind: "page_article", requestId, outcome: "refused", code: "malformed" });
      return;
    }
    this.#link.signIfNeeded();
    this.#reads.add(requestId);
    this.#link.send(wire);
  }

  /**
   * The person's article for a page, whole, as the op `opId` (rule 191). `store` is the marker the caller read the page under: when it isn't
   * the one held now, the op isn't sent, and is told as refused with `stale`. Returns why it can't be sent, if it can't.
   */
  edit(opId: string, store: string, target: PageEditTarget, article: string): "too_long" | "malformed" | undefined {
    const problem = articleProblem(article);
    if (problem !== undefined) {
      return problem;
    }
    const named = "page" in target ? { page: target.page, version: target.version } : { ...target, version: 0 };
    const frame: PageEditFrame = { type: "page_edit", opId, store, article, ...named };
    return this.#op(opId, store, frame);
  }

  /** The person removes a page's article, as the op `opId`, at the version they saw (rule 192). The notes it cites stay. */
  remove(opId: string, store: string, page: string, version: number): "malformed" | undefined {
    return this.#op(opId, store, { type: "page_remove", opId, store, page, version }) === undefined ? undefined : "malformed";
  }

  /** The person sets how much a page matters, as the op `opId`, at the version they saw (rule 386): from then on the setting is theirs. */
  setImportance(opId: string, store: string, page: string, version: number, importance: number): "malformed" | undefined {
    return this.#op(opId, store, { type: "page_importance", opId, store, page, version, importance }) === undefined ? undefined : "malformed";
  }

  #op(opId: string, store: string, frame: PageKeptOpFrame): "malformed" | undefined {
    if (this.#ops.has(opId)) {
      return "malformed";
    }
    let wire: string;
    try {
      wire = encodeClientFrame(frame);
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      return "malformed";
    }
    // An older Sylo knows no importance to set: nothing goes (rule 386).
    if (!this.takes || (frame.type === "page_importance" && this.#link.minor() < SOURCES_MINOR)) {
      this.#link.tell({ kind: "page_result", opId, outcome: "offline" });
      return undefined;
    }
    if (store !== this.#store) {
      this.#link.tell({ kind: "page_result", opId, outcome: "refused", code: "stale" });
      return undefined;
    }
    this.#ops.set(opId, { frame, sentAt: this.#link.now(), waiting: "result", triedSession: false });
    this.#link.signIfNeeded();
    this.#link.send(wire);
    this.#link.tell({ kind: "pages" });
    return undefined;
  }

  /** Your Sylo's `pages` (rule 187): another store's drops all that is held; one that doesn't follow the last one read says a change was missed. */
  pagesFrame(frame: PagesFrame): void {
    this.#heard = true;
    this.#locked = false;
    if (this.#store !== frame.store) {
      this.#newStore(frame.store);
    }
    const follows = frame.after !== undefined && frame.after === this.#changed;
    const missed = !follows && frame.changed !== this.#changed;
    this.#changed = frame.changed;
    this.#count = frame.count;
    if (this.#wanted && !this.#busy && this.#listRequest === undefined && (!this.#listed || missed)) {
      this.#askList();
    }
    this.#link.tell({ kind: "pages" });
  }

  /** A page of the list asked for last, or of the next one asked for; any other is dropped (rule 188). */
  pagesPage(frame: PagesPageFrame): void {
    if (frame.requestId === this.#listRequest) {
      this.#listRequest = undefined;
      this.#locked = frame.code === "no_keys";
      this.#busy = frame.code !== undefined && frame.code !== "no_keys";
      if (frame.store !== undefined) {
        if (frame.store !== this.#store) {
          this.#newStore(frame.store);
        }
        this.#pages = [...frame.pages];
        this.#listed = true;
        this.#more = frame.more;
        this.#stale = false;
      }
    } else if (frame.requestId === this.#moreRequest?.id) {
      const { before } = this.#moreRequest;
      this.#moreRequest = undefined;
      const last = this.#pages.at(-1);
      // Taken only while the pages held still end where it was asked from, and under the same store.
      if (frame.store !== undefined && frame.store === this.#store && this.#listed && last?.at === before.at && last.page === before.page) {
        const held = new Set(this.#pages.map((page) => page.page));
        this.#pages.push(...frame.pages.filter((page) => !held.has(page.page) && sortsAfter(page, before)));
        this.#more = frame.more;
      } else if (this.#wanted && this.takes && this.#listRequest === undefined) {
        this.#askList();
      }
    } else {
      return;
    }
    this.#link.tell({ kind: "pages" });
  }

  /** A page changed or went (rule 190): told on, and applied to the pages held. */
  page(frame: PageFrame): void {
    this.#link.tell({ kind: "page", page: frame, store: this.#store });
    if (this.#apply(frame)) {
      this.#link.tell({ kind: "pages" });
    }
  }

  #apply(frame: PageFrame): boolean {
    if (!this.#listed) {
      return false;
    }
    const at = this.#pages.findIndex((each) => each.page === frame.page);
    const held = this.#pages[at];
    if (held !== undefined && frame.version < held.version) {
      return false;
    }
    if (held !== undefined) {
      this.#pages.splice(at, 1);
    }
    const line = lineOf(frame);
    if (line === undefined) {
      return held !== undefined;
    }
    const last = this.#pages.at(-1);
    // After the last page held while more are left to list: it comes with its page.
    if (this.#more && last !== undefined && sortsAfter(line, last)) {
      return held !== undefined;
    }
    const after = this.#pages.findIndex((each) => sortsAfter(each, line));
    this.#pages.splice(after < 0 ? this.#pages.length : after, 0, line);
    return true;
  }

  /** A page whole: the answer to a `getPage` of this connection's, or the page as it is before an op of this device's is refused `changed`. */
  pageArticle(frame: PageArticleFrame): void {
    const read = readOf(frame);
    if (frame.requestId !== undefined) {
      if (!this.#reads.delete(frame.requestId)) {
        return;
      }
      if (read !== undefined) {
        this.#link.tell({ kind: "page_article", requestId: frame.requestId, outcome: "answered", read });
      } else {
        this.#link.tell({ kind: "page_article", requestId: frame.requestId, outcome: "refused", code: frame.code ?? "refused" });
      }
      return;
    }
    if (frame.opId !== undefined && read !== undefined && this.#ops.has(frame.opId)) {
      this.#link.tell({ kind: "page_shown", opId: frame.opId, read });
    }
  }

  /** The answer to an op this device keeps; one it doesn't keep is dropped. `no_keys` keeps the op for when keys come. */
  pageResult(frame: PageResultFrame): void {
    const op = this.#ops.get(frame.opId);
    if (op === undefined) {
      return;
    }
    if (frame.code === "no_keys") {
      op.waiting = "keys";
      this.#link.tell({ kind: "pages" });
      return;
    }
    this.#ops.delete(frame.opId);
    const { type: _, ...result } = frame;
    this.#link.tell({ kind: "page_result", ...result });
    this.#link.tell({ kind: "pages" });
    if (frame.code === "stale" && this.#wanted && this.takes && this.#listRequest === undefined) {
      this.#askList();
    }
  }

  /** Keys may have come: the ops answered `no_keys` go again, once after a session this device sent and whenever your Sylo wakes. */
  keysMayHaveCome(how: "session" | "awake"): void {
    if (!this.takes) {
      return;
    }
    for (const op of this.#ops.values()) {
      if (op.waiting === "keys" && !(how === "session" && op.triedSession)) {
        op.waiting = "result";
        op.triedSession ||= how === "session";
        this.#link.send(encodeClientFrame(op.frame));
      }
    }
    if (how === "awake" && this.#wanted && this.#locked && this.#listRequest === undefined) {
      this.#locked = false;
      this.#askList();
    }
  }

  /**
   * After a `welcome`: each op kept goes again in the order made, to a Sylo that takes pages; one first sent 12 hours ago or more, and every
   * one when this Sylo takes none, is given up as `unknown`. A Sylo that takes no pages has none this client may show (rule 193).
   */
  welcomed(): void {
    this.#heard = false;
    this.#locked = false;
    this.#busy = false;
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    const takes = this.#link.minor() >= PAGES_MINOR;
    const now = this.#link.now();
    for (const [opId, op] of this.#ops) {
      if (!takes || now - op.sentAt >= GIVE_UP_MS || (op.frame.type === "page_importance" && this.#link.minor() < SOURCES_MINOR)) {
        this.#ops.delete(opId);
        this.#link.tell({ kind: "page_result", opId, outcome: "unknown" });
        continue;
      }
      op.waiting = "result";
      op.triedSession = false;
      this.#link.send(encodeClientFrame(op.frame));
    }
    if (!takes) {
      this.#clear();
      this.#store = undefined;
      this.#changed = undefined;
      this.#count = undefined;
      this.#stale = false;
    }
    if (this.#wanted) {
      this.#link.tell({ kind: "pages" });
    }
  }

  /** The connection closed: a list or a page on its way went with it; the ops stay, and go again after the next `welcome`. */
  disconnected(): void {
    for (const requestId of this.#reads) {
      this.#link.tell({ kind: "page_article", requestId, outcome: "offline" });
    }
    this.#reads.clear();
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    if (this.#wanted) {
      this.#link.tell({ kind: "pages" });
    }
  }

  #askList(): void {
    const requestId = this.#link.newId();
    this.#moreRequest = undefined;
    const wire = wireOf({ type: "pages_list", requestId });
    if (wire === undefined) {
      this.#listRequest = undefined;
      return;
    }
    this.#listRequest = requestId;
    this.#stale = this.#listed;
    this.#link.send(wire);
  }

  /** Pages are held under `store` from now on: those of another, and the ops under another marker, are dropped (rule 138). */
  #newStore(store: string): void {
    const before = this.#store;
    this.#store = store;
    if (before === undefined) {
      return;
    }
    this.#clear();
    this.#changed = undefined;
    this.#count = undefined;
    this.#stale = false;
    this.#moreRequest = undefined;
    for (const [opId, op] of this.#ops) {
      if (op.frame.store !== store) {
        this.#ops.delete(opId);
        this.#link.tell({ kind: "page_result", opId, outcome: "refused", code: "stale" });
      }
    }
  }

  #clear(): void {
    this.#listed = false;
    this.#more = false;
    this.#pages = [];
  }
}

/** Whether `page` comes after `other` in a list: changed earlier, or at the same time with a lower id (rule 188). */
function sortsAfter(page: { readonly at: number; readonly page: string }, other: { readonly at: number; readonly page: string }): boolean {
  return page.at < other.at || (page.at === other.at && page.page < other.page);
}

/** The line a `page` frame holds, or undefined for a page that went. */
function lineOf(frame: PageFrame): ListedPage | undefined {
  const { page, version, address, title, by, at, size, importance, importanceBy } = frame;
  if (frame.gone !== undefined || address === undefined || title === undefined || by === undefined || at === undefined || size === undefined) {
    return undefined;
  }
  return {
    page,
    version,
    address,
    title,
    by,
    at,
    size,
    ...(importance === undefined ? {} : { importance }),
    ...(importanceBy === undefined ? {} : { importanceBy }),
  };
}

/** The page a `page_article` holds whole, or undefined for one that carries a code. */
function readOf(frame: PageArticleFrame): PageRead | undefined {
  const { store, page, address, title, article, version, by, at, pins, conflicts } = frame;
  if (
    store === undefined ||
    page === undefined ||
    address === undefined ||
    title === undefined ||
    article === undefined ||
    version === undefined ||
    by === undefined ||
    at === undefined ||
    pins === undefined ||
    conflicts === undefined
  ) {
    return undefined;
  }
  return { store, page, address, title, article, version, by, at, pins, conflicts };
}
