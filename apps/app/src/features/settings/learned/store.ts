/**
 * What your Sylo learned about working with the person, read back from it and forgotten line by line (client protocol, rules 815 to 818). One ask,
 * one answer: a `know_how` (the lines, when it last looked back, and the standing instructions the person gave in chat; a `code` when it was refused) or a `journal_result` that says why not.
 *
 *   useLearned.getState().load();         // the lines: when the screen opens, and on Try again
 *   useLearned.getState().forgetSoon(3);  // one line hidden at once and forgotten after a few seconds, unless undo() comes first
 *   useLearned.getState().undo();         // the line hidden by forgetSoon comes back
 *   useLearned.getState().forget(3);      // one line forgotten now; the answer is the lines left
 *   useLearned.getState().forget("all");  // every line
 *   useLearned.getState().reset();        // the chat is gone: nothing of one person's notes is kept for the next
 *
 * The lines are the person's own content and are held only in this store, in memory: they go with `reset()`. A forget changes nothing on the screen
 * until the answer comes (the lines left); one that cannot be answered leaves what was held as it was and says so. Forgets go one at a time, in the
 * order they were asked: one asked while another is out waits for it and is never dropped. `reset()` (the chat is let go) sends the forgets that were
 * waiting, on the chat they were asked of, as far as that chat still can. The sample-data build asks nobody: it forgets from a fixed sample (./sample).
 */
import { create } from "zustand";

import { MOCK } from "@/api";
import type { JournalEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { liveChat } from "../../chat/live-chat";
import { clockNow } from "../../things/time";

import { type KnowHowLine, type KnowTold, type Problem, problemOf } from "./model";
import { sampleLines, sampleReflected, sampleTold } from "./sample";

/** How long to wait for one answer, and how soon to look again while the connection is still opening. */
export const ANSWER_WAIT_MS = 8_000;
const CONNECTING_RETRY_MS = 2_000;
/** How long a forgotten note can be got back: it is hidden at once and only forgotten when this has passed, as a deleted file is (rule 778). */
export const UNDO_MS = 6_000;
const MAX_TRIES = 6;

type Answer = Extract<JournalEvent, { kind: "know_how" | "journal_result" }>;
type Chat = NonNullable<ReturnType<typeof liveChat>>["chat"];

/** One ask, one answer: undefined when it cannot be sent (no chat yet) or is not answered in time. */
function ask(send: (chat: Chat, opId: string) => boolean): Promise<Answer | undefined> {
  const live = liveChat();
  if (live === null) return Promise.resolve(undefined);
  const opId = newId();
  return new Promise((resolve) => {
    let stop = () => {};
    const hear = live.chat.onJournal((event) => {
      if ((event.kind !== "know_how" && event.kind !== "journal_result") || event.opId !== opId) return;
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
    if (!send(live.chat, opId)) {
      stop();
      resolve(undefined);
    }
  });
}

/** The sample build's states for a headless look (`?state=`), each held until another is asked for. */
export type DevState = "list" | "told" | "empty" | "loading" | "sealed" | "busy" | "unavailable" | "offline" | "unsupported";
export const DEV_STATES: readonly DevState[] = ["list", "told", "empty", "loading", "sealed", "busy", "unavailable", "offline", "unsupported"];

type LearnedState = {
  lines: readonly KnowHowLine[];
  /** The standing instructions the person gave, newest first: empty for none, and for a Sylo that sends none. Only a chat changes them. */
  told: readonly KnowTold[];
  /** When your Sylo last looked back (an ISO time), once it has. */
  reflected: string | undefined;
  /** `idle` before the first ask, `loading` while the first is out, `ready` once one was answered, `problem` when none could be. */
  status: "idle" | "loading" | "ready" | "problem";
  /** Why the last read found no list (with `status: "problem"`), or why the last refresh failed (with `status: "ready"`). */
  problem: Problem | undefined;
  /** The line (or "all") a forget is out for. */
  forgetting: number | "all" | undefined;
  /** The line hidden for `UNDO_MS` before it is forgotten, which Undo gets back. */
  pending: number | undefined;
  /** The lines whose forget is asked and not answered yet (waiting for an earlier one, or out): hidden, as `pending` is, but with no Undo. */
  queued: readonly number[];
  /** The last forget did not go through. */
  forgetFailed: boolean;
  dev: DevState;
  load: () => Promise<void>;
  forget: (target: number | "all") => Promise<void>;
  forgetSoon: (id: number) => void;
  undo: () => void;
  setDev: (state: string | undefined) => void;
  reset: () => void;
};

let inflight: Promise<void> | undefined;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
/** The chat the note waiting out its time was asked of: if the chat is let go first, the forget still goes out on it (see `reset`). */
let pendingChat: Chat | undefined;
/** The forgets asked in order, one at a time. */
let queue: Promise<void> = Promise.resolve();
/** The forgets asked and not started yet, with the chat each was asked of. */
let waiting: { readonly target: number | "all"; readonly chat: Chat | undefined }[] = [];
/** Which person's chat the store is for: `reset()` moves it on, so an answer to an earlier chat's ask is never kept for the next. */
let epoch = 0;

const BLANK = {
  lines: [],
  told: [],
  reflected: undefined,
  status: "idle",
  problem: undefined,
  forgetting: undefined,
  pending: undefined,
  queued: [],
  forgetFailed: false,
} as const;

export const useLearned = create<LearnedState>((set, get) => {
  /** The lines, or the reason there are none. Retried while the connection is still opening. */
  async function read(mine: number): Promise<void> {
    let problem: Problem = "offline";
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const answer = await ask((chat, opId) => chat.readKnowHow(opId));
      if (mine !== epoch) return;
      if (answer?.kind === "know_how" && answer.code === undefined) {
        // an answer that couldn't read the instructions leaves the ones held
        set({ lines: answer.lines, told: answer.told ?? get().told, reflected: answer.reflected, status: "ready", problem: undefined });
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

  /** The note waiting out its time is forgotten now: hidden still, with no Undo, until the answer comes. */
  function commit(): Promise<void> {
    const id = get().pending;
    clearTimeout(pendingTimer);
    pendingTimer = undefined;
    if (id === undefined) return Promise.resolve();
    const chat = pendingChat ?? liveChat()?.chat;
    pendingChat = undefined;
    set({ pending: undefined });
    return enqueue(id, chat);
  }

  /** Asks a forget after the ones asked before it. The same one asked twice while it waits or is out is asked once. */
  function enqueue(target: number | "all", chat: Chat | undefined): Promise<void> {
    if (get().forgetting === target || waiting.some((item) => item.target === target)) return queue;
    // a new round of forgets starts clean; a failure inside a round stays on the screen
    if (get().forgetting === undefined && waiting.length === 0) set({ forgetFailed: false });
    const mine = epoch;
    const item = { target, chat };
    waiting.push(item);
    if (typeof target === "number") set({ queued: [...get().queued, target] });
    const run = queue.then(() => {
      waiting = waiting.filter((each) => each !== item);
      return forgetNow(target, mine);
    });
    queue = run;
    return run;
  }

  /** One forget, now: the answer is the lines left. */
  async function forgetNow(target: number | "all", mine: number): Promise<void> {
    if (mine !== epoch) return;
    const done = () => set({ queued: typeof target === "number" ? get().queued.filter((id) => id !== target) : get().queued });
    if (get().status !== "ready") {
      done();
      return;
    }
    set({ forgetting: target });
    if (MOCK) {
      set({ lines: target === "all" ? [] : get().lines.filter((line) => line.id !== target), forgetting: undefined });
      done();
      return;
    }
    const answer = await ask((chat, opId) => chat.forgetKnowHow(opId, target));
    if (mine !== epoch) return;
    if (answer?.kind === "know_how" && answer.code === undefined) {
      set({ lines: answer.lines, told: answer.told ?? get().told, reflected: answer.reflected, forgetting: undefined });
    } else if (answer?.kind === "know_how" && answer.code === "not_found") {
      // it was gone already (forgotten from another device) and the answer holds no lines: read them again
      set({ forgetting: undefined });
      await read(mine);
    } else set({ forgetting: undefined, forgetFailed: true });
    if (mine === epoch) done();
  }

  /** The sample build, in its dev state. */
  function sampleRead(): void {
    const { dev } = get();
    if (dev === "loading") set({ ...BLANK, status: "loading" });
    else if (dev === "empty" || dev === "told")
      set({ lines: [], told: dev === "told" ? sampleTold(clockNow()) : [], reflected: sampleReflected(clockNow()), status: "ready", problem: undefined });
    else if (dev === "list") {
      const held = get();
      // what was forgotten stays forgotten, as the sample is walked through
      set({
        lines: held.status === "ready" ? held.lines : sampleLines(clockNow()),
        told: sampleTold(clockNow()),
        reflected: sampleReflected(clockNow()),
        status: "ready",
        problem: undefined,
      });
    } else set({ ...BLANK, status: "problem", problem: dev });
  }

  return {
    ...BLANK,
    dev: "list",
    load: () => {
      if (inflight !== undefined) return inflight;
      const mine = epoch;
      if (MOCK) {
        sampleRead();
        return Promise.resolve();
      }
      set({ status: get().status === "ready" ? "ready" : "loading", problem: undefined });
      const run = read(mine).finally(() => {
        if (inflight === run) inflight = undefined;
      });
      inflight = run;
      return run;
    },
    forgetSoon: (id) => {
      const held = get();
      if (held.forgetting !== undefined || held.status !== "ready" || !held.lines.some((line) => line.id === id) || held.queued.includes(id)) return;
      // an earlier note waiting out its time goes now
      void commit();
      pendingChat = liveChat()?.chat;
      set({ pending: id, forgetFailed: false });
      pendingTimer = setTimeout(() => void commit(), UNDO_MS);
    },
    undo: () => {
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
      pendingChat = undefined;
      set({ pending: undefined });
    },
    forget: async (target) => {
      if (target === "all") await commit();
      if (get().status !== "ready") return;
      await enqueue(target, liveChat()?.chat);
    },
    setDev: (state) => {
      const dev = DEV_STATES.find((each) => each === state);
      if (!MOCK || dev === undefined || dev === get().dev) return;
      inflight = undefined;
      set({ ...BLANK, dev });
    },
    reset: () => {
      // What the person asked to forget is not lost with the chat: the note waiting out its time and the forgets still waiting are sent on the chat
      // they were asked of, which is let go before its connection closes. A chat already gone takes none, and the forget is not made.
      const { pending } = get();
      const unsent = [...waiting, ...(pending === undefined ? [] : [{ target: pending, chat: pendingChat }])];
      epoch += 1;
      inflight = undefined;
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
      pendingChat = undefined;
      waiting = [];
      queue = Promise.resolve();
      set({ ...BLANK });
      if (!MOCK) for (const { target, chat } of unsent) chat?.forgetKnowHow(newId(), target);
    },
  };
});
