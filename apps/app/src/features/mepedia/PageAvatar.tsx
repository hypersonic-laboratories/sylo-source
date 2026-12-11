/**
 * PageAvatar: a page's disc, everywhere it appears (the map, the index, a page's head, a link).
 *
 *   (📷) a page with a picture from memory: the picture, ringed in its kind's colour (the site's
 *        graph draws portraits the same way, so the kind still reads)
 *   (M)  a person without one: their initial in the kind's colour on its tint
 *   (⌖)  anything else: the kind's glyph (mappin, calendar, briefcase…) on its tint
 *   (◉)  you: your glyph, white on blue (blue is you, the colour of your own
 *        messages; Sylo Light marks presence and choice only, so it never rings a page)
 *   (🦔) your Sylo's own page: its creature as the chat shows it (SyloPresence), always the look you have chosen
 *   (◯)  any other page with a picture you gave it (./pictures): that, ringed in the page's colour, in place of the mark above
 *
 * The tint, not a solid fill, so twenty discs read calm (the palette is kept for
 * fills and dots; Sylo is pastel, so the hue goes into the mark and a thin wash). `strong` is the
 * picked state on the map: the solid hue with a white or ink mark, whichever reads better on it. Decorative for VoiceOver: the row or
 * node around it says the name.
 */
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { useTheme, type ViewStyleProp, withAlpha } from "@/design";
import { SyloPresence } from "@/presence";
import { Text } from "@/ui";
import { KindSymbol } from "./KindSymbol";
import type { PageEntry } from "./pages/source";
import { kindColor, kindInk, kindMarkOnSolid, kindTint } from "./palette";
import { pictureKey, usePagePicture } from "./pictures";
import { YOU } from "./types";

export type PageAvatarProps = {
  page: Pick<PageEntry, "id" | "kind" | "name" | "photo" | "serverId"> & { own?: "sylo" };
  size?: number;
  /** The picked state: the solid hue, its mark white or ink (kindMarkOnSolid). */
  strong?: boolean;
  /** You only: the "you are here" halo (the map's centre). */
  halo?: boolean;
  style?: ViewStyleProp;
};

export function PageAvatar({ page, size = 40, strong = false, halo = false, style }: PageAvatarProps) {
  const { scheme, colors } = useTheme();
  const picture = usePagePicture(pictureKey(page));
  const hue = page.id === YOU ? colors.bubble.meBg : kindColor(page.kind, scheme);
  if (picture !== undefined && page.own !== "sylo") {
    // the person's own picture: ringed in the page's colour as a picture from memory is, and never tinted
    const ring = strong ? Math.max(2.5, size / 16) : 1.5;
    return (
      <View
        style={[
          styles.disc,
          { width: size, height: size, borderRadius: size / 2, borderWidth: ring, borderColor: hue, overflow: "hidden" },
          halo && haloOf(colors.accent.solid, size),
          style,
        ]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <Image
          source={{ uri: picture }}
          style={{ width: size - ring * 2, height: size - ring * 2, borderRadius: size / 2 }}
          contentFit="cover"
          transition={0}
        />
      </View>
    );
  }
  if (page.id === YOU) return <YouAvatar size={size} halo={halo} style={style} />;
  if (page.own === "sylo") {
    // the same creature the chat header shows, as it is chosen now: the look comes from the store, so a change redraws it here
    return <SyloPresence size={size} mood="idle" live={false} moving={false} glow={false} ring="none" accessibilityLabel="" style={style} />;
  }
  if (page.photo) {
    // the ring carries the kind (and the pick, thicker); the picture never takes a tint
    const ring = strong ? Math.max(2.5, size / 16) : 1.5;
    return (
      <View
        style={[styles.disc, { width: size, height: size, borderRadius: size / 2, borderWidth: ring, borderColor: hue, overflow: "hidden" }, style]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <Image source={page.photo.file} style={{ width: size - ring * 2, height: size - ring * 2, borderRadius: size / 2 }} contentFit="cover" transition={0} />
      </View>
    );
  }
  const ink = strong ? kindMarkOnSolid(page.kind, scheme) : kindInk(page.kind, scheme);
  return (
    <View
      style={[
        styles.disc,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: strong ? hue : kindTint(page.kind, scheme) },
        // a hairline in the hue keeps a pale disc's edge on white (light) and on the map's lines
        !strong && { boxShadow: `inset 0 0 0 1px ${hue}${scheme === "light" ? "33" : "40"}` },
        style,
      ]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      {page.kind === "person" ? (
        <Text
          variant="headline"
          maxFontSizeMultiplier={1}
          style={{ color: ink, fontSize: Math.round(size * 0.42), lineHeight: Math.round(size * 0.52), fontWeight: "600" }}
        >
          {initial(page.name)}
        </Text>
      ) : (
        <KindSymbol kind={page.kind} size={Math.round(size * 0.46)} color={ink} />
      )}
    </View>
  );
}

/**
 * You: white on your blue (the fill of your own messages). `halo` is the map's "you are here": a
 * still, pale ring of the same blue around the disc, the way a map marks where you stand. Still, so
 * it never competes with the one light.
 */
function haloOf(color: string, size: number) {
  const ring = Math.round(size * 0.16);
  return { boxShadow: `0 0 0 ${ring}px ${withAlpha(color, 0.16)}, 0 0 0 ${ring * 2}px ${withAlpha(color, 0.06)}` };
}

function YouAvatar({ size, halo, style }: { size: number; halo: boolean; style?: ViewStyleProp }) {
  const { colors } = useTheme();
  const ring = Math.round(size * 0.16);
  return (
    <View
      style={[
        styles.disc,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.bubble.meBg },
        halo && { boxShadow: `0 0 0 ${ring}px ${withAlpha(colors.accent.solid, 0.16)}, 0 0 0 ${ring * 2}px ${withAlpha(colors.accent.solid, 0.06)}` },
        style,
      ]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <SymbolView
        name={{ ios: "person.fill", android: "person", web: "person" }}
        size={Math.round(size * 0.44)}
        weight="semibold"
        tintColor={colors.bubble.meText}
      />
    </View>
  );
}

/** "Maya" → "M"; "Bloor Dental" → "B" (the first letter, as a person would draw it). */
function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

const styles = StyleSheet.create({
  // decorative and never the target: on the web a picture is an <img> the browser would start
  // dragging (it cancelled the map's own drag of a globe mid-move); the row or globe around it takes the press
  disc: { alignItems: "center", justifyContent: "center", borderCurve: "continuous", pointerEvents: "none" },
});
