/**
 * The person's own Activity log, read back from their Sylo a page at a time (client protocol, rules 682 to 686). One ask, one answer: an
 * `activity_page` (newest first, with `more` when older events remain) or a `journal_result` that says why not.
 *
 *   useActivity.getState().load();       // the newest page: when the screen opens, and on Try again
 *   useActivity.getState().loadMore();   // the page below the oldest held: Load older
 *   useActivity.getState().reset();      // the chat is gone: nothing of one person's log is kept for the next
 *
 * What a page holds is metadata of what was done (a kind, a site, a device id), never a word of content, and it is held only in this store, in
 * memory: it goes with `reset()`. A read that cannot be answered leaves what was held as it was and says why in `problem`; the screen draws the
 * held list when there is one. The sample-data build asks nobody: it pages a fixed sample (./sample).
 */
import { create } from "zustand";

import { MOCK } from "@/api";
import type { JournalEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { liveChat } from "../../chat/live-chat";
import { clockNow } from "../../things/time";

import { type ActivityEntry, mergePage, oldestSeq, type Problem, problemOf } from "./model";
import { sampleActivity, samplePage } from "./sample";

/** How many events one page asks for (the most a page holds is 50). */
export const PAGE_SIZE = 30;
/** How long to wait for one answer, and how soon to look again while the connection is still opening. */
export const ANSWER_WAIT_MS = 8_000;
const CONNECTING_RETRY_MS = 2_000;
const MAX_TRIES = 6;

type Answer = Extract<JournalEvent, { kind: "activity_page" | "journal_result" }>;

/** One ask, one answer: undefined when it cannot be sent (no chat yet) or is not answered in time. */
function ask(before: number | undefined): Promise<Answer | undefined> {
  const live = liveChat();
  if (live === null) return Promise.resolve(undefined);
  const opId = newId();
  return new Promise((resolve) => {
    let stop = () => {};
    const hear = live.chat.onJournal((event) => {
      if ((event.kind !== "activity_page" && event.kind !== "journal_result") || event.opId !== opId) return;
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, ANSWER_WAIT_MS);
    stop = () => {
      hear();
      clearTimeout(timer);
    };
    if (!live.chat.readActivity(opId, before, PAGE_SIZE)) {
      stop();
      resolve(undefined);
    }
  });
}

/** The sample build's states for a headless look (`?state=`), each held until another is asked for. */
export type DevState = "list" | "more" | "empty" | "loading" | "sealed" | "busy" | "unavailable" | "offline" | "unsupported";
export const DEV_STATES: readonly DevState[] = ["list", "more", "empty", "loading", "sealed", "busy", "unavailable", "offline", "unsupported"];

type ActivityState = {
  entries: readonly ActivityEntry[];
  /** Whether older events remain below the oldest held. */
  more: boolean;
  /** `idle` before the first ask, `loading` while the first is out, `ready` once one was answered, `problem` when none could be. */
  status: "idle" | "loading" | "ready" | "problem";
  /** Why the last read of the newest page found none (with `status: "problem"`), or why the last refresh failed (with `status: "ready"`). */
  problem: Problem | undefined;
  /** Load older is out. */
  paging: boolean;
  /** The last Load older did not come. */
  pagingFailed: boolean;
  dev: DevState;
  load: () => Promise<void>;
  loadMore: () => Promise<void>;
  setDev: (state: string | undefined) => void;
  reset: () => void;
};

let inflight: Promise<void> | undefined;
/** Which person's chat the store is for: `reset()` moves it on, so an answer to an earlier chat's ask is never kept for the next. */
let epoch = 0;

const BLANK = { entries: [], more: false, status: "idle", problem: undefined, paging: false, pagingFailed: false } as const;

/** The sample build, in its dev state: a page of the sample, or the problem the state stands for. */
function sampleRead(dev: DevState, before: number | undefined): { events: ActivityEntry[]; more: boolean } | Problem | "loading" {
  switch (dev) {
    case "loading":
      return "loading";
    case "empty":
      return { events: [], more: false };
    case "sealed":
    case "busy":
    case "unavailable":
    case "offline":
    case "unsupported":
      return dev;
    default:
      return samplePage(sampleActivity(clockNow()), before, dev === "more" ? 8 : PAGE_SIZE);
  }
}

export const useActivity = create<ActivityState>((set, get) => {
  /** The newest page, or the reason there is none. Retried while the connection is still opening. */
  async function firstPage(mine: number): Promise<void> {
    let problem: Problem = "offline";
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const answer = await ask(undefined);
      if (mine !== epoch) return;
      if (answer?.kind === "activity_page") {
        const held = get();
        set({ ...mergePage(held, answer), status: "ready", problem: undefined, pagingFailed: false });
        return;
      }
      problem = answer === undefined ? "offline" : problemOf(answer);
      // only a connection still opening may pass on another try now
      if (problem !== "offline") break;
      await new Promise((resolve) => setTimeout(resolve, CONNECTING_RETRY_MS));
      if (mine !== epoch) return;
    }
    // a list already held stays; a refresh that fails says so without taking it away
    set({ status: get().status === "ready" ? "ready" : "problem", problem });
  }

  return {
    ...BLANK,
    dev: "list",
    load: () => {
      if (inflight !== undefined) return inflight;
      const mine = epoch;
      if (MOCK) {
        const read = sampleRead(get().dev, undefined);
        if (read === "loading") set({ ...BLANK, status: "loading" });
        else if (typeof read === "string") set({ ...BLANK, status: "problem", problem: read });
        else set({ entries: read.events, more: read.more, status: "ready", problem: undefined, pagingFailed: false });
        return Promise.resolve();
      }
      set({ status: get().status === "ready" ? "ready" : "loading", problem: undefined });
      const run = firstPage(mine).finally(() => {
        if (inflight === run) inflight = undefined;
      });
      inflight = run;
      return run;
    },
    loadMore: async () => {
      const { entries, more, paging, status } = get();
      const before = oldestSeq(entries);
      if (!more || paging || before === undefined || status !== "ready" || inflight !== undefined) return;
      const mine = epoch;
      set({ paging: true, pagingFailed: false });
      if (MOCK) {
        const read = sampleRead(get().dev, before);
        if (typeof read === "string") set({ paging: false, pagingFailed: true });
        else set({ ...mergePage(get(), read), paging: false });
        return;
      }
      const answer = await ask(before);
      if (mine !== epoch) return;
      if (answer?.kind === "activity_page") set({ ...mergePage(get(), answer), paging: false });
      else set({ paging: false, pagingFailed: true });
    },
    setDev: (state) => {
      const dev = DEV_STATES.find((each) => each === state);
      if (!MOCK || dev === undefined || dev === get().dev) return;
      inflight = undefined;
      set({ ...BLANK, dev });
    },
    reset: () => {
      epoch += 1;
      inflight = undefined;
      set({ ...BLANK });
    },
  };
});
