// The person's feed as a client holds it (docs/specs/client-protocol/v1.md, rules 326 to 336): the posts it paged in, kept current with every
// `feed_post` your Sylo sends, the brief the feed is written from, and the four ops (update, brief, delete, restore), each answered once (one
// answered `no_keys` goes again once, with keys). The session owns one and hands it frames; a screen reads what it holds. The words of a post are plain text and are held
// exactly as they came: nothing here parses, links or trims them.

import { encodeClientFrame, FrameError } from "./codec.ts";
import { type FeedBriefWire, type FeedWirePost, postPlace } from "./feed.ts";
import {
  FEED_MINOR,
  FEED_RATE_MINOR,
  FEED_VISUALS_MINOR,
  type FeedBriefFrame,
  type FeedEnd,
  type FeedFrame,
  type FeedMediaFrame,
  type FeedPageFrame,
  type FeedPostFrame,
  type FeedResultFrame,
  type feedMoves,
  type feedRatings,
  type feedTriggers,
  type feedWhys,
  MAX_FEED_MEDIA_IDS,
} from "./frames.ts";
import { HeldOps } from "./held-ops.ts";
import type { ChatEvent } from "./session.ts";

/**
 * Where a client's list of posts stands, as the pages' list does (rule 328). `idle`: no screen asked for it. `offline`: no connection is
 * open. `unavailable`: the connection's Sylo has no feed, an older one's (rule 336). `locked`: your Sylo holds no keys, and the list comes
 * once a device brings them. `busy`: your Sylo refused the list for now. `loading`: the first page is on its way and nothing is held.
 * `stale`: the posts held may lack a change, and a fresh list is on its way. `ready`: the posts held are current, as far as they are paged in.
 */
export type FeedStatus = "idle" | "offline" | "unavailable" | "locked" | "busy" | "loading" | "stale" | "ready";

/** What a screen of the person's feed renders: read again after each `feed` event. */
export interface FeedView {
  readonly status: FeedStatus;
  /** The marker of the store the posts belong to (rule 327): opaque, undefined until your Sylo names one. */
  readonly store: string | undefined;
  /** In the feed's order, as far as they are paged in (rules 328 and 481): newest first until the person moves one. */
  readonly posts: readonly FeedWirePost[];
  readonly more: boolean;
  readonly loadingMore: boolean;
  /** How many posts your Sylo keeps, as it last said; undefined until it has. */
  readonly count: number | undefined;
  /** An update is going or waiting to go (rule 330). */
  readonly generating: boolean;
  /** When the last update began, in milliseconds, as your Sylo last said; undefined before the first. */
  readonly lastAt: number | undefined;
  /** How the update that began at `lastAt` ended, as your Sylo last said (capability `feed_end`): undefined while one goes, before one has ended, or when it does not say. */
  readonly ended?: FeedEnd | undefined;
  /** What the feed covers, as your Sylo last said; undefined until it has. */
  readonly brief: FeedBriefWire | undefined;
  /** The ops sent and not yet answered. */
  readonly ops: ReadonlySet<string>;
}

/**
 * What became of an op this device made (rules 331 and 332). `done` and `refused` are your Sylo's answer, an update's carrying whether it
 * `started` and, when not, `why` and the earliest time the same ask would be taken. `offline`: it wasn't sent, or its connection closed first.
 * `unsupported`: the connection's Sylo has no feed.
 */
export interface FeedOpResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unsupported";
  readonly code?: string;
  readonly started?: boolean;
  readonly why?: (typeof feedWhys)[number];
  readonly nextAt?: number;
}

/** What the session tells of the person's feed (`ChatEvent` lists each). */
export type FeedEvent = Extract<ChatEvent, { readonly kind: "feed" | "feed_result" | "feed_media" }>;

/** What the session lends its feed: the connection as it stands, ids, and where frames and events go. */
export interface FeedLink {
  /** Open, and the minor its `welcome` settled. */
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly newId: () => string;
  readonly send: (wire: string) => void;
  readonly tell: (event: FeedEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is asked next. */
  readonly signIfNeeded: () => void;
  /** The clock, and how many sessions this connection has sent: what an op held for keys is told by. */
  readonly now: () => number;
  readonly sessions: () => number;
}

type Post = FeedWirePost;

/** The posts a client holds and what it asked of them. */
export class HeldFeed {
  readonly #link: FeedLink;
  /** The marker of the store the posts are held under; undefined until your Sylo says one. */
  #store: string | undefined;
  /** The `changed` of the `feed` read last. */
  #changed: number | undefined;
  #count: number | undefined;
  #generating: boolean = false;
  #lastAt: number | undefined;
  #ended: FeedEnd | undefined;
  #brief: FeedBriefWire | undefined;
  #listed: boolean = false;
  #more: boolean = false;
  #posts: Post[] = [];
  #wanted: boolean = false;
  #heard: boolean = false;
  #stale: boolean = false;
  #locked: boolean = false;
  #busy: boolean = false;
  #listRequest: string | undefined;
  /** A change was told while a list was on its way: the page that answers may have been read before it, so the list is asked again when it lands. */
  #relist: boolean = false;
  #moreRequest: { readonly id: string; readonly before: { readonly at: number; readonly post: string } } | undefined;
  readonly #ops: HeldOps;

  constructor(link: FeedLink) {
    this.#link = link;
    this.#ops = new HeldOps(link.now);
  }

  /** Whether your Sylo takes the feed on this connection: it is open, and its `welcome` said the minor that added it. */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= FEED_MINOR;
  }

  /** Whether your Sylo keeps the feed's order and pictures on this connection (rules 481 to 484): the feed is taken, at the minor that added them. */
  get takesVisuals(): boolean {
    return this.takes && this.#link.minor() >= FEED_VISUALS_MINOR;
  }

  /** Whether your Sylo takes a thumb on a post on this connection (rule 964): the feed is taken, at the minor that added it. */
  get takesRate(): boolean {
    return this.takes && this.#link.minor() >= FEED_RATE_MINOR;
  }

  view(syncHeld: boolean): FeedView {
    return {
      status: this.#status(syncHeld),
      store: this.#store,
      posts: this.#posts,
      more: this.#more,
      loadingMore: this.#moreRequest !== undefined,
      count: this.#count,
      generating: this.#generating,
      lastAt: this.#lastAt,
      ended: this.#ended,
      brief: this.#brief,
      ops: this.#ops.ids,
    };
  }

  #status(syncHeld: boolean): FeedStatus {
    if (!this.#wanted) {
      return "idle";
    }
    if (!this.#link.open()) {
      return "offline";
    }
    if (this.#link.minor() < FEED_MINOR) {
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

  /** A screen shows the feed: the newest posts are asked for now, and again whenever your Sylo says the ones held are stale. */
  list(): void {
    this.#wanted = true;
    this.#busy = false;
    if (this.takes && this.#listRequest === undefined) {
      this.#link.signIfNeeded();
      this.#askList();
    }
    this.#link.tell({ kind: "feed" });
  }

  /** Asks for the posts after the last one held, when more are left and nothing is on its way. */
  more(): void {
    const last = this.#posts.at(-1);
    const idle = this.#moreRequest === undefined && this.#listRequest === undefined;
    if (this.takes && this.#listed && this.#more && idle && last !== undefined) {
      this.#moreRequest = { id: this.#link.newId(), before: { at: this.#cursorAt(last), post: last.id } };
      this.#link.send(encodeClientFrame({ type: "feed_list", requestId: this.#moreRequest.id, before: this.#moreRequest.before }));
      this.#link.tell({ kind: "feed" });
    }
  }

  /** No screen shows the feed any more: the posts held are let go. Ops on their way stay. */
  forget(): void {
    this.#wanted = false;
    this.#stale = false;
    this.#listRequest = undefined;
    this.#relist = false;
    this.#moreRequest = undefined;
    this.#clear();
    this.#link.tell({ kind: "feed" });
  }

  /** The app asks for an update (rule 331). */
  refresh(opId: string, trigger: (typeof feedTriggers)[number]): void {
    this.#op(opId, { type: "feed_refresh", opId, trigger });
  }

  /** The person changes what their feed covers, in their own words (rule 331). */
  setBrief(opId: string, text: string): void {
    this.#op(opId, { type: "feed_brief_set", opId, text });
  }

  /** The person deletes a post (rule 332). */
  remove(opId: string, post: string): void {
    this.#op(opId, { type: "feed_delete", opId, post });
  }

  /** The person puts a deleted post back (rule 332). */
  restore(opId: string, post: string): void {
    this.#op(opId, { type: "feed_restore", opId, post });
  }

  /** The person gives a post a thumbs up or down, or takes it back (rule 964). A thumbs down deletes the post, as `remove` does. */
  rate(opId: string, post: string, rating: (typeof feedRatings)[number]): void {
    this.#op(opId, { type: "feed_rate", opId, post, rating }, FEED_RATE_MINOR);
  }

  /** The person moves a post, one place towards the newest or the oldest, or to the top (rule 482). Not sent again, as it is relative. */
  move(opId: string, post: string, how: (typeof feedMoves)[number]): void {
    this.#op(opId, { type: "feed_move", opId, post, how }, FEED_VISUALS_MINOR);
  }

  /**
   * Asks for the bytes of the pictures the posts held name, at most eight at once (rule 484). Each comes as a `feed_media` event: its bytes,
   * `gone` or `busy` from the server, or `unavailable` at once when nothing was asked: the connection is closed or before minor 35, more
   * than eight distinct ids were given, or an id is not a ulid. Never throws, and answers every id it did not send at once. An id that was sent and whose connection then closes gets no answer, and is not asked again
   * after a reconnect (rule 484): the caller asks again.
   */
  media(ids: readonly string[]): void {
    const asked = [...new Set(ids)];
    if (asked.length > 0 && this.takes && this.#link.open() && this.#link.minor() >= FEED_VISUALS_MINOR && asked.length <= MAX_FEED_MEDIA_IDS) {
      try {
        this.#link.send(encodeClientFrame({ type: "feed_media_get", ids: asked }));
        return;
      } catch (error) {
        if (!(error instanceof FrameError)) {
          throw error;
        }
      }
    }
    for (const id of asked) {
      this.#link.tell({ kind: "feed_media", id, unavailable: true });
    }
  }

  /** One picture's bytes, or word that it is gone (rule 484). */
  mediaFrame(frame: FeedMediaFrame): void {
    const { type: _, ...picture } = frame;
    this.#link.tell({ kind: "feed_media", ...picture });
  }

  #op(opId: string, frame: Parameters<typeof encodeClientFrame>[0], minor: number = FEED_MINOR): void {
    if (this.#ops.has(opId)) {
      return;
    }
    if (!this.#link.open()) {
      this.#link.tell({ kind: "feed_result", opId, outcome: "offline" });
      return;
    }
    if (!this.takes || this.#link.minor() < minor) {
      this.#link.tell({ kind: "feed_result", opId, outcome: "unsupported" });
      return;
    }
    let wire: string;
    try {
      wire = encodeClientFrame(frame);
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#link.tell({ kind: "feed_result", opId, outcome: "refused", code: "malformed" });
      return;
    }
    this.#link.signIfNeeded();
    this.#ops.add(opId, wire, this.#link.sessions());
    this.#link.send(wire);
    this.#link.tell({ kind: "feed" });
  }

  /** Your Sylo's `feed` (rule 327): another store's drops all that is held; one that doesn't follow the last one read says a change was missed. */
  feedFrame(frame: FeedFrame): void {
    this.#heard = true;
    this.#locked = false;
    if (this.#store !== frame.store) {
      this.#newStore(frame.store);
    }
    const follows = frame.after !== undefined && frame.after === this.#changed;
    const missed = !follows && frame.changed !== this.#changed;
    this.#changed = frame.changed;
    this.#count = frame.count;
    this.#generating = frame.generating;
    this.#lastAt = frame.lastAt;
    this.#ended = frame.ended;
    this.#relist ||= missed && this.#listRequest !== undefined;
    if (this.#wanted && !this.#busy && this.#listRequest === undefined && (!this.#listed || missed)) {
      this.#askList();
    }
    this.#link.tell({ kind: "feed" });
  }

  /** Your Sylo's `feed_brief` (rule 327). */
  briefFrame(frame: FeedBriefFrame): void {
    this.#brief = frame.brief;
    this.#link.tell({ kind: "feed" });
  }

  /** The page of the list asked for: the posts held are replaced by it. */
  #listPage(frame: FeedPageFrame): void {
    this.#listRequest = undefined;
    this.#locked = frame.code === "no_keys";
    this.#busy = frame.code !== undefined && frame.code !== "no_keys";
    if (frame.store !== undefined) {
      if (frame.store !== this.#store) {
        this.#newStore(frame.store);
      }
      this.#posts = [...frame.posts];
      this.#listed = true;
      this.#more = frame.more;
      this.#stale = false;
      // A post told while this page was on its way is in a page that was read before it, or is not: asked again, the list has every change.
      if (this.#relist && this.#wanted && this.takes) {
        this.#askList();
      }
    }
    this.#relist = false;
  }

  /** A page of the list asked for last, or of the next one asked for; any other is dropped (rule 328). */
  pageFrame(frame: FeedPageFrame): void {
    if (frame.requestId === this.#listRequest) {
      this.#listPage(frame);
    } else if (frame.requestId === this.#moreRequest?.id) {
      const { before } = this.#moreRequest;
      this.#moreRequest = undefined;
      const last = this.#posts.at(-1);
      // Taken only while the posts held still end where it was asked from, and under the same store.
      if (
        frame.store !== undefined &&
        frame.store === this.#store &&
        this.#listed &&
        last !== undefined &&
        this.#cursorAt(last) === before.at &&
        last.id === before.post
      ) {
        const held = new Set(this.#posts.map((post) => post.id));
        this.#posts.push(...frame.posts.filter((post) => !held.has(post.id) && sortsAfter(post, last)));
        this.#more = frame.more;
      } else if (this.#wanted && this.takes && this.#listRequest === undefined) {
        this.#askList();
      }
    } else {
      return;
    }
    this.#link.tell({ kind: "feed" });
  }

  /** A post written, changed, deleted or put back (rule 329): applied to the posts held. */
  postFrame(frame: FeedPostFrame): void {
    this.#relist ||= this.#listRequest !== undefined;
    if (this.#apply(frame.post)) {
      this.#link.tell({ kind: "feed" });
    }
  }

  #apply(post: FeedPostFrame["post"]): boolean {
    if (!this.#listed) {
      return false;
    }
    const at = this.#posts.findIndex((each) => each.id === post.id);
    const held = this.#posts[at];
    if (held !== undefined) {
      this.#posts.splice(at, 1);
    }
    if (!("title" in post)) {
      return held !== undefined;
    }
    const last = this.#posts.at(-1);
    // After the last post held while more are left to list: it comes with its page.
    if (this.#more && last !== undefined && sortsAfter(post, last)) {
      return held !== undefined;
    }
    const after = this.#posts.findIndex((each) => sortsAfter(each, post));
    this.#posts.splice(after < 0 ? this.#posts.length : after, 0, post);
    return true;
  }

  /** The answer to an op this connection sent; one it didn't send, or already had answered, is dropped. */
  resultFrame(frame: FeedResultFrame): void {
    // Your Sylo asks the devices for a session after a `no_keys` (rule 332): the op goes once more with its keys.
    const answer = this.#ops.answered(frame.opId, frame.code, this.#link.sessions());
    if (answer.kind === "again") {
      this.#link.send(answer.wire);
    }
    if (answer.kind !== "told") {
      return;
    }
    const { type: _, ...result } = frame;
    this.#link.tell({ kind: "feed_result", ...result });
    this.#link.tell({ kind: "feed" });
  }

  /** Keys may have come: the ops answered `no_keys` go again once, and a list refused for want of them is asked for again when your Sylo wakes. */
  keysMayHaveCome(how: "session" | "awake"): void {
    if (this.takes) {
      for (const wire of this.#ops.resend()) {
        this.#link.send(wire);
      }
    }
    if (how === "awake" && this.takes && this.#wanted && this.#locked && this.#listRequest === undefined) {
      this.#locked = false;
      this.#askList();
    }
  }

  /** After a `welcome`: nothing is held as heard on the new connection, and a Sylo that takes no feed has none this client may show (rule 336). */
  welcomed(): void {
    this.#heard = false;
    this.#locked = false;
    this.#busy = false;
    this.#listRequest = undefined;
    this.#relist = false;
    this.#moreRequest = undefined;
    if (this.#link.minor() < FEED_MINOR) {
      this.#clear();
      this.#store = undefined;
      this.#changed = undefined;
      this.#count = undefined;
      this.#brief = undefined;
      this.#generating = false;
      this.#lastAt = undefined;
      this.#ended = undefined;
      this.#stale = false;
    }
    if (this.#wanted) {
      this.#link.tell({ kind: "feed" });
    }
  }

  /** An op that has waited for keys too long is told as refused (called as each input ends). */
  giveUp(): void {
    for (const opId of this.#ops.lapsed()) {
      this.#link.tell({ kind: "feed_result", opId, outcome: "refused", code: "no_keys" });
    }
  }

  /** The connection closed: a list on its way went with it, and each op not yet answered is told `offline` (none is sent again). */
  disconnected(): void {
    for (const opId of this.#ops.drain()) {
      this.#link.tell({ kind: "feed_result", opId, outcome: "offline" });
    }
    this.#listRequest = undefined;
    this.#relist = false;
    this.#moreRequest = undefined;
    if (this.#wanted) {
      this.#link.tell({ kind: "feed" });
    }
  }

  // The `at` of a cursor: the post's place on a connection that has places (rule 328), else its `createdAt`, which is what a place is until a post is moved.
  #cursorAt(post: Post): number {
    return this.#link.minor() >= FEED_VISUALS_MINOR ? postPlace(post) : Date.parse(post.createdAt);
  }

  #askList(): void {
    this.#listRequest = this.#link.newId();
    this.#moreRequest = undefined;
    this.#stale = this.#listed;
    this.#link.send(encodeClientFrame({ type: "feed_list", requestId: this.#listRequest }));
  }

  /** Posts are held under `store` from now on: those of another are dropped (rule 327). */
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
  }

  #clear(): void {
    this.#listed = false;
    this.#more = false;
    this.#posts = [];
  }
}

/** Whether `post` comes after `other` in the list: a lower place, or the same place with a lower id (rules 328 and 481). */
function sortsAfter(post: Post, other: Post): boolean {
  return postPlace(post) < postPlace(other) || (postPlace(post) === postPlace(other) && post.id < other.id);
}
