/**
 * WeatherCard: the weather for a place and a few days (today, the week, a trip's dates), and one line
 * on what it means for you (the `weather` card). Sylo looked it up; it never waits on you, so it's a card
 * to read (radius 24, no beam) with no action: the founder's rule, an action only if it does
 * something real, and there's nothing here a tap would do that the line doesn't already say.
 *
 *   ╭──────────────────────────────────────────╮
 *   │ Lisbon                                    │  the place
 *   │ This week · 15° to 25°                    │  which days, and their range
 *   │  Today   Mon   Tue   Wed   Thu            │  a column a day: the day,
 *   │   ☀︎      ⛅    ☀︎     🌦    ⛅            │  its sky,
 *   │  24°    23°   25°   21°   22°            │  the high (ink),
 *   │  16°    16°   17°   16°   15°            │  the low (tertiary),
 *   │  0%    10%    0%   70%   20%             │  the chance of rain (in the accent from 40%)
 *   │ ☂ Take an umbrella on Wednesday.          │  what it means for you
 *   │ (i) Forecast from ipma.pt · 9:12 AM       │  where it's from, and when it was read
 *   ╰──────────────────────────────────────────╯
 *
 *   <WeatherCard turn={turn} artifact={forecast} at={at} name="Sylo" />
 *
 * - One day (today) is a single larger row: the sky, the high and low, the day in words, the rain.
 * - From xxxL text the columns turn into rows (a day per line, its words beside it): five columns
 *   can't hold "Today" at that size.
 * - An early forecast (more than a week out) says it can change; nothing pretends to know more.
 * - The sky glyphs are SF Symbols drawn in token colours (sun `warningText`, rain `accent.text`,
 *   cloud `text.tertiary`), each at least 3:1 on the card in both themes; never the multicolour set,
 *   whose yellow sun is 1.5:1 on white. Android and the web draw Material's, in the day's main colour.
 * - VoiceOver reads a day as one line ("Wednesday, showers in the afternoon, high 21, low 16, 70
 *   percent chance of rain"), and the card as one container named for the place and the days.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Platform, StyleSheet, View } from "react-native";
import { typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { WeatherArtifact, WeatherCondition, WeatherDay } from "@/mock/cards/types";
import { LetterDisc, Text } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";
import { useFresh } from "../artifacts/kit";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { unbroken, useFirstLine } from "../parts";
import type { ArtifactCardProps } from "../props";

const NONE = {} as Record<never, ReceiptSpec>;
/** The columns turn into rows from here (as the cards' facts stack, parts' Facts). */
const ROWS_AT = 1.35;
/** From this chance of rain the number takes the accent: worth planning around. */
const WET = 40;

type Sky = { ios: SymbolViewProps["name"]; layers: ("cloud" | "sun" | "rain")[]; main: "cloud" | "sun" | "rain" };

/**
 * Each condition's SF Symbol, its layers' colours (palette order: two at least, as a palette of one
 * fell back to the system blue), and the one colour Material draws it in.
 */
const SKY: Record<WeatherCondition, Sky> = {
  clear: { ios: { ios: "sun.max.fill", android: "sunny", web: "sunny" }, layers: ["sun", "sun"], main: "sun" },
  partly: { ios: { ios: "cloud.sun.fill", android: "partly_cloudy_day", web: "partly_cloudy_day" }, layers: ["cloud", "sun"], main: "sun" },
  cloudy: { ios: { ios: "cloud.fill", android: "cloud", web: "cloud" }, layers: ["cloud", "cloud"], main: "cloud" },
  fog: { ios: { ios: "cloud.fog.fill", android: "foggy", web: "foggy" }, layers: ["cloud", "cloud"], main: "cloud" },
  drizzle: { ios: { ios: "cloud.drizzle.fill", android: "rainy_light", web: "rainy_light" }, layers: ["cloud", "rain"], main: "rain" },
  rain: { ios: { ios: "cloud.rain.fill", android: "rainy", web: "rainy" }, layers: ["cloud", "rain"], main: "rain" },
  showers: { ios: { ios: "cloud.sun.rain.fill", android: "rainy", web: "rainy" }, layers: ["cloud", "sun", "rain"], main: "rain" },
  storm: { ios: { ios: "cloud.bolt.rain.fill", android: "thunderstorm", web: "thunderstorm" }, layers: ["cloud", "rain"], main: "rain" },
  snow: { ios: { ios: "cloud.snow.fill", android: "weather_snowy", web: "weather_snowy" }, layers: ["cloud", "cloud"], main: "cloud" },
  wind: { ios: { ios: "wind", android: "air", web: "air" }, layers: ["cloud", "cloud"], main: "cloud" },
};

const longDay = (day: string): string => {
  switch (day) {
    case "Sun":
      return t`Sunday`;
    case "Mon":
      return t`Monday`;
    case "Tue":
      return t`Tuesday`;
    case "Wed":
      return t`Wednesday`;
    case "Thu":
      return t`Thursday`;
    case "Fri":
      return t`Friday`;
    case "Sat":
      return t`Saturday`;
    default:
      return day;
  }
};

/** A day, said whole: "Wednesday, Oct 14: showers in the afternoon, high 21°, low 16°, 70% chance of rain". */
function spokenDay(d: WeatherDay, unit: string): string {
  return t`${{ day: longDay(d.day) }}, ${{ date: d.date }}: ${{ words: d.words.toLowerCase() }}, high ${{ high: `${d.high}°${unit}` }}, low ${{ low: `${d.low}°${unit}` }}, ${{ rain: d.rain }}% chance of rain`;
}

/** "15° to 25°" across the days shown. */
function range(days: WeatherDay[]): string {
  const lo = Math.min(...days.map((d) => d.low));
  const hi = Math.max(...days.map((d) => d.high));
  return t`${lo}° to ${hi}°`;
}

export function WeatherCard({ artifact: w, at }: ArtifactCardProps<WeatherArtifact>) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fresh = useFresh(at);
  const fontScale = useFontScale();
  const one = w.days.length === 1;
  const rows = !one && fontScale >= ROWS_AT;
  const days = w.days.map((d) => spokenDay(d, w.unit)).join(". ");
  const label = w.advice
    ? t`Weather in ${{ place: w.place }}, ${{ span: w.span.toLowerCase() }}. ${days}. ${{ advice: w.advice }}`
    : t`Weather in ${{ place: w.place }}, ${{ span: w.span.toLowerCase() }}. ${days}.`;

  return (
    <CardShell<never> outcome={null} receipts={NONE} fresh={fresh} shape="card" accessibilityLabel={label}>
      <View style={styles.head} accessible accessibilityRole="header" accessibilityLabel={t`${{ place: w.place }}, ${{ span: w.span }}`}>
        <Text variant="headline" lineBreakStrategyIOS="push-out">
          {w.place}
        </Text>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {unbroken(one ? w.span : `${w.span} · ${range(w.days)}`, true)}
        </Text>
      </View>

      {one ? <Today day={w.days[0]} unit={w.unit} /> : rows ? <DayRows days={w.days} unit={w.unit} /> : <DayColumns days={w.days} unit={w.unit} />}

      {w.advice ? <Advice text={w.advice} days={w.days} /> : null}

      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      <Source w={w} />
    </CardShell>
  );
}

/** A condition's sky, in token colours (palette on iOS; Material in the day's main colour elsewhere). */
function SkyGlyph({ condition, size }: { condition: WeatherCondition; size: number }) {
  const { colors } = useTheme();
  const sky = SKY[condition];
  const tint = { cloud: colors.text.tertiary, sun: colors.status.warningText, rain: colors.accent.text };
  return (
    <SymbolView
      name={sky.ios}
      type="palette"
      colors={sky.layers.map((l) => tint[l])}
      // iOS draws the palette (a tint there would paint every layer one colour); Material has one colour
      tintColor={Platform.OS === "ios" ? undefined : tint[sky.main]}
      size={size}
      style={{ width: size, height: size }}
    />
  );
}

/** The chance of rain: tertiary when it won't matter, the accent once it's worth planning around. */
function Rain({ chance, variant = "caption" }: { chance: number; variant?: "caption" | "footnote" }) {
  const { colors } = useTheme();
  return (
    <Text variant={variant} style={[styles.tabular, styles.strong, { color: chance >= WET ? colors.accent.text : colors.text.tertiary }]}>
      {`${chance}%`}
    </Text>
  );
}

/** A column a day, all on one baseline grid, so highs, lows and the rain line up across. */
function DayColumns({ days, unit }: { days: WeatherDay[]; unit: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.columns}>
      {days.map((d) => (
        <View key={`${d.day}${d.date}`} style={styles.column} accessible accessibilityLabel={spokenDay(d, unit)}>
          <Text variant="caption.strong" maxFontSizeMultiplier={1.3} style={{ color: d.day === "Today" ? colors.text.primary : colors.text.secondary }}>
            {d.day}
          </Text>
          <View style={styles.sky}>
            <SkyGlyph condition={d.condition} size={24} />
          </View>
          <Text variant="subheadline.strong" maxFontSizeMultiplier={1.3} style={styles.tabular}>
            {`${d.high}°`}
          </Text>
          <Text variant="footnote" color="tertiary" maxFontSizeMultiplier={1.3} style={styles.tabular}>
            {`${d.low}°`}
          </Text>
          <View style={styles.rainCell}>
            <SymbolView
              name={{ ios: "drop.fill", android: "water_drop", web: "water_drop" }}
              size={9}
              tintColor={d.rain >= WET ? colors.accent.text : colors.text.tertiary}
              style={styles.drop}
            />
            <Rain chance={d.rain} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** At the largest text sizes: a day per row, its words beside it (they wrap; nothing is cut). */
function DayRows({ days, unit }: { days: WeatherDay[]; unit: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.rows}>
      {days.map((d, i) => (
        <View
          key={`${d.day}${d.date}`}
          style={[styles.row, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator } : null]}
          accessible
          accessibilityLabel={spokenDay(d, unit)}
        >
          <View style={styles.rowHead}>
            <SkyGlyph condition={d.condition} size={22} />
            <Text variant="subheadline.strong">{d.day}</Text>
          </View>
          <Text variant="subheadline" color="secondary">
            {unbroken(d.words, true)}
          </Text>
          <Text variant="subheadline" style={styles.tabular}>
            {`${d.high}° / `}
            <Text variant="subheadline" color="tertiary">{`${d.low}°`}</Text>
            <Text variant="subheadline" color="tertiary">
              {" · "}
            </Text>
            <Text variant="subheadline" style={{ color: d.rain >= WET ? colors.accent.text : colors.text.tertiary }}>{`${d.rain}% rain`}</Text>
          </Text>
        </View>
      ))}
    </View>
  );
}

/** One day (today): its sky large, the high and the low, the day in words, the rain. */
function Today({ day, unit }: { day: WeatherDay; unit: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.today} accessible accessibilityLabel={spokenDay(day, unit)}>
      <SkyGlyph condition={day.condition} size={44} />
      <View style={styles.flex}>
        <Text variant="title.2" style={styles.tabular}>
          {`${day.high}° `}
          <Text variant="title.2" color="tertiary">{`/ ${day.low}°`}</Text>
        </Text>
        <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
          {unbroken(day.words, true)}
        </Text>
        <Text variant="footnote" style={[styles.tabular, { color: day.rain >= WET ? colors.accent.text : colors.text.tertiary }]}>
          {t`${{ rain: day.rain }}% chance of rain`}
        </Text>
      </View>
    </View>
  );
}

/**
 * What it means for you: one line, in Sylo's words, led by the sky of the day it's about (the
 * wettest day's when it's about rain, else the coolest's), so the line points at its column.
 */
function Advice({ text, days }: { text: string; days: WeatherDay[] }) {
  const down = useFirstLine(typeScale.subheadline.lineHeight, 18);
  const wettest = days.reduce((a, b) => (b.rain > a.rain ? b : a), days[0]);
  const coolest = days.reduce((a, b) => (b.high < a.high ? b : a), days[0]);
  const about = wettest.rain >= WET ? wettest : coolest;
  return (
    <View style={styles.advice}>
      <View style={{ marginTop: down }}>
        <SkyGlyph condition={about.condition} size={18} />
      </View>
      <Text variant="subheadline" lineBreakStrategyIOS="push-out" style={styles.flex}>
        {unbroken(text, true)}
      </Text>
    </View>
  );
}

/** Where it's from and when it was read; an early forecast says it can change. */
function Source({ w }: { w: WeatherArtifact }) {
  const disc = useFirstLine(typeScale.footnote.lineHeight, 16);
  const words = w.early
    ? t`Forecast from ${{ domain: w.source.domain }} · ${{ updated: w.updated }}. An early look: forecasts this far out can change.`
    : t`Forecast from ${{ domain: w.source.domain }} · ${{ updated: w.updated }}`;
  return (
    <View style={styles.source}>
      <LetterDisc domain={w.source.domain} size={16} style={{ marginTop: disc }} />
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={[styles.flex, styles.tabular]}>
        {unbroken(words, true)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  head: { gap: 2 },
  columns: { flexDirection: "row", marginHorizontal: -4 },
  column: { flex: 1, minWidth: 0, alignItems: "center", gap: 4 },
  // the sky sits in a 28 band, so a short glyph (a sun) and a tall one (rain) share one centre line
  sky: { height: 28, alignItems: "center", justifyContent: "center", marginVertical: 2 },
  rainCell: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: 2 },
  drop: { width: 9, height: 9 },
  rows: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "transparent" },
  row: { paddingVertical: 10, gap: 2 },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  today: { flexDirection: "row", alignItems: "center", gap: 16 },
  advice: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: -2 },
  source: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
});
