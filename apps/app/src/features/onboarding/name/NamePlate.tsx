/**
 * NamePlate: the name field on Make it yours (your Sylo's name, then the person's own) and in Settings. An ordinary input at the app's body size:
 * a raised plate (bg.surface, field rim, focus ring crossfaded, never an animated shadow), the text left-aligned,
 * one line. It was display type that shrank as it filled, which read as a poster rather than a field; the name is a few letters in a normal
 * input now, and the page's pod above it is what makes it feel like a nameplate.
 *
 * Your Sylo's name by default; `placeholder`, `maxLength`, `label`, `hint` and `contentType` make it the person's own.
 *
 * Composition: View(plate) > bg layer · focus layer · TextInput
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, forwardRef, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useFontScale } from "../../../ui/useFontScale";
import { DEFAULT_NAME, MAX_NAME } from "./names";

export const PLATE_HEIGHT = 56;

/** The field grows with Dynamic Type up to the chrome's cap, the plate with it. */
const PLATE_CAP = 1.3;

export type NamePlateProps = {
  value: string;
  onChangeText: (v: string) => void;
  onSubmit: () => void;
  /** Dev states: draw the focus ring without a keyboard. */
  forceFocus?: boolean;
  /** Shown while empty: your Sylo's default name, unless another is given. */
  placeholder?: string;
  /** The most characters it takes: a name for your Sylo's (24) unless another is given. */
  maxLength?: number;
  /** What a screen reader calls the field, and what it says it does. */
  label?: string;
  hint?: string;
  /** What the system may fill: a nickname for your Sylo, the person's own given name for theirs. */
  contentType?: "nickname" | "givenName";
};

export const NamePlate = forwardRef<ComponentRef<typeof TextInput>, NamePlateProps>(function NamePlate(
  {
    value,
    onChangeText,
    onSubmit,
    forceFocus,
    placeholder = DEFAULT_NAME,
    maxLength = MAX_NAME,
    label = t`Name`,
    hint = t`Your Sylo answers to this name. You can change it later.`,
    contentType = "nickname",
  },
  ref,
) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const [focused, setFocused] = useState(false);
  const fontScale = useFontScale();
  const k = Math.min(fontScale, PLATE_CAP);
  const token = typeScale.body;

  return (
    <View style={[styles.plate, { height: PLATE_HEIGHT * k }]}>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.layer, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.field }]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.layer,
          {
            boxShadow: theme.elevation.fieldFocus,
            opacity: focused || forceFocus ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: duration.quick,
            transitionTimingFunction: cssEase.out,
          },
        ]}
      />
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        placeholder={placeholder}
        placeholderTextColor={c.text.tertiary}
        selectionColor={c.accent.solid}
        cursorColor={c.accent.solid}
        keyboardAppearance={theme.isDark ? "dark" : "light"}
        autoCapitalize="words"
        autoCorrect={false}
        spellCheck={false}
        autoComplete={contentType === "givenName" ? "name-given" : "off"}
        textContentType={contentType}
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        maxLength={maxLength}
        allowFontScaling={false}
        accessibilityLabel={label}
        accessibilityHint={hint}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          styles.input,
          // why `position: relative` (in styles.input): on the web an unpositioned <input> paints UNDER its absolutely positioned layers
          { height: PLATE_HEIGHT * k, fontSize: token.fontSize * k, fontFamily: token.fontFamily, fontWeight: "500", color: c.text.primary },
          Platform.OS === "web" ? styles.webInput : null,
        ]}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  plate: { justifyContent: "center" },
  layer: { borderRadius: radius.bubble, borderCurve: "continuous" },
  input: {
    position: "relative",
    paddingHorizontal: 20,
    paddingVertical: 0,
    margin: 0,
  },
  webInput: { outlineStyle: "none" } as object,
});
