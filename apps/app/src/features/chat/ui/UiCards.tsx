/**
 * A block's single things: a `Place`, a `Flight` and a `Link`. Each is a flat panel of the block's family, never a verified card: a flight
 * here has no airline disc, no pick, no choose button and no lifted shadow, because it is what the model wrote, not what the pod found.
 *
 *   Place    a quiet card (./answer-card): the clay map, the name, the address (selectable), a note; Open in Maps ↗ as a tinted pill, which
 *            asks first (no map tile is ever loaded: coordinates sent to a tile server would say where the person is going)
 *   Flight   airline and number, the price; departure and arrival times either side of a quiet line, the airports under them. Read-only
 *   Link     the site's letter and domain (taken from the URL, never the title alone), the title, a summary; a tap asks first
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";
import { useLanguageUpdates } from "@/i18n/Provider";
import { LetterDisc, PressableScale, Text } from "@/ui";
import { unbroken } from "../cards/parts";
import { ANSWER_ART } from "./answer-art";
import { useAnswerCard } from "./answer-card";
import { nodeLabel } from "./blocks";
import { LinkedText } from "./LinkedText";
import { PANEL_PAD, UiPanel, usePanelStyle } from "./parts";

const OUT = { ios: "arrow.up.right", android: "north_east", web: "north_east" } as const;
const PLANE = { ios: "airplane", android: "flight", web: "flight" } as const;

export function UiPlace({ name, address, note, onMaps }: { name: string; address: string; note?: string; onMaps: () => void }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  // a quiet card, glass over a picture or the sky (./answer-card)
  const { card } = useAnswerCard();
  return (
    <View style={[...card, styles.placeCard]}>
      <View style={styles.placeHead} accessible accessibilityLabel={nodeLabel({ type: "Place", name, address, note })}>
        <Image source={ANSWER_ART.place} style={styles.placeArt} contentFit="contain" accessible={false} />
        <View style={styles.flex}>
          <Text variant="title.card">{name}</Text>
          <Text variant="footnote" color="secondary" selectable style={styles.tabular}>
            {address}
          </Text>
        </View>
      </View>
      {note ? <LinkedText variant="subheadline">{note}</LinkedText> : null}
      <PressableScale
        onPress={onMaps}
        haptic="select"
        accessibilityRole="link"
        accessibilityLabel={t`Open ${name} in Maps`}
        accessibilityHint={t`Shows the link before it opens`}
        containerStyle={styles.mapsWrap}
        // the tint is the words' own colour, faint: a button on the plain card, the glass and every tone of the sky alike (the Heads-up's)
        style={[styles.maps, { backgroundColor: atAlpha(colors.text.primary, isDark ? 0.12 : 0.07) }]}
      >
        <Text variant="button.quiet">
          <Trans>Open in Maps</Trans>
        </Text>
        <SymbolView name={OUT} size={13} weight="semibold" tintColor={colors.text.secondary} />
      </PressableScale>
    </View>
  );
}

type FlightProps = { airline: string; number: string; from: string; to: string; departs: string; arrives: string; price?: string };

export function UiFlight(props: FlightProps) {
  const { colors } = useTheme();
  const { airline, number, from, to, departs, arrives, price } = props;
  return (
    <UiPanel accessible accessibilityLabel={nodeLabel({ type: "Flight", ...props })} style={styles.flight}>
      <View style={styles.flightHead}>
        <Text variant="footnote" color="secondary" style={styles.flex}>
          {unbroken(`${airline} · ${number}`)}
        </Text>
        {price ? (
          <Text variant="headline" style={styles.tabular}>
            {price}
          </Text>
        ) : null}
      </View>
      <View style={styles.legs}>
        <View style={styles.end}>
          <Text variant="title.2" style={[styles.tabular, styles.time]}>
            {departs}
          </Text>
          <Text variant="footnote" color="secondary">
            {from}
          </Text>
        </View>
        <View style={styles.path}>
          <View style={[styles.rule, { backgroundColor: colors.border.default }]} />
          <SymbolView name={PLANE} size={14} weight="medium" tintColor={colors.text.tertiary} style={styles.plane} />
          <View style={[styles.rule, { backgroundColor: colors.border.default }]} />
        </View>
        <View style={[styles.end, styles.endRight]}>
          <Text variant="title.2" align="right" style={[styles.tabular, styles.time]}>
            {arrives}
          </Text>
          <Text variant="footnote" color="secondary" align="right">
            {to}
          </Text>
        </View>
      </View>
    </UiPanel>
  );
}

export function UiLink({ url, host, title, summary, onOpen }: { url: string; host: string; title: string; summary?: string; onOpen: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const panel = usePanelStyle();
  const site = host.replace(/^www\./, "");
  return (
    <PressableScale
      onPress={onOpen}
      haptic="select"
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={nodeLabel({ type: "Link", url, host, title, summary })}
      accessibilityHint={t`Shows the link before it opens`}
      style={[panel, styles.link]}
    >
      <View style={styles.site}>
        <LetterDisc domain={site} size={16} />
        <Text variant="caption" color="tertiary" numberOfLines={1} style={styles.flex}>
          {site}
        </Text>
        <SymbolView name={OUT} size={12} weight="semibold" tintColor={colors.text.tertiary} />
      </View>
      <Text variant="subheadline.strong">{title}</Text>
      {summary ? (
        <Text variant="footnote" color="secondary">
          {summary}
        </Text>
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  placeCard: { alignSelf: "stretch", paddingTop: 14, paddingHorizontal: 16, paddingBottom: 16, gap: 10 },
  placeHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  placeArt: { width: 40, height: 40 },
  mapsWrap: { alignSelf: "flex-start", marginTop: 2 },
  maps: { minHeight: 44, borderRadius: 999, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 6 },
  flight: { gap: 10 },
  flightHead: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  legs: { flexDirection: "row", alignItems: "center", gap: 12 },
  end: { minWidth: 0 },
  endRight: { alignItems: "flex-end" },
  time: { letterSpacing: Platform.OS === "web" ? -0.4 : -0.35 },
  path: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 18 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth * 2, borderRadius: 1 },
  plane: { width: 14, height: 14 },
  link: { paddingHorizontal: PANEL_PAD, paddingVertical: 14, gap: 4 },
  site: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 },
});
