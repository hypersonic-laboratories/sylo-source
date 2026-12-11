/**
 * Google Chrome's mark, drawn as vectors: the red, yellow and green wheel around a blue centre in a white ring, the same in both themes (a logo
 * is an object, not an ink). Marks a linked Chrome where a generic globe stood. Decorative: the row's words say it is Chrome.
 *
 *   <ChromeMark size={20} />
 */
import { View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

const R = 24;
const C = 24;
const WHEEL = { red: "#EA4335", yellow: "#FBBC04", green: "#34A853", blue: "#4285F4", white: "#FFFFFF" } as const;

/** The point on the wheel at `degrees` (0 at the right, clockwise on screen) and radius `r`. */
function at(degrees: number, r: number): string {
  const a = (degrees * Math.PI) / 180;
  return `${(C + r * Math.cos(a)).toFixed(2)} ${(C + r * Math.sin(a)).toFixed(2)}`;
}

/** One third of the wheel: from `from` to `to` degrees, the centre to the rim. */
function wedge(from: number, to: number): string {
  return `M${C} ${C} L${at(from, R)} A${R} ${R} 0 0 1 ${at(to, R)} Z`;
}

export function ChromeMark({ size = 20 }: { size?: number }) {
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <Path d={wedge(210, 330)} fill={WHEEL.red} />
        <Path d={wedge(330, 450)} fill={WHEEL.yellow} />
        <Path d={wedge(90, 210)} fill={WHEEL.green} />
        <Circle cx={C} cy={C} r={13} fill={WHEEL.white} />
        <Circle cx={C} cy={C} r={10} fill={WHEEL.blue} />
      </Svg>
    </View>
  );
}
