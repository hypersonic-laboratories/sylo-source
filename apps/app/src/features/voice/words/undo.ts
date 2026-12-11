/** The word just deleted, for the few seconds Undo is offered: the sheet that deletes and the screen that offers it are two routes. */
import type { CustomWord } from "@sylo/protocol/client/voice";
import { create } from "zustand";

export const UNDO_MS = 6000;

export const useDeleted = create<{ word: CustomWord | undefined; seq: number }>()(() => ({ word: undefined, seq: 0 }));

export function deleted(word: CustomWord): void {
  useDeleted.setState((s) => ({ word, seq: s.seq + 1 }));
}

export function settleDeleted(): void {
  useDeleted.setState({ word: undefined });
}
