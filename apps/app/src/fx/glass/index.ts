/**
 * Glass primitives (Android's GLASS tier). Import from `@/fx/glass`: the barrel
 * is the folder's public API (deep imports resolve the `.android` variants too; src/README gotcha 0).
 *
 *   <GlassTarget ref={target}>…content…</GlassTarget>
 *   <GlassView target={target} {...optics} />          // a later sibling of the target
 *   const tier = useGlassTier();                        // 'glass' | 'frost' | 'tonal'
 */
export { GlassTarget } from "./GlassTarget";
export { GlassView } from "./GlassView";
export { ANDROID_API, GLASS_LENS_ENABLED, GLASS_VIEWS_AVAILABLE, type GlassTier, useGlassTier, usePowerSaveMode } from "./tier";
export type { GlassOptics, GlassViewProps, ViewRef } from "./types";
