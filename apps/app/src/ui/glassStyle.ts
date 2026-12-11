// The web's glass, as a style: apart from Glass.web.tsx so the header's guard reads it without a screen.
import { skySolid } from "../design/sky-theme";
import type { Style } from "../design/styles";
import { navMaterial } from "../design/tokens";

/** The glass's web style: translucent over a blur, or (`solid`, Reduce Transparency or a `flat` shape) the opaque tonal surface with a rim and no filter. */
export function webGlassStyle({
  solid,
  isDark,
  colors,
  sky = false,
}: {
  solid: boolean;
  isDark: boolean;
  colors: { border: { subtle: string; highlight: string }; bg?: { chrome: string } };
  /** The Sylo appearance: the website's frost over its sky, for every glass shape (the header's opaque ones too), unless transparency is reduced. */
  sky?: boolean;
}): Style {
  if (sky && colors.bg)
    return {
      // a flat shape blurs nothing, so its frost is nearly opaque: a message passing under it never shows through
      backgroundColor: solid ? skySolid(colors.bg.chrome) : colors.bg.chrome,
      backdropFilter: solid ? undefined : "saturate(1.5) blur(18px)",
      WebkitBackdropFilter: solid ? undefined : "saturate(1.5) blur(18px)",
      boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`,
    } as unknown as Style;
  return {
    backgroundColor: solid ? navMaterial.tonal[isDark ? 1 : 0] : isDark ? "rgba(28,28,32,.55)" : "rgba(255,255,255,.55)",
    backdropFilter: solid ? undefined : "saturate(1.6) blur(18px)",
    WebkitBackdropFilter: solid ? undefined : "saturate(1.6) blur(18px)",
    boxShadow: solid ? `inset 0 0 0 1px ${colors.border.subtle}` : `inset 0 1px 0 0 ${colors.border.highlight}, inset 0 0 0 1px ${colors.border.subtle}`,
  } as unknown as Style;
}
