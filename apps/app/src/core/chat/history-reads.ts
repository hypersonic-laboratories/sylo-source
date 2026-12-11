// What the transcript asks of your Sylo's record beyond the sync's latest messages, and what it does with the pages that answer (client protocol,
// rules 40 and 387 to 395): the page before the oldest message shown, the page after the newest of a window, and the messages around an old one,
// shown in place of the thread's live end. Apart from the store so each case is tested without a connection.
import type { MessagesPageFrame } from "@sylo/protocol/client/frames";

import type { Thread } from "./thread.ts";

export type HistoryRequest =
  /** The page before the oldest message of `thread` (the main thread without one) the transcript shows. */
  | { readonly kind: "earlier"; readonly thread?: string }
  /** The page after the newest message of the window's thread. */
  | { readonly kind: "newer" }
  /** The messages around `seq`, shown in place of the thread's live end. */
  | { readonly kind: "window"; readonly seq: number; readonly thread?: string }
  /** The newest page of `thread` (the main thread without one) of which nothing is held: it lies outside the sync's latest messages (rules 1074 and 1075). */
  | { readonly kind: "latest"; readonly thread?: string };

/**
 * How a read of history ended: `added` (more of it is shown), `end` (nothing earlier or later is kept), `gone` (that message is not kept),
 * `later` (your Sylo was busy: ask again in a moment), `offline` and `unsupported` (this connection can't be asked).
 */
export type HistoryResult = "added" | "end" | "gone" | "later" | "offline" | "unsupported";

/** What the store keeps between reads: the threads (the main thread as "") with nothing earlier than they show, and a window's edges. */
export interface HistoryMemory {
  exhausted: ReadonlySet<string>;
  /**
   * The threads (the main thread as "") whose newest page was read on this connection: it is not read again until a message of the thread arrives
   * or the connection starts again, so that what a read found (nothing kept, or rows the chat doesn't draw) is a fact as of now and never a standing
   * one, and a chat that finds nothing to draw never asks in a loop.
   */
  opened: ReadonlySet<string>;
  more: { readonly before: boolean; readonly after: boolean };
  /** How many messages of a thread are kept drawn: `KEEP_ROWS` where undefined. */
  keep?: number | undefined;
}

/** The most messages a read asks for on each side of the one it names (the protocol's own bound, rule 388). */
export const EACH_SIDE = 20;

/**
 * The most messages of a thread the transcript keeps drawn once the person reads far back or far on: the ones farthest from where they are are
 * let go (still held) and read again if they come back toward them, so the list stays about this long however far they go.
 */
export const KEEP_ROWS = 1500;

export interface Planned {
  /** The message the read is around; undefined for the newest page of a thread (`newest`). */
  readonly seq: number | undefined;
  readonly newest?: true;
  readonly thread: string | undefined;
  readonly before: number;
  readonly after: number;
}

/** The newest page of `thread`, unless it was read on this connection and nothing of it has come since. */
function planLatest(thread: string | undefined, memory: HistoryMemory): Planned | "end" {
  return memory.opened.has(thread ?? "") ? "end" : { seq: undefined, newest: true, thread, before: EACH_SIDE, after: 0 };
}

/** What to ask for `request`, or how it ends without asking. */
export function planRead(request: HistoryRequest, thread: Thread, memory: HistoryMemory): Planned | HistoryResult {
  const window = thread.window;
  if (request.kind === "latest") {
    return planLatest(request.thread, memory);
  }
  if (request.kind === "window") {
    return { seq: request.seq, thread: request.thread, before: EACH_SIDE, after: EACH_SIDE };
  }
  if (request.kind === "newer") {
    const seq = window === undefined || !memory.more.after ? undefined : thread.edge(window.thread, "newest");
    return seq === undefined || window === undefined ? "end" : { seq, thread: window.thread, before: 0, after: EACH_SIDE };
  }
  const more = window === undefined ? !memory.exhausted.has(request.thread ?? "") : memory.more.before;
  const seq = more ? thread.edge(request.thread, "oldest") : undefined;
  return seq === undefined ? "end" : { seq, thread: request.thread, before: EACH_SIDE, after: 0 };
}

/** The newest page of a thread was read: it is not read again until a message of the thread arrives or the connection starts again. */
function markOpened(memory: HistoryMemory, thread: string | undefined): void {
  memory.opened = new Set(memory.opened).add(thread ?? "");
}

/** The thread's messages that arrived (or its erasure), or a new connection (`undefined`): its newest page is read again if it shows nothing. */
export function forgetOpened(memory: HistoryMemory, threads: readonly (string | undefined)[] | undefined): boolean {
  if (threads === undefined) {
    const had = memory.opened.size > 0;
    memory.opened = new Set();
    return had;
  }
  const kept = new Set(memory.opened);
  let changed = false;
  for (const thread of threads) {
    changed = kept.delete(thread ?? "") || changed;
  }
  if (changed) {
    memory.opened = kept;
  }
  return changed;
}

/** A read the record answered with `gone`: nothing of the thread is kept, as of now. Only a `gone` answer says so. */
export function nothingKept(request: HistoryRequest, memory: HistoryMemory): "gone" {
  if (request.kind === "latest") {
    markOpened(memory, request.thread);
  }
  return "gone";
}

/** Holds the page that answers `request` in `thread` and says what is shown now; `memory` is what the store keeps of it. */
export function takePage(request: HistoryRequest, at: string | undefined, page: MessagesPageFrame, thread: Thread, memory: HistoryMemory): HistoryResult {
  if (page.messages.length === 0) {
    // an empty page that says nothing of why is not "nothing kept": the thread's messages may be waiting for a key, so it is asked again later
    return request.kind === "latest" ? "later" : "gone";
  }
  const seqs = page.messages.map((message) => message.seq);
  const lo = Math.min(...seqs);
  const hi = Math.max(...seqs);
  const added = thread.hold(page.messages, at);
  const live = thread.liveOldest(at);
  // a page that reaches the live end, or the end of what is kept, joins it: the thread shows further back, with nothing between
  const meetsLive = !page.moreAfter || (live !== undefined && hi >= live);
  if (request.kind === "window") {
    openAround(thread, memory, at, page, { lo, hi }, meetsLive);
    return "added";
  }
  if (request.kind === "latest") {
    markOpened(memory, at);
  }
  if (request.kind === "latest" || thread.window === undefined) {
    readLive(thread, memory, at, page, lo);
  } else {
    growWindow(thread, memory, request.kind === "earlier" ? "earlier" : "newer", page, { lo, hi }, meetsLive);
  }
  return added > 0 ? "added" : "end";
}

/** A page read above the live view of `at`: the thread shows further back, and lets the newest rows go once it is past what is kept drawn. */
function readLive(thread: Thread, memory: HistoryMemory, at: string | undefined, page: MessagesPageFrame, lo: number): void {
  thread.reach(at, lo);
  if (!page.moreBefore) {
    memory.exhausted = new Set(memory.exhausted).add(at ?? "");
  }
  // far up the live view: the newest rows go, and the thread shows a window from its oldest down, with the rest to be read on the way back
  if (thread.trim(at, memory.keep ?? KEEP_ROWS, "oldest")) {
    memory.more = { before: page.moreBefore, after: true };
  }
}

type Span = { readonly lo: number; readonly hi: number };

function openAround(thread: Thread, memory: HistoryMemory, at: string | undefined, page: MessagesPageFrame, span: Span, meetsLive: boolean): void {
  if (meetsLive) {
    thread.reach(at, span.lo);
    return;
  }
  thread.openWindow(at, span.lo, span.hi);
  memory.more = { before: page.moreBefore, after: page.moreAfter };
}

function growWindow(thread: Thread, memory: HistoryMemory, kind: "earlier" | "newer", page: MessagesPageFrame, span: Span, meetsLive: boolean): void {
  thread.growWindow(span.lo, span.hi);
  memory.more = {
    before: kind === "earlier" ? page.moreBefore : memory.more.before,
    after: kind === "newer" ? page.moreAfter : memory.more.after,
  };
  if (kind === "newer" && meetsLive) {
    thread.closeWindow(true);
    memory.more = { before: false, after: false };
    return;
  }
  // a window that has grown past what is kept drawn lets go of its far side (the end the reader left: the newest rows going up, the oldest going down)
  if (thread.trim(thread.window?.thread, memory.keep ?? KEEP_ROWS, kind === "earlier" ? "oldest" : "newest")) {
    memory.more = kind === "earlier" ? { before: memory.more.before, after: true } : { before: true, after: memory.more.after };
    if (kind === "newer") {
      memory.exhausted = new Set([...memory.exhausted].filter((each) => each !== (thread.window?.thread ?? "")));
    }
  }
}
