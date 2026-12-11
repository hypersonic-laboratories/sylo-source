/**
 * Which tab-glyph set the bars draw. Release builds: always Sylo's own (src/design/glyphs/sylo-nav.ts).
 * Dev builds: `?iconset=pod|plush` on a tab route (or the switch in /lab?section=icons) swaps every
 * surface to one of the judged directions for review; `native` resets.
 * It sticks until changed, so it survives tab switches.
 *
 *   const glyphs = useNavGlyphs();          // Android/web: { idle, selected } paths per tab id
 *   const xcasset = useTabXcasset();        // iOS: xcasset(t) -> { default, selected } asset names
 *
 * iOS's selected icon: the tab's own symbol set (the system tints it), or, once the binary carries
 * them (SELECTED_GRADIENT_IN_BINARY, nav/selectedInk.ts), the selected image in the selected ink
 * (`sylo.<tab>.selected`, drawn original; make-nav-symbols.mjs writes it). Both are asset-catalog
 * names, which react-native-screens needs (a tab's two icons must be the same kind).
 */
import { create } from "zustand";

import { type NavGlyphId, type NavGlyphPaths, syloNavGlyphs } from "@/design/glyphs/sylo-nav";
import type { NavIconSetKey } from "@/dev/nav-iconsets";

import { SELECTED_GRADIENT_IN_BINARY } from "./selectedInk";
import type { TabSpec } from "./tabs";

type DevSets = typeof import("@/dev/nav-iconsets");
// why a guarded require: the review paths never reach a release bundle (Metro folds __DEV__ before
// it collects dependencies, so the module drops out of production builds)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const dev: DevSets | null = __DEV__ ? require("@/dev/nav-iconsets") : null;

const useGlyphSet = create<{ key: NavIconSetKey }>(() => ({ key: "native" }));

/** Dev only: switch the set (unknown keys and release builds are ignored). */
export function setNavGlyphSet(key: string | undefined) {
  if (!dev || !key || !(dev.NAV_ICON_SET_KEYS as readonly string[]).includes(key)) return;
  if (useGlyphSet.getState().key !== key) useGlyphSet.setState({ key: key as NavIconSetKey });
}

export function useNavGlyphSetKey(): NavIconSetKey {
  return useGlyphSet((s) => s.key);
}

export function useNavGlyphs(): Record<NavGlyphId, NavGlyphPaths> {
  const key = useNavGlyphSetKey();
  return dev && key !== "native" ? dev.NAV_ICON_SETS[key].glyphs : syloNavGlyphs;
}

/** iOS symbol names for a tab in the current set (review sets keep the tab table's state mapping). */
export function useTabXcasset(): (t: TabSpec) => TabSpec["xcasset"] {
  const key = useNavGlyphSetKey();
  return (t) => {
    if (!dev || key === "native") return SELECTED_GRADIENT_IN_BINARY ? { default: t.xcasset.default, selected: `sylo.${t.id}.selected` } : t.xcasset;
    const state = t.xcasset.default.endsWith(".fill") ? "selected" : "idle";
    const name = dev.navIconSymbol(key, t.id, state);
    return { default: name, selected: name };
  };
}
