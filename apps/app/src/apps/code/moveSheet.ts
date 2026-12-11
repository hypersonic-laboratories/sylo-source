// Which session's Move sheet is open: the card's press and the session menu's "Move here" open the same one (./CodeComposer.tsx draws it).
import { create } from "zustand";

interface MoveSheet {
  readonly open: string | undefined;
  readonly show: (key: string) => void;
  readonly hide: () => void;
}

export const useMoveSheet = create<MoveSheet>((set) => ({ open: undefined, show: (key) => set({ open: key }), hide: () => set({ open: undefined }) }));
