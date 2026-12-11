/**
 * The small part the list's rows and its foot share: the button a row's acts are (the pages' own, FactRow's): a 44 pt pill in a well with
 * a rim, so it reads as a button on a sheet in dark as well as light. A fact's sheet itself uses ui/Button for its acts.
 *
 *   <Act label="Correct in chat" symbol={BUBBLE} onPress={talk} />
 *   <Act label="Forget" danger busy={forgetting} />                  // on its way: it says so and takes no press
 *
 * A pill on its way keeps its place and its width's worth of words, dims, and takes no second press: a double tap asks once.
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet } from "react-native";

import { layout, radius, useTheme } from "@/design";
import { PressableScale, Text, useWell } from "@/ui";

export function Act({
  label,
  onPress,
  symbol,
  danger = false,
  busy = false,
  disabled = false,
  hint,
  a11y,
}: {
  label: string;
  onPress?: () => void;
  symbol?: { ios: string; android: string; web: string };
  /** An act that removes something: its words are red. */
  danger?: boolean;
  /** On its way: the pill dims and takes no press. */
  busy?: boolean;
  disabled?: boolean;
  hint?: string;
  a11y?: string;
}) {
  const { colors } = useTheme();
  const well = useWell();
  const off = busy || disabled;
  const ink = off ? colors.text.tertiary : danger ? colors.status.dangerText : colors.text.primary;
  return (
    <PressableScale
      onPress={off ? undefined : onPress}
      disabled={off}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: off, busy }}
      style={[
        styles.act,
        { backgroundColor: danger && !off ? colors.status.dangerSubtle : well, borderColor: danger && !off ? "transparent" : colors.border.default },
      ]}
    >
      {symbol ? <SymbolView name={symbol as SymbolViewProps["name"]} size={13} weight="semibold" tintColor={ink} /> : null}
      <Text variant="subheadline.strong" style={{ color: ink }}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  act: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: layout.hit,
    paddingHorizontal: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
});
