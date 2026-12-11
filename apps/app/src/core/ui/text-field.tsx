import { StyleSheet, TextInput, type TextInputProps } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { FONTS, RADIUS, SPACE, TYPE } from "../theme/tokens.ts";

export type TextFieldProps = Omit<TextInputProps, "style" | "placeholderTextColor">;

export function TextField(props: TextFieldProps) {
  const { colors } = useTheme();
  return (
    <TextInput
      {...props}
      placeholderTextColor={colors.faint}
      style={[styles.field, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.border }]}
    />
  );
}

const styles = StyleSheet.create({
  field: { minHeight: 48, borderRadius: RADIUS.md, borderWidth: 1, paddingHorizontal: SPACE.lg, fontFamily: FONTS.regular, fontSize: TYPE.input.fontSize },
});
