/**
 * The web build's icon font (metro.config.js aliases expo-symbols' import of @expo-google-fonts/material-symbols/400Regular to this).
 *
 * The package's font holds ~3,700 icons in 966 KB; this one holds the icons src names, as woff2 (scripts/subset-fonts.py cuts it
 * and scripts/subset-fonts.test.ts fails when a screen names an icon it lacks). Android and iOS keep the full font.
 */
import font from "../../assets/fonts/MaterialSymbols-subset.woff2";

export const MaterialSymbols_400Regular = font;
