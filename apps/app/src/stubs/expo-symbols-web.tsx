/**
 * The web build's SymbolView (metro.config.js hands the web every `import "expo-symbols"` to this file; the phones keep the package's own).
 *
 * The package's draws an empty box until its effect has loaded the icon font, so the first frame of every icon (the sidebar's gear, search and compose,
 * a pin mark, the rail's glyphs) was blank and filled in a frame or more later, even with the font already in the browser. This one is the same view
 * (same font, same glyphs, same box) that asks the font cache first: with the font loaded (nav/chrome-ready.web.ts holds the app's first screen until it
 * is) a symbol draws its glyph in the frame it mounts.
 */
import { type FontSource, isLoaded, loadAsync } from "expo-font";
import { type JSX, useEffect, useState } from "react";
import { type StyleProp, Text, View, type ViewStyle } from "react-native";

// the cut font's own icons and their characters (scripts/subset-fonts.py), not the package's table of all ~3,700 (79 KB in the chunk every page loads)
import kept from "../../assets/fonts/material-symbols-glyphs.json";
import { MaterialSymbols_400Regular } from "./material-symbols-web";

/** The family the package names its regular weight by (build/android/weights/regular). */
export const SYMBOL_FONT = "MaterialSymbols_400Regular";

/** What the package's `SymbolView` takes of this app's uses on the web. */
export interface SymbolViewProps {
  name: string | { ios?: string; android?: string; web?: string };
  size?: number;
  weight?: unknown;
  tintColor?: string | number;
  style?: StyleProp<ViewStyle>;
  fallback?: JSX.Element;
  [rest: string]: unknown;
}

const glyph = (name: string): string | null => {
  const code = (kept as Record<string, number>)[name];
  return code === undefined ? null : String.fromCharCode(code);
};

/** Starts loading the icon font; the one call the app's first screen and every symbol share (expo-font keeps the one promise). */
export function loadSymbolFont(testName?: string | null): Promise<void> {
  const testString = testName ? (glyph(testName) ?? undefined) : undefined;
  return loadAsync({ [SYMBOL_FONT]: { uri: MaterialSymbols_400Regular, testString } as FontSource }).then(
    () => undefined,
    () => undefined,
  );
}

export function SymbolView(props: SymbolViewProps): JSX.Element {
  const name = typeof props.name === "object" ? (props.name.web ?? null) : null;
  // the font is already in when the app held its first screen for it: the glyph draws in this frame, not after an effect
  const [loaded, setLoaded] = useState(() => isLoaded(SYMBOL_FONT));
  useEffect(() => {
    if (loaded) return;
    void loadSymbolFont(name).then(() => setLoaded(isLoaded(SYMBOL_FONT)));
  }, [loaded, name]);
  if (!name) return <>{props.fallback}</>;
  const size = props.size ?? 24;
  const box = [{ width: size, height: size }, props.style];
  if (!loaded) return <View style={box} />;
  return (
    <View style={box}>
      <Text
        allowFontScaling={false}
        style={{ fontFamily: SYMBOL_FONT, color: (props.tintColor as string | undefined) ?? "#7d9bd4", fontSize: size, lineHeight: size }}
      >
        {glyph(name)}
      </Text>
    </View>
  );
}
