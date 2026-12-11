/**
 * The page stills of closed browser tasks, for the closed live view: the task's last page at near full size, with the host it was taken on, held in
 * this window's memory only.
 *
 *   useTaskStills.getState().set(runId, { uri: "data:image/jpeg;base64,…", host, at, w, h });
 *   const answer = useRunStill(runId);        // the still, "none" (your Sylo holds none), or undefined (not answered)
 *
 * - The pictures reach it through core/browser/stills.ts, which opens each sealed still on this device and sets it here. An older still never replaces
 *   a newer one (`at`), and at most MAX_STILLS tasks are held besides the ones a screen shows: the one with the oldest still goes first (a task your Sylo has none for is the oldest).
 * - Never stored and never logged, and gone with the chat (SessionBridge): the phone keeps no page picture of a task, on disk or anywhere else.
 */
import { useEffect, useState } from "react";
import { create } from "zustand";

import { isPayRun, resetPayRuns } from "./pay-runs";

/**
 * The most tasks whose stills are held at once: the closed view's, and each row of Done and each detail whose small still the screens were not sent
 * (features/sylo/StillImage.tsx). Over it the oldest goes, and a row that shows again asks again.
 */
export const MAX_STILLS = 40;

/** How long an ask with no answer is waited for before the screen stops waiting (ms). */
export const STILL_PATIENCE_MS = 10_000;

/** One page still: the picture as a data address, the host it was taken on (may be ""), when, and its size in pixels. */
export type TaskStill = {
  readonly uri: string;
  readonly host: string;
  readonly at: number;
  readonly w: number;
  readonly h: number;
};

/** What a task's ask came to: its still, or that your Sylo holds none. */
export type StillAnswer = TaskStill | "none";

type Stills = {
  answers: Readonly<Record<string, StillAnswer>>;
  /** When each ask still waiting for its answer was sent (ms). */
  asked: Readonly<Record<string, number>>;
  /** How many screens show (or wait on) each task's answer: such an answer is never let go over the cap, so a row in view is never left blank. */
  shown: Readonly<Record<string, number>>;
  /** Holds a task's still; ignored when the still held is as new or newer. */
  set: (runId: string, still: TaskStill) => void;
  /** Lets go of a task's still and its ask (a run that was in a payment request: its page may show what was typed). */
  forget: (runId: string) => void;
  /** Holds that your Sylo has no still for the task; ignored when a still is held. */
  setNone: (runId: string) => void;
  /** Says an ask for the task went out at `at`. */
  markAsked: (runId: string, at: number) => void;
  /** Says a screen began showing the task's answer, and (the other) that it stopped. */
  show: (runId: string) => void;
  hide: (runId: string) => void;
  reset: () => void;
};

/** `answers` with the oldest not on a screen over the cap dropped (a task your Sylo has none for first), never `keep`. */
function capped(answers: Record<string, StillAnswer>, shown: Readonly<Record<string, number>>, keep: string): Record<string, StillAnswer> {
  const at = (run: string) => {
    const held = answers[run];
    return held === undefined || held === "none" ? 0 : held.at;
  };
  const rest = { ...answers };
  while (Object.keys(rest).length > MAX_STILLS) {
    const free = Object.keys(rest).filter((run) => run !== keep && (shown[run] ?? 0) === 0);
    if (free.length === 0) break;
    delete rest[free.reduce((a, b) => (at(b) < at(a) ? b : a))];
  }
  return rest;
}

function without(asked: Readonly<Record<string, number>>, runId: string): Readonly<Record<string, number>> {
  if (!(runId in asked)) return asked;
  const { [runId]: _gone, ...rest } = asked;
  return rest;
}

export const useTaskStills = create<Stills>((set) => ({
  answers: {},
  asked: {},
  shown: {},
  set: (runId, still) =>
    set((s) => {
      // a payment run's page is never held: it may show the card's number and code
      if (isPayRun(runId)) return { asked: without(s.asked, runId) };
      const held = s.answers[runId];
      if (held !== undefined && held !== "none" && held.at >= still.at) return { asked: without(s.asked, runId) };
      return { answers: capped({ ...s.answers, [runId]: still }, s.shown, runId), asked: without(s.asked, runId) };
    }),
  forget: (runId) =>
    set((s) => {
      const { [runId]: _gone, ...answers } = s.answers;
      return { answers, asked: without(s.asked, runId) };
    }),
  setNone: (runId) =>
    set((s) => {
      const held = s.answers[runId];
      if (held !== undefined) return { asked: without(s.asked, runId) };
      return { answers: capped({ ...s.answers, [runId]: "none" }, s.shown, runId), asked: without(s.asked, runId) };
    }),
  markAsked: (runId, at) => set((s) => ({ asked: { ...s.asked, [runId]: at } })),
  show: (runId) => set((s) => ({ shown: { ...s.shown, [runId]: (s.shown[runId] ?? 0) + 1 } })),
  hide: (runId) =>
    set((s) => {
      const left = (s.shown[runId] ?? 0) - 1;
      const { [runId]: _gone, ...rest } = s.shown;
      const shown = left > 0 ? { ...rest, [runId]: left } : rest;
      // what the screen held over the cap goes now it is gone
      return { shown, answers: capped(s.answers, shown, "") };
    }),
  reset: () => {
    resetPayRuns();
    set({ answers: {}, asked: {}, shown: {} });
  },
}));

/** A task's answer: its still, "none", or undefined while it has none. */
export function useRunStill(runId: string | undefined): StillAnswer | undefined {
  return useTaskStills((s) => (runId === undefined ? undefined : s.answers[runId]));
}

/** Keeps the task's answer while the screen using this is up: it is never let go over the cap meanwhile. */
export function useKeepStill(runId: string | undefined): void {
  useEffect(() => {
    if (runId === undefined) return undefined;
    useTaskStills.getState().show(runId);
    return () => useTaskStills.getState().hide(runId);
  }, [runId]);
}

/** Whether an ask for the task is out and waited for: true from the ask until its answer or STILL_PATIENCE_MS. */
export function useStillAsking(runId: string | undefined): boolean {
  const at = useTaskStills((s) => (runId === undefined ? undefined : s.asked[runId]));
  const [, tick] = useState(0);
  useEffect(() => {
    if (at === undefined) return undefined;
    const left = at + STILL_PATIENCE_MS - Date.now();
    if (left <= 0) return undefined;
    const timer = setTimeout(() => tick((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [at]);
  return at !== undefined && Date.now() - at < STILL_PATIENCE_MS;
}
