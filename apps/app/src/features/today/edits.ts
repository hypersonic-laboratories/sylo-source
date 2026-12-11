/**
 * What you change on Today with a swipe (or its menu): one moment at a time, never the thing
 * itself. Skip passes over this one check and leaves the watch alone (Stop watching stays a
 * deliberate act on the thing's page in Things); Check now runs one look right away; a reminder is
 * Done or moves an hour Later.
 *
 *   useDayEdits.getState().skip(row)        // the 12 PM check is skipped; Undo in the accessory
 *   useDayEdits.getState().checkNow('refund')
 *   useDayEdits.getState().markDone(row)    // a reminder done; Undo
 *
 * Undo instead of confirm: each reversible change happens at once and the accessory
 * offers Undo for 6 s (30 s with VoiceOver), the one place Undo lives on these tabs.
 * Check now has nothing to undo: a look only reads. Not persisted, like Things: a relaunch
 * starts the sample day again.
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { announce } from "@/design";
import { clock, clockNow, HOUR } from "@/features/things/time";
import { useShell } from "@/nav/accessory/store";

import { type DayEdits, type DayRow, NO_EDITS } from "./day";

/** How long a look you asked for takes in this sample (a real one takes as long as the site does). */
export const CHECK_MS = 2400;

type LookRow = Extract<DayRow, { kind: "look" }>;
type AgendaRow = Extract<DayRow, { kind: "agenda" }>;

type DayEditsStore = DayEdits & {
  skip: (row: LookRow) => void;
  unskip: (row: LookRow) => void;
  /** `said`: what VoiceOver hears when the look comes back ("Checked aircanada.com: Still processing"). */
  checkNow: (thingId: string, said?: string) => void;
  markDone: (row: AgendaRow) => void;
  markNotDone: (row: AgendaRow) => void;
  later: (row: AgendaRow) => void;
  /** Dev: start the sample day again. */
  reset: () => void;
};

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useDayEdits = create<DayEditsStore>()((set, get) => {
  const without = <T>(rec: Readonly<Record<string, T>>, key: string): Record<string, T> => {
    const next = { ...rec };
    delete next[key];
    return next;
  };

  return {
    ...NO_EDITS,

    skip: (row) => {
      set((s) => ({ skipped: { ...s.skipped, [row.id]: clockNow() } }));
      const time = clock(row.at);
      useShell
        .getState()
        .offerUndo({ label: t`Skipped the ${time} check`, short: t`Skipped`, run: () => set((s) => ({ skipped: without(s.skipped, row.id) })) });
    },

    unskip: (row) => {
      set((s) => ({ skipped: without(s.skipped, row.id) }));
      const time = clock(row.at);
      useShell.getState().offerUndo({
        label: t`The ${time} check is back`,
        short: t`Back on`,
        run: () => set((s) => ({ skipped: { ...s.skipped, [row.id]: clockNow() } })),
      });
    },

    checkNow: (thingId, said) => {
      if (get().checking[thingId] !== undefined) return;
      set((s) => ({ checking: { ...s.checking, [thingId]: clockNow() } }));
      timers.set(
        thingId,
        setTimeout(() => {
          timers.delete(thingId);
          const at = clockNow();
          set((s) => ({ checking: without(s.checking, thingId), checked: [...s.checked, { id: `${thingId}-asked-${at}`, thingId, at }] }));
          announce(said);
        }, CHECK_MS),
      );
    },

    markDone: (row) => {
      set((s) => ({ done: { ...s.done, [row.id]: clockNow() } }));
      const title = row.item.title;
      useShell.getState().offerUndo({ label: t`Done: ${title}`, short: t`Done`, run: () => set((s) => ({ done: without(s.done, row.id) })) });
    },

    markNotDone: (row) => {
      const was = get().done[row.id];
      set((s) => ({ done: without(s.done, row.id) }));
      const title = row.item.title;
      useShell
        .getState()
        .offerUndo({ label: t`Not done: ${title}`, short: t`Not done`, run: () => set((s) => ({ done: { ...s.done, [row.id]: was ?? clockNow() } })) });
    },

    later: (row) => {
      const before = get().moved[row.id];
      // an hour after its time, or an hour from now if that has passed
      const to = Math.max(row.at, clockNow()) + HOUR;
      set((s) => ({ moved: { ...s.moved, [row.id]: to } }));
      const time = clock(to);
      useShell.getState().offerUndo({
        label: t`Moved to ${time}`,
        short: t`Moved`,
        run: () => set((s) => ({ moved: before === undefined ? without(s.moved, row.id) : { ...s.moved, [row.id]: before } })),
      });
    },

    reset: () => {
      timers.forEach(clearTimeout);
      timers.clear();
      set(NO_EDITS);
    },
  };
});
