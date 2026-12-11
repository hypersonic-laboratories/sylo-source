/**
 * Screen: the safe-area-aware page container every route starts from.
 *
 *   <Screen background={<Sky intensity="hero" />} footer={<Button label="Continue" />}>
 *     <BrandHeading … />
 *   </Screen>
 *
 * - Canvas background in both themes (no system grey leaks).
 * - Content bleeds, controls float: `background` runs edge to edge under the safe areas; children sit
 *   inside the 16 pt compact gutter; `footer` is pinned above `insets.bottom`.
 * - `keyboard` wraps the page in keyboard-controller's KeyboardAvoidingView (frame-exact, UI thread).
 * - `scroll` makes the body a ScrollView (footer stays pinned).
 *
 * Composition: View(canvas) > background? > [KeyboardAvoidingView] > body(View|ScrollView) + footer
 */
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NEVER_INSET } from "@/ui/scroll-inset";
import type { Style, ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { layout } from "../design/tokens";

export type ScreenProps = {
  children?: ReactNode;
  /** Full-bleed layer behind everything (Sky, wash, hero art). Not padded. */
  background?: ReactNode;
  /** Pinned bottom area, inset by the gutter and the home indicator. */
  footer?: ReactNode;
  scroll?: boolean;
  keyboard?: boolean;
  /** Apply the compact gutter (16) to the body. Default true. */
  gutter?: boolean;
  /** Cap the content column (e.g. layout.onboardingColumn) and centre it on wide windows. */
  maxWidth?: number;
  /** Respect the top safe area. Default true. */
  top?: boolean;
  style?: ViewStyleProp;
  contentStyle?: ViewStyleProp;
  testID?: string;
};

export function Screen({
  children,
  background,
  footer,
  scroll = false,
  keyboard = false,
  gutter = true,
  maxWidth,
  top = true,
  style,
  contentStyle,
  testID,
}: ScreenProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const pad = gutter ? layout.gutter.compact : 0;
  const column: Style = maxWidth ? { width: "100%", maxWidth, alignSelf: "center" } : {};

  const bodyStyle: Style = {
    paddingTop: top ? insets.top : 0,
    paddingStart: Math.max(pad, insets.left),
    paddingEnd: Math.max(pad, insets.right),
    paddingBottom: footer ? 0 : insets.bottom,
  };

  const body = scroll ? (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={[bodyStyle, styles.grow, column, contentStyle]}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior={NEVER_INSET}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.fill, bodyStyle, column, contentStyle]}>{children}</View>
  );

  const footerView = footer ? (
    <View
      style={[
        styles.footer,
        column,
        { paddingStart: Math.max(pad, insets.left), paddingEnd: Math.max(pad, insets.right), paddingBottom: Math.max(insets.bottom, 16) },
      ]}
    >
      {footer}
    </View>
  ) : null;

  const page = (
    <>
      {body}
      {footerView}
    </>
  );

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }, style]} testID={testID}>
      {background ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {background}
        </View>
      ) : null}
      {keyboard ? (
        <KeyboardAvoidingView behavior="padding" style={styles.fill}>
          {page}
        </KeyboardAvoidingView>
      ) : (
        page
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  footer: { paddingTop: 12, gap: 12 },
});
