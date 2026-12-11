/**
 * GlassIconButton: a 44 pt glass circle with one SF Symbol — functional chrome floating over content
 * (header circles, KyKu GlassCircleButton). Icon-only, so it always carries a label.
 *
 *   <GlassIconButton symbol="square.and.pencil" fallback="edit" label="New chat" onPress={…} />
 *
 * Press: PressableScale `pressSmall` (.96, ≤ 44 pt circular icons), or none under Liquid Glass, which grows under
 * the finger itself. Glass falls back to solid chrome under Reduce Transparency and off iOS 26 (Glass handles it).
 * Silent by default, as bar buttons are: `haptic` only where the press is a detent (≡ opening the drawer).
 *
 * `raised`: a rim and a soft shadow around the glass, for a circle on a plain surface (the sidebar), where
 * glass alone has nothing behind it to bend and the button would read as a bare icon.
 *
 * `ground`: a solid face of this colour instead of the glass, for a circle that stands beside a solid pill of the same colour (the
 * sidebar's foot, beside Search): over a picture or the sky, Liquid Glass with no tint lets the picture through and the circle all but
 * vanishes beside the pill, so the two wear one ground. It presses as a solid button does (`pressSmall`).
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { View } from "react-native";

import type { HapticToken } from "../design/haptics";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { layout, radius } from "../design/tokens";
import { Glass, useLiquidGlass } from "./Glass";
import { PressableScale } from "./PressableScale";

export type GlassIconButtonProps = {
  /** SF Symbol name (iOS). */
  symbol: string;
  /** Material Symbols name for Android/web. */
  fallback: string;
  label: string;
  hint?: string;
  onPress?: () => void;
  /** The finger's landing and leaving: for a button whose touch is also heard elsewhere (a ☰ that opens on the UI thread). */
  onPressIn?: () => void;
  onPressOut?: () => void;
  haptic?: HapticToken;
  size?: number;
  /** The symbol's size; 18 by default, larger with a larger circle. */
  iconSize?: number;
  raised?: boolean;
  /** No blur behind the circle (a header's): see Glass. */
  flat?: boolean;
  /** A solid face of this colour instead of glass (see above). */
  ground?: string;
  style?: ViewStyleProp;
  testID?: string;
  /** Drawn, and takes no press. A circle that is not drawn for now (jump to latest at the end of the chat) sits in a `HiddenScope` (./hidden) instead: no press, no pointer, no Tab stop. */
  disabled?: boolean;
};

export function GlassIconButton({
  symbol,
  fallback,
  label,
  hint,
  onPress,
  onPressIn,
  onPressOut,
  haptic,
  size = layout.hit,
  iconSize = 18,
  raised,
  flat,
  ground,
  style,
  testID,
  disabled,
}: GlassIconButtonProps) {
  const { colors, elevation } = useTheme();
  const liquid = useLiquidGlass() && ground === undefined;
  const face = { width: size, height: size, borderRadius: radius.full, alignItems: "center", justifyContent: "center" } as const;
  const symbolView = (
    <SymbolView
      name={{ ios: symbol, android: fallback, web: fallback } as SymbolViewProps["name"]}
      size={iconSize}
      weight="medium"
      tintColor={colors.text.primary}
    />
  );
  return (
    <PressableScale
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      haptic={haptic}
      // Liquid Glass answers the press itself (it grows), so the face doesn't also sink
      pressScale={liquid ? 1 : "pressSmall"}
      accessibilityLabel={label}
      accessibilityHint={hint}
      // the glyph never scales with text size, so at accessibility sizes a hold shows its name enlarged (iOS)
      accessibilityShowsLargeContentViewer
      accessibilityLargeContentTitle={label}
      // the face is the circle, so the web focus ring traces it, not the square it sits in
      style={[{ width: size, height: size, borderRadius: radius.full }, raised ? { boxShadow: elevation.pill } : null]}
      containerStyle={[{ borderRadius: radius.full }, style]}
      testID={testID}
      disabled={disabled}
    >
      {ground === undefined ? (
        <Glass interactive flat={flat} style={face}>
          {symbolView}
        </Glass>
      ) : (
        <View style={[face, { backgroundColor: ground, borderCurve: "continuous" }]}>{symbolView}</View>
      )}
    </PressableScale>
  );
}
