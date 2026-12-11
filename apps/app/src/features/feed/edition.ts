/**
 * The last edition of the feed, kept: the posts the screen last drew, for as long as the same chat holds them. The held list (client protocol
 * rule 328) is let go when no screen shows the feed and starts over on each new connection, and a screen that comes back (a tab, the app from
 * the background, a reconnect) meets it empty at first. Showing that as it is draws "You're offline", then "Your feed is waiting", then the
 * posts again: a feed that deleted itself and wrote itself anew. So the screen keeps what it last drew and shows it until the list it asked
 * for lands and replaces it (a list that answers empty replaces it with nothing, and another store's list drops it).
 *
 * Pure: the module-level cache is in ./live.ts; these are the rules, held to the words by ./edition.test.ts.
 */
import type { FeedWirePost } from "@sylo/protocol/client/feed";
import type { FeedView } from "@sylo/protocol/client/feed-held";

/**
 * What was last drawn, and who it belongs to: `owner` is whose it is (the signed-in account, so a new connection of the same account, as a
 * token change makes, keeps it; another account never sees it), `store` the marker of the store its posts came from. */
export type Kept = {
  readonly owner: unknown;
  readonly store: string | undefined;
  readonly posts: readonly FeedWirePost[];
  readonly more: boolean;
  readonly brief: FeedView["brief"];
};

/** A list not held: no connection yet, or between two. The last edition stands in for it (`settle`), for its account. */
export const UNHELD: FeedView = {
  status: "idle",
  store: undefined,
  posts: [],
  more: false,
  loadingMore: false,
  count: undefined,
  generating: false,
  lastAt: undefined,
  brief: undefined,
  ops: new Set(),
};

/** What to keep after `view` was drawn: its posts when it has some, nothing when the list is current and truly empty, else what was kept. */
export function keep(kept: Kept | undefined, owner: unknown, view: FeedView): Kept | undefined {
  const mine = kept !== undefined && kept.owner === owner ? kept : undefined;
  // the posts of another store are not the person's of this one
  if (mine !== undefined && view.store !== undefined && mine.store !== undefined && view.store !== mine.store)
    return view.posts.length > 0 ? fresh(owner, view) : undefined;
  if (view.posts.length > 0) return fresh(owner, view);
  // a current list with nothing in it: the person deleted what they had, or has none; the old edition is gone
  if (view.status === "ready") return undefined;
  if (mine === undefined) return view.brief === undefined ? undefined : { owner, store: view.store, posts: [], more: false, brief: view.brief };
  return view.brief === undefined || view.brief === mine.brief ? mine : { ...mine, brief: view.brief };
}

const fresh = (owner: unknown, view: FeedView): Kept => ({ owner, store: view.store, posts: view.posts, more: view.more, brief: view.brief });

/**
 * The view the screen draws: the held list as it is, or, while it holds no posts and is not yet current, the last edition kept (its posts, and
 * the brief while the held one has not been read). A list that is `ready` and holds nothing is empty, whatever was kept; a feed `unavailable`
 * on this connection has nothing to show.
 */
export function settle(view: FeedView, kept: Kept | undefined, owner: unknown): FeedView {
  if (kept === undefined || kept.owner !== owner) return view;
  if (view.store !== undefined && kept.store !== undefined && view.store !== kept.store) return view;
  const brief = view.brief ?? kept.brief;
  if (view.posts.length > 0 || view.status === "ready" || view.status === "unavailable" || kept.posts.length === 0) {
    return brief === view.brief ? view : { ...view, brief };
  }
  return { ...view, posts: kept.posts, more: kept.more, brief };
}

/**
 * The edge decides when an open update is taken (packages/loop/src/feed-budget.ts); the app asks and waits for the time it names when it holds one back.
 * These two numbers decide nothing about the feed: the floor keeps a look that repeats from becoming an ask that repeats, and the repeat is when a
 * window left open looks again if the edge named no time (its own open gap).
 */
export const OPEN_FLOOR_MS = 60_000;
export const OPEN_REPEAT_MS = 15 * 60_000;
/** The furthest ahead an edge time to wait for is believed: further is a clock apart, not a gap, and is not waited for. */
const HOLD_MAX_MS = 2 * 60 * 60_000;

/** The chat the open update was last asked of, when, and until when the edge asked it to wait (a time of its own clock, believed only when near). */
export type OpenAsk = { readonly owner: unknown; readonly at: number; readonly holdUntil?: number };

/** What the edge answered an open update with (the client protocol's `feed_result`): `why` and `nextAt` are there when it held the ask back. */
export type OpenAnswer = { readonly started?: boolean | undefined; readonly why?: string | undefined; readonly nextAt?: number | undefined };

/** The moment this chat's next ask may go, in the device's clock, or undefined when it has not been asked. */
function nextOf(asked: OpenAsk | undefined, owner: unknown, repeat: number): number | undefined {
  if (asked === undefined || asked.owner !== owner) return undefined;
  const floor = asked.at + OPEN_FLOOR_MS;
  return Math.max(floor, asked.holdUntil ?? asked.at + repeat);
}

/**
 * Whether an open update should be asked now. Rule 330: the edge has no schedule, an update exists only because a client asked, so a phone that keeps
 * the app for days must ask on coming back, and the edge answers whether it is time. It is due when the list can be read (not while the connection is
 * down: the ask would come back `offline`) and this chat has not been asked, or the floor has passed and the edge's named time (when it held the last
 * ask back) has. A chat asked just now is not asked again by the next look.
 */
export function openDue(asked: OpenAsk | undefined, owner: unknown, view: Pick<FeedView, "status" | "lastAt">, now: number): boolean {
  if (view.status !== "ready" && view.status !== "stale") return false;
  if (asked === undefined || asked.owner !== owner) return true;
  // a named time is waited for; an ask answered "started" (no time named) may be asked again once the floor has passed
  return now >= asked.at + OPEN_FLOOR_MS && (asked.holdUntil === undefined || now >= asked.holdUntil);
}

/**
 * How long until the next ask falls due, for a window that stays open with nothing else happening: the edge's named time, else `OPEN_REPEAT_MS` on from
 * the last ask; undefined when there is nothing to wait for (the list can't be read now, whatever happens next is a status change that is looked at then,
 * the chat has not been asked, or an ask is due now and `openDue` says so).
 */
export function openDueIn(asked: OpenAsk | undefined, owner: unknown, view: Pick<FeedView, "status" | "lastAt">, now: number): number | undefined {
  if (view.status !== "ready" && view.status !== "stale") return undefined;
  const next = nextOf(asked, owner, OPEN_REPEAT_MS);
  if (next === undefined) return undefined;
  const wait = next - now;
  return wait > 0 ? wait : undefined;
}

/**
 * Asks the open update when `openDue` says so, at most once for each time it is due, and remembers it. `send` is the silent `open` refresh on
 * a chat; what was asked is remembered for `owner` (the account, as in `Kept`; the chat itself when none is given), so a new connection of the same
 * account is not asked again before it is due. What the edge answers (`answered`) says when the next ask may go.
 */
export class OpenAsker<T extends object = object> {
  #asked: OpenAsk | undefined;
  readonly #send: (chat: T) => void;

  constructor(send: (chat: T) => void) {
    this.#send = send;
  }

  /** Looks at the feed as it stands; true when the update went out. */
  check(chat: T, view: Pick<FeedView, "status" | "lastAt">, now: number, owner: unknown = chat): boolean {
    if (!openDue(this.#asked, owner, view, now)) return false;
    this.#asked = { owner, at: now };
    this.#send(chat);
    return true;
  }

  /** How long until the next ask falls due on its own (`openDueIn`), as things stand. */
  dueIn(chat: T, view: Pick<FeedView, "status" | "lastAt">, now: number, owner: unknown = chat): number | undefined {
    return openDueIn(this.#asked, owner, view, now);
  }

  /**
   * The edge's answer to the last ask: when it held the ask back and named the time the same ask would be taken, the next one waits for it. A time not
   * ahead, or further ahead than a gap can be, is the two clocks apart and is not waited for. An ask it started names no time.
   */
  answered(owner: unknown, answer: OpenAnswer, now: number): void {
    if (this.#asked === undefined || this.#asked.owner !== owner) return;
    const named = answer.started !== true && (answer.why === "fresh" || answer.why === "too_soon") ? answer.nextAt : undefined;
    const holdUntil = named !== undefined && named > now && named - now <= HOLD_MAX_MS ? named : undefined;
    this.#asked = { owner, at: this.#asked.at, ...(holdUntil === undefined ? {} : { holdUntil }) };
  }

  /** Lets go of what was asked and of whom: nothing of a chat that is over stays held. */
  forget(): void {
    this.#asked = undefined;
  }

  /** The ask went nowhere (the connection dropped before it left): the next look may ask again. */
  unsent(chat: T, owner: unknown = chat): void {
    if (this.#asked?.owner === owner) this.#asked = undefined;
  }
}
