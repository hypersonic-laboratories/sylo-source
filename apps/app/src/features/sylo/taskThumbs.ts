/**
 * The stills of browser tasks, for the Computers tab's tiles, the task list, a task's detail: what a task's page looked
 * like a moment ago, held in this window's memory only.
 *
 *   useTaskThumbs.getState().set(runId, "data:image/jpeg;base64,…", { at, w, h });
 *   const uri = useTaskThumbs((s) => s.thumbs[row.runId]);
 *
 * - The box's stills reach it through core/browser/thumbs.ts, which opens each sealed still on this device and sets it here. An older still never
 *   replaces a newer one (`at`), and at most MAX_THUMBS tasks are held: the one with the oldest still goes first.
 * - Never stored, and gone with the chat (SessionBridge): the phone keeps no page picture of a task, on disk or in a log.
 */
import { create } from "zustand";

import { isPayRun, resetPayRuns } from "./pay-runs";

/** The most tasks whose stills are held at once. */
export const MAX_THUMBS = 20;

/** How old a running task's still gets before it is drawn without a live feel (ms): the least; with several tasks working it is `staleAfter`. */
export const STALE_MS = 20_000;
/** The box pictures one task at a time, each at most once in this long (client protocol, rule 870), and some turns are skipped while it is busy. */
export const STILL_EVERY_MS = 4_000;
/** What a task's turn may run late by before its still counts as old. */
export const STILL_SLACK_MS = 8_000;

/** How old a working task's still may get before it is drawn quieter, for `working` tasks taking turns: a task's turn comes about once in 4 s a task. */
export function staleAfter(working: number): number {
  return Math.max(STALE_MS, STILL_EVERY_MS * working + STILL_SLACK_MS);
}
/** How much of its strength a stale still keeps. */
export const STALE_OPACITY = 0.6;

/** Whether a still taken at `at` is stale for a task that is `running`, at `now`. A still with no time (a dev state) is never stale. */
export function isStale(at: number | undefined, running: boolean, now: number, limit: number = STALE_MS): boolean {
  return running && at !== undefined && now - at > limit;
}

/** When a still was taken (ms), and its size in pixels: the aspect a screen draws it in. */
export type ThumbMeta = { readonly at: number; readonly w: number; readonly h: number };

type Thumbs = {
  thumbs: Readonly<Record<string, string>>;
  meta: Readonly<Record<string, ThumbMeta>>;
  /** Holds a task's still; ignored when the still held is as new or newer. A still set with no `meta` (the dev states) always replaces. */
  set: (runId: string, uri: string, meta?: ThumbMeta) => void;
  drop: (runId: string) => void;
  reset: () => void;
};

export const useTaskThumbs = create<Thumbs>((set) => ({
  thumbs: {},
  meta: {},
  set: (runId, uri, meta) =>
    set((s) => {
      // a payment run's page is never held: it may show the card's number and code
      if (isPayRun(runId)) return s;
      const held = s.meta[runId];
      if (meta !== undefined && held !== undefined && held.at >= meta.at) return s;
      const thumbs = { ...s.thumbs, [runId]: uri };
      const metas = { ...s.meta };
      if (meta === undefined) delete metas[runId];
      else metas[runId] = meta;
      // over the cap, the task with the oldest still goes (one held with no time is the oldest)
      const runs = Object.keys(thumbs);
      if (runs.length > MAX_THUMBS) {
        const at = (run: string) => metas[run]?.at ?? 0;
        const oldest = runs.filter((run) => run !== runId).reduce((a, b) => (at(b) < at(a) ? b : a));
        delete thumbs[oldest];
        delete metas[oldest];
      }
      return { thumbs, meta: metas };
    }),
  drop: (runId) =>
    set((s) => {
      if (!(runId in s.thumbs)) return s;
      const { [runId]: _gone, ...thumbs } = s.thumbs;
      const { [runId]: _meta, ...meta } = s.meta;
      return { thumbs, meta };
    }),
  reset: () => {
    resetPayRuns();
    set({ thumbs: {}, meta: {} });
  },
}));

/**
 * What a still's picture is drawn with, apart from its box: cropped from the top, and not cached. expo-image caches a data address on disk unless told
 * not to, which would keep the person's page past the screen and the chat; a still is held in memory by this store only (rules 867 and 871).
 * StillImage.tsx draws every still with these.
 */
export const STILL_IMAGE_PROPS = { contentFit: "cover", contentPosition: "top", transition: 0, cachePolicy: "none" } as const;
