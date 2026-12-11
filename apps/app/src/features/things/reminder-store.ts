/**
 * The reminders this device holds, and what cancelling one does. The one place the list is read and changed from.
 *
 * The sample-data build holds none until a dev state stands some in (./reminder-mock.ts, `?reminders=`), and a cancel applies at once. A
 * signed-in build holds none until your Sylo sends its list (./live-reminders.ts); then a cancel shows at once and goes to your Sylo, which
 * says what became of it, and the list is its.
 */

import type { ListedReminder } from "@sylo/protocol/client/reminders";
import { create } from "zustand";
import { MOCK } from "@/api";

import { liveReminders } from "./live-reminders-link";
import { type ReminderSet, sampleReminders } from "./reminder-mock";
import { clockNow } from "./time";

type ReminderStore = {
  /** The reminders soonest first, or null where there is no list (this build has none, or none has been read). */
  list: readonly ListedReminder[] | null;
  /** The ones cancelled here that still count as gone. */
  gone: ReadonlySet<string>;
  /** A cancel sent now would reach your Sylo. */
  canCancel: boolean;
  /** Cancels a reminder. */
  cancel: (id: string) => void;
  /** The sample build only: stand a dev state's reminders in. */
  load: (set: ReminderSet) => void;
};

const NONE: ReadonlySet<string> = new Set();

export const useReminders = create<ReminderStore>()((set, get) => ({
  list: MOCK ? null : liveReminders.read(),
  gone: MOCK ? NONE : liveReminders.gone(),
  canCancel: MOCK ? true : liveReminders.canCancel(),

  cancel: (id) => {
    if (!MOCK) {
      liveReminders.cancel(id);
      return;
    }
    const list = get().list;
    if (list) set({ list: list.filter((each) => each.id !== id) });
  },

  load: (which) => {
    if (MOCK) set({ list: sampleReminders(which, clockNow()) });
  },
}));

// a signed-in build: the live list is the store's list
if (!MOCK) {
  liveReminders.subscribe(() => useReminders.setState({ list: liveReminders.read(), gone: liveReminders.gone(), canCancel: liveReminders.canCancel() }));
}
