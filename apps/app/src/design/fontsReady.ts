/**
 * Whether Inter has been handed to the platform yet (SessionBridge loads the files with expo-font, a moment after the first frame). Text laid out before that was
 * measured in the system's face, and on Android it is drawn again in Inter later, at the width the system's face gave it: a label that hugs its words then loses
 * its last letters ("Inst…", the update card's button on a cold start from its notification). A component that hugs its text keys it on this, so the text is
 * measured once more, in the face it is drawn in. Never a gate: nothing waits for it, and where no one reports it (the sample-data build) it stays false and changes nothing.
 */
import { useSyncExternalStore } from "react";

let ready = false;
const listeners = new Set<() => void>();

/** Said once the faces are loaded (or failed to load: the system's face then draws, and is what was measured). */
export function markFontsReady(): void {
  if (ready) return;
  ready = true;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useFontsReady(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => ready,
    () => ready,
  );
}
