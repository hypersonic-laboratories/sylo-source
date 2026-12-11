/**
 * PhoneField: the number plate. Country button (flag + calling code) | the number, formatted as you
 * type. Empty, the country's example number is the placeholder, a dim ghost in the right grouping; it
 * goes with your first digit (the founder: the grey rest of the number, left after the digits typed,
 * read as a placeholder that wouldn't go away). The number keeps the size the whole mask needs, so it
 * never shrinks or grows as you type.
 *
 * How it works: the TextInput holds only the typed run (`maskParts().typed`) and paints it in ink, so
 * the native caret, selection, paste and autofill all work; a Text behind it holds the ghost while the
 * field is empty.
 *
 * Typing is 100+/day input, so nothing here animates per keystroke. The focus ring is a
 * pre-styled layer that crossfades.
 *
 * Composition: View(plate, field elevation) > focus/error ring layer · CountryButton · hairline ·
 *   Slot(Text overlay [ghost while empty], TextInput [typed])
 */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, forwardRef, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, radius, typeScale, useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { type Country, flagOf } from "./countries";
import { maskParts, readInput } from "./format";

export type PhoneFieldProps = {
  country: Country;
  digits: string;
  onChange: (next: { country: Country; digits: string }) => void;
  onPressCountry: () => void;
  invalid?: boolean;
  editable?: boolean;
  /** Dev states: draw the focus ring without a keyboard. */
  forceFocus?: boolean;
  onFocusChange?: (focused: boolean) => void;
};

export const PLATE_HEIGHT = 64;
/** Everything on the plate grows together, to the chrome cap. */
const PLATE_CAP = 1.3;
/** The number: title size (22/28) at 1x. */
const NUMBER_SIZE = typeScale["title.1"].fontSize;
const NUMBER_LINE = 28;
const NUMBER_TRACK = 0.4;
// why: tabular digits at weight 500 run ~0.54 em in SF Pro (measured: "(416) 555-0123" is 171 pt at
// 22 pt); 0.58 leaves room for Inter on Android and the web's fonts
const NUMBER_EM = 0.58;
/** The slot's own padding around the number (start 14 + end 16). */
const SLOT_PAD = 30;

export const PhoneField = forwardRef<ComponentRef<typeof TextInput>, PhoneFieldProps>(function PhoneField(
  { country, digits, onChange, onPressCountry, invalid = false, editable = true, forceFocus, onFocusChange },
  ref,
) {
  const theme = useTheme();
  const { colors: c } = theme;
  const [focused, setFocused] = useState(false);
  const ring = invalid || focused || !!forceFocus;
  const { typed, ghost } = maskParts(country, digits);
  // the number's one size, shared by the painted run and the input under it (so the caret matches):
  // Dynamic Type up to the plate's cap, and never wider than the slot holds the whole mask, so the
  // number you're typing is never cut ("(416) 555-012…" at AX5). Computed from the slot's width.
  const fontScale = useFontScale();
  const [slotW, setSlotW] = useState(0);
  const glyphs = Math.max(1, Array.from(typed + ghost).length);
  const fit = slotW ? (slotW - SLOT_PAD) / (glyphs * (NUMBER_EM * NUMBER_SIZE + NUMBER_TRACK)) : PLATE_CAP;
  const k = Math.min(fontScale, PLATE_CAP, fit);
  const numberSize = { fontSize: NUMBER_SIZE * k, lineHeight: Math.ceil(NUMBER_LINE * k) };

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

      <PressableScale
        onPress={onPressCountry}
        haptic="select"
        disabled={!editable}
        accessibilityLabel={t`Country: ${country.name}, plus ${country.dial}`}
        accessibilityHint={t`Opens the country list`}
        containerStyle={styles.countryHit}
        style={styles.country}
      >
        {/* capped with the number (1.3x): a 64 pt plate holds all three only at chrome sizes, and an
            unclamped flag and "+1" squeezed the number being typed to "(415) 5…" at AX5 */}
        <Text style={styles.flag} accessible={false} maxFontSizeMultiplier={PLATE_CAP}>
          {flagOf(country.iso)}
        </Text>
        <Text variant="headline" style={styles.tabular} maxFontSizeMultiplier={PLATE_CAP}>
          +{country.dial}
        </Text>
        <SymbolView name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }} size={11} weight="bold" tintColor={c.text.tertiary} />
      </PressableScale>

      <View style={[styles.hairline, { backgroundColor: c.border.default }]} />

      <View style={styles.slot} onLayout={(e) => setSlotW(e.nativeEvent.layout.width)}>
        {/* hidden for the frame before the slot is measured, when the number's size isn't known yet */}
        <View
          pointerEvents="none"
          style={[styles.overlay, !slotW && styles.unmeasured]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {/* the placeholder: only while nothing is typed (the typed run is the input's own, below) */}
          {typed ? null : (
            <Text style={[styles.number, numberSize, { color: c.text.tertiary }]} numberOfLines={1} allowFontScaling={false}>
              {ghost}
            </Text>
          )}
        </View>
        <TextInput
          ref={ref}
          value={typed}
          onChangeText={(text) => onChange(readInput(text, country))}
          editable={editable}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          inputMode="tel"
          importantForAutofill="yes"
          // no returnKeyType: on a phone pad RN would add a "Done" accessory bar; Continue is the action
          accessibilityLabel={t`Phone number`}
          accessibilityValue={{ text: digits ? `${country.dial} ${typed}` : t`Empty` }}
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
          // why: the input paints the typed digits in the ink itself (a transparent input was drawn black on some Android builds, on a
          // dark plate); the overlay only holds the ghost while it is empty
          // (the size only: iOS centres a single-line field by the font's own box, no line height)
          style={[styles.number, { fontSize: numberSize.fontSize }, styles.input, { color: c.text.primary }]}
        />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  plate: {
    height: PLATE_HEIGHT,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
  },
  layer: { borderRadius: radius.bubble, borderCurve: "continuous" },
  countryHit: { height: PLATE_HEIGHT, justifyContent: "center" },
  country: { flexDirection: "row", alignItems: "center", gap: 6, paddingStart: 16, paddingEnd: 12, height: PLATE_HEIGHT },
  flag: { fontSize: typeScale["title.1"].fontSize, lineHeight: 28 },
  tabular: { fontVariant: ["tabular-nums"] },
  hairline: { width: StyleSheet.hairlineWidth * 2, height: 28, borderRadius: 1 },
  slot: { flex: 1, height: PLATE_HEIGHT, justifyContent: "center", paddingStart: 14, paddingEnd: 16 },
  overlay: { position: "absolute", top: 0, bottom: 0, start: 14, end: 16, justifyContent: "center" },
  // why: the one hero input on the screen reads at title size (22 pt); tabular digits keep the ghost
  // and the typed run in the same columns, so nothing shifts as digits replace the ghost
  number: {
    fontSize: typeScale["title.1"].fontSize,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
    letterSpacing: 0.4,
    ...(Platform.OS === "web" ? { fontFamily: '-apple-system, BlinkMacSystemFont, "Inter Variable", Inter, system-ui, sans-serif' } : null),
  },
  input: { padding: 0, margin: 0, height: PLATE_HEIGHT },
  unmeasured: { opacity: 0 },
});
