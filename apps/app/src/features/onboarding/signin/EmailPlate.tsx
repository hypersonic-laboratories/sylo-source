/**
 * EmailPlate: the Phone step's plate (features/onboarding/phone/PhoneField.tsx) carrying an email address. A glyph where the country
 * button sits | hairline | the address at the plate's title size. Empty, the ghost is the placeholder ("name@example.com"), dim; it goes
 * with the first letter typed, as the phone's example number does. The same plate holds a dev token where the edge takes them (`kind`).
 *
 * Typing is 100+/day input, so nothing here animates per keystroke: the focus and error rings are pre-styled layers that crossfade, as on
 * the phone's plate.
 *
 * Composition: View(plate, field elevation) > focus/error ring layer · glyph · hairline · TextInput
 */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, forwardRef, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useFontScale } from "../../../ui/useFontScale";
import { PLATE_HEIGHT } from "../phone/PhoneField";

export type EmailPlateProps = {
  kind?: "email" | "dev-token" | "server";
  value: string;
  onChangeText: (text: string) => void;
  onSubmit?: () => void;
  invalid?: boolean;
  editable?: boolean;
  /** Dev states: draw the focus ring without a keyboard. */
  forceFocus?: boolean;
  onFocusChange?: (focused: boolean) => void;
};

/** Everything on the plate grows together, to the chrome cap (as the phone's plate). */
const PLATE_CAP = 1.3;
const TEXT_SIZE = typeScale["title.2"].fontSize;
const TEXT_LINE = 26;

export const EmailPlate = forwardRef<ComponentRef<typeof TextInput>, EmailPlateProps>(function EmailPlate(
  { kind = "email", value, onChangeText, onSubmit, invalid = false, editable = true, forceFocus, onFocusChange },
  ref,
) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const [focused, setFocused] = useState(false);
  const ring = invalid || focused || !!forceFocus;
  const fontScale = useFontScale();
  const k = Math.min(fontScale, PLATE_CAP);
  const what = KINDS[kind];

  return (
    <View style={[styles.plate, { backgroundColor: c.bg.surface }]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.layer, { boxShadow: theme.elevation.field }]} />
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.layer,
          {
            boxShadow: invalid ? `inset 0 0 0 2px ${c.status.dangerSolid}, 0 0 0 5px ${c.status.dangerSubtle}` : theme.elevation.fieldFocus,
            opacity: ring ? 1 : 0,
            transitionProperty: "opacity",
            transitionDuration: duration.quick,
            transitionTimingFunction: cssEase.out,
          },
        ]}
      />
      <View style={styles.glyph} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <SymbolView name={what.glyph} size={20} tintColor={c.text.secondary} />
      </View>
      <View style={[styles.hairline, { backgroundColor: c.border.default }]} />
      <View style={styles.slot}>
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmit}
          editable={editable}
          placeholder={what.placeholder()}
          placeholderTextColor={c.text.tertiary}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          {...what.input}
          accessibilityLabel={what.label()}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          selectionColor={c.accent.solid}
          cursorColor={c.accent.solid}
          allowFontScaling={false}
          onFocus={() => {
            setFocused(true);
            onFocusChange?.(true);
          }}
          onBlur={() => {
            setFocused(false);
            onFocusChange?.(false);
          }}
          style={[styles.text, { fontSize: TEXT_SIZE * k, color: c.text.primary }, Platform.OS === "web" ? styles.webText : null]}
        />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  plate: { height: PLATE_HEIGHT, borderRadius: radius.bubble, borderCurve: "continuous", flexDirection: "row", alignItems: "center" },
  layer: { borderRadius: radius.bubble, borderCurve: "continuous" },
  glyph: { paddingStart: 18, paddingEnd: 14, height: PLATE_HEIGHT, justifyContent: "center" },
  hairline: { width: StyleSheet.hairlineWidth * 2, height: 28, borderRadius: 1 },
  slot: { flex: 1, height: PLATE_HEIGHT, justifyContent: "center", paddingStart: 14, paddingEnd: 16 },
  // the one hero input on the screen, at the plate's size (the phone's number is 22 in tabular digits; an address is longer, so 20)
  text: { padding: 0, margin: 0, height: PLATE_HEIGHT, fontWeight: "500", lineHeight: TEXT_LINE },
  webText: { fontFamily: '-apple-system, BlinkMacSystemFont, "Inter Variable", Inter, system-ui, sans-serif', outlineStyle: "none" } as object,
});

/** What each kind of plate holds: its glyph, its ghost, how the keyboard takes it, and what a screen reader calls it. */
const KINDS = {
  email: {
    glyph: { ios: "envelope", android: "mail", web: "mail" },
    placeholder: () => t`name@example.com`,
    input: { keyboardType: "email-address", inputMode: "email", textContentType: "emailAddress", autoComplete: "email", returnKeyType: "go" },
    label: () => t`Email address`,
  },
  "dev-token": {
    glyph: { ios: "key", android: "key", web: "key" },
    placeholder: () => t`Dev token`,
    input: { secureTextEntry: true, autoComplete: "off", textContentType: "none", importantForAutofill: "no", returnKeyType: "go" },
    label: () => t`Dev token`,
  },
  // a server the person runs: its address as they type it, nothing filled in for them
  server: {
    glyph: { ios: "server.rack", android: "database", web: "database" },
    placeholder: () => t`sylo.example.com`,
    input: { keyboardType: "url", inputMode: "url", textContentType: "URL", autoComplete: "off", returnKeyType: "go" },
    label: () => t`Server address`,
  },
} as const satisfies Record<NonNullable<EmailPlateProps["kind"]>, unknown>;
