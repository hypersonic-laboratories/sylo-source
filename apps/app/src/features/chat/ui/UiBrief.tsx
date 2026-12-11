/**
 * A block's `Brief`: the day's, the week's or the month's brief on one card, drawn from what code read (mail, calendar, tracking) and a forecast. The
 * card has no tap; it is the weather as a live sky behind the whole of it, a header, and the person's things on frosted cards that wear their kind's colour.
 *
 *   ╭──────────────────────────────────────╮
 *   │ Saturday, Nov 14                 55° │  the day, the temperature now
 *   │ (⚑ Busy Saturday)                    │  the theme, a chip
 *   │ Now  11 am  12 pm  1 pm  ...         │  the hours to midnight, scrolling sideways
 *   │ ┃(📦) Headphones arrive today  8 pm  │  one card per thing, its colour down the edge
 *   │ ┃     UPS, out for delivery  Tracked │
 *   ╰──────────────────────────────────────╯
 *
 * Particles (rain, snow) fade out under the header, so nothing falls across the cards. Under Reduce Motion the sky is one still frame.
 */
import { t } from "@lingui/core/macro";
import type { UiBrief as BriefData, BriefKind, UiBriefDay } from "@sylo/protocol/client/ui";
import { memo, type ReactNode, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useTheme } from "@/design";
import { useLocale } from "@/i18n/Provider";
import { Text } from "@/ui";
import { degrees, formatDate, KINDS, marksOf, monthGrid, type SkyScene, skyOf, upcoming, weekdayInitials, weekSpan } from "./brief-logic";
import { appOf } from "./brief-marks";
import { useNewestBrief } from "./card-live";
import { CARD_PAD, HourStrip, INK, ItemCard, KindArt, styles as part, RAIN_BLUE, SkyGlyph, TABULAR, ThemeChip } from "./UiBriefParts";
import { Sky } from "./UiBriefSky";
import { useBriefApps } from "./use-brief-apps";

/** Kept while its brief reads the same: a message arriving below it, or the thread scrolling, never redraws the card. */
export const UiBrief = memo(function UiBrief({ brief, blockKey }: { brief: BriefData; blockKey: string }) {
  const locale = useLocale();
  const apps = useBriefApps();
  if (brief.period === "day") {
    const { weather } = brief;
    const sky = skyOf(weather.condition, weather.night, weather.precip, weather.hours[0]?.precip);
    return (
      <Frame
        blockKey={blockKey}
        sky={sky}
        glare={0.55}
        head={
          <Header title={formatDate(brief.date, locale, { weekday: "long", month: "short", day: "numeric" })} temp={weather.temp} theme={brief.theme}>
            <View style={{ marginTop: 14 }}>
              <HourStrip hours={weather.hours} night={weather.night} now={weather.temp} />
            </View>
          </Header>
        }
      >
        <View style={styles.list}>
          {brief.items.map((item, i) => (
            <ItemCard key={`${item.title}${i}`} item={item} app={appOf(item.source, apps)} />
          ))}
        </View>
      </Frame>
    );
  }
  if (brief.period === "week") {
    const first = brief.days[0];
    const span = weekSpan(brief.date);
    const range = `${formatDate(span.first, locale, { month: "short", day: "numeric" })} – ${formatDate(span.last, locale, { month: "short", day: "numeric" })}`;
    return (
      <Frame
        blockKey={blockKey}
        sky={skyOf(first?.condition ?? "cloudy", false, first?.precip ?? 0)}
        glare={0.55}
        head={<Header title={t`This week · ${range}`} theme={brief.theme} />}
      >
        <View style={[styles.list, { marginTop: 16 }]}>
          {brief.days.map((day, i) => (
            <WeekRow key={day.date} day={day} today={i === 0} locale={locale} />
          ))}
        </View>
      </Frame>
    );
  }
  const grid = monthGrid(brief.date);
  const marks = grid ? marksOf(brief.dates, grid) : new Map<number, BriefKind[]>();
  return (
    <Frame
      blockKey={blockKey}
      sky={skyOf(brief.condition, false, 0)}
      glare={0.55}
      head={<Header title={formatDate(brief.date, locale, { month: "long", year: "numeric" })} theme={brief.theme} />}
    >
      {grid ? (
        <View style={[part.glass, styles.month]}>
          <View style={{ flexDirection: "row" }}>
            {weekdayInitials(locale).map((initial, i) => (
              <Text key={i} variant="caption2" style={[INK, { flex: 1, textAlign: "center", opacity: 0.6 }]}>
                {initial}
              </Text>
            ))}
          </View>
          {Array.from({ length: grid.cells.length / 7 }, (_, row) => (
            <View key={row} style={{ flexDirection: "row" }}>
              {grid.cells.slice(row * 7, row * 7 + 7).map((n, col) => {
                const inMonth = n >= 1 && n <= grid.count;
                const past = n < grid.today;
                return (
                  <View key={col} style={{ flex: 1, alignItems: "center", paddingVertical: 3 }}>
                    <View style={[styles.day, n === grid.today ? { backgroundColor: "#fff" } : null]}>
                      {inMonth ? (
                        <Text
                          variant="subheadline"
                          style={[TABULAR, n === grid.today ? { color: "#14315a", fontWeight: "700" } : [INK, { opacity: past ? 0.6 : 1 }]]}
                        >
                          {n}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ flexDirection: "row", gap: 2, height: 6 }}>
                      {(marks.get(n) ?? []).map((kind, i) => (
                        <View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: KINDS[kind].tint, opacity: past ? 0.5 : 1 }} />
                      ))}
                    </View>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ) : null}
      {brief.summary ? (
        <Text variant="footnote" style={[INK, { marginTop: 10, opacity: 0.8 }]}>
          {brief.summary}
        </Text>
      ) : null}
      <View style={[styles.list, { marginTop: 10 }]}>
        {upcoming(brief.dates, brief.date).map((each, i) => (
          <ItemCard
            key={`${each.date}${i}`}
            item={{
              kind: each.kind,
              title: each.title,
              time: `${formatDate(each.date, locale, { weekday: "short" })} ${formatDate(each.date, locale, { day: "numeric" })}`,
            }}
          />
        ))}
      </View>
    </Frame>
  );
});

/** One day of the week: its weather at the left, and what it holds. */
const WeekRow = memo(function WeekRow({ day, today, locale }: { day: UiBriefDay; today: boolean; locale: string }) {
  return (
    <View style={[part.glass, { alignItems: "flex-start" }]}>
      <View style={{ width: 62, gap: 3 }}>
        <Text variant="subheadline.strong" style={INK}>
          {today ? t`Today` : formatDate(day.date, locale, { weekday: "short" })}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <SkyGlyph condition={day.condition} size={18} />
          <Text variant="caption" style={[INK, TABULAR, { opacity: 0.8 }]}>
            {degrees(day.high)} {degrees(day.low)}
          </Text>
        </View>
        {day.precip >= 30 ? <Text variant="caption2" style={[INK, { color: RAIN_BLUE }]}>{t`${{ precip: day.precip }}% rain`}</Text> : null}
      </View>
      <View style={{ flex: 1, gap: 6 }}>
        {day.items.length === 0 ? (
          <Text variant="footnote" style={[INK, { opacity: 0.6 }]}>
            {t`Nothing tracked`}
          </Text>
        ) : (
          day.items.map((item, i) => (
            <View key={`${item.title}${i}`} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <KindArt kind={item.kind} size={26} />
              <View style={{ flex: 1 }}>
                <Text variant="subheadline.strong" style={INK}>
                  {item.title}
                </Text>
                <Text variant="footnote" style={[INK, { opacity: 0.8 }]}>
                  {[item.time, item.detail].filter(Boolean).join(" · ")}
                </Text>
              </View>
            </View>
          ))
        )}
      </View>
    </View>
  );
});

function Header({ title, temp, theme, children }: { title: string; temp?: number; theme?: BriefData["theme"]; children?: ReactNode }) {
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
        <Text variant="title.large" style={[INK, { fontWeight: "700", flexShrink: 1 }]}>
          {title}
        </Text>
        {temp === undefined ? null : (
          <Text variant="title.large" style={[INK, TABULAR, { fontWeight: "400" }]}>
            {degrees(temp)}
          </Text>
        )}
      </View>
      {theme ? (
        <View style={{ marginTop: 8 }}>
          <ThemeChip theme={theme} />
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** The card: the sky behind all of it, a scrim so the header reads on a bright sky, and the content over both. */
function Frame({ blockKey, sky, glare, head, children }: { blockKey: string; sky: SkyScene; glare: number; head: ReactNode; children: ReactNode }) {
  const [headH, setHeadH] = useState(260);
  return (
    <View style={styles.card}>
      <SkyLayer blockKey={blockKey} sky={sky} fadeY={headH} glare={glare} />
      <Scrim height={headH + 10} />
      <View onLayout={(e: LayoutChangeEvent) => setHeadH(e.nativeEvent.layout.y + e.nativeEvent.layout.height)}>{head}</View>
      {children}
    </View>
  );
}

/** The sky, apart from the cards: it moves on the UI thread only while this is the newest brief on screen, and the cards above it never hear of it. */
function SkyLayer({ blockKey, sky, fadeY, glare }: { blockKey: string; sky: SkyScene; fadeY: number; glare: number }) {
  const { isDark } = useTheme();
  const live = useNewestBrief(blockKey);
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: "none" }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Sky scene={sky} dark={isDark} live={live} fadeY={fadeY} glare={glare} />
    </View>
  );
}

/**
 * Pinned by its edges, not a percentage: on iOS and Android a `width: "100%"` on an absolutely placed child is the parent's width less its padding, so the
 * scrim stopped CARD_PAD short of the card's end and the header showed a lighter strip down its right side (the web measures it from the padding box).
 */
function Scrim({ height }: { height: number }) {
  return (
    <View style={[styles.scrim, { height }]}>
      <Svg width="100%" height={height}>
        <Defs>
          <LinearGradient id="brief-scrim" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#06122B" stopOpacity={0.38} />
            <Stop offset="1" stopColor="#06122B" stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width="100%" height={height} fill="url(#brief-scrim)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 28, overflow: "hidden", borderCurve: "continuous", padding: CARD_PAD, alignSelf: "stretch" },
  scrim: { position: "absolute", left: 0, right: 0, top: 0, pointerEvents: "none" },
  list: { gap: 8, marginTop: 18 },
  month: { flexDirection: "column", alignItems: "stretch", marginTop: 14, paddingHorizontal: 8, gap: 2 },
  day: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
});
