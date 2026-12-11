/**
 * /lab — dev-only FX & component lab. Query params:
 *   section = index | tokens | type | ui | fx | presence | avatars | filmed | bots | nav | icons | flights | stickers | genui | matters (default index)
 *   flightcard = classic | pass | timeline | editorial | compact (flights: the design under review)
 *   mood    = idle | listening | working | needsYou | guard | pleased | sealed | offline (presence)
 *   size    = hero presence diameter (default 160)
 *   live=1  = live clips in the presence grid (hero is always live)
 *   autoplay=1 = run the section's script (moods cycle, logo opens/closes, text replays)
 *   rm=1 / rt=1 = force Reduce Motion / Reduce Transparency
 *   y       = initial scroll offset (headless screenshots of long sections)
 *   only    = one block of the section alone, without the lab's head (ui: button, button-states, icon-buttons, code, slide, swap,
 *             toast, discs, clay-objects, swipe, field, glass, clay, press, brand · fx: sky, logo, reveal,
 *             shimmer, beam, beam-tall, status, steps, ink, rolling, pulse, typing, streaming, shield)
 *   tour=1 | <ms> = scroll one screen at a time, every 3 s (or every <ms>) from 2.5 s after mount
 *             (one launch, many shots)
 *   look=rt | clear = set the persisted Look → Reduce transparency (then relaunch any route to see it
 *             solid: the headless path to Reduce Transparency on real screens; `clear` turns it off)
 */
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, type ReactElement, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { radius, setA11yOverride, useTheme } from "@/design";
import { NavSection } from "@/dev/lab/NavSection";
import { FXSection, IndexSection, LAB_SECTIONS, type LabSection, PresenceSection, TokensSection, TypeSection, UISection } from "@/dev/lab/sections";
import { setFlightStyle } from "@/features/chat/cards/flight/style";
import type { Mood } from "@/presence";
import { useLook } from "@/state/look";
import { PressableScale, Text } from "@/ui";

// why a guarded require: /lab is a route, so it is bundled in release builds (it only redirects at
// runtime). IconsSection pulls in the review glyph sets (src/dev/nav-iconsets.ts); Metro folds
// __DEV__ before collecting dependencies, so this keeps them out of release bundles.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const IconsSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/IconsSection").IconsSection : () => null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AvatarSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/AvatarSection").AvatarSection : () => null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FlightsSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/FlightsSection").FlightsSection : () => null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FilmedSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/FilmedSection").FilmedSection : () => null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const BotsSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/BotsSection").BotsSection : () => null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MattersSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/MattersSection").MattersSection : () => null;
const GenuiSection: (p: { only?: string; autoplay: boolean }) => ReactElement | null = __DEV__ ? require("@/dev/lab/GenuiSection").GenuiSection : () => null;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const StickersSection: () => ReactElement | null = __DEV__ ? require("@/dev/lab/StickersSection").StickersSection : () => null;

/** The gallery is a dev tool: a release bundle has no `/lab` (release.ts: dev-only routes stay dev-only). */
export default function LabRoute() {
  return __DEV__ ? <Lab /> : <Redirect href="/" />;
}

function Lab() {
  const params = useLocalSearchParams<{
    section?: string;
    mood?: string;
    size?: string;
    live?: string;
    autoplay?: string;
    rm?: string;
    rt?: string;
    y?: string;
    flightcard?: string;
    only?: string;
    tour?: string;
    look?: string;
  }>();
  // dev: the flight card design under review (`&flightcard=`), set before the first card draws
  useState(() => setFlightStyle(params.flightcard));
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const section = (LAB_SECTIONS as readonly string[]).includes(params.section ?? "") ? (params.section as LabSection) : "index";
  const autoplay = params.autoplay === "1";

  useEffect(() => {
    if (!__DEV__) return;
    setA11yOverride({ reduceMotion: params.rm === "1" ? true : null, reduceTransparency: params.rt === "1" ? true : null });
  }, [params.rm, params.rt]);

  useEffect(() => {
    if (!__DEV__ || (params.look !== "rt" && params.look !== "clear")) return;
    useLook.getState().set({ reduceTransparency: params.look === "rt" });
  }, [params.look]);

  useEffect(() => {
    const y = Number(params.y ?? 0);
    if (y > 0) {
      const t = setTimeout(() => scroll.current?.scrollTo({ y, animated: false }), 300);
      return () => clearTimeout(t);
    }
  }, [params.y, section]);

  // `tour=1`: one screen at a time (less the overlap a reader needs), so one launch yields every shot
  const { height } = useWindowDimensions();
  useEffect(() => {
    if (!__DEV__ || !params.tour) return;
    const every = Number(params.tour) >= 1000 ? Number(params.tour) : 3000;
    const step = height - insets.top - 120;
    const ts = Array.from({ length: 12 }, (_, k) => setTimeout(() => scroll.current?.scrollTo({ y: step * (k + 1), animated: false }), 2500 + k * every));
    return () => ts.forEach(clearTimeout);
  }, [params.tour, section, height, insets.top]);

  if (!__DEV__) return <Redirect href="/" />;

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      <ScrollView ref={scroll} contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 40, paddingHorizontal: 16 }}>
        {/* `only`: the block alone at the top, so a shot at AX5 or under a setting shows it, not the lab's head */}
        {params.only ? null : (
          <>
            <View style={styles.head}>
              <Text variant="title.large" accessibilityRole="header">
                Lab
              </Text>
              <Text variant="footnote" color="tertiary">
                Every primitive, both themes. Dev builds only.
              </Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
              {LAB_SECTIONS.map((s) => {
                const on = s === section;
                return (
                  <PressableScale
                    key={s}
                    onPress={() => router.setParams({ section: s })}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={s}
                    style={[styles.tab, { backgroundColor: on ? colors.bg.inverse : colors.bg.sunken }]}
                  >
                    <Text variant="subheadline.strong" style={{ color: on ? colors.text.inverse : colors.text.secondary }}>
                      {s}
                    </Text>
                  </PressableScale>
                );
              })}
            </ScrollView>
          </>
        )}
        {section === "index" ? <IndexSection /> : null}
        {section === "tokens" ? <TokensSection /> : null}
        {section === "type" ? <TypeSection /> : null}
        {section === "ui" ? <UISection only={params.only} autoplay={autoplay} /> : null}
        {section === "fx" ? <FXSection autoplay={autoplay} only={params.only} /> : null}
        {section === "nav" ? <NavSection /> : null}
        {section === "icons" ? <IconsSection /> : null}
        {section === "flights" ? <FlightsSection /> : null}
        {section === "avatars" ? <AvatarSection /> : null}
        {section === "filmed" ? <FilmedSection /> : null}
        {section === "bots" ? <BotsSection /> : null}
        {section === "stickers" ? <StickersSection /> : null}
        {section === "matters" ? <MattersSection /> : null}
        {section === "genui" ? <GenuiSection only={params.only} autoplay={autoplay} /> : null}
        {section === "presence" ? (
          <PresenceSection autoplay={autoplay} mood={params.mood as Mood | undefined} size={Number(params.size ?? 160)} live={params.live === "1"} />
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { gap: 4, paddingBottom: 12 },
  // 8 above and below: the web focus ring (3 pt, 2 pt out) stays inside the scroller's clip
  tabs: { gap: 8, paddingVertical: 8 },
  // minHeight: the chip grows with its label at accessibility sizes instead of clipping it
  tab: { borderRadius: radius.full, paddingHorizontal: 14, minHeight: 36, justifyContent: "center", borderCurve: "continuous" },
});
