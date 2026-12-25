/**
 * The sample-data build's Things: the list (typed samples, ./mock.ts) and the two honest actions the
 * samples can really do. Only ./sample.ts hands it to the screens; a signed-in build's Things are your
 * Sylo's background runs (./live.ts) and never read this. Not persisted: a relaunch starts the story again.
 *
 *   useThings.getState().close('refund', 'stopped')   // Stop watching → a receipt in Done, with Undo
 *   useThings.getState().close('passport', 'done')    // Mark done
 *   useThings.getState().undo()                       // puts it back exactly as it was
 *
 * Undo instead of confirm: both actions are reversible, so they happen at once and offer
 * Undo for 6 s (30 s with VoiceOver: the Toast's own window). Server effects would wait for the
 * window to close; there are none in this build.
 *
 * The list keeps one stable order; closing only changes a thing's state, so Undo is a plain swap
 * back and the thing returns to the exact place it left. The screen sorts Done by when it closed.
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";
import type { ThingsDevSet } from "./mock";
import { clockNow } from "./time";
import type { SampleThing } from "./types";

export type ThingsUndo = { id: number; thingId: string; message: string; previous: SampleThing };

type ThingsStore = {
  things: SampleThing[];
  /**
   * The list's first read is still on its way (the pod answers when it answers): the screen shows its
   * bones (ui/Skeleton), never an empty list. The samples are here at once, so it starts false; the
   * backend's first fetch sets it.
   */
  loading: boolean;
  /** The last change you can take back (the Toast shows it). */
  undoable: ThingsUndo | null;
  load: (set: ThingsDevSet, now?: number) => void;
  close: (id: string, how: "done" | "stopped", now?: number) => void;
  undo: () => void;
  dismissUndo: () => void;
};

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const buildThings: typeof import("./mock").buildThings = __DEV__ ? (require("./mock") as typeof import("./mock")).buildThings : () => [];

let seq = 1;

export const useThings = create<ThingsStore>()((set, get) => ({
  things: buildThings(clockNow(), "default"),
  loading: false,
  undoable: null,

  load: (which, now = clockNow()) => set({ things: buildThings(now, which), undoable: null }),

  close: (id, how, now = clockNow()) => {
    const previous = get().things.find((t) => t.id === id);
    if (!previous || previous.state === "done" || previous.state === "stopped") return;
    const title = previous.title;
    const message = how === "stopped" ? t`Stopped watching ${title}` : t`Marked done: ${title}`;
    // your act goes on the record, in its own words; Sylo's last line keeps its own time
    const yours = {
      id: `closed-${now}`,
      label: how === "stopped" ? t`You stopped watching` : t`You marked it done`,
      at: now,
      state: how === "stopped" ? ("declined" as const) : ("done" as const),
    };
    const closed: SampleThing = {
      ...previous,
      state: how,
      before: previous.state,
      closedAt: now,
      doing: undefined,
      receipt: how === "stopped" ? message : previous.title,
      steps: [yours, ...previous.steps],
    };
    set((s) => ({
      things: s.things.map((t) => (t.id === id ? closed : t)),
      undoable: { id: seq++, thingId: id, previous, message },
    }));
  },

  undo: () => {
    const u = get().undoable;
    if (!u) return;
    set((s) => ({ things: s.things.map((t) => (t.id === u.thingId ? u.previous : t)), undoable: null }));
  },

  dismissUndo: () => set({ undoable: null }),
}));
