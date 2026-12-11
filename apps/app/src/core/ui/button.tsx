import { ActivityIndicator, Pressable, StyleSheet } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { type Colors, RADIUS, SPACE } from "../theme/tokens.ts";
import { Text } from "./text.tsx";

export type ButtonKind = "primary" | "secondary" | "plain";

const LOOKS: Readonly<Record<ButtonKind, { readonly fill: keyof Colors | undefined; readonly ink: keyof Colors }>> = {
  primary: { fill: "accent", ink: "onAccent" },
  secondary: { fill: "inputBackground", ink: "text" },
  plain: { fill: undefined, ink: "accent" },
};

export interface ButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  readonly kind?: ButtonKind;
  readonly isDisabled?: boolean;
  readonly isBusy?: boolean;
}

export function Button({ label, onPress, kind = "primary", isDisabled = false, isBusy = false }: ButtonProps) {
  const { colors } = useTheme();
  const look = LOOKS[kind];
  const isInert = isDisabled || isBusy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isInert, busy: isBusy }}
      disabled={isInert}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: look.fill === undefined ? "transparent" : colors[look.fill], opacity: opacityFor(isDisabled, pressed) },
      ]}
    >
      {isBusy ? (
        <ActivityIndicator color={colors[look.ink]} />
      ) : (
        <Text variant="bodyMedium" color={look.ink}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

function opacityFor(isDisabled: boolean, isPressed: boolean): number {
  if (isDisabled) {
    return 0.45;
  }
  return isPressed ? 0.8 : 1;
}

const styles = StyleSheet.create({
  button: { minHeight: 48, borderRadius: RADIUS.md, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
});
