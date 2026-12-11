/**
 * The bar's glass as CSS custom properties (the rules in SyloNav.web.tsx read them): one place for the dock and for the sidebar button that stands over the
 * chats panel (AsideToggle.web.tsx), so the two are the same glass in light and dark.
 */

import type { useTheme } from "@/design";
import { navMaterial, withAlpha } from "@/design";
import { SELECTED_INK } from "@/nav/selectedInk";

export function navVars(colors: ReturnType<typeof useTheme>["colors"], isDark: boolean) {
  const i = isDark ? 1 : 0;
  const scheme = isDark ? "dark" : "light";
  // the Sylo appearance (a clear page over its sky): the bar is the sky's frost, as the website's glass is, not the frost made for a flat page
  const sky = colors.bg.canvas === "transparent";
  return {
    "--sn-tint": sky ? colors.bg.chrome : navMaterial.frost[i],
    "--sn-tonal": sky ? (isDark ? "rgba(24,28,60,0.92)" : "rgba(248,250,255,0.94)") : navMaterial.tonal[i],
    // the same colour as a plain rgba: `color-mix()` is missing from older WebKit (a desktop window on an older macOS), where the whole glass shadow it
    // sits in was dropped
    "--sn-edge": withAlpha(String(navMaterial.edge[i][0]), Number(navMaterial.edge[i][1])),
    "--sn-inner": navMaterial.inner[i],
    "--sn-shadow": navMaterial.shadow[i],
    "--sn-rim-a": navMaterial.rim[i][0],
    "--sn-rim-b": navMaterial.rim[i][1],
    "--sn-rim-c": navMaterial.rim[i][2],
    "--sn-ind": navMaterial.indicator[i],
    "--sn-ind-rim": navMaterial.indicatorRim[i],
    "--sn-fg1": colors.text.primary,
    "--sn-accent": colors.accent.text,
    "--sn-ink-a": SELECTED_INK[scheme][0],
    "--sn-ink-b": SELECTED_INK[scheme][1],
    "--sn-focus": colors.border.focus,
    "--sn-badge": navMaterial.badge[i],
    "--sn-sep": colors.separator,
    "--sn-canvas": colors.bg.canvas,
    "--sn-out": "cubic-bezier(.23,1,.32,1)",
  } as const;
}
