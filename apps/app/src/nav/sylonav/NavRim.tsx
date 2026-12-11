/**
 * NavRim: the specular edge of a SyloNav surface (Android; web draws it in CSS). A 1 px stroke
 * lit from the top-left (the clay key light) fading along the edge, over a hairline that
 * keeps the shape on a matching backdrop. Vector (react-native-svg), so it stays one device pixel
 * crisp on the capsule's continuous corners; sized by layout, never per frame.
 */
import { useId, useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { navMaterial, useTheme } from "@/design";

// why opacities on a white stop: react-native-svg drops the alpha of an rgba() stopColor on Android
const RIM = "#FFFFFF";

export function NavRim({ radius }: { radius: number }) {
  const { isDark } = useTheme();
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const id = useId().replace(/:/g, "");
  const i = isDark ? 1 : 0;
  const [a, b, c] = navMaterial.rim[i];
  const [edge, edgeOpacity] = navMaterial.edge[i];
  return (
    <View
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        if (!size || Math.abs(size.w - w) > 0.5 || Math.abs(size.h - h) > 0.5) setSize({ w, h });
      }}
    >
      {size ? (
        <Svg width={size.w} height={size.h}>
          <Defs>
            {/* why a fixed 45° vector (CSS 135deg): light lands on the top-left shoulder whatever the aspect;
                corner to corner on a 330×64 capsule would be ~11°, a left-to-right fade, not a key light */}
            <LinearGradient id={id} x1="0" y1="0" x2={Math.min(size.w, size.h)} y2={Math.min(size.w, size.h)} gradientUnits="userSpaceOnUse">
              <Stop offset="0" stopColor={RIM} stopOpacity={a} />
              <Stop offset="0.45" stopColor={RIM} stopOpacity={b} />
              <Stop offset="1" stopColor={RIM} stopOpacity={c} />
            </LinearGradient>
          </Defs>
          <Rect
            x={0.5}
            y={0.5}
            width={size.w - 1}
            height={size.h - 1}
            rx={radius - 0.5}
            fill="none"
            stroke={edge}
            strokeOpacity={edgeOpacity}
            strokeWidth={1}
          />
          <Rect x={0.5} y={0.5} width={size.w - 1} height={size.h - 1} rx={radius - 0.5} fill="none" stroke={`url(#${id})`} strokeWidth={1} />
        </Svg>
      ) : null}
    </View>
  );
}
