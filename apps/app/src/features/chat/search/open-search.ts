/** Whether Chat's search is open, and the words it opens with: in memory alone, for Chat's header and the sample-data build's dev states. */
import { create } from "zustand";

type Searching = {
  /** The search is open; with `query`, those words are in its field from the start (dev states). */
  readonly open: boolean;
  readonly query: string;
  /** The app whose own search this is (nav/app-sidebar.ts `search`); null is the app's one search. */
  readonly scope: string | null;
  readonly show: (query?: string, scope?: string) => void;
  readonly close: () => void;
};

export const useSearchOpen = create<Searching>((set) => ({
  open: false,
  query: "",
  scope: null,
  show: (query = "", scope) => set({ open: true, query, scope: scope ?? null }),
  close: () => set({ open: false, query: "", scope: null }),
}));
