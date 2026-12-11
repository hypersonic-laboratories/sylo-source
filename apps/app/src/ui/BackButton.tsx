/**
 * BackButton: a 44 pt glass circle with a chevron, for headerless screens (onboarding steps).
 * Chrome, so it may be glass; solid under Reduce Transparency via <Glass>.
 *
 *   <BackButton onPress={() => router.back()} />
 *
 * Composition: PressableScale (pressSmall .96, none under Liquid Glass; 44 pt hit) > Glass (interactive) > SymbolView
 */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { StyleSheet } from "react-native";

import { layout, radius, useTheme, type ViewStyleProp } from "../design";
import { Glass, useLiquidGlass } from "./Glass";
import { PressableScale } from "./PressableScale";

export type BackButtonProps = {
  onPress: () => void;
  accessibilityLabel?: string;
  style?: ViewStyleProp;
};

export function BackButton({ onPress, accessibilityLabel = t`Back`, style }: BackButtonProps) {
  const { colors } = useTheme();
  const liquid = useLiquidGlass();
  return (
    <PressableScale
      onPress={onPress}
      // Liquid Glass answers the press itself (it grows), so the face doesn't also sink
      pressScale={liquid ? 1 : "pressSmall"}
      accessibilityLabel={accessibilityLabel}
      // the chevron never scales with text size, so at accessibility sizes a hold shows its name enlarged (iOS)
      accessibilityShowsLargeContentViewer
      accessibilityLargeContentTitle={accessibilityLabel}
      // the face is the circle (not the 44 pt square it sits in): the web focus ring traces the face
      style={styles.face}
      containerStyle={[styles.hit, style]}
    >
      <Glass interactive style={styles.glass}>
        <SymbolView name={{ ios: "chevron.left", android: "arrow_back", web: "arrow_back" }} size={17} weight="semibold" tintColor={colors.text.primary} />
      </Glass>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  hit: { width: layout.hit, height: layout.hit, borderRadius: radius.full },
  face: { width: layout.hit, height: layout.hit, borderRadius: radius.full },
  glass: {
    width: layout.hit,
    height: layout.hit,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
});
