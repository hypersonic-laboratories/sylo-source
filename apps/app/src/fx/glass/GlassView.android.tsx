/**
 * GlassView (Android): the GLASS tier surface, sylo-glass's native SyloGlassView. It draws the
 * GlassTarget's live backdrop through blur → saturation → the AGSL edge lens (API 33+), clipped to
 * its rounded shape, with `tint` over it. Childless and touch-transparent: rim, inner light and
 * content are siblings above it.
 *
 *   <GlassView target={glassTarget} cornerRadius={32} blurRadius={10} refractionHeight={14}
 *     refractionAmount={-18} saturation={1.5} specular={0.4} tint="rgba(…)" clearColor={canvas}
 *     style={StyleSheet.absoluteFill} />
 *
 * The target's React tag is resolved after mount (findNodeHandle), like expo-blur's blurTarget.
 */
import { requireNativeView } from "expo";
import { useEffect, useState } from "react";
import { findNodeHandle, View, type ViewProps } from "react-native";

import { GLASS_VIEWS_AVAILABLE } from "./tier";
import type { GlassViewProps } from "./types";

type NativeProps = Omit<GlassViewProps, "target"> & { targetId: number | null } & ViewProps;

const NativeGlassView = GLASS_VIEWS_AVAILABLE ? requireNativeView<NativeProps>("SyloGlass", "SyloGlassView") : null;

export function GlassView({ target, style, ...optics }: GlassViewProps) {
  const [targetId, setTargetId] = useState<number | null>(null);
  useEffect(() => {
    const node = target.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- why: the target's tag exists only once it has mounted (expo-blur resolves its blurTarget the same way)
    setTargetId(node ? (findNodeHandle(node) ?? null) : null);
  }, [target]);
  if (!NativeGlassView) return <View pointerEvents="none" style={[style, { backgroundColor: optics.tint }]} />;
  return <NativeGlassView {...optics} targetId={targetId} pointerEvents="none" style={style} />;
}
