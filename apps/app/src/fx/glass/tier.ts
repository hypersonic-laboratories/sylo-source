/**
 * Which glass material this device can draw:
 *
 *   GLASS  Android 13+ (API 33): live blur + saturation + the AGSL edge lens (sylo-glass)
 *   FROST  Android 12+ (API 31): live blur of the content behind + tint + rim (expo-blur)
 *   TONAL  API < 31, Reduce Transparency (system on iOS, or the in-app Look setting anywhere),
 *          Android "High contrast text", Battery Saver, "Remove animations": solid + rim
 *
 *   const tier = useGlassTier();        // 'glass' | 'frost' | 'tonal', live
 *
 * Web decides in CSS instead (frost by default, solid under the transparency/contrast media
 * queries), so it reports 'frost' or 'tonal' only to share one prop shape. iOS uses the system glass
 * (NativeTabs, GlassView) and reports 'tonal' for anything that would ask.
 */
import { useEffect, useState } from "react";
import { Platform } from "react-native";

import { useIncreaseContrast, useReducedMotion, useReduceTransparency } from "@/design";

import { SyloGlass } from "../../../modules/sylo-glass";

export type GlassTier = "glass" | "frost" | "tonal";

/** The platform level on Android (RenderEffect blur from 31, RuntimeShader from 33); 0 elsewhere. */
export const ANDROID_API = Platform.OS === "android" ? Number(Platform.Version) || 0 : 0;

/**
 * The lens ships on (a tier, not an experiment). The kill switch exists for a
 * device class that measures badly: set it false and every API 33+ device draws FROST.
 */
export const GLASS_LENS_ENABLED = true;

/** True when this binary has the sylo-glass views (Android, built after the lens landed). */
export const GLASS_VIEWS_AVAILABLE = Platform.OS === "android" && typeof SyloGlass?.lensSupported === "function";

/** Battery Saver, live (Android; false elsewhere or in a binary built before sylo-glass). */
export function usePowerSaveMode(): boolean {
  const [on, setOn] = useState(() => {
    try {
      return SyloGlass?.isPowerSaveMode() ?? false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (!SyloGlass) return;
    const sub = SyloGlass.addListener("onPowerSaveModeChange", (e) => setOn(e.enabled));
    return () => sub.remove();
  }, []);
  return on;
}

export function useGlassTier(): GlassTier {
  const reduceTransparency = useReduceTransparency();
  const contrast = useIncreaseContrast();
  // Android maps "Remove animations" to reduce motion; live re-blur and refraction are motion too
  const reduceMotion = useReducedMotion();
  const saver = usePowerSaveMode();
  if (reduceTransparency || contrast) return "tonal";
  if (Platform.OS === "web") return "frost";
  if (Platform.OS !== "android") return "tonal";
  if (saver || reduceMotion || ANDROID_API < 31) return "tonal";
  return ANDROID_API >= 33 && GLASS_LENS_ENABLED && GLASS_VIEWS_AVAILABLE ? "glass" : "frost";
}
