/**
 * PlushBot (web): this app's web build loads no CanvasKit, so the web draws the bot flat with SVG: its own outline (geometry.ts,
 * the same shape the Skia body is baked from), lit from the upper left like the plush, a soft shadow under it, and its face
 * where the native one sits (dark ovals; happy lids for `happy`, closed lids for `sleeping`). It holds still: the native bot is
 * the live one. PlushBot.native.tsx is the bot.
 */
import { useId } from "react";
import { View } from "react-native";
import Svg, { Circle, ClipPath, Defs, Ellipse, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { OUTLINE } from "./geometry";
import type { PlushBotProps } from "./PlushBot.types";
import { SHAPES } from "./shapes";

/** The native bot's canvas, in design units, so the two sit the same in a box of `size`. */
const VIEW = "-25 -40 150 150";
const INK = "#1F1A35";
const EYE = { sep: 23, rx: 4.3, ry: 5.9 };

export function PlushBot({ shape, state = "idle", size = 120, color, shadow = true, accessibilityLabel }: PlushBotProps) {
  const spec = SHAPES[shape];
  const outline = OUTLINE[shape];
  const body = color ?? spec.color;
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const { x, y, scale } = spec.face;
  const sep = EYE.sep * scale;
  const rx = EYE.rx * scale;
  const ry = EYE.ry * scale;
  const lids = state === "happy" ? "happy" : state === "sleeping" ? "asleep" : null;
  return (
    <View
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      accessibilityElementsHidden={!accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? "yes" : "no-hide-descendants"}
      style={{ width: size, height: size }}
    >
      <Svg width={size} height={size} viewBox={VIEW}>
        <Defs>
          {/* the plush's light: from the upper left, the body's colour deepening toward its far edge */}
          <RadialGradient id={`lit${id}`} cx={38} cy={30} r={72} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.32} />
            <Stop offset="0.45" stopColor="#FFFFFF" stopOpacity={0} />
            <Stop offset="1" stopColor="#000000" stopOpacity={0.18} />
          </RadialGradient>
          {/* one piece: a clip is the union of its circles and its path, as the native body is */}
          <ClipPath id={`body${id}`}>
            {outline.circles?.map(([cx, cy, r]) => (
              <Circle key={`${cx},${cy}`} cx={cx} cy={cy} r={r} />
            ))}
            {outline.d ? <Path d={outline.d} /> : null}
          </ClipPath>
        </Defs>
        {shadow ? <Ellipse cx={50} cy={91.5} rx={30} ry={3.5} fill="rgba(28,20,52,0.16)" /> : null}
        {/* the colour, then the light over it, each cut to the body */}
        <Rect x={0} y={0} width={100} height={100} fill={body} clipPath={`url(#body${id})`} />
        <Rect x={0} y={0} width={100} height={100} fill={`url(#lit${id})`} clipPath={`url(#body${id})`} />
        {[x - sep / 2, x + sep / 2].map((ex) =>
          lids ? (
            <Path
              key={ex}
              d={lids === "happy" ? `M${ex - rx} ${y + 1} Q${ex} ${y - ry} ${ex + rx} ${y + 1}` : `M${ex - rx} ${y} Q${ex} ${y + ry * 0.7} ${ex + rx} ${y}`}
              stroke={INK}
              strokeWidth={2.1 * scale}
              strokeLinecap="round"
              fill="none"
            />
          ) : (
            <Ellipse key={ex} cx={ex} cy={y} rx={rx} ry={ry} fill={INK} />
          ),
        )}
      </Svg>
    </View>
  );
}
