/**
 * The phone's sidebar starts moving on the press itself. Its motion (SideDrawer.tsx) used to begin in an effect, after React had drawn the
 * sidebar's list for the new `drawer` value, so the first frame waited on that render (about half a second on a phone). The drawer
 * registers its mover here, and the store calls it in the same tick as the change; the effect only catches what the press didn't start.
 */
import { create } from "zustand";

let mover: ((open: boolean) => void) | null = null;

/** The drawer's mover, until it unmounts. */
export function bindDrawerMotion(fn: (open: boolean) => void): () => void {
  mover = fn;
  return () => {
    if (mover === fn) mover = null;
  };
}

/** Start the sidebar's motion toward `open` now (nothing when no drawer is on screen: the web's panel moves by its own mount). */
export function moveDrawer(open: boolean) {
  mover?.(open);
}

/**
 * A page's ☰ opens the sidebar on the UI thread. A press is heard by JS, and while a reply streams JS is busy drawing it: the press waited behind
 * the render (the sidebar opened late or not at all). The drawer registers a worklet that flips its own shared value, so the tap on ☰ (a gesture,
 * which runs on the UI thread) starts the motion in the frame the finger lifts, whatever JS is doing; the store follows when JS gets to it.
 */
type Toggle = (() => void) | null;

export const useDrawerToggle = create<{ toggle: Toggle }>(() => ({ toggle: null }));

/** The drawer's worklet toggle, until it unmounts. */
export function bindDrawerToggle(fn: () => void): () => void {
  useDrawerToggle.setState({ toggle: fn });
  return () => {
    if (useDrawerToggle.getState().toggle === fn) useDrawerToggle.setState({ toggle: null });
  };
}
