/**
 * Which sections of the Tasks list are folded away. Kept for this run of the app, so a section you folded stays folded as you go in and out
 * of a task or switch tabs; nothing is written to the device.
 */
import { create } from "zustand";

import type { Section } from "./types";

/** Routines (./RoutinesSection.tsx) folds like the others, though it is not one of the sections of tasks. */
type Foldable = Section | "routines";
type Folded = { folded: Readonly<Record<Foldable, boolean>>; toggle: (section: Foldable) => void };

export const useFolded = create<Folded>()((set) => ({
  folded: { progress: false, todo: false, routines: false, done: false },
  toggle: (section) => set((s) => ({ folded: { ...s.folded, [section]: !s.folded[section] } })),
}));
