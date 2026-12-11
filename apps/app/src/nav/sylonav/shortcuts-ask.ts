/**
 * Asks the shell to open Keyboard shortcuts from somewhere other than ⌘/ (the rail's menu, ./RailMenu.web.tsx). The dialog's layer lives in
 * SyloNav.web.tsx, which opens it when the count moves; a count, not a flag, so asking twice opens it twice.
 */
import { create } from "zustand";

export const useShortcutsAsk = create<{ asked: number }>(() => ({ asked: 0 }));

export function askShortcuts(): void {
  useShortcutsAsk.setState((s) => ({ asked: s.asked + 1 }));
}
