/**
 * Field: label + input shell with the focus ring (elevation.field / fieldFocus).
 *
 *   <Field label="Phone number" value={v} onChangeText={setV} keyboardType="phone-pad"
 *          leading={<CountryButton />} helper="Only used to stop spam accounts." />
 *
 * The ring is never an animated boxShadow: the focus layer is pre-styled and crossfades
 * (opacity, `quick` 150 ms `out`). Error text sits next to where it broke and is announced.
 *
 * Composition: View > Text(label) · Shell(rest layer, focus layer, leading?, TextInput, trailing?)
 *   · Text(helper | error)
 */
import { type ComponentRef, forwardRef, type ReactNode, useContext, useId, useState } from "react";
import { Platform, StyleSheet, TextInput, type TextInputProps, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { radius } from "../design/tokens";
import { typeScale } from "../design/typography";
import { RevealFocused } from "./reveal-focused";
import { Text } from "./Text";

export type FieldProps = Omit<TextInputProps, "style"> & {
  label?: string;
  helper?: string;
  error?: string | null;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Force the focus ring (dev states / screenshots). */
  forceFocus?: boolean;
  /**
   * The shell's corner (default radius.row). A field inside a card passes the card's concentric
   * radius (`concentric(radius.panel, CARD_PAD)`), so it nests with the trays around it.
   */
  corner?: number;
  style?: ViewStyleProp;
  inputStyle?: TextInputProps["style"];
};

export const Field = forwardRef<ComponentRef<typeof TextInput>, FieldProps>(function Field(
  { label, helper, error, leading, trailing, forceFocus, corner = radius.row, style, inputStyle, onFocus, onBlur, ...input },
  ref,
) {
  const theme = useTheme();
  const { colors: c } = theme;
  const [focused, setFocused] = useState(false);
  const ring = forceFocus || focused;
  const invalid = !!error;
  const descId = useId();
  // inside a sheet that scrolls, the sheet shows the field once it has focus
  const reveal = useContext(RevealFocused);

  return (
    <View style={[styles.wrap, style]}>
      {/* the field itself carries the label's name, so a screen reader hears it once, as the field */}
      {label ? (
        <Text
          variant="footnote"
          color="secondary"
          nativeID={input.nativeID ? `${input.nativeID}-label` : undefined}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          aria-hidden
        >
          {label}
        </Text>
      ) : null}
      <View style={[styles.shell, { backgroundColor: c.bg.surface, borderRadius: corner }]}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.layer, { borderRadius: corner, boxShadow: theme.elevation.field }]} />
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.layer,
            {
              borderRadius: corner,
              boxShadow: invalid ? `inset 0 0 0 2px ${c.status.dangerSolid}, 0 0 0 5px ${c.status.dangerSubtle}` : theme.elevation.fieldFocus,
              opacity: ring || invalid ? 1 : 0,
              transitionProperty: "opacity",
              transitionDuration: duration.quick,
              transitionTimingFunction: cssEase.out,
            },
          ]}
        />
        {leading}
        <TextInput
          ref={ref}
          placeholderTextColor={c.text.tertiary}
          selectionColor={c.accent.solid}
          cursorColor={c.accent.solid}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          accessibilityLabel={label}
          // what's wrong (or the helper) is read on every return to the field, not only when it appears
          accessibilityHint={error || helper}
          {...(Platform.OS === "web" ? ({ "aria-invalid": invalid || undefined, "aria-describedby": error || helper ? descId : undefined } as object) : null)}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            reveal?.();
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={[typeScale.body, styles.input, { color: c.text.primary }, inputStyle]}
        />
        {trailing}
      </View>
      {error ? (
        <Text variant="footnote" color="danger" accessibilityLiveRegion="assertive" accessibilityRole="alert" nativeID={descId}>
          {error}
        </Text>
      ) : helper ? (
        <Text variant="footnote" color="tertiary" nativeID={descId}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  shell: {
    minHeight: 56,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 10,
  },
  layer: { borderCurve: "continuous" },
  // why: native 17 pt input; vertical padding keeps AX sizes from clipping
  input: { flex: 1, paddingVertical: 14, minHeight: 56 },
});
