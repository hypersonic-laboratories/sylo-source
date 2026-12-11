import { createContext, type ReactNode, useContext, useMemo } from "react";
import { useColorScheme } from "react-native";
import { COLORS, type Colors, type Scheme, schemeFor } from "./tokens.ts";

export interface Theme {
  readonly scheme: Scheme;
  readonly colors: Colors;
}

const ThemeContext = createContext<Theme>({ scheme: "light", colors: COLORS.light });

/** Paints the app in the scheme it's given, or else the device's, and follows it when it changes. */
export function ThemeProvider({ children, scheme: given }: { readonly children: ReactNode; readonly scheme?: Scheme }) {
  const reported = schemeFor(useColorScheme());
  const scheme = given ?? reported;
  const theme = useMemo(() => ({ scheme, colors: COLORS[scheme] }), [scheme]);
  return <ThemeContext value={theme}>{children}</ThemeContext>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
