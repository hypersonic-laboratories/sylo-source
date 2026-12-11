/**
 * Platform-split modules must export the same API from every variant.
 *
 * Callers import `./X` and Metro picks `X.ios`/`X.android`/`X.native`/`X.web`/`X` per platform, but
 * TypeScript checks callers against one variant only: `moduleSuffixes` ['.native', ''] in
 * tsconfig.json (the iOS view) and ['.android', '.native', ''] in tsconfig.android.json. The `.web`
 * variants are never what callers are checked against, and a whole-program web check drowns in
 * third-party web typings (react-native-svg, expo-video). So each pair is compared here, by explicit
 * path: same value exports, same parameters for every exported function or component.
 *
 * Type-only. Nothing imports this file, so Metro never bundles it; `tsc` checks it (tsconfig include).
 * Adding a split module? Add its pair below; `bun run typecheck` fails until the variants agree.
 */

import type * as TranscriptBase from "@/features/chat/Transcript";
import type * as TranscriptWeb from "@/features/chat/Transcript.web";
import type * as GlobeNative from "@/features/mepedia/globe/Globe.native";
import type * as GlobeWeb from "@/features/mepedia/globe/Globe.web";
import type * as MeasureNative from "@/features/mepedia/globe/measure.native";
import type * as MeasureWeb from "@/features/mepedia/globe/measure.web";
import type * as GrowGraphNative from "@/features/mepedia/graph/GrowGraph.native";
import type * as GrowGraphWeb from "@/features/mepedia/graph/GrowGraph.web";
import type * as ShareBase from "@/features/mepedia/share";
import type * as ShareWeb from "@/features/mepedia/share.web";
import type * as ScanCodeNative from "@/features/pairing/ScanCode.native";
import type * as ScanCodeWeb from "@/features/pairing/ScanCode.web";
import type * as SyloPanelBase from "@/features/sylo/SyloPanel";
import type * as SyloPanelWeb from "@/features/sylo/SyloPanel.web";
import type * as ClipPlayerNative from "@/features/voice/clip-player.native";
import type * as ClipPlayerWeb from "@/features/voice/clip-player.web";
import type * as RecorderNative from "@/features/voice/recorder.native";
import type * as RecorderWeb from "@/features/voice/recorder.web";
import type * as BeamNative from "@/fx/Beam.native";
import type * as BeamWeb from "@/fx/Beam.web";
import type * as DotFieldNative from "@/fx/DotField.native";
import type * as DotFieldWeb from "@/fx/DotField.web";
import type * as FocusTextNative from "@/fx/FocusText.native";
import type * as FocusTextWeb from "@/fx/FocusText.web";
import type * as FogNative from "@/fx/Fog.native";
import type * as FogWeb from "@/fx/Fog.web";
import type * as GlassTargetBase from "@/fx/glass/GlassTarget";
import type * as GlassTargetAndroid from "@/fx/glass/GlassTarget.android";
import type * as GlassViewBase from "@/fx/glass/GlassView";
import type * as GlassViewAndroid from "@/fx/glass/GlassView.android";
import type * as PodCondenseNative from "@/fx/PodCondense.native";
import type * as PodCondenseWeb from "@/fx/PodCondense.web";
import type * as ShieldTraceNative from "@/fx/ShieldTrace.native";
import type * as ShieldTraceWeb from "@/fx/ShieldTrace.web";
import type * as SkyNative from "@/fx/Sky.native";
import type * as SkyWeb from "@/fx/Sky.web";
import type * as DesktopBase from "@/nav/desktop";
import type * as DesktopWeb from "@/nav/desktop.web";
import type * as SheetPrefetchBase from "@/nav/sheet-prefetch";
import type * as SheetPrefetchWeb from "@/nav/sheet-prefetch.web";
import type * as NavGlassBase from "@/nav/sylonav/NavGlass";
import type * as NavGlassAndroid from "@/nav/sylonav/NavGlass.android";
import type * as NavTargetBase from "@/nav/sylonav/NavTarget";
import type * as NavTargetAndroid from "@/nav/sylonav/NavTarget.android";
import type * as SyloNavBase from "@/nav/sylonav/SyloNav";
import type * as SyloNavWeb from "@/nav/sylonav/SyloNav.web";
import type * as PodRingNative from "@/presence/PodRing.native";
import type * as PodRingWeb from "@/presence/PodRing.web";
import type * as GlassBase from "@/ui/Glass";
import type * as GlassWeb from "@/ui/Glass.web";
import type * as SkeletonBase from "@/ui/Skeleton";
import type * as SkeletonWeb from "@/ui/Skeleton.web";
import type * as SwipeRowBase from "@/ui/SwipeRow";
import type * as SwipeRowWeb from "@/ui/SwipeRow.web";
import type * as SegmentsSlideBase from "@/ui/segments-slide";
import type * as SegmentsSlideWeb from "@/ui/segments-slide.web";

/** Type identity (stricter than mutual assignability: `P & { extra?: X }` is not `P`). */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Params<F> = F extends (...args: infer P) => unknown ? P : F;
/** True when both variants export the same names and every export takes the same parameters. */
type SameApi<A, B> =
  Equal<keyof A, keyof B> extends true
    ? false extends { [K in keyof A & keyof B]: Equal<Params<A[K]>, Params<B[K]>> }[keyof A & keyof B]
      ? false
      : true
    : false;
type Expect<T extends true> = T;

export type PlatformConformance = [
  Expect<SameApi<typeof GlassBase, typeof GlassWeb>>,
  Expect<Equal<GlassBase.GlassProps, GlassWeb.GlassProps>>,
  Expect<SameApi<typeof SegmentsSlideBase, typeof SegmentsSlideWeb>>,
  Expect<SameApi<typeof TranscriptBase, typeof TranscriptWeb>>,
  Expect<SameApi<typeof ShareBase, typeof ShareWeb>>,
  Expect<Equal<ShareBase.ShareResult, ShareWeb.ShareResult>>,
  Expect<SameApi<typeof BeamNative, typeof BeamWeb>>,
  Expect<SameApi<typeof FocusTextNative, typeof FocusTextWeb>>,
  Expect<SameApi<typeof FogNative, typeof FogWeb>>,
  Expect<SameApi<typeof GlassTargetBase, typeof GlassTargetAndroid>>,
  Expect<SameApi<typeof GlassViewBase, typeof GlassViewAndroid>>,
  Expect<SameApi<typeof DotFieldNative, typeof DotFieldWeb>>,
  Expect<SameApi<typeof PodCondenseNative, typeof PodCondenseWeb>>,
  Expect<SameApi<typeof ShieldTraceNative, typeof ShieldTraceWeb>>,
  Expect<SameApi<typeof SkyNative, typeof SkyWeb>>,
  Expect<SameApi<typeof NavGlassBase, typeof NavGlassAndroid>>,
  Expect<Equal<NavGlassBase.NavGlassProps, NavGlassAndroid.NavGlassProps>>,
  Expect<SameApi<typeof NavTargetBase, typeof NavTargetAndroid>>,
  Expect<SameApi<typeof GlobeNative, typeof GlobeWeb>>,
  Expect<SameApi<typeof GrowGraphNative, typeof GrowGraphWeb>>,
  Expect<SameApi<typeof MeasureNative, typeof MeasureWeb>>,
  Expect<SameApi<typeof ScanCodeNative, typeof ScanCodeWeb>>,
  Expect<SameApi<typeof SyloPanelBase, typeof SyloPanelWeb>>,
  Expect<SameApi<typeof DesktopBase, typeof DesktopWeb>>,
  Expect<SameApi<typeof SheetPrefetchBase, typeof SheetPrefetchWeb>>,
  Expect<SameApi<typeof SyloNavBase, typeof SyloNavWeb>>,
  Expect<SameApi<typeof PodRingNative, typeof PodRingWeb>>,
  Expect<SameApi<typeof SkeletonBase, typeof SkeletonWeb>>,
  Expect<SameApi<typeof SwipeRowBase, typeof SwipeRowWeb>>,
  Expect<SameApi<typeof RecorderNative, typeof RecorderWeb>>,
  Expect<SameApi<typeof ClipPlayerNative, typeof ClipPlayerWeb>>,
];
