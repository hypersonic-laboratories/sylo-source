/** The incognito mark everyone knows: a hat over a pair of glasses, in the header glyphs' language (24 unit box, round caps and joins). Decorative: the control that holds it names itself. */
import { View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

const HAT = "M19 11 L16.9 4.35 A2 2 0 0 0 14.15 3.2 L12.9 3.8 A2 2 0 0 1 12 4 A2 2 0 0 1 11.1 3.8 L9.85 3.2 A2 2 0 0 0 7.1 4.35 L5 11";

export function IncognitoGlyph({ size = 20, color }: { size?: number; color: string }) {
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Path d={HAT} stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        <Path d="M2 11 H22" stroke={color} strokeWidth={1.6} strokeLinecap="round" fill="none" />
        <Path d="M14 18 A2 2 0 0 0 10 18" stroke={color} strokeWidth={1.6} strokeLinecap="round" fill="none" />
        <Circle cx={17} cy={18} r={3} stroke={color} strokeWidth={1.6} fill="none" />
        <Circle cx={7} cy={18} r={3} stroke={color} strokeWidth={1.6} fill="none" />
      </Svg>
    </View>
  );
}
