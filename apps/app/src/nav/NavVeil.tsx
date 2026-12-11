/**
 * NavVeil: the content layer under the bottom nav, drawn ABOVE the page so page text fades out before
 * it reaches the bar. Place it after the page (it takes no touches):
 *
 *   <View style={{ flex: 1 }}>{page}<NavVeil bottom={useSafeAreaInsets().bottom} /></View>
 *
 * `bottom` is the safe-area bottom inside a tab, which is the whole nav stack (bar + accessory) under
 * the iOS system bar and SyloNav alike; under 80 nothing floats there (no accessory on iOS; the web
 * rail ≥ 600), so nothing is drawn.
 *
 * - iOS: a still canvas veil under the presence accessory. UIKit's soft bottom edge is weakest at its
 *   top, where the accessory sits, and the clear glass bent page text into our status line ("Reading
 *   opentable.com… finished, so"). It dims what passes under the accessory by ~80% (dim
 *   under clear glass over busy content) and leaves the bar's own edge to UIKit.
 * - Android + web: the same veil, a touch deeper where SyloNav's pills leave a gap (VEIL_SYLONAV), so
 *   no text reads between or around them, plus Sylo Light's wash on top of it (sky · lilac · coral
 *   rising from the bottom edge), so the frost and the rim lens still carry colour (glass
 *   over flat #0B0B0C looks dead). One still view with CSS gradients (React Native draws them
 *   natively): the wash is three bottom-anchored radial blobs, so it fades up and out with no edge and
 *   no opaque cover, and the glass samples it.
 */
import { LinearGradient } from "expo-linear-gradient";
import { Platform, StyleSheet, View } from "react-native";

import { syloLight, useTheme, withAlpha } from "@/design";
import { useDrawnPhoto } from "@/design/drawn-photo";
import { skyColorAt } from "@/design/sky";
import { useSky } from "@/design/sky-store";
import { useBackdropSize } from "@/ui/backdrop-size";

/** pt the veil starts above the stack, so the dim arrives before the glass does. */
const VEIL_LEAD = 28;
/** Canvas alpha where the stack begins and at the bottom edge (iOS: tuned under the system accessory). */
const VEIL = { top: 0.8, bottom: 0.9 } as const;
/**
 * Android + web: SyloNav's pills float with a gap between them (and margins round them), where page
 * text isn't frosted at all, so the veil reaches 0.9 by `deep` pt into the stack (the accessory's
 * middle, or the capsule's when there's no accessory), where that gap sits, and 0.92 at the bottom.
 */
const VEIL_SYLONAV = { top: 0.8, deep: 24, mid: 0.9, bottom: 0.92 } as const;
/** Wash blob alphas (sky, lilac, coral): the section wash's, a step up in dark where the canvas swallows them. */
const WASH = { light: [0.16, 0.22, 0.12], dark: [0.2, 0.16, 0.13] } as const;

export function NavVeil({ bottom }: { bottom: number }) {
  const { colors, scheme, sky: onSky, background } = useTheme();
  // the height the sky is drawn for (a phone browser's keyboard does not move it: ui/backdrop-size.web.ts)
  const { height: screenH } = useBackdropSize();
  const h = bottom + VEIL_LEAD;
  // on the Sylo sky the veil is the sky itself at the heights it covers, so it hides the page's words under the bar without tinting the glass:
  // one colour from the horizon (the first try) glowed pink behind the bar at dusk
  const skyNow = useSky((st) => (onSky ? st.sky : null));
  // a picture as the background: the veil is the picture's own colour at its foot, as it is the sky's on the sky
  const photoFoot = useDrawnPhoto((p) => (onSky && background === "photo" ? (p?.colors[scheme].bottom ?? null) : null));
  const skyAt = photoFoot
    ? [photoFoot, photoFoot, photoFoot]
    : skyNow
      ? [skyColorAt(skyNow.colors, 1 - h / screenH), skyColorAt(skyNow.colors, 1 - bottom / screenH), skyColorAt(skyNow.colors, 1)]
      : null;
  if (bottom < 80) return null;
  const canvas = colors.bg.canvas;
  if (Platform.OS === "ios") {
    const [top, mid, foot] = skyAt ?? [canvas, canvas, canvas];
    return (
      <LinearGradient
        pointerEvents="none"
        colors={[withAlpha(top, 0), withAlpha(mid, VEIL.top), withAlpha(foot, VEIL.bottom)]}
        locations={[0, VEIL_LEAD / h, 1]}
        style={[styles.veil, { height: h }]}
      />
    );
  }
  const [sky, lilac, coral] = syloLight.washColors;
  const a = WASH[scheme];
  const pct = (pt: number) => `${((pt / h) * 100).toFixed(2)}%`;
  const v = VEIL_SYLONAV;
  // CSS order: the first layer paints on top, so the wash sits over the veil
  const backgroundImage = [
    `radial-gradient(ellipse 70% 85% at 10% 100%, ${withAlpha(sky, a[0])} 0%, ${withAlpha(sky, 0)} 100%)`,
    `radial-gradient(ellipse 60% 80% at 50% 100%, ${withAlpha(lilac, a[1])} 0%, ${withAlpha(lilac, 0)} 100%)`,
    `radial-gradient(ellipse 70% 85% at 90% 100%, ${withAlpha(coral, a[2])} 0%, ${withAlpha(coral, 0)} 100%)`,
    `linear-gradient(to bottom, ${withAlpha(canvas, 0)} 0%, ${withAlpha(canvas, v.top)} ${pct(VEIL_LEAD)}, ${withAlpha(canvas, v.mid)} ${pct(VEIL_LEAD + v.deep)}, ${withAlpha(canvas, v.bottom)} 100%)`,
  ].join(", ");
  return <View pointerEvents="none" aria-hidden style={[styles.veil, { height: h, backgroundImage }]} />;
}

const styles = StyleSheet.create({
  veil: { position: "absolute", start: 0, end: 0, bottom: 0 },
});
