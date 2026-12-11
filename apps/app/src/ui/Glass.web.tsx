/**
 * Glass (web twin): CSS backdrop-filter + 1 px inner highlight (the glass fallback chain).
 * Reduce Transparency (`prefers-reduced-transparency` where the browser reports it, the Look setting,
 * or the dev override) draws the opaque tonal surface, the same as native and SyloNav's tonal tier.
 */
import type { ReactNode } from "react";
import { View } from "react-native";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { useReduceTransparency } from "../design/useReducedMotion";
import { webGlassStyle } from "./glassStyle";

export type GlassProps = {
  children?: ReactNode;
  /** No blur behind it: the opaque tonal surface the other platforms draw (the header's shapes: the header blurs nothing). */
  flat?: boolean;
  style?: ViewStyleProp;
  interactive?: boolean;
  variant?: "regular" | "clear";
  /** Liquid Glass only (Glass.tsx); the web has none, so it changes nothing here. */
  sheer?: boolean;
  tint?: string;
  testID?: string;
};

/** The web never draws Liquid Glass. */
export function useLiquidGlass(): boolean {
  return false;
}

export function Glass({ children, style, testID, flat }: GlassProps) {
  const { colors, isDark, preference } = useTheme();
  const reduce = useReduceTransparency();
  const solid = reduce || flat === true;
  // on the Sylo sky the glass is the sky's frost: a flat shape (the header's) keeps no backdrop filter, as everywhere, but is the frost's
  // translucent fill rather than the opaque tonal surface; Reduce Transparency keeps every shape opaque. Inside a floating layer (FloatScope) the
  // frost is that layer's own, nearly opaque one
  const frost = preference === "sylo" && !reduce;
  const glass = webGlassStyle({ solid, isDark, colors, sky: frost });
  return (
    <View testID={testID} style={[glass, style]}>
      {children}
    </View>
  );
}
