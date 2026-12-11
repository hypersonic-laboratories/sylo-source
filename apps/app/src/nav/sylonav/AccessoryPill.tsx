/**
 * AccessoryPill (Android): the presence accessory as its own frosted pill above the capsule.
 * The same store, states, priority and copy as the iOS system
 * accessory: it draws AccessoryContent in its regular placement. Hidden on Chat and while idle (`visible` carries both, SyloNav);
 * it never approves anything (a tap only opens Chat).
 *
 * Show/hide is chrome motion, transforms only (glass never fades):
 *  - hide is a cut on the frame the tab content swaps, so on Chat the composer never draws over a
 *    ghost of the pill (hide the swap, no muddy in-between);
 *  - show is a step to full opacity with a rise: 8 up and .98 → 1 on `fast` 250 `out`. Reduce
 *    Motion: the step alone.
 * Opacity only ever jumps 0 ↔ 1 (never in between, so Android never builds an offscreen layer around
 * the glass). A hidden pill takes no touches and leaves the a11y tree, draws no blur (tonal: its backdrop re-rendered the whole
 * window's content on every frame under opacity 0) and plays nothing (AccessoryContent's `hidden`).
 * Web: SyloNav.web.tsx draws its own pill in CSS.
 */
import { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { distance, duration, nav, tween, useReducedMotion, type ViewStyleProp } from "@/design";
import { AccessoryContent } from "@/nav/accessory/AccessoryContent";
import { useHeldAccessoryView } from "@/nav/accessory/store";

import type { NavTier } from "./material";
import { NavGlass } from "./NavGlass";

export function AccessoryPill({ tier, visible, style }: { tier: NavTier; visible: boolean; style?: ViewStyleProp }) {
  const view = useHeldAccessoryView();
  const reduced = useReducedMotion();
  const calm = useSharedValue(reduced ? 1 : 0);

  useEffect(() => {
    calm.set(reduced ? 1 : 0);
  }, [reduced, calm]);
  const rise = useSharedValue(0);
  useEffect(() => {
    // why asymmetric: leaving is a cut (the swap hides it), returning rises softly
    if (!visible) rise.set(1);
    else rise.set(withTiming(0, tween(duration.fast, "out")));
  }, [visible, rise]);

  const motion = useAnimatedStyle(() => {
    const r = calm.get() ? 0 : rise.get();
    return {
      transform: [{ translateY: r * distance.base }, { scale: 1 - r * 0.02 }],
    };
  });

  return (
    <Animated.View
      // opacity rides the React commit that swaps the tab content: the cut lands on the same frame
      style={[styles.wrap, style, { opacity: visible ? 1 : 0 }, motion]}
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
    >
      {/* frost, never the lens: a 48 pill is too small to refract. Hidden, no backdrop at all: a blur samples the whole tab content
          (a full-window layer) on every frame anything on the page moves, seen or not */}
      <NavGlass tier={visible ? tier : "tonal"} material="frost" radius={nav.accessory / 2} style={styles.glass}>
        <AccessoryContent view={view} placement="regular" hidden={!visible} />
      </NavGlass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { height: nav.accessory },
  glass: { flex: 1, flexDirection: "row" },
});
