/**
 * The move in's last step: the window stays until the chat answers your Sylo on this computer. The take-in ends once the head naming this
 * computer is stored, before the computer has started your Sylo again as its own, so a window that went then left a chat with nothing to talk
 * to. This step waits for the chat itself: its chain names a computer, a channel to it is open, and `hello` is answered with its first sync
 * over (`isSynced`), the facts that end the chat's own connecting state. Past `READY_WAIT_MS` the window says so, with a way on. Pure: the
 * chat is given, so the tests run it against fakes.
 */
import type { HomeState } from "@sylo/protocol/client/home";

import { homeStateLine, sentence } from "../../../core/home/copy.ts";
import { type HomeAnswer, MOVE_STEPS, type MoveProgress } from "./computer.ts";

/** What the step reads of the chat (core/chat/store.ts `ChatSnapshot` has each). */
export interface ReadyView {
  /** The connection has its `welcome` and its sync is over. */
  readonly isSynced: boolean;
  readonly home?: { readonly where: "cloud" | "home"; readonly channel: "none" | "opening" | "open"; readonly state: HomeState };
}

/** The window's chat, read and watched: no view while there is none. */
export interface ReadyWatch {
  view(): ReadyView | undefined;
  subscribe(listener: () => void): () => void;
  /** Asks the chat to connect now rather than at the end of its backoff. */
  nudge(): void;
}

/**
 * Whether the chat answers your Sylo on its computer. The channel is asked for too: a connection to the cloud opened before this device read
 * the head that names the computer is still synced for a moment after its chain says the computer.
 */
export function chatReady(view: ReadyView | undefined): boolean {
  return view !== undefined && view.isSynced && view.home?.where === "home" && view.home.channel === "open";
}

/**
 * How long the step waits before it says the chat hasn't answered. A move in on a Mac took 21 seconds from the stored head to an answered
 * `hello` (the runtime started again, its tunnel opened, the move's tail taken and the runtime restarted on it, the channel opened); this is
 * four times that, room for a slower first start and the chat's reconnect backoff at its 10-second cap, and short enough not to strand anyone.
 */
export const READY_WAIT_MS = 90_000;

/** Where the step stands: under way, done, or past `READY_WAIT_MS` without an answer. */
export type Readiness = "waiting" | "ready" | "late";

/**
 * Watches `watch` until the chat is ready: `late` once at `waitMs`, then `ready` whenever it comes (a Sylo that answers after the bound still
 * ends the wait), and nothing after. Returns the stop.
 */
export function watchReady(watch: ReadyWatch, onState: (state: "ready" | "late") => void, waitMs: number = READY_WAIT_MS): () => void {
  let ended = false;
  let unsubscribe: () => void = () => {};
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    unsubscribe();
  };
  const look = () => {
    if (ended || !chatReady(watch.view())) return;
    end();
    onState("ready");
  };
  const timer = setTimeout(() => {
    if (!ended) onState("late");
  }, waitMs);
  unsubscribe = watch.subscribe(look);
  // a watch that told its listener at once ended the wait before `unsubscribe` was its own
  if (ended) unsubscribe();
  look();
  return end;
}

/** How long the last tick shows before the window goes. */
export const SETTLE_MS = 700;

/** The window's end once the take-in has answered: the wait on the chat, Try again past the bound, and the settle a breath after the last tick. */
export interface MoveEnd {
  /** The take-in answered: a move in waits on the chat, and anything else on nothing. */
  answered(answer: HomeAnswer): void;
  /** Try again past the bound: the chat is asked to connect now, and the wait begins again under one new bound. */
  again(): void;
  /** The window went: no timer and no subscription are left. */
  stop(): void;
}

export function moveEnd(
  watch: ReadyWatch,
  on: { readonly readiness: (state: Readiness) => void; readonly settle: () => void },
  times: { readonly waitMs?: number; readonly settleMs?: number } = {},
): MoveEnd {
  let moved = false;
  let stopWaiting: () => void = () => {};
  let settling: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopWaiting();
    stopWaiting = () => {};
    clearTimeout(settling);
    settling = undefined;
  };
  const wait = () => {
    stop();
    on.readiness("waiting");
    stopWaiting = watchReady(
      watch,
      (state) => {
        on.readiness(state);
        if (state === "ready") settling = setTimeout(on.settle, times.settleMs ?? SETTLE_MS);
      },
      times.waitMs ?? READY_WAIT_MS,
    );
  };
  return {
    answered: (answer) => {
      moved = answer.ok;
      if (moved) wait();
      else stop();
    },
    again: () => {
      if (!moved) return;
      watch.nudge();
      wait();
    },
    stop,
  };
}

/** The window's steps: the take-in's, then the chat answering. */
export const WINDOW_STEPS = [...MOVE_STEPS, "ready"] as const;
export type WindowStep = (typeof WINDOW_STEPS)[number];

/**
 * What the window shows: each step's mark, and how it ends. `go`: every step ticked, and the window goes after its settle; `failed`: the
 * take-in stopped; `late`: moved in, and the chat hasn't answered by the bound.
 */
export interface MoveShown {
  readonly steps: readonly { readonly step: WindowStep; readonly state: "done" | "now" | "next" }[];
  readonly end: "none" | "go" | "failed" | "late";
}

export function moveShown(progress: MoveProgress, answer: HomeAnswer | null, readiness: Readiness): MoveShown {
  const moved = answer?.ok === true;
  const failed = answer !== null && !answer.ok;
  const end = failed ? "failed" : !moved ? "none" : readiness === "ready" ? "go" : readiness === "late" ? "late" : "none";
  return {
    steps: WINDOW_STEPS.map((step) => {
      if (step === "ready") return { step, state: !moved ? "next" : readiness === "ready" ? "done" : readiness === "waiting" ? "now" : "next" };
      if (moved || progress.done.includes(step)) return { step, state: "done" };
      return { step, state: progress.now === step && !failed ? "now" : "next" };
    }),
    end,
  };
}

/**
 * The window's heading once the bound has passed: what the relay last said of the computer while it is still at it, else that your Sylo isn't
 * working there. Asleep and off are never said: this window runs on that computer, which is plainly awake and on.
 */
export function lateLine(state: HomeState | undefined, computer: string): string {
  const line = state === "starting" || state === "updating" ? homeStateLine(state, computer) : homeStateLine("failing", computer);
  return sentence(line ?? "");
}

/** The sample-data build's chat: it answers `readyMs` after it is first watched, so the walk can be seen whole. */
export function sampleReadyWatch(readyMs = 2000): ReadyWatch {
  let ready = false;
  let watched = false;
  const listeners = new Set<() => void>();
  return {
    view: () => ({ isSynced: ready, home: { where: "home", channel: ready ? "open" : "opening", state: ready ? "online" : "starting" } }),
    subscribe: (listener) => {
      listeners.add(listener);
      if (!watched) {
        watched = true;
        setTimeout(() => {
          ready = true;
          for (const each of listeners) each();
        }, readyMs);
      }
      return () => listeners.delete(listener);
    },
    nudge: () => {},
  };
}
