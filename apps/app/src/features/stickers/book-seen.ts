/**
 * Which earned stickers have been opened in the book on this device: the rest carry the book's blue dot. Per device on purpose (the
 * design: the pod's `seen` is the celebration's; this one is only "you haven't looked at it here yet"), kept in this device's storage
 * (MMKV; localStorage on the web).
 *
 *   const opened = useBookSeen((s) => s.opened);   // ids opened here
 *   useBookSeen.getState().open("hello-connected");
 *
 * Wrapped safely: storage that throws (a private window, a full or blocked localStorage) leaves the dots as they are for this session,
 * never breaks the book. Only ids go in, and only of stickers already earned; the list is capped (the newest kept).
 */
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import { kv } from "@/state/storage";

/** The most ids kept (the catalog has 35; room for many newer ones). */
const MOST = 200;

/**
 * This device's storage, any failure swallowed: a dot that comes back is better than a book that won't open. The book's last-seen counts
 * (./progress-seen.ts) keep theirs the same way.
 */
export const safe: StateStorage = {
  getItem: (name) => {
    try {
      return kv.getString(name) ?? null;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      kv.set(name, value);
    } catch {
      // kept for this session only
    }
  },
  removeItem: (name) => {
    try {
      kv.remove(name);
    } catch {
      // nothing to do
    }
  },
};

type BookSeen = {
  opened: readonly string[];
  /** Sticker `id` was opened in the book here: its dot goes. */
  open: (id: string) => void;
  /** Dev: set the whole list (the dev states). */
  set: (ids: readonly string[]) => void;
};

export const useBookSeen = create<BookSeen>()(
  persist(
    (set) => ({
      opened: [],
      open: (id) => set((s) => (s.opened.includes(id) ? s : { opened: [...s.opened, id].slice(-MOST) })),
      set: (ids) => set({ opened: ids.slice(-MOST) }),
    }),
    {
      name: "sylo.stickers.book-seen",
      storage: createJSONStorage(() => safe),
      version: 1,
      partialize: ({ opened }) => ({ opened }),
    },
  ),
);
