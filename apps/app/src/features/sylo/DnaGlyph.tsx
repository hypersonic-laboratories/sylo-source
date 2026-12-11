/**
 * DnaGlyph: Customize's mark on iOS, a double helix in the pill's outline weight. SF Symbols has no helix, and the symbol view only loads
 * system symbols, so it is drawn (Android and the web use Material's `genetics`). A 24-unit grid, strokes 1.75 with round ends, as the tab glyphs.
 */
import Svg, { Path } from "react-native-svg";

export const DNA_PATHS = [
  "M7 2.5C7 7.5 17 8.5 17 12C17 15.5 7 16.5 7 21.5",
  "M17 2.5C17 7.5 7 8.5 7 12C7 15.5 17 16.5 17 21.5",
  "M8.6 5.6H15.4",
  "M7 12H17",
  "M8.6 18.4H15.4",
] as const;

export function DnaGlyph({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      {DNA_PATHS.map((d) => (
        <Path key={d} d={d} stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </Svg>
  );
}
