import { DarkTheme, DefaultTheme, type Theme as NavigationTheme } from "@react-navigation/native";
import { COLORS, FONTS, type Scheme } from "../theme/tokens.ts";

/** React Navigation's theme from ours, so its containers and headers paint the same ground and type. */
export function navigationTheme(scheme: Scheme): NavigationTheme {
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const colors = COLORS[scheme];
  return {
    ...base,
    colors: { ...base.colors, primary: colors.accent, background: colors.background, card: colors.surface, text: colors.text, border: colors.border },
    fonts: {
      regular: { fontFamily: FONTS.regular, fontWeight: "400" },
      medium: { fontFamily: FONTS.medium, fontWeight: "500" },
      bold: { fontFamily: FONTS.semibold, fontWeight: "600" },
      heavy: { fontFamily: FONTS.semibold, fontWeight: "600" },
    },
  };
}
