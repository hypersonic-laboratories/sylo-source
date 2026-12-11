/**
 * A kind's glyph at a size, in a colour: the SF Symbol on iOS and the Material Symbol on Android and the web, except a kind whose glyph is one of
 * Sylo's own, drawn from its path with react-native-svg so every platform shows the same shape (a work, a book, wears the open book).
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Platform } from "react-native";
import Svg, { Path } from "react-native-svg";

import { NAV_GLYPH_VIEWBOX } from "@/design/glyphs/sylo-nav";

import { KIND_GLYPH } from "./palette";
import type { Kind } from "./types";

export function KindSymbol({ kind, size, color }: { kind: Kind; size: number; color: string }) {
  const glyph = KIND_GLYPH[kind];
  if (glyph.drawn !== undefined) {
    // the drawn glyphs fill their 24-unit box edge to edge, as the symbols' ink sits inside theirs: a touch larger keeps the optical size level
    const drawn = Math.round(size * 1.1);
    return (
      <Svg width={drawn} height={drawn} viewBox={NAV_GLYPH_VIEWBOX}>
        <Path d={glyph.drawn} fill={color} />
      </Svg>
    );
  }
  const optical = glyph.optical !== undefined && Platform.OS === "ios" ? glyph.optical : 1;
  return (
    <SymbolView
      name={{ ios: glyph.ios, android: glyph.material, web: glyph.material } as SymbolViewProps["name"]}
      size={Math.round(size * optical)}
      weight={optical > 1 ? "bold" : "semibold"}
      tintColor={color}
    />
  );
}
