/**
 * The bottom the bar and the content above it clear: the navigation bar's inset (the safe area), raised to the system's home-gesture strip where that is taller.
 *
 *   const bottom = useNavBottom();          // the bar capsule's bottom edge, from the screen's bottom
 *   const inset = useNavInset();            // inset(showsAccessory, bar?): the whole stack, what content must clear
 *
 * With Android's gesture navigation the bar's inset is 24 dp and the strip the system keeps for its swipe home is taller (32 dp on a Pixel; makers differ), so a
 * control drawn down to the inset's edge has its lowest pixels in the system's zone: a touch there is the system's. The window reports the strip (WindowInsets'
 * mandatory system gestures; modules/sylo-insets), so the bar sits on it rather than on a number we guessed, and never above the tallest strip a gesture can be
 * (bar-bottom.ts: a maker's wider zone or a navigation bar's inset left standing under hidden buttons is not a taller handle). The window also says whether it
 * draws buttons there (WindowInsets' tappable element): three-button navigation does, and the bar clears them whole; gesture navigation draws none. iOS and the
 * web report neither (or no module): the safe area alone, as before. A binary built before the module existed has none either, and a native error reads as none.
 *
 * These two hooks are the only way to ask for the bar's place: the number that goes into `navBottom` / `navInset` (layout.ts) is read in here and never passed
 * in by a caller, so no call site can go back to the plain safe area. nav/sylonav/bar-bottom.test.ts fails any other call to either of them.
 */
import { useEffect, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";

import { nav } from "@/design";

import { SyloInsets } from "../../../modules/sylo-insets";
import { barBottom } from "./bar-bottom";
import { createGestureStore } from "./gesture-store";

export { barBottom };

/**
 * The capsule's bottom edge above the screen's bottom edge.
 * - Android gesture navigation (inset ≈ 24): sits on the inset, ~10 dp above the handle, the same
 *   clearance iOS leaves over its home indicator (its bar overlaps the 34 pt inset by 12).
 * - Android 3-button navigation (inset ≈ 48): clears the buttons by 4.
 * - Web: iOS Safari's 34 px home inset → 22 (the native bar's own spot); desktop → 16.
 */
function navBottom(safeBottom: number): number {
  if (Platform.OS === "web") return Math.max(16, safeBottom - 12);
  return safeBottom >= 40 ? safeBottom + 4 : Math.max(16, safeBottom);
}

/**
 * Bottom inset for content: capsule + (accessory and its gap when shown) + where the capsule sits. `bar` false (a wide window, whose rail is at its side
 * and has no bottom bar): the plain safe area, and the pill alone while it shows.
 */
function navInset(safeBottom: number, showsAccessory: boolean, bar = true): number {
  if (!bar) return showsAccessory ? navBottom(safeBottom) + nav.accessory + nav.accessoryGap : safeBottom;
  return navBottom(safeBottom) + nav.bar + (showsAccessory ? nav.accessoryGap + nav.accessory : 0);
}

/** The window's bottom gesture strip now (dp), 0 where there is none or the native side fails: the safe area stands alone then, as it did before. */
export function readGestureBottom(): number {
  try {
    const dp = SyloInsets?.bottomGesture() ?? 0;
    return Number.isFinite(dp) && dp > 0 ? dp : 0;
  } catch {
    return 0;
  }
}

/** The tappable bar along the window's bottom now (dp): 0 with gesture navigation, -1 where the window cannot say (no module, an older binary or Android, a failed read). */
export function readButtonsBottom(): number {
  try {
    const dp = SyloInsets?.bottomButtons?.() ?? -1;
    return Number.isFinite(dp) && dp >= 0 ? dp : -1;
  } catch {
    return -1;
  }
}

// navigation mode is a system setting: read again when the app comes forward
const watchForeground = (refresh: () => void) => {
  const sub = AppState.addEventListener("change", (s) => s === "active" && refresh());
  return () => sub.remove();
};
// the first render can come before the window has its insets
const readLate = (refresh: () => void) => {
  const late = setTimeout(refresh, 400);
  return () => clearTimeout(late);
};

const store = createGestureStore(readGestureBottom, watchForeground, readLate);
const buttonsStore = createGestureStore(readButtonsBottom, watchForeground, readLate);

/** The bottom the bar clears, kept current, and the same in every place that asks (private to the two hooks below). */
function useBarBottom(): number {
  const safe = useSafeAreaInsets().bottom;
  const gesture = useSyncExternalStore(store.subscribe, store.get);
  const buttons = useSyncExternalStore(buttonsStore.subscribe, buttonsStore.get);
  // a change of the safe area is a change of the window's insets: read again
  useEffect(() => {
    store.refresh();
    buttonsStore.refresh();
  }, [safe]);
  return barBottom(safe, gesture, buttons);
}

/** Where the bar capsule's bottom edge is, from the screen's bottom (dp). */
export function useNavBottom(): number {
  return navBottom(useBarBottom());
}

/**
 * The whole stack the content must clear (the bar, and the accessory over it when it shows), as a function so a list of screens can ask once per screen:
 * `inset(showsAccessory)`; `bar` false where the window has no bottom bar (a wide window's rail), which leaves the accessory alone.
 */
export function useNavInset(): (showsAccessory: boolean, bar?: boolean) => number {
  const bottom = useBarBottom();
  return (showsAccessory, bar = true) => navInset(bottom, showsAccessory, bar);
}

/**
 * The system's insets for what floats near the bar and is placed against the screen's edges (the bar's menu card): the safe area's, with the bottom
 * raised to the gesture strip as the bar's is, so nothing is drawn into the strip. The only other reader of the safe area in the bar's files.
 */
export function useSystemInsets(): EdgeInsets {
  const safe = useSafeAreaInsets();
  const bottom = useBarBottom();
  return { ...safe, bottom };
}
