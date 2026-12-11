/**
 * SyloNav's material tier: the device's glass
 * tier (`useGlassTier`, src/fx/glass), chosen at mount and re-checked live when an accessibility or
 * battery setting changes:
 *
 *   GLASS  Android 13+ (API 33): live blur + saturation + the AGSL edge lens (sylo-glass) + rim
 *   FROST  Android 12+ (API 31): live blur of the tab content (expo-blur BlurTargetView) + tint + rim
 *   TONAL  API < 31, Reduce Transparency (the in-app Look setting), "High contrast text", Battery
 *          Saver, "Remove animations": solid bg.chrome + rim
 *
 *   const tier = useNavTier();         // 'glass' | 'frost' | 'tonal'
 *
 * Web decides in CSS instead (frost by default; solid under prefers-reduced-transparency,
 * prefers-contrast: more, forced-colors, or the in-app Look setting), so this hook returns 'frost'
 * or 'tonal' there only to share one prop shape. iOS never renders SyloNav (system bar).
 *
 * Dev (any tab route): `?glass=blur,band,bend,tintAlpha,specular,saturation` overrides the GLASS
 * optics (empty fields keep the token); `?tier=glass|frost|tonal` forces a tier (glass needs API 33+ and falls back to
 * frost below); `?rt=1` (Reduce Transparency) and `?rm=1` (Reduce Motion) go through the shared a11y
 * override.
 */
import { create } from "zustand";

import { ANDROID_API, GLASS_VIEWS_AVAILABLE, type GlassTier, useGlassTier } from "@/fx/glass";

export type NavTier = GlassTier;

const TIERS: readonly NavTier[] = ["glass", "frost", "tonal"];

const useTierOverride = create<{ tier: NavTier | null }>()(() => ({ tier: null }));

/** Dev only: force a tier from `?tier=` (null = follow the device). */
export function setNavTierOverride(value: string | undefined) {
  if (!__DEV__) return;
  useTierOverride.setState({ tier: TIERS.includes(value as NavTier) ? (value as NavTier) : null });
}

export function useNavTier(): NavTier {
  const device = useGlassTier();
  const forced = useTierOverride((s) => s.tier);
  if (__DEV__ && forced) {
    // a forced lens still needs the platform for it (RuntimeShader, API 33)
    if (forced === "glass" && (ANDROID_API < 33 || !GLASS_VIEWS_AVAILABLE)) return "frost";
    return forced;
  }
  return device;
}

/** Dev only: `?glass=blur,band,bend,tintAlpha,specular,saturation` overrides the optics (tuning on device). */
export const useGlassTuning = create<{ blur?: number; band?: number; bend?: number; alpha?: number; specular?: number; saturation?: number }>()(() => ({}));

export function setGlassTuning(value: string | undefined) {
  if (!__DEV__ || !value) return;
  const [blur, band, bend, alpha, specular, saturation] = value.split(",").map((v) => (v === "" ? undefined : Number(v)));
  useGlassTuning.setState({ blur, band, bend, alpha, specular, saturation });
}
