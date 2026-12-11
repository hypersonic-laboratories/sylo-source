/**
 * A word's width (pt) in the system sans, as the globe's canvas sets it (Skia's system font on iOS and
 * Android), so a name is centred by its real width and a card fits its words. The web twin measures
 * with the browser's canvas.
 *
 *   measureText('Your partner', 12, '400')   // 71.2
 */
import { matchFont, type SkFont } from "@shopify/react-native-skia";

import { NATIVE_FONT } from "./font";

const fonts = new Map<string, SkFont>();

export function measureText(text: string, size: number, weight: "400" | "500" | "600"): number {
  const key = `${size}|${weight}`;
  let font = fonts.get(key);
  if (!font) {
    font = matchFont({ fontFamily: NATIVE_FONT, fontSize: size, fontWeight: weight });
    fonts.set(key, font);
  }
  return Math.ceil(font.measureText(text).width);
}
