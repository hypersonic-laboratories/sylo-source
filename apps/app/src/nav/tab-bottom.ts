/**
 * A tab page's safe-area bottom on the iPhone's system bar (nav/NativeShell.ios.tsx), right from the page's first frame. Pure: no React, no platform, so the
 * rule is tested as it is (./tab-bottom.test.ts); nav/TabInsets.tsx hands it to a tab's pages.
 *
 * Why: UIKit tells a tab how tall the bar is only once the tab is first shown. Each tab sits in a safe-area provider of its own (expo-router's native tabs),
 * which starts from the window's inset (the home indicator, 34 pt) and hears the bar's (83 pt) from the native side a few frames after the tab's first
 * appearance. So the first visit to every tab drew its page for the window alone, then drew it again: the veil under the bar (nav/NavVeil.tsx, nothing
 * under 80 pt) popped in, the list's foot padding grew, and the whole page rendered a second time in the middle of the switch. A return visit had none of
 * that, which is why a switch was sometimes clean and sometimes not. Chat had the same fault and its own cure (./systemBar.ts `chatBarBottom`).
 *
 * The cure here: until UIKit has told a tab its inset, the tab's pages read the bar's inset as this run has seen it on any tab, else as last measured on this
 * device, else the window's inset plus a standard bar (which is what an iPhone with a home indicator reports). Once UIKit has told it, the pages read UIKit's
 * figure as it is, for good: the accessory coming and going, the bar standing aside for a call.
 */
import { SYSTEM_BAR } from "./systemBar";

export type TabInsetsValue = { top: number; right: number; bottom: number; left: number };

/** The bar's inset a tab stands on until UIKit gives it its own: the one `known`, when it is a bar's (more than the window's own), else a standard bar's. */
export function barFloor(windowBottom: number, known: number | null): number {
  return known !== null && known > windowBottom ? known : windowBottom + SYSTEM_BAR.standardHeight;
}

/** Whether the safe area has the bar in it: UIKit has told this tab its inset (the window's own, the home indicator, is what a tab never shown reads). */
export function hasBar(safeBottom: number, windowBottom: number): boolean {
  return safeBottom > windowBottom;
}

/**
 * The bottom a tab's pages read. `told`: UIKit has given this tab an inset with the bar in it at least once; from then on its figure is the page's, whatever
 * it is. Until then the floor.
 */
export function tabBottom({ safeBottom, told, floor }: { safeBottom: number; told: boolean; floor: number }): number {
  return told ? safeBottom : floor;
}

/**
 * What the bar's inset is known to be: `seen` on a tab in this run (the smallest, as the accessory adds to it while it shows), else `remembered` from the
 * last run. A reading of this run wins over a remembered one, so a bar that changed height (a new iOS) is right from the first tab that says so.
 */
export type BarBottomMemory = {
  get(): number | null;
  /** The inset as last measured on this device (Chat keeps it: app/(app)/chat/index.tsx). */
  remember(bottom: number | null | undefined): void;
  /** A tab's safe-area bottom with the bar in it. */
  saw(bottom: number): void;
  subscribe(heard: () => void): () => void;
};

export function createBarBottomMemory(): BarBottomMemory {
  let remembered: number | null = null;
  let seen: number | null = null;
  const listeners = new Set<() => void>();
  const get = () => seen ?? remembered;
  const tell = (before: number | null) => {
    if (get() === before) return;
    for (const heard of listeners) heard();
  };
  return {
    get,
    remember(bottom) {
      const before = get();
      remembered = typeof bottom === "number" && bottom > 0 ? bottom : null;
      tell(before);
    },
    saw(bottom) {
      if (!(bottom > 0) || (seen !== null && bottom >= seen)) return;
      const before = get();
      seen = bottom;
      tell(before);
    },
    subscribe(heard) {
      listeners.add(heard);
      return () => {
        listeners.delete(heard);
      };
    },
  };
}
