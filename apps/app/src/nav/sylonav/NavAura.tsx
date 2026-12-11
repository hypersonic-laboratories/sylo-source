/**
 * NavAura (Android + web, Chat): a faint, still brand wash in the CONTENT layer beneath SyloNav, so the
 * capsule's frost and rim lens have colour to carry. Over flat #0B0B0C every material tier looks the
 * same dead pill (glass over flat #0B0B0C looks dead; glass-heavy screens keep a faint
 * wash beneath their chrome). iOS: nothing (the system glass owns that edge). Screens whose text runs
 * under the bar use NavVeil instead (veil + this wash, ABOVE the page); Chat keeps NavAura beneath its
 * empty state, and once there's prose the transcript's own fade under the composer covers the bar zone.
 *
 *   <NavAura height={insets.bottom + 120} />   // absolute, bottom, behind the page (no touches)
 *
 * The wash colours are Sylo Light's (sky · lilac · coral, the Today wash), left to right, fading up
 * into the canvas; alphas are the section wash's, a step up in dark where the canvas swallows them.
 * Still (no loop: tabs are 100+/day), drawn with gradients (native views, so Android's blur sees it).
 */
import { LinearGradient } from "expo-linear-gradient";
import { Platform, StyleSheet, View } from "react-native";

import { syloLight, useTheme, withAlpha } from "@/design";

const ALPHA = { light: [0.14, 0.2, 0.1], dark: [0.16, 0.13, 0.11] } as const;

export function NavAura({ height }: { height: number }) {
  const { colors, scheme, sky: onBackground } = useTheme();
  // over a background (the Sylo sky, a person's picture) there is no wash: the background is the colour the glass carries, and the wash's fade into
  // the page is made of the page's colour, which is none there, so the wash stood as a tinted band with a hard top edge across the page
  if (Platform.OS === "ios" || onBackground) return null;
  const a = ALPHA[scheme];
  const [sky, lilac, coral] = syloLight.washColors;
  const canvas = colors.bg.canvas;
  return (
    <View pointerEvents="none" aria-hidden style={[styles.aura, { height }]}>
      <LinearGradient
        colors={[withAlpha(sky, a[0]), withAlpha(lilac, a[1]), withAlpha(coral, a[2])]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      {/* the wash rises from the bottom edge and is gone by the top of the zone. The fade starts a point above the tint: on the
          same edge, the two layers' antialiased rows let the tint through, a light hairline across the page at the zone's top */}
      <LinearGradient colors={[canvas, withAlpha(canvas, 0.55), withAlpha(canvas, 0)]} locations={[0, 0.5, 1]} style={styles.fade} />
    </View>
  );
}

const styles = StyleSheet.create({
  aura: { position: "absolute", start: 0, end: 0, bottom: 0 },
  fade: { position: "absolute", start: 0, end: 0, bottom: 0, top: -1 },
});
