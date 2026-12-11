/**
 * NavGlass (Android): one SyloNav surface (capsule, accessory pill) in its tier
 * (material.ts). Layers, back to front, all clipped to the capsule shape:
 *
 *   lift shadow · backdrop · tint with inner light (top lip, floor glow) · specular rim (NavRim) · content
 *
 *   backdrop  GLASS  sylo-glass GlassView: the tab content (GlassTarget) blurred `glass.blur`,
 *                    saturated, bent by the AGSL edge lens and lit along the rim, with `glass.tint`
 *             FROST  expo-blur BlurView → BlurTargetView, with `frost` over it
 *             TONAL  none: `tonal`, opaque
 *
 * - Blur: expo-blur's radius is intensity ÷ blurReductionFactor, scaled ×4 by Dimezis BlurView 3
 *   (RenderNodeBlurController.applyBlur) into px; its overlay colour is the tint at intensity %. We
 *   want OUR tint (theme-tuned) and no grey veil, so intensity stays tiny (a 6% overlay, invisible
 *   under our tint) and the reduction factor is solved for the radius we want (navMaterial.blur dp).
 * - Never animated: no intensity, opacity or elevation animation on the blur; a surface
 *   that appears moves its wrapper with transforms.
 * - `blurMethod="dimezisBlurViewSdk31Plus"`: real blur on 31+; below that expo-blur paints its tint
 *   only, but the tier is already TONAL there, so the BlurView isn't mounted at all.
 * - The blur is live only while the page in front has content under the bar (nav/under-bar.ts, said by the page's own scroller); with nothing under it, it is `none`: expo-blur then paints the same
 *   6% overlay as a flat background, so the frost tint draws over the page itself and the pixels are the same, without the full-screen layer.
 * - GLASS: the lens band and bend scale with the radius (navMaterial.glass). The GlassView
 *   counter-transforms its backdrop natively, so the press bulge never drags the content along.
 * - `material="frost"`: small surfaces (the 48 accessory pill) never bend: on a GLASS
 *   device they draw FROST, which shares the blur and the tint family.
 * - In-tab chrome (Chat's composer) can't use FROST/GLASS: it sits inside the target it would sample.
 *   It passes `tier="tonal"` for the same surface without a backdrop.
 */
import { BlurView } from "expo-blur";
import { type ReactNode, use } from "react";
import { PixelRatio, StyleSheet, View } from "react-native";

import { navMaterial, useTheme, type ViewStyleProp } from "@/design";
import { GlassView } from "@/fx/glass";
import { useShell } from "@/nav/accessory/store";
import { useUnderBar } from "@/nav/under-bar";
import { frostBlur } from "@/nav/under-bar-state";

import { type NavTier, useGlassTuning } from "./material";
import { NavRim } from "./NavRim";
import { NavTargetContext } from "./target";

export type NavGlassProps = {
  tier: NavTier;
  /** Corner radius: half the height (every SyloNav surface is a capsule). */
  radius: number;
  style?: ViewStyleProp;
  children?: ReactNode;
  /** 'auto' (the tier) or 'frost' (never the lens: small surfaces). */
  material?: "auto" | "frost";
};

/** Dimezis multiplies the radius by its scale factor (4) before RenderEffect.createBlurEffect. */
const DIMEZIS_SCALE = 4;
// why 6: the overlay is tint × intensity%; 6% of expo-blur's ultra-thin tint is below one 8-bit step under our tint
const INTENSITY = 6;
const REDUCTION = INTENSITY / ((navMaterial.blur * PixelRatio.get()) / DIMEZIS_SCALE);

const G = navMaterial.glass;

/** `rgba(r,g,b,a)` with its alpha replaced. */
const withAlpha = (rgba: string, a: number | undefined) => (a === undefined ? rgba : rgba.replace(/,\s*[\d.]+\)$/, `,${a})`));

export function NavGlass({ tier, radius, style, children, material = "auto" }: NavGlassProps) {
  const { isDark, colors, sky } = useTheme();
  const targets = use(NavTargetContext);
  // the blur is on while the page in front has content under the bar (nav/under-bar.ts: its scroller says so); off, the same tint is drawn over the page itself
  const behind = useUnderBar(useShell((s) => s.tab));
  const i = isDark ? 1 : 0;
  const glass = tier === "glass" && material === "auto" && !!targets;
  const frosted = !glass && (tier === "glass" || tier === "frost") && !!targets;
  const shape = { borderRadius: radius, borderCurve: "continuous" } as const;
  // the Sylo appearance: the bar is the sky's frost (a translucent fill; the sky behind is a smooth gradient, so no blur is needed to read it)
  const tint = glass ? "transparent" : sky ? colors.bg.chrome : frosted ? navMaterial.frost[i] : navMaterial.tonal[i];
  const t = useGlassTuning();
  const band = t.band ?? G.band;
  const bend = t.bend ?? G.bend;
  return (
    <View style={[style, shape, { boxShadow: navMaterial.shadow[i] }]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, shape, styles.clip]}>
        {glass ? (
          <GlassView
            target={targets!.glass}
            cornerRadius={radius}
            blurRadius={t.blur ?? G.blur}
            refractionHeight={Math.min(t.band === undefined ? G.bandMax : 99, radius * band)}
            refractionAmount={Math.sign(bend) * Math.min(t.bend === undefined ? G.bendMax : 99, radius * Math.abs(bend))}
            saturation={t.saturation ?? G.saturation}
            specular={t.specular ?? G.specular[i]}
            tint={withAlpha(G.tint[i], t.alpha)}
            clearColor={colors.bg.canvas}
            style={StyleSheet.absoluteFill}
          />
        ) : frosted ? (
          <BlurView
            blurTarget={targets!.blur as never}
            blurMethod={frostBlur(behind)}
            intensity={INTENSITY}
            blurReductionFactor={REDUCTION}
            tint={isDark ? "systemUltraThinMaterialDark" : "systemUltraThinMaterialLight"}
            style={[StyleSheet.absoluteFill, shape]}
          />
        ) : null}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: tint, boxShadow: navMaterial.inner[i] }]} />
      </View>
      <NavRim radius={radius} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
});
