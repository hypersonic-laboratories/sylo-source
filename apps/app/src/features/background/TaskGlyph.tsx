/**
 * The background tasks glyph: a short checklist, drawn in the tab glyphs' language (24 u box, round caps and joins, the stroke ./glyph-size sets so it matches the menu bars beside it) so it sits
 * with ≡ and ⋯ in Chat's header. The first row is done (a check), the second is the one under way (a ring); that is all the icon has to say,
 * and the count beside it says how many. It replaced an hourglass, which people read as waiting, not as work going on, and which a list of
 * tasks never looked like. One silhouette in two states:
 *
 *   rest      the ring closed: nothing under way
 *   working   the ring opens to an arc that turns (the one thing that moves; a still arc under Reduce Motion or when another loop owns the screen)
 *
 * SVG (react-native-svg) so it is the same on iOS, Android and the web. Decorative: the button carries the accessible name and state.
 */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";

import { cssEase, useLivingMotion } from "@/design";

import { TASK_GLYPH_UNITS } from "./glyph-size";

const STROKE = TASK_GLYPH_UNITS.stroke;
/** Row one, done: a check and its line. */
const CHECK = "M3.6 7.5 L5.6 9.5 L8.7 5.3";
const LINE_ONE = "M12.6 7.4 H20.4";
/** Row two, under way: a ring (or the arc that turns) and its line. */
const LINE_TWO = "M12.6 16.6 H17.6";
const RING = { cx: 6.1, cy: 16.6, r: 2.6 };
const ARC = "M6.1 14 A2.6 2.6 0 1 1 3.5 16.6";

const SPIN = { "0%": { transform: [{ rotate: "0deg" }] }, "100%": { transform: [{ rotate: "360deg" }] } };
const pct = (n: number) => `${(n / 24) * 100}%`;

export function TaskGlyph({ size = 22, color, moving = false }: { size?: number; color: string; moving?: boolean }) {
  const ambient = useLivingMotion(moving);
  const draw = (children: ReactNode) => (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {children}
    </Svg>
  );
  const stroke = { stroke: color, strokeWidth: STROKE, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" } as const;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      {draw(
        <>
          <Path d={CHECK} {...stroke} />
          <Path d={LINE_ONE} {...stroke} />
          <Path d={LINE_TWO} {...stroke} />
          {moving ? null : <Circle cx={RING.cx} cy={RING.cy} r={RING.r} {...stroke} />}
          {moving && !ambient ? <Path d={ARC} {...stroke} /> : null}
        </>,
      )}
      {moving && ambient ? (
        <Animated.View
          pointerEvents="none"
          style={
            [
              StyleSheet.absoluteFill,
              {
                transformOrigin: `${pct(RING.cx)} ${pct(RING.cy)}`,
                animationName: SPIN,
                animationDuration: 1100,
                animationIterationCount: "infinite",
                animationTimingFunction: cssEase.linear,
              },
            ] as object
          }
        >
          {draw(<Path d={ARC} {...stroke} />)}
        </Animated.View>
      ) : null}
    </View>
  );
}
