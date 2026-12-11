/**
 * NavTarget (Android): the backdrop recorders around the tab content (target.ts).
 *
 *   BlurTargetView (expo-blur: FROST samples it)  >  GlassTarget (sylo-glass: GLASS samples it)  >  tabs
 *
 * Dimezis BlurView 3 and sylo-glass both record their subtree into a RenderNode as it draws (the
 * children's display lists by reference, no re-raster), and every SyloNav surface draws the one its
 * tier needs. Always mounted, whatever the tier, so a tier change never remounts the tabs.
 */
import { BlurTargetView } from "expo-blur";
import { StyleSheet } from "react-native";

import { GlassTarget } from "@/fx/glass";

import type { NavTargetProps } from "./target";

export function NavTarget({ blurRef, glassRef, style, children }: NavTargetProps) {
  return (
    <BlurTargetView ref={blurRef as never} style={style} collapsable={false}>
      <GlassTarget ref={glassRef} style={styles.fill}>
        {children}
      </GlassTarget>
    </BlurTargetView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
