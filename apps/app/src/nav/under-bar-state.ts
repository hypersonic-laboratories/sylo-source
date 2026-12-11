/** The state behind nav/under-bar.ts: the claims of each tab's surfaces, and the pure reading of a scroller. No React Native here, so a test reads it as it is. */
import { create } from "zustand";

export type Claims = Readonly<Record<string, Readonly<Record<string, boolean>>>>;

export const useBarClaims = create<{ claims: Claims }>(() => ({ claims: {} }));

export function claim(tab: string, owner: string, under: boolean | null) {
  // a claim that changes nothing returns the very state it was given, so the store does not notify every subscriber for it
  useBarClaims.setState((state) => {
    const mine = state.claims[tab] ?? {};
    if (under === null) {
      if (!(owner in mine)) return state;
      const { [owner]: _gone, ...rest } = mine;
      return { claims: { ...state.claims, [tab]: rest } };
    }
    if (mine[owner] === under) return state;
    return { claims: { ...state.claims, [tab]: { ...mine, [owner]: under } } };
  });
}

/** Whether the bar has anything to blur on `tab`: any claim saying so, or none made (an unknown page, or before the first focus, counts as content). */
export function underBar(claims: Claims, tab: string | null): boolean {
  if (tab === null) return true;
  const mine = Object.values(claims[tab] ?? {});
  return mine.length === 0 || mine.some(Boolean);
}

/** Subscribe to it for a tab (NavGlass). */
export function useUnderBar(tab: string | null): boolean {
  return useBarClaims((s) => underBar(s.claims, tab));
}

/** Slack under a scroller's last line before it counts as running past the bar: the end of a scroll, and a pull past it, are not content. */
const END_SLOP = 1;

/**
 * Whether a scroller has content below its viewport's foot, which is where the bar floats (pages pad their last line clear of it, so at the very end
 * only that padding is left under it). Pure and a worklet: the scroll handler on the UI thread uses it too.
 */
export function runsPastBar(offset: number, viewport: number, content: number): boolean {
  "worklet";
  return content - offset - viewport > END_SLOP;
}

/** What a scroller last said of itself: how far it has scrolled, its viewport's height, its content's height (0 until laid out). */
export type Measured = { offset: number; viewport: number; content: number };

/** Whether a scroller runs past the bar, or null while it has not been laid out (unknown: the blur stays on). Pure, so a test reads every way its state changes. A worklet, and so declared AFTER `runsPastBar` and `END_SLOP`: the Worklets plugin captures every module binding a worklet references (functions and constants) where the worklet is declared, and one declared below it is still undefined there ("undefined is not a function" on the UI thread). src/worklet-capture.guard.test.ts runs the plugin and checks this for every worklet in the app. */
export function barReading(m: Measured): boolean | null {
  "worklet";
  return m.viewport > 0 && m.content > 0 ? runsPastBar(m.offset, m.viewport, m.content) : null;
}

/** The frost's blur method for a bar with (or without) something under it: live blur, or none (expo-blur then paints the same tint as a flat background). */
export function frostBlur(under: boolean): "dimezisBlurViewSdk31Plus" | "none" {
  return under ? "dimezisBlurViewSdk31Plus" : "none";
}
