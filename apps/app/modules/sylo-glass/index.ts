/**
 * sylo-glass (Android only): SyloNav's GLASS tier and the device
 * facts its material tier needs.
 *
 *   SyloGlass?.isPowerSaveMode()                         // Battery Saver
 *   SyloGlass?.addListener('onPowerSaveModeChange', ({ enabled }) => …)
 *   SyloGlass?.lensSupported?.()                         // the glass views exist + API 33+
 *
 * Views (wrapped by src/fx/glass, never used directly): `SyloGlassTarget` records the content it
 * wraps into a RenderNode; `SyloGlassView` draws it through blur → saturation → the AGSL edge lens.
 *
 * null on iOS and web (and in a binary built before this module existed), so callers fall back to
 * "not in Battery Saver" and the FROST tier.
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

type Events = { onPowerSaveModeChange: (e: { enabled: boolean }) => void };

declare class SyloGlassModule extends NativeModule<Events> {
  isPowerSaveMode(): boolean;
  sdkInt(): number;
  /** Absent in binaries built before the glass views landed. */
  lensSupported?: () => boolean;
}

export const SyloGlass = requireOptionalNativeModule<SyloGlassModule>("SyloGlass");
