/**
 * Whether a screen draws its heavy part now. A root mounted again (Android bringing the task back, nav/resume-place.ts) draws the focused screen's header and
 * composer first and the rest in a transition after it, so the person can type and press Send before the transcript and the other tabs are drawn: false for
 * that first commit, true after it. Anywhere else (a launch, a screen mounted later in the run) it is true at once.
 */
import { startTransition, useEffect, useState } from "react";
import { resumePlace } from "./resume-place";

export function useLateOnReturn(): boolean {
  const [waiting, setWaiting] = useState(() => resumePlace.isAgain());
  useEffect(() => {
    if (waiting) startTransition(() => setWaiting(false));
  }, [waiting]);
  return !waiting;
}
