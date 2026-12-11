// The one short line the Hub says on a page after a press whose result a person can not otherwise see (a copied link): the frame draws it as a toast.
import { create } from "zustand";

interface HubNotice {
  readonly message: string | null;
  /** A line that must be heard now (a press that did not go through), not queued behind what a screen reader is saying. */
  readonly assertive: boolean;
  say(message: string, assertive?: boolean): void;
  clear(): void;
}

export const useHubNotice = create<HubNotice>((set) => ({
  message: null,
  assertive: false,
  say: (message, assertive = false) => set({ message, assertive }),
  clear: () => set({ message: null, assertive: false }),
}));
