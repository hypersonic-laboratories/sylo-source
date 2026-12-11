/**
 * Glass: functional chrome only (composer capsule, floating pills, toolbars). Content is never glass.
 * Fallback chain: Liquid Glass (iOS 26+) -> solid (Android, Reduce Transparency on every
 * platform). Web twin: Glass.web.tsx.
 *
 * Solid means opaque: the tonal surface SyloNav draws under Reduce Transparency
 * (`navMaterial.tonal`, a step off the canvas) with a 1 pt inset rim, so every piece of chrome reads
 * as one family. It used to be `bg.chrome`, which is 18–22% see-through: with no blur behind it, page
 * text read sharp through a header button or the composer. The rim is an inset shadow, not a border,
 * so the content box is the same size with and without glass (nothing shifts when the setting flips).
 *
 *   <Glass style={{ borderRadius: radius.full, height: 48 }} interactive>…</Glass>
 *
 * Never fade a Glass's opacity: move a wrapper with transforms instead.
 */
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { View } from "react-native";
import { withAlpha } from "../design/color";
import { skySolid } from "../design/sky-theme";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { navMaterial } from "../design/tokens";
import { useReduceTransparency } from "../design/useReducedMotion";

export type GlassProps = {
  children?: ReactNode;
  /** No blur behind it (the header's shapes): Android already draws the opaque surface, and the web twin draws it for a flat shape. */
  flat?: boolean;
  style?: ViewStyleProp;
  /** Buttons and other touchable glass (system press response). */
  interactive?: boolean;
  /** 'regular' (default) or 'clear' (over bright content add a 35% dim layer under it). */
  variant?: "regular" | "clear";
  /** Liquid Glass a touch more see-through than the chrome's (the chat header's avatar circle, which content passing behind should read
   * through): the clear glass under a veil of the chrome's colour (SHEER_VEIL). The solid fallback is the chrome's as ever. */
  sheer?: boolean;
  tint?: string;
  testID?: string;
};

const LIQUID = isLiquidGlassAvailable();

/** `sheer`: how much of the chrome's colour veils the clear glass. */
const SHEER_VEIL = 0.55;

/** True where Glass draws Liquid Glass (iOS 26+, Reduce Transparency off), which answers a press by itself. */
export function useLiquidGlass(): boolean {
  const reduce = useReduceTransparency();
  return LIQUID && !reduce;
}

export function Glass({ children, style, interactive, variant = "regular", tint, sheer, testID }: GlassProps) {
  const { colors, scheme, isDark, preference } = useTheme();
  const reduce = useReduceTransparency();
  const solid = reduce || !LIQUID;
  if (solid) {
    // on the Sylo sky, where no Liquid Glass draws, the chrome is the sky's own glass, nearly opaque since nothing here blurs (a message passing
    // under a header circle never shows through); Reduce Transparency keeps the opaque tonal surface
    // (inside a floating layer, FloatScope, the chrome is that layer's own)
    const fill = preference === "sylo" && !reduce ? skySolid(colors.bg.chrome) : navMaterial.tonal[isDark ? 1 : 0];
    return (
      <View testID={testID} style={[{ backgroundColor: fill, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`, borderCurve: "continuous" }, style]}>
        {children}
      </View>
    );
  }
  return (
    <GlassView
      testID={testID}
      glassEffectStyle={sheer ? "clear" : variant}
      isInteractive={interactive}
      tintColor={sheer ? withAlpha(colors.bg.chrome, SHEER_VEIL) : tint}
      colorScheme={scheme}
      style={[{ borderCurve: "continuous" }, style]}
    >
      {children}
    </GlassView>
  );
}
