/**
 * GlassTarget (Android): sylo-glass's SyloGlassTarget. It records its children into a RenderNode
 * as they draw (their own display lists, by reference: nothing is re-rasterised) so a GlassView that
 * is a later sibling can draw them refracted. Falls back to a plain View in a binary without the
 * module. Never put a GlassView inside its own target (a render cycle).
 */
import { requireNativeView } from "expo";
import type { ReactNode, Ref } from "react";
import { View, type ViewProps } from "react-native";

import type { ViewStyleProp } from "@/design";
import { GLASS_VIEWS_AVAILABLE } from "./tier";
import type { ViewRef } from "./types";

const NativeGlassTarget = GLASS_VIEWS_AVAILABLE ? requireNativeView<ViewProps>("SyloGlass", "SyloGlassTarget") : null;

export function GlassTarget({ ref, style, children }: { ref?: Ref<ViewRef>; style?: ViewStyleProp; children: ReactNode }) {
  const Target = (NativeGlassTarget ?? View) as typeof View;
  return (
    <Target ref={ref as never} style={style} collapsable={false}>
      {children}
    </Target>
  );
}
