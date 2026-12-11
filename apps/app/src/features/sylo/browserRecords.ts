/**
 * The browser tasks that ended, read back from your Sylo (client protocol, rules 637 to 639): the Computer tab's list survives a reload or a
 * relaunch because the record is the Sylo's, not this device's memory. A record is the task's own title, how and when it ended, and the sites its
 * page reached (host names alone: never a page's words, address or picture).
 *
 *   useBrowserRecords.getState().load();   // asked for when the tab shows, again when a task ends here
 *
 * A Sylo that is older than the read (below minor 49), not connected yet, or without its keys leaves the list as it was; the tab still shows the
 * tasks this device watched live. The sample-data build asks nobody.
 */
import type { BrowserTask } from "@sylo/protocol/client/frames";
import { create } from "zustand";

import { MOCK } from "@/api";
import type { JournalEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";

import { liveChat } from "../chat/live-chat";

export type BrowserRecord = BrowserTask;

/** How long to wait for the one answer, and how soon to look again while the connection is still opening. */
export const RECORDS_WAIT_MS = 8_000;
const CONNECTING_RETRY_MS = 2_000;
const MAX_TRIES = 6;

type Answer = Extract<JournalEvent, { kind: "browser_tasks" | "journal_result" }>;

/** One ask, one answer: undefined when it cannot be asked (not connected, an older Sylo) or is not answered in time. */
function ask(): Promise<Answer | undefined> {
  const live = liveChat();
  if (live === null || !live.chat.takesBrowserTasks) return Promise.resolve(undefined);
  const opId = newId();
  return new Promise((resolve) => {
    let stop = () => {};
    const hear = live.chat.onJournal((event) => {
      if ((event.kind !== "browser_tasks" && event.kind !== "journal_result") || event.opId !== opId) return;
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, RECORDS_WAIT_MS);
    stop = () => {
      hear();
      clearTimeout(timer);
    };
    if (!live.chat.readBrowserTasks(opId)) {
      stop();
      resolve(undefined);
    }
  });
}

type RecordsState = {
  records: readonly BrowserRecord[];
  /** `idle` before the first ask, `loading` while one is out, `ready` once one was answered, `unavailable` when none could be. */
  status: "idle" | "loading" | "ready" | "unavailable";
  load: () => Promise<void>;
  reset: () => void;
};

let inflight: Promise<void> | undefined;
/** Which person's chat the store is for: `reset()` moves it on, so an answer to an earlier chat's ask is never kept for the next. */
let epoch = 0;

export const useBrowserRecords = create<RecordsState>((set, get) => ({
  records: [],
  status: "idle",
  load: () => {
    if (MOCK) return Promise.resolve();
    if (inflight !== undefined) return inflight;
    const mine = epoch;
    set({ status: get().status === "ready" ? "ready" : "loading" });
    const run = (async () => {
      for (let tries = 0; tries < MAX_TRIES; tries += 1) {
        const answer = await ask();
        if (mine !== epoch) return;
        if (answer?.kind === "browser_tasks") {
          set({ records: answer.tasks, status: "ready" });
          return;
        }
        // a refusal other than "not yet" will not pass on another try now; the connection still opening, or no answer, may
        if (answer?.kind === "journal_result" && answer.outcome !== "offline") break;
        await new Promise((resolve) => setTimeout(resolve, CONNECTING_RETRY_MS));
        if (mine !== epoch) return;
      }
      set({ status: get().status === "ready" ? "ready" : "unavailable" });
    })().finally(() => {
      if (inflight === run) inflight = undefined;
    });
    inflight = run;
    return run;
  },
  reset: () => {
    epoch += 1;
    inflight = undefined;
    set({ records: [], status: "idle" });
  },
}));
