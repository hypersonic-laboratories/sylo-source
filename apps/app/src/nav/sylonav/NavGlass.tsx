/**
 * NavGlass (iOS): the SyloNav surface on iOS: the bar's capsule, ☰ and presence pill, and Chat's composer capsule. Liquid Glass (iOS 26+) as the backdrop, which the system lights and blurs itself; the TONAL surface
 * (solid bg.chrome-tuned tint, inner light, rim) under Reduce Transparency and before iOS 26.
 * Android: NavGlass.android.tsx (live frost). Web draws its glass in CSS (SyloNav.web.tsx).
 */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { navMaterial, useTheme, type ViewStyleProp } from "@/design";
import { Glass, useLiquidGlass } from "@/ui/Glass";

import type { NavTier } from "./material";
import { NavRim } from "./NavRim";

export type NavGlassProps = {
  tier: NavTier;
  radius: number;
  style?: ViewStyleProp;
  children?: ReactNode;
  /** Android only (NavGlass.android.tsx); ignored here. */
  material?: "auto" | "frost";
};

export function NavGlass({ radius, style, children }: NavGlassProps) {
  const { isDark, colors, sky } = useTheme();
  const liquid = useLiquidGlass();
  const i = isDark ? 1 : 0;
  const shape = { borderRadius: radius, borderCurve: "continuous" } as const;
  if (liquid) {
    // siblings, never nested: the glass is the backdrop, the items sit over it
    return (
      <View style={[style, shape]}>
        <Glass interactive style={[StyleSheet.absoluteFill, shape]} />
        {children}
      </View>
    );
  }
  return (
    <View style={[style, shape, { boxShadow: navMaterial.shadow[i] }]}>
      {/* on the Sylo sky the bar is its frost, not the opaque tonal surface made for a flat page */}
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, shape, { backgroundColor: sky ? colors.bg.chrome : navMaterial.tonal[i], boxShadow: navMaterial.inner[i] }]}
      />
      <NavRim radius={radius} />
      {children}
    </View>
  );
}
