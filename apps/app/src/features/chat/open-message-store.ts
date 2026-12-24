/** The message Chat is asked to open in context, held in memory until Chat takes it (./open-message.ts). */
import { create } from "zustand";

import type { AppId } from "@/nav/tabs";

/**
 * Where a message is: its seq in the main thread, or in the side thread `thread`; and the exact words to mark in it, where they are known.
 * `row` is a row by its id, with `seq` 0: one of a pretend conversation, which has no seq (./search/sample.ts), or the one a person's request stands by.
 */
export type MessageTarget = {
  readonly seq: number;
  readonly thread?: string;
  readonly quote?: string;
  readonly row?: string;
  /** The id of a card in the row to mark, in place of the row's words: a status that points at an ask (./needs.ts) marks the card itself. */
  readonly mark?: string;
  /**
   * A card that waits, by its ask's id, in place of a place in the chat (`seq` is then 0): a tap on its notification. The chat finds it among its rows
   * once the chat it is in is on screen, and marks it as "Needs you" does (./needs.ts); with no id, the oldest ask of that chat. One that is gone
   * just leaves the chat open.
   */
  readonly card?: { readonly id?: string };
};

type Opening = {
  readonly target: MessageTarget | null;
  /** The tab the ask was made from (a source in Mepedia), when it was not Chat: Android's Back from the message goes back there. */
  readonly from: AppId | null;
  readonly open: (target: MessageTarget, from?: AppId | null) => void;
  readonly take: () => MessageTarget | null;
};

export const useOpenMessage = create<Opening>((set, get) => ({
  target: null,
  from: null,
  open: (target, from = null) => set({ target, from }),
  take: () => {
    const { target } = get();
    if (target !== null) set({ target: null });
    return target;
  },
}));
