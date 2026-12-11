/**
 * What the Background tasks sheet remembers apart from the screen that draws it: whether it is open, and for which chat. The chat screen is torn
 * down and built again by a reconnect (history is replayed and the transcript re-seeded), and a header can remount with it; none of that may
 * close a sheet someone is reading, so this state lives here, not in a component.
 *
 *   useTasksSheet.getState().show("main")   // opens the sheet for the main chat (or a side chat's id)
 *   useTasksSheet((s) => s.at === "main")   // is it open for this chat?
 */
import { create } from "zustand";

type SheetState = {
  /** The chat the sheet is open for: "main", or a side chat's id; null while closed. */
  readonly at: string | null;
  readonly show: (chat: string) => void;
  readonly hide: () => void;
};

export const useTasksSheet = create<SheetState>()((set) => ({
  at: null,
  show: (chat) => set({ at: chat }),
  hide: () => set({ at: null }),
}));

/** The key a chat has in the sheet's state: "main" for the main chat, else the side chat's id. */
export const chatKey = (thread: string | null): string => thread ?? "main";
