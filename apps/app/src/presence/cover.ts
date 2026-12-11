/**
 * Covering its eyes: while you type something private (a password, a passcode, a sign-in code, your recovery words), every Sylo on
 * screen covers its eyes with its paws. Truthful, as the pose always is: it covers exactly while a private field is in use.
 *
 *   useCoverEyes(focused);                       // a screen, while its secure field has the focus
 *   <Field {...useCoverWhileFocused()} secureTextEntry />   // the same, from the field's own focus
 *   coverState("working", "working", true)       // "covering": what SyloPresence draws while any screen holds the cover
 *
 * The count lives in the presence store (`covering`), so two fields, or a card and a sheet, can hold it at once; the last to let go
 * uncovers after a short grace (COVER_GRACE_MS). Filmed creatures go idle to covering and back through the idle hub; Reduce Motion
 * shows the covering still. Sealed and offline keep their own pose: asleep or away, its eyes are shut already.
 */
import { useEffect, useMemo, useState } from "react";

import type { AvatarState } from "./rig/pose";
import { type Mood, usePresence } from "./store";

/** The rig's state with the cover applied: covering over every awake state while any private field is in use. */
export function coverState(state: AvatarState, mood: Mood, covered: boolean): AvatarState {
  if (!covered) return state;
  if (mood === "sealed" || mood === "offline" || state === "sleeping" || state === "offline") return state;
  return "covering";
}

/** Hold the cover while `active` (a secure field focused, the recovery words showing); let go when it ends or the screen leaves. */
export function useCoverEyes(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return usePresence.getState().coverEyes();
  }, [active]);
}

/** True while any screen holds the cover. */
export function useEyesCovered(): boolean {
  return usePresence((s) => s.covering > 0);
}

/** Focus handlers for a private field that hold the cover while it has the focus (spread them onto the field). */
export function useCoverWhileFocused(): { onFocus: () => void; onBlur: () => void } {
  const [focused, setFocused] = useState(false);
  useCoverEyes(focused);
  return useMemo(() => ({ onFocus: () => setFocused(true), onBlur: () => setFocused(false) }), []);
}
