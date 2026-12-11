import { useWindowDimensions } from "react-native";

/**
 * The text size the person has chosen, as a multiplier (1 is the system's default). It follows the system while the app is open, so a layout that reads it
 * is laid out again when the person changes Display size or Font size in Settings.
 *
 * The one place a font scale is read: a screen asks for it here, in render, and never from `PixelRatio.getFontScale()` or `Dimensions` (a value taken once,
 * at module scope or in a constant, is the scale of the launch, and is never read again: ui/font-scale.guard.test.ts).
 *
 * What the scale decides is a layout (stacked or beside, one line or two), and a mounted view whose `flexBasis` (or `flex`) changes keeps the basis Yoga
 * computed first on Android (react/react-native#59741), so a layout the scale flips swaps `width`, `flexDirection` or `display`, never a basis
 * (ui/flex-basis.guard.test.ts).
 */
export function useFontScale(): number {
  return useWindowDimensions().fontScale;
}
