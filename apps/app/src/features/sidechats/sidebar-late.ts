/**
 * When the phone's sidebar is drawn, under a drawer that is shut.
 *
 * The sidebar lies under the app (./SideDrawer.tsx) and nobody sees it until the drawer opens, but it was drawn with the app's first frame: every
 * side chat, every Code session and every app row, in the one commit the person waits for at a launch, and again when Android has taken the
 * window and the whole app is drawn anew. So it is drawn a beat after the app instead, as a transition a touch or a keystroke interrupts, and
 * at once when the drawer opens or a finger starts to drag it. Once drawn it stays.
 */
import { startTransition, useEffect, useState } from "react";

/** How long after the drawer's own first frame its sidebar is drawn, when nobody opened it sooner: after the screen the person came for is up. */
export const SIDEBAR_LATE_MS = 1500;

/** Whether the sidebar is drawn: once it was, or as soon as the drawer is open or a drag asked for it. */
export function sidebarDrawn(was: boolean, open: boolean, asked: boolean): boolean {
  return was || open || asked;
}

/** `drawn`: the sidebar is mounted. `drawNow`: a drag began, which shows it before the drawer is open. */
export function useSidebarLate(open: boolean): { readonly drawn: boolean; readonly drawNow: () => void } {
  const [drawn, setDrawn] = useState(open);
  // an open drawer never waits a frame for it
  if (!drawn && sidebarDrawn(drawn, open, false)) setDrawn(true);
  useEffect(() => {
    if (drawn) return;
    const timer = setTimeout(() => startTransition(() => setDrawn(true)), SIDEBAR_LATE_MS);
    return () => clearTimeout(timer);
  }, [drawn]);
  const [drawNow] = useState(() => () => setDrawn(true));
  return { drawn, drawNow };
}
