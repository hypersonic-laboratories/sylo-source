/**
 * A block's numbers: `Stats` (the numbers that matter) and `Chart` (a trend or a split, drawn with react-native-svg and no axes library), in a quiet
 * card of the answers' family (./answer-card): glass over a picture or the Sylo sky. A `Stats` with a `Chart` right after it share one card
 * (./UiBlock), the numbers over the chart.
 *
 *   ╭──────────────────────────────────────────╮
 *   │ (clay) Spend this week, £                │  the rising chart and the chart's title, when it has one
 *   │ Spent              Eating out            │  Stats: the label, the figure (tabular), its change with an arrow on a faint wash. The
 *   │ £412 [↗ +12%]      £138 [↘ −8%]          │  change's colour stays neutral: up isn't always good (spending), so only the arrow says which way.
 *   │ ──────────────────────────────────────── │
 *   │                 64                       │  Chart: one series, so no legend. Bars rise with rounded tops; the highest is the accent and
 *   │  ▂ ▅ ▃ ▆ ▃ █ ▃                           │  carries its value, the rest a faint accent. A line is 2 pt with 8 pt points, its values printed
 *   │ Mon Tue Wed …                            │  over the first, last and highest. A screen reader reads it as the table it draws ("Mon 12, …").
 *   ╰──────────────────────────────────────────╯
 */

import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Line, Path, Polyline } from "react-native-svg";
import { useTheme } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { ANSWER_ART } from "./answer-art";
import { useAnswerCard } from "./answer-card";
import { changeDirection, chartGeometry, chartLabel, chartLabelWidths, formatValue, labelledPoints } from "./blocks";

type Stat = { label: string; value: string; change?: string };
export type ChartProps = { kind: "bar" | "line"; labels: readonly string[]; values: readonly number[]; title?: string };

const ARROW = {
  up: { ios: "arrow.up.right", android: "trending_up", web: "trending_up" },
  down: { ios: "arrow.down.right", android: "trending_down", web: "trending_down" },
} as const;

const ART = 40;

/** The numbers, alone in their card or over the chart that follows them in the block. */
export function UiStats({ stats, chart }: { stats: readonly Stat[]; chart?: ChartProps }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { card } = useAnswerCard();
  return (
    <View style={[...card, styles.card]}>
      {chart?.title ? <ChartHead title={chart.title} /> : null}
      <View style={styles.stats}>
        {stats.map((stat, i) => (
          <StatFigure key={i} stat={stat} />
        ))}
      </View>
      {chart ? (
        <View style={[styles.split, { borderTopColor: colors.separator }]}>
          <Plot {...chart} />
        </View>
      ) : null}
    </View>
  );
}

function StatFigure({ stat }: { stat: Stat }) {
  const { colors, isDark } = useTheme();
  const direction = stat.change ? changeDirection(stat.change) : "none";
  return (
    <View style={styles.stat} accessible accessibilityLabel={[`${stat.label}: ${stat.value}`, stat.change].filter(Boolean).join(", ")}>
      <Text variant="footnote" color="secondary">
        {stat.label}
      </Text>
      <View style={styles.figureLine}>
        <Text variant="title.2" style={styles.figure}>
          {stat.value}
        </Text>
        {stat.change ? (
          <View style={[styles.change, { backgroundColor: atAlpha(colors.text.primary, isDark ? 0.12 : 0.07) }]}>
            {direction === "none" ? null : <SymbolView name={ARROW[direction]} size={11} weight="semibold" tintColor={colors.text.secondary} />}
            <Text variant="caption.strong" color="secondary" style={styles.tabular}>
              {stat.change}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function ChartHead({ title }: { title: string }) {
  return (
    <View style={styles.head}>
      <Image source={ANSWER_ART.chart} style={styles.art} contentFit="contain" accessible={false} />
      <Text variant="title.card" style={styles.flex} accessibilityRole="header">
        {title}
      </Text>
    </View>
  );
}

/** A chart alone in its card. */
export function UiChart(props: ChartProps) {
  useLanguageUpdates();
  const { card } = useAnswerCard();
  return (
    <View style={[...card, styles.card]}>
      {props.title ? <ChartHead title={props.title} /> : null}
      <Plot {...props} />
    </View>
  );
}

const PLOT_H = 112;
const VALUE_H = 18;

function Plot({ kind, labels, values, title }: ChartProps) {
  const { colors, isDark } = useTheme();
  const [width, setWidth] = useState(0);
  // line points sit inside the box by their own radius, so a point at an end is never cut
  const inset = kind === "line" ? 6 : 0;
  const plotW = Math.max(0, width - inset * 2);
  const { marks, baseline } = chartGeometry(kind, values, plotW, PLOT_H);
  // bars: the highest carries its value and the accent, the rest a faint accent; a line names its first, last and highest
  const peak = values.reduce((best, v, i) => (v > (values[best] ?? Number.NEGATIVE_INFINITY) ? i : best), 0);
  const shown = kind === "bar" ? new Set([peak]) : labelledPoints(values);
  const ink = colors.accent.solid;
  const faint = atAlpha(colors.accent.solid, isDark ? 0.34 : 0.26);
  const labelWidths = chartLabelWidths(kind, labels.length, width, inset);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={chartLabel(kind, labels, values, title)} style={styles.plot}>
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ height: PLOT_H + VALUE_H }}>
        {width > 0 ? (
          <>
            <Svg width={width} height={PLOT_H + VALUE_H}>
              {kind === "bar" ? (
                marks.map((m, i) => <Path key={i} d={barPath(m.x, VALUE_H + m.y, m.width, m.height, m.value >= 0)} fill={i === peak ? ink : faint} />)
              ) : (
                <>
                  <Line x1={0} x2={width} y1={VALUE_H + baseline} y2={VALUE_H + baseline} stroke={colors.border.default} strokeWidth={1} />
                  <Polyline
                    points={marks.map((m) => `${inset + m.x},${VALUE_H + m.y}`).join(" ")}
                    fill="none"
                    stroke={ink}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {marks.map((m, i) => (
                    // a 2 pt ring of the surface round each point, so it reads over the line
                    <Circle key={i} cx={inset + m.x} cy={VALUE_H + m.y} r={4} fill={ink} stroke={colors.bg.surface} strokeWidth={2} />
                  ))}
                </>
              )}
            </Svg>
            {marks.map((m, i) =>
              shown.has(i) ? (
                <Text
                  key={i}
                  variant="caption2"
                  color={kind === "bar" ? "primary" : "secondary"}
                  align="center"
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.value,
                    kind === "bar" ? styles.strong : null,
                    {
                      left: (kind === "bar" ? m.x + m.width / 2 : inset + m.x) - 28,
                      top: Math.max(0, (m.value >= 0 ? m.y : m.y + m.height) + (m.value >= 0 ? -1 : VALUE_H + 2)),
                    },
                  ]}
                >
                  {formatValue(m.value)}
                </Text>
              ) : null,
            )}
          </>
        ) : null}
      </View>
      <View style={styles.labels}>
        {labels.map((label, i) => (
          <Text
            key={i}
            variant="caption"
            color="tertiary"
            align={kind === "line" && labels.length > 1 ? (i === 0 ? "left" : i === labels.length - 1 ? "right" : "center") : "center"}
            numberOfLines={1}
            style={[styles.tabular, { width: labelWidths[i] ?? 0 }]}
          >
            {/* a long chart names every other point, so its labels never run together */}
            {labels.length > 8 && i % 2 === 1 && i !== labels.length - 1 ? "" : label}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** A bar with its data end rounded (its top, or its bottom when negative), square on the baseline. */
function barPath(x: number, y: number, w: number, h: number, up: boolean): string {
  const r = Math.min(8, w / 2, h);
  if (h <= 0) return "";
  if (up) {
    return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
  }
  return `M${x},${y} L${x + w},${y} L${x + w},${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h} L${x + r},${y + h} Q${x},${y + h} ${x},${y + h - r} Z`;
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  card: { alignSelf: "stretch", paddingTop: 14, paddingHorizontal: 16, paddingBottom: 14, gap: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  art: { width: ART, height: ART },
  // the numbers side by side, two to a row when there are more than fit
  stats: { flexDirection: "row", flexWrap: "wrap", rowGap: 12, columnGap: 16 },
  stat: { flexGrow: 1, flexBasis: 132, gap: 2 },
  figureLine: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 8, rowGap: 4 },
  figure: { fontVariant: ["tabular-nums"] },
  change: { flexDirection: "row", alignItems: "center", gap: 3, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  split: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14 },
  plot: { gap: 8 },
  value: { position: "absolute", width: 56, fontVariant: ["tabular-nums"] },
  labels: { flexDirection: "row" },
});
