/**
 * The pieces a brief card is made of (./UiBrief): the kind glyphs, the theme chip, the item cards, the hourly strip. All of it sits on the card's sky,
 * so its ink is white with a soft shadow and its panels are dark glass that wear their kind's colour.
 */
import { t } from "@lingui/core/macro";
import type { BriefCondition, BriefKind, BriefMotif, BriefSource, UiBriefHour, UiBriefTheme } from "@sylo/protocol/client/ui";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, G, Path } from "react-native-svg";
import { SidewaysScroll } from "@/features/chat/SidewaysScroll";
import { logoOf } from "@/features/onboarding/connect/logos";
import { Text } from "@/ui";
import { KIND_ART } from "./brief-art";
import { degrees, isNightHour, itemWords } from "./brief-logic";
import type { SourceApp } from "./brief-marks";

export const INK = { color: "#fff", textShadowColor: "rgba(8,20,48,0.45)", textShadowRadius: 5, textShadowOffset: { width: 0, height: 1 } } as const;
/** Digits of equal width, for numbers that change or line up in a row: temperatures, hours, days, rain chances. */
export const TABULAR = { fontVariant: ["tabular-nums"] } as { fontVariant: ["tabular-nums"] };
export const GLASS = "rgba(10,20,40,0.52)";
export const CARD_PAD = 18;
export const RAIN_BLUE = "#9FD4FF";
/** An hour's chance of rain is shown from this (%). */
const RAIN_SHOWN = 30;

/** Where Sylo learned an item, in the words the person would use. */
export const sourceLabel = (source: BriefSource): string => (source === "email" ? t`From your mail` : source === "calendar" ? t`Calendar` : t`Tracked`);

/** The same, naming the app when the card knows it ("From Gmail"): what a screen reader hears for the mark. */
export function sourceWords(source: BriefSource, app: SourceApp | undefined): string {
  if (app === undefined) return sourceLabel(source);
  const { name } = app;
  return t`From ${name}`;
}

/** An item's clay picture, in points: the size its coloured disc was, and a little more, since a picture has no plate around it. */
const ART = 36;

/** The mark's size: the app's logo on its small light plate, or the plain glyph where the app isn't known. */
const MARK = 18;
const MARK_LOGO = 12;

/**
 * Where an item came from, as one small mark at its bottom right corner: the app's own logo where the card knows it (./brief-marks.ts), else the plain
 * mail or calendar glyph. Its words are the item's (`sourceWords` in its spoken label), so the mark itself is not read.
 */
function SourceMark({ source, app }: { source: BriefSource; app: SourceApp | undefined }) {
  const logo = app === undefined ? undefined : logoOf(app.provider);
  if (logo !== undefined) {
    return (
      <View style={styles.markPlate} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Image source={logo.source} style={logo.bleed ? styles.markBleed : styles.markLogo} contentFit="contain" />
      </View>
    );
  }
  return (
    <View style={styles.markGlyph} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <SymbolView
        name={source === "calendar" ? { ios: "calendar", android: "calendar_today", web: "calendar_today" } : { ios: "envelope", android: "mail", web: "mail" }}
        size={14}
        weight="medium"
        tintColor="#fff"
      />
    </View>
  );
}

/** A kind's clay picture (./brief-art): an item's lead, and the week's rows. Decorative: the item's words say what it is. */
export function KindArt({ kind, size }: { kind: BriefKind; size: number }) {
  return <Image source={KIND_ART[kind]} style={{ width: size, height: size }} contentFit="contain" accessible={false} />;
}

const CLOUD = "M9 21a5 5 0 0 1 .6-9.9A7 7 0 0 1 23 12.5 4.3 4.3 0 0 1 22.5 21z";

/** A small weather glyph drawn in code, in one colour. */
export function SkyGlyph({ condition, size = 28, night = false }: { condition: BriefCondition; size?: number; night?: boolean }) {
  const wet = condition === "drizzle" || condition === "rain" || condition === "showers";
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {condition === "clear" && night ? <Path d="M22 20.5A9 9 0 0 1 11.5 10a9 9 0 1 0 10.5 10.5z" /> : null}
      {condition === "clear" && !night ? (
        <G>
          <Circle cx={16} cy={16} r={5.5} />
          <Path d="M16 4v3 M16 25v3 M4 16h3 M25 16h3 M7.5 7.5l2.1 2.1 M22.4 22.4l2.1 2.1 M24.5 7.5l-2.1 2.1 M9.6 22.4l-2.1 2.1" />
        </G>
      ) : null}
      {condition === "partly" ? (
        <G>
          <Circle cx={11} cy={11} r={4} />
          <Path d="M11 3v1.5 M3 11h1.5 M5.3 5.3l1 1 M16.7 5.3l-1 1" />
          <Path d="M12 27a4.5 4.5 0 0 1 .3-9A6 6 0 0 1 24 19.5 3.8 3.8 0 0 1 23.5 27z" />
        </G>
      ) : null}
      {condition === "cloudy" ? <Path d={CLOUD} /> : null}
      {wet ? (
        <G>
          <Path d={CLOUD} />
          <Path d={condition === "drizzle" ? "M12 25l-.8 2 M20 25l-.8 2" : "M11 25l-1 3 M16 25l-1 3 M21 25l-1 3"} />
        </G>
      ) : null}
      {condition === "storm" ? (
        <G>
          <Path d={CLOUD} />
          <Path d="M17 22l-3 4h4l-2 4" />
        </G>
      ) : null}
      {condition === "snow" ? (
        <G>
          <Path d={CLOUD} />
          <Path d="M11 25.5h.01 M16 27h.01 M21 25.5h.01" strokeWidth={3} />
        </G>
      ) : null}
      {condition === "fog" ? <Path d="M5 11h22 M3 17h22 M7 23h22" /> : null}
      {condition === "wind" ? <Path d="M3 12h15a3.5 3.5 0 1 0-3.5-3.5 M3 18h22a3.5 3.5 0 1 1-3.5 3.5 M3 24h9" /> : null}
    </Svg>
  );
}

const MOTIF: Record<BriefMotif, string> = {
  slow: "M5 9h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5z M17 10h2a2.5 2.5 0 0 1 0 5h-2 M8 3v3 M12 3v3",
  busy: "M13 2 5 14h6l-1 8 8-12h-6z",
  travel: "M2 13 22 4l-9 18-2-8z",
  deadline: "M5 21V4 M5 4h12l-2 4 2 4H5",
  social: "M8 3h8l-1 7a3 3 0 0 1-6 0z M12 13v8 M8 21h8",
};

/** The theme of the day, week or month: a quiet chip, a glyph and a few words. */
export function ThemeChip({ theme }: { theme: UiBriefTheme }) {
  return (
    <View style={styles.chip}>
      <Svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <Path d={MOTIF[theme.motif]} />
      </Svg>
      <Text variant="caption.strong" style={INK}>
        {theme.title}
      </Text>
    </View>
  );
}

/**
 * One thing the person has coming, on the card's frosted glass alone (no coloured edge or wash): its kind's clay picture (./brief-art) at the start, the title on the
 * card's full width with its time at the end of the same line, the detail under it, and where Sylo learned it as one small mark at the bottom right (the
 * app's logo where the card knows it: `app`), on the detail's last line.
 */
export const ItemCard = memo(function ItemCard({
  item,
  app,
}: {
  item: { kind: BriefKind; title: string; detail?: string; time?: string; source?: BriefSource };
  app?: SourceApp | undefined;
}) {
  const mark = item.source === undefined ? null : <SourceMark source={item.source} app={app} />;
  const spoken = item.source === undefined ? itemWords(item) : `${itemWords(item)}, ${sourceWords(item.source, app)}`;
  return (
    <View style={[styles.glass, styles.item]} accessible accessibilityLabel={spoken}>
      <View style={styles.itemArt}>
        <KindArt kind={item.kind} size={ART} />
      </View>
      <View style={styles.itemWords}>
        <View style={styles.itemHead}>
          <Text variant="subheadline.strong" style={[INK, styles.itemTitle]}>
            {item.title}
          </Text>
          {item.time ? (
            <Text variant="footnote" style={[INK, styles.itemTime]}>
              {item.time}
            </Text>
          ) : null}
        </View>
        {item.detail ? (
          <View style={styles.itemFoot}>
            <Text variant="footnote" style={[INK, styles.itemDetail]}>
              {item.detail}
            </Text>
            {mark}
          </View>
        ) : mark ? (
          <View style={styles.itemMarkAlone}>{mark}</View>
        ) : null}
      </View>
    </View>
  );
});

/** The hours from now to midnight, scrolling sideways. The first is now, so it shows the weather's own temperature. */
export const HourStrip = memo(function HourStrip({ hours, night, now }: { hours: readonly UiBriefHour[]; night: boolean; now: number }) {
  // the rain line under the temperatures takes its room only on a day with an hour likely to rain: a dry day's strip ends at its temperatures
  const wet = hours.some((hour) => hour.precip >= RAIN_SHOWN);
  return (
    <SidewaysScroll
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -CARD_PAD }}
      contentContainerStyle={{ paddingHorizontal: CARD_PAD, paddingBottom: 6, gap: 4 }}
    >
      {hours.map((hour, i) => (
        <View key={`${hour.time}${i}`} style={styles.hour}>
          <Text variant="caption2" style={[INK, { opacity: 0.8 }]}>
            {hour.time}
          </Text>
          <SkyGlyph condition={hour.condition} size={20} night={night || isNightHour(hour.time)} />
          <Text variant="footnote" style={[INK, TABULAR, { fontWeight: "600" }]}>
            {degrees(i === 0 ? now : hour.temp)}
          </Text>
          {wet ? (
            <Text variant="caption2" style={[INK, TABULAR, { height: 14, color: RAIN_BLUE, opacity: hour.precip >= RAIN_SHOWN ? 1 : 0 }]}>
              {hour.precip}%
            </Text>
          ) : null}
        </View>
      ))}
    </SidewaysScroll>
  );
});

export const styles = StyleSheet.create({
  chip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
    paddingLeft: 8,
    paddingRight: 11,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.18)",
  },
  glass: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 18,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.16)",
    backgroundColor: GLASS,
  },
  // an item's picture sits on its title's line, not in the middle of a long one
  item: { alignItems: "flex-start", gap: 12 },
  itemArt: { width: ART, height: ART, marginTop: -2 },
  itemWords: { flex: 1, gap: 2 },
  itemHead: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  itemTitle: { flex: 1 },
  itemTime: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  // the detail and the mark share the last line: the mark sits on the detail's last line, at the card's end
  itemFoot: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  itemDetail: { flex: 1, opacity: 0.8 },
  itemMarkAlone: { alignSelf: "flex-end", marginTop: 2 },
  markPlate: {
    width: MARK,
    height: MARK,
    borderRadius: 5,
    backgroundColor: "rgba(255,255,255,0.92)",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  markLogo: { width: MARK_LOGO, height: MARK_LOGO },
  markBleed: { width: MARK, height: MARK },
  markGlyph: { width: MARK, height: MARK, alignItems: "center", justifyContent: "center", opacity: 0.6 },
  disc: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  hour: { width: 52, alignItems: "center", gap: 3 },
});
