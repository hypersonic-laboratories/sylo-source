/**
 * The run book (./runs.ts) kept from the chat with your Sylo, for as long as that chat is linked: what Things shows in a signed-in build.
 *
 *   const unlink = linkRuns(chat);   // session/SessionBridge.tsx, beside the chat's own link
 *   useRuns((s) => s.book)           // the screens (./live.ts)
 *   stopRun(runId)                   // a press on Stop
 *
 * - It hears each run's end from the chat's `onRuns` (the snapshot only lists the runs still going) and reads every snapshot, so a run that
 *   left the list unseen is known too. It outlives the Things screens: a run that ends while you are in Chat is in Done when you come back.
 * - Kept for this run of the app and this chat only: unlinking (a sign-out, another account) empties it, and nothing is written to the device.
 *   What ended earlier today is read back from your Sylo's journal and run records when a connection syncs (./restore.ts), so a restarted app
 *   still has today's finished tasks.
 * - A stop goes through the chat's own `stopRun`, once: a press while one is on its way does nothing. Whether it was sent is read from the
 *   chat's notice (it sends none while offline), and what became of it from the run's end, never assumed.
 * - The composer's aim (features/chat/run-aim.ts) is dropped here the moment its run is no longer going.
 * - Nothing here is logged or reported: a run's title and label are the person's.
 */
import { useMemo } from "react";
import { create } from "zustand";

import type { ChatSnapshot, ChatStore as CoreChat } from "@/core/chat/store";

import { aimLive } from "../chat/live-chat";
import { dropAim, keepAimAmong } from "../chat/run-aim";
import { keptRuns, type RunKeeper } from "./kept-runs";
import type { LiveDoes } from "./live-model";
import { type PastHistory, type PastReads, pastHistory } from "./restore";
import {
  type Connected,
  EMPTY_BOOK,
  heard,
  NOTHING_WRITTEN,
  nextSettleAt,
  type PastRun,
  type RunBook,
  restored,
  sameWritten,
  seen,
  stopAsked,
  stopNotSent,
  takesStop,
  type WrittenBy,
  withBrowsers,
  writtenBy,
} from "./runs";

type RunsState = {
  /** A chat is linked: there is a list to read. */
  linked: boolean;
  book: RunBook;
  /** The chat's first sync has landed: the list is your Sylo's. */
  hasSynced: boolean;
  /** This device has lost its connection, and a retry has failed too (as the hedgehog shows it, client protocol rule 25). */
  isOffline: boolean;
  /**
   * Connected, and your Sylo is sealed with no keys to read what it holds: its sync was its presence alone (client protocol, rule 48).
   * The book is as it was last heard, and nothing in it is known to have ended.
   */
  isSealed: boolean;
  /** What each run has written to the person, from the chat's messages (./runs.ts `writtenBy`). */
  written: WrittenBy;
  /** Finished tasks are left in your Sylo's journal that Done has not read back: its "Show more" has more to bring. */
  moreDone: boolean;
  /** A batch of finished tasks is being read back. */
  loadingDone: boolean;
  /** A connection's first read back of finished tasks has not ended yet: a device's first sync is drawn with them (../chat/first-sync-hold.ts). */
  readingBack: boolean;
  /** The runs that keep working while no device is there, by run id, with the time their key ends (client protocol, rule 1024). */
  held: ReadonlyMap<string, number>;
};

const UNLINKED: RunsState = {
  linked: false,
  book: EMPTY_BOOK,
  hasSynced: false,
  isOffline: false,
  isSealed: false,
  written: NOTHING_WRITTEN,
  moreDone: false,
  loadingDone: false,
  readingBack: false,
  held: new Map(),
};

export const useRuns = create<RunsState>()(() => UNLINKED);

/**
 * A selector that hands back the value it held while `read` says the same (`same`), so its reader is not drawn again. The book is a new object for every
 * step of every task; a screen that reads it whole draws again for each, and a reader of one line of one task has nothing new to draw for most of them.
 */
export function heldRead<S, T>(read: (state: S) => T, same: (a: T, b: T) => boolean): (state: S) => T {
  let held: { readonly value: T } | undefined;
  return (state) => {
    const next = read(state);
    if (held !== undefined && same(held.value, next)) return held.value;
    held = { value: next };
    return next;
  };
}

/**
 * What a screen needs of the book, read through `heldRead`: the component draws again only when `read` gives something `same` tells apart from what it
 * drew. `deps` are what `read` closes over, as a memo's.
 */
export function useBook<T>(read: (book: RunBook) => T, same: (a: T, b: T) => boolean, deps: readonly unknown[]): T {
  const select = useMemo(() => heldRead((state: RunsState) => read(state.book), same), deps);
  return useRuns(select);
}

/** How long after the book's ended runs change they are written (the chat's own keep waits as long, core/cache WRITE_AFTER_MS). */
const KEEP_RUNS_AFTER_MS = 800;

let chat: CoreChat | null = null;
let clock: () => number = Date.now;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Lost, and not just between a restart's quick reconnects: the same rule the chat's presence uses (features/chat/thread-map.ts). */
function isOffline(snapshot: ChatSnapshot): boolean {
  if (snapshot.isOpen) return false;
  const status = snapshot.status;
  switch (status.kind) {
    case "no_credentials":
    case "wrong_protocol":
      return true;
    case "retrying":
      return status.attempt >= 2;
    case "connecting":
      return status.attempt >= 3;
    default:
      return false;
  }
}

/** A sealed Sylo without keys ended this connection's sync having read nothing: the rest comes once a device brings keys (rule 48). */
function isSealed(snapshot: ChatSnapshot): boolean {
  return snapshot.isSynced && snapshot.isSyncHeld;
}

/** How many syncs of the linked chat have completed: what tells a later list from the one that first left a run out (./runs.ts `seen`). */
let syncGen = 0;

function connected(snapshot: ChatSnapshot): Connected {
  return { isOpen: snapshot.isOpen, isSynced: snapshot.isSynced && !snapshot.isSyncHeld, gen: syncGen };
}

/**
 * How long a book whose tasks only read otherwise waits before the screens are given it. A connection that comes back replays every step of every
 * task, a message at a time, and each one given to the screens at once drew the transcript's task cards, the Tasks button and the apps list again:
 * dozens of commits that held a phone's thread for seconds each. Within a frame they are one book and one draw.
 */
export const BOOK_FRAME_MS = 16;

/** The book as last heard, not yet given to the screens; everything here reads the book through `bookNow`. */
let pending: RunBook | undefined;
let frame: ReturnType<typeof setTimeout> | undefined;

function bookNow(): RunBook {
  return pending ?? useRuns.getState().book;
}

/** Gives the screens the book as last heard, now. */
export function flushRuns(): void {
  clearTimeout(frame);
  frame = undefined;
  const book = pending;
  pending = undefined;
  if (book !== undefined && book !== useRuns.getState().book) useRuns.setState({ book });
}

function dropPending(): void {
  clearTimeout(frame);
  frame = undefined;
  pending = undefined;
}

/** Holds `book` for the frame's one publish. */
function bookSoon(book: RunBook): void {
  pending = book === useRuns.getState().book ? undefined : book;
  if (pending !== undefined) frame ??= setTimeout(flushRuns, BOOK_FRAME_MS);
}

/** The same tasks going and the same ones ended: what differs, if anything, is what a going task says (a step, a label, its progress). */
function sameMembers(a: RunBook, b: RunBook): boolean {
  return a.ended === b.ended && a.going.length === b.going.length && a.going.every((run, i) => run.runId === b.going[i]?.runId);
}

/** Takes `book`: at once when a task started, ended or left (an aim, a notification and Done wait on that), within the frame when the tasks only read otherwise. */
function put(book: RunBook): void {
  if (sameMembers(useRuns.getState().book, book)) {
    bookSoon(book);
    return;
  }
  dropPending();
  useRuns.setState({ book });
}

/** Publishes the book, lets go of an aim at a run no longer going, and wakes again when a sent stop's grace runs out. */
function publish(book: RunBook, snapshot: ChatSnapshot): void {
  const was = useRuns.getState();
  const facts = { linked: true, hasSynced: snapshot.hasSynced, isOffline: isOffline(snapshot), isSealed: isSealed(snapshot) };
  const sameFacts = was.linked && was.hasSynced === facts.hasSynced && was.isOffline === facts.isOffline && was.isSealed === facts.isSealed;
  if (sameMembers(was.book, book)) {
    bookSoon(book);
    if (!sameFacts) useRuns.setState(facts);
  } else {
    dropPending();
    useRuns.setState({ ...facts, book });
  }
  keepAimAmong(new Set(book.going.map((run) => run.runId)));
  clearTimeout(timer);
  const due = nextSettleAt(book, connected(snapshot));
  if (due !== null) timer = setTimeout(settle, Math.max(0, due - clock()) + 20);
}

function settle(): void {
  if (!chat) return;
  const snapshot = chat.getSnapshot();
  // also reads the list again, so a run one list left out and nothing named since ends once its grace runs out
  publish(seen(bookNow(), snapshot.runs, connected(snapshot), clock()), snapshot);
}

/** Your Sylo's record of the browser tasks that ended (features/sylo/browserRecords.ts), as this file needs it: it names which ended runs were browsers. */
export type BrowserRecords = {
  /** The runs the record lists, each with the last site its page reached (none when the record names none). */
  readonly sites: () => ReadonlyMap<string, string | undefined>;
  /** Calls `run` when the record changes; returns the way to stop. */
  readonly onChange: (run: () => void) => () => void;
  /** Asks for the record again (it answers a moment later through `onChange`). */
  readonly load: () => Promise<void>;
};

/**
 * Links `chat`'s runs for as long as its connection lives. Returns the unlink, which empties the book. With `reads` (the journal's, linked
 * to the same chat) each sync also reads today's ended tasks back into the book.
 */
export function linkRuns(linked: CoreChat, now: () => number = Date.now, reads?: PastReads, keeper?: RunKeeper, browsers?: BrowserRecords): () => void {
  chat = linked;
  clock = now;
  syncGen = 0;
  dropPending();
  // a chat drawn from what this device kept (core/chat/kept-chat.ts) is drawn with the finished tasks kept beside it (./kept-runs.ts)
  const kept = keeper !== undefined && linked.getSnapshot().isRestored ? keeper.read() : undefined;
  useRuns.setState({
    ...UNLINKED,
    linked: true,
    readingBack: reads !== undefined,
    held: linked.heldTasks,
    ...(kept === undefined || kept.length === 0 ? null : { book: restored(EMPTY_BOOK, kept) }),
  });
  const unkeep = keeper === undefined ? undefined : keepRuns(linked, keeper);
  // the runs as the last snapshot listed them: a snapshot that lists the same ones changes nothing here (each word of a reply makes one)
  let last: ChatSnapshot["runs"] = [];
  // whether that list was your Sylo's: one that becomes so settles the runs it no longer names, also when it names the same ones
  let lastSynced = false;
  // the items it was last read from: a message streaming in changes them with every word, and nothing here changes unless a run's own does
  let lastItems: ChatSnapshot["items"] = [];
  const read = () => {
    if (chat !== linked) return;
    const snapshot = linked.getSnapshot();
    const was = useRuns.getState();
    if (snapshot.items !== lastItems) {
      lastItems = snapshot.items;
      const written = writtenBy(snapshot.items);
      if (!sameWritten(written, was.written)) useRuns.setState({ written });
    }
    const sameRuns = snapshot.runs.length === last.length && snapshot.runs.every((run, i) => run === last[i]);
    const waiting = bookNow().going.some((run) => run.stop.kind === "asked");
    const at = connected(snapshot);
    const sameRead = at.isSynced === lastSynced && was.hasSynced === snapshot.hasSynced && was.isOffline === isOffline(snapshot);
    if (sameRuns && !waiting && sameRead && was.isSealed === isSealed(snapshot)) return;
    last = snapshot.runs;
    const syncing = at.isSynced && !lastSynced;
    lastSynced = at.isSynced;
    if (syncing) syncGen += 1;
    publish(seen(bookNow(), snapshot.runs, { ...at, gen: syncGen }, clock()), snapshot);
    if (syncing && reads !== undefined) restoreLater(linked, reads, browsers);
  };
  // an end is heard before the snapshot that drops the run, so the book knows how it ended by the time it is gone from the list
  const unhear = linked.onRuns((event) => {
    if (chat !== linked) return;
    put(heard(bookNow(), event, clock()));
  });
  const unsubscribe = linked.subscribe(read);
  // a key held for a task is told apart from the run list: the chat keeps the map and says when it changes
  const unhold = linked.onTaskKeys(() => {
    if (chat === linked) useRuns.setState({ held: linked.heldTasks });
  });
  // a browser task that ended while this device was away is read back as a task: your Sylo's record of browser tasks says which were browsers
  const unmark = browsers === undefined ? undefined : markBrowsers(linked, browsers);
  read();
  return () => {
    unmark?.();
    unhear();
    unsubscribe();
    unhold();
    unkeep?.();
    if (chat !== linked) return;
    clearTimeout(timer);
    dropPending();
    chat = null;
    history = null;
    useRuns.setState(UNLINKED);
    // its runs are gone with it: nothing is left to aim at, and nothing to say of them
    dropAim();
  };
}

/**
 * Reads the ended runs that are browser tasks as such, as your Sylo's record lists them (./runs.ts `withBrowsers`): now, when the record
 * arrives and when the book's ended runs change (a task read back from the journal). Asks for the record once the book holds an ended
 * run that is not marked, so the Tasks sheet needs no other screen to have loaded it.
 */
function markBrowsers(linked: CoreChat, browsers: BrowserRecords): () => void {
  const mark = () => {
    if (chat !== linked) return;
    const book = bookNow();
    const next = withBrowsers(book, browsers.sites());
    if (next !== book) put(next);
  };
  let ended = useRuns.getState().book.ended;
  const stopRuns = useRuns.subscribe((state) => {
    if (state.book.ended === ended) return;
    ended = state.book.ended;
    mark();
  });
  const stopRecords = browsers.onChange(mark);
  mark();
  return () => {
    stopRuns();
    stopRecords();
  };
}

/** Writes the book's ended runs a moment after they change, once the chat is one worth keeping (synced, or drawn from what was kept). */
function keepRuns(linked: CoreChat, keeper: RunKeeper): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = useRuns.getState().book.ended;
  const write = () => {
    timer = undefined;
    if (chat === linked && linked.isKeepable) keeper.write(keptRuns(useRuns.getState().book));
  };
  const unsubscribe = useRuns.subscribe((state) => {
    if (state.book.ended === ended || chat !== linked) return;
    ended = state.book.ended;
    timer ??= setTimeout(write, KEEP_RUNS_AFTER_MS);
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}

/** The reading back of finished tasks for the linked chat, a batch at a time. */
let history: PastHistory | null = null;

/**
 * Reads finished tasks back when a connection syncs. The first sync reads the first batch. Any sync after it only refreshes what Done already
 * holds: the tasks that ended since (while the connection was down), and nothing older. Reading further back is `loadMoreDone`, on a press of
 * "Show more" and no other way, so a reconnect never grows Done by itself.
 */
function restoreLater(linked: CoreChat, reads: PastReads, browsers?: BrowserRecords): void {
  setTimeout(() => {
    // a batch is still being read (a quick second sync): it reads on, and the next sync refreshes
    if (chat !== linked || useRuns.getState().loadingDone) return;
    // each finished task read back is one more row of Done: a batch of them is one book, within the frame
    const add = (past: PastRun) => bookSoon(restored(bookNow(), [past]));
    const held = () => {
      const book = bookNow();
      return new Set([...book.going, ...book.ended].map((run) => run.runId));
    };
    const alive = () => chat === linked;
    // the runs read back may be browser tasks, which only the record of browser tasks can say
    void browsers?.load();
    const shown = bookNow().ended;
    // nothing read back yet (the first sync, or one that could not read the journal, or a journal with none): the first batch
    if (history === null || !history.loaded() || shown.length === 0) {
      const reading = pastHistory(reads, held, add, alive);
      history = reading;
      void loadMoreDone().finally(() => {
        if (chat !== linked) return;
        // the rows read back are on screen before the first sync's hold lets go
        flushRuns();
        useRuns.setState({ readingBack: false });
      });
      return;
    }
    useRuns.setState({ readingBack: false });
    // what was read before stays as it is; what ended after the oldest of it is read now
    void pastHistory(reads, held, add, alive, Math.min(...shown.map((run) => run.endedAt))).load();
  }, 0);
}

/** Reads the next batch of finished tasks back (Done's first batch, and each "Show more" once what is read is shown). */
export async function loadMoreDone(): Promise<void> {
  const reading = history;
  if (reading === null || useRuns.getState().loadingDone) return;
  useRuns.setState({ loadingDone: true });
  try {
    await reading.load();
  } finally {
    if (history === reading) {
      const book = bookNow();
      dropPending();
      useRuns.setState({ book, loadingDone: false, moreDone: reading.more() });
    }
  }
}

/**
 * Asks your Sylo to stop run `runId`: once. Nothing is sent for a run that isn't going or while a stop for it is on its way; offline, the
 * chat sends nothing and the book says so. Says `moot` for a run that has ended already, and `unknown` when the book holds the run neither going nor ended: a run the chat let go of past
 * the most it follows (`run_dropped`) may still be going, but the chat holds nothing to stop it by, so no stop was asked and the caller says so.
 */
export function stopRun(runId: string): "asked" | "moot" | "unknown" {
  const linked = chat;
  if (!linked) return "unknown";
  const book = bookNow();
  const going = book.going.find((run) => run.runId === runId);
  if (going === undefined) return book.ended.some((run) => run.runId === runId) ? "moot" : "unknown";
  // a stop already on its way is the one that counts: pressing again asks nothing more
  if (!takesStop(going)) return "asked";
  const before = linked.getSnapshot().notice?.id;
  // on its way before the chat sends it, so an end that lands however soon knows a stop was asked before it
  publish(stopAsked(bookNow(), runId, clock()), linked.getSnapshot());
  flushRuns();
  linked.stopRun(runId);
  const snapshot = linked.getSnapshot();
  const notice = snapshot.notice !== undefined && snapshot.notice.id !== before ? snapshot.notice : undefined;
  // what the chat says it didn't do: offline it sends no stop (and never sends one later by itself); a run it no longer holds was asked nothing
  if (notice?.kind === "stop_not_sent") publish(stopNotSent(bookNow(), runId, "offline"), snapshot);
  else if (notice?.kind === "not_sent") publish(stopNotSent(bookNow(), runId, "gone"), snapshot);
  // a press is answered on the frame it lands on
  flushRuns();
  return "asked";
}

/** Whether the run book holds a run with this id, going or ended: a thing with one opens as a task. */
export function isRun(id: string): boolean {
  const book = bookNow();
  return book.going.some((run) => run.runId === id) || book.ended.some((run) => run.runId === id);
}

/** What the screens' presses need of the app around them: each is the app's own (./live.ts), or a test's. */
export type AppDoes = {
  /** Puts a chat on screen (null: the main chat) and brings Chat forward; false when it couldn't. */
  readonly openChat: (thread: string | null) => boolean;
  /** Asks Chat's composer to take the keyboard once it is on screen. */
  readonly focusComposer: () => void;
  /** A press that was taken, and one that couldn't be: the hand's own feedback. */
  readonly taken: () => void;
  readonly refused: () => void;
};

/**
 * What a press on a thing reaches (./live-model.ts `LiveDoes`), through the chat and never around it.
 * - Stop: the chat's own stop, once (`stopRun`).
 * - Reply to it: the run's chat goes on screen first (a switch of chats drops any earlier aim), then the composer is aimed at the run, which
 *   holds only for a run still going in the chat on screen; then the field takes focus. Nothing is written or sent for the person.
 * - Open chat: that chat on screen.
 */
export function liveDoes(app: AppDoes): LiveDoes {
  return {
    stop: (runId) => {
      if (!takesStop(bookNow().going.find((run) => run.runId === runId))) return;
      app.taken();
      stopRun(runId);
    },
    reply: (runId) => {
      const run = bookNow().going.find((each) => each.runId === runId);
      if (!run || !app.openChat(run.thread)) return;
      if (!aimLive(runId)) {
        app.refused();
        return;
      }
      app.focusComposer();
    },
    open: (thread) => {
      app.openChat(thread);
    },
  };
}
