/**
 * What the shell remembers of where the person has been this run (the dock's rules are ./dock.ts): the slot's app, and the apps they were in.
 * In memory only: closing the app clears the slot, and the docked apps are the record's, the same on every device.
 */
import { create } from "zustand";

import { FRESH, type Run } from "./dock";

export const useShellRun = create<{ run: Run }>(() => ({ run: FRESH }));

/** Replaces the run when `next` differs from it (the rules return the same object when nothing changed). */
export function setRun(next: Run): void {
  if (next !== useShellRun.getState().run) useShellRun.setState({ run: next });
}

/** Sign-out: the next person starts with an empty slot. */
export function forgetRun(): void {
  useShellRun.setState({ run: FRESH });
}
