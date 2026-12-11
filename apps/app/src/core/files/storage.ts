// The person's storage as the screens read it (client protocol rule 780): the bytes everything kept uses and the plan's limit, from the `usage` frame, and
// whether it was read at all, so a bar is never drawn from a number nobody read. Read when the Library or Settings > Plan opens, and after a file event.

import { create } from "zustand";

import type { DriveUsage } from "./drive-usage.ts";

type Storage = {
  /** What was last read, or undefined before any reading (and after the account changes). */
  usage: DriveUsage | undefined;
  /** Readings in a row that found nothing to read (the connection not open, a Sylo that does not answer): the screens say so from the Library list's own count. */
  misses: number;
  set: (usage: DriveUsage) => void;
  /** A reading found nothing. */
  missed: () => void;
  clear: () => void;
};

/** Counts the times the storage was cleared: a reading that began before the last one belongs to the last person, and is dropped. */
let epoch = 0;
let reading: Promise<void> | undefined;

export const useStorage = create<Storage>()((set) => ({
  usage: undefined,
  misses: 0,
  set: (usage) => set({ usage, misses: 0 }),
  missed: () => set((s) => ({ misses: s.misses + 1 })),
  clear: () => {
    epoch += 1;
    reading = undefined;
    set({ usage: undefined, misses: 0 });
  },
}));

/**
 * Reads the storage with `read` and keeps what it answers; what it cannot read leaves what was last read. Reads that overlap share one: a burst of
 * file events asks once.
 */
export function refreshStorage(read: () => Promise<DriveUsage | undefined>): Promise<void> {
  if (reading !== undefined) {
    return reading;
  }
  const mine = epoch;
  const own: Promise<void> = read()
    .then((usage) => {
      if (mine !== epoch) {
        return;
      }
      if (usage) {
        useStorage.getState().set(usage);
      } else {
        useStorage.getState().missed();
      }
    })
    .finally(() => {
      if (reading === own) {
        reading = undefined;
      }
    });
  reading = own;
  return own;
}
