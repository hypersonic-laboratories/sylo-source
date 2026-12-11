/**
 * Sparkline: what a watch has read on each look (a price), against the line you set.
 *
 *   <Sparkline series={thing.series} width={56} height={18} />            // in a row
 *   <Sparkline series={thing.series} width={w} height={96} labelled />    // on the detail page
 *
 * Sylo's readings are ink (what was seen); your line is blue and dashed (blue is you).
 * Steps, not slopes: a price holds between looks and changes at a look, so the line
 * moves in stairs and never implies a reading Sylo didn't take. Static (money never animates).
 * Decorative in a row (the meta line says it in words); labelled on the detail page.
 */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

import type { Series } from "./types";

export type SparklineProps = { series: Series; width: number; height: number; labelled?: boolean };

export function Sparkline({ series, width, height, labelled = false }: SparklineProps) {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  const pts = series.points;
  const values = series.line !== undefined ? [...pts, series.line] : pts;
  const min = Math.min(...values);
  const max = Math.max(...values);
  // why the pad: the dot and the dashed line must not clip at the edges
  const pad = labelled ? 6 : 2.5;
  const x = (i: number) => pad + (i / Math.max(1, pts.length - 1)) * (width - pad * 2);
  const y = (v: number) => pad + (1 - (v - min) / Math.max(1, max - min)) * (height - pad * 2);
  let d = `M${x(0)} ${y(pts[0])}`;
  for (let i = 1; i < pts.length; i++) d += ` H${x(i)} V${y(pts[i])}`;
  const last = pts[pts.length - 1];
  const lineY = series.line !== undefined ? y(series.line) : null;

  const unit = series.unit;
  const line = series.line ?? 0;
  const lineName = series.lineLabel ?? t`Your line`;
  const chart = (
    <Svg width={width} height={height}>
      {lineY !== null ? (
        <Line x1={pad} x2={width - pad} y1={lineY} y2={lineY} stroke={c.accent.solid} strokeWidth={1.2} strokeDasharray={[3, 3]} strokeLinecap="round" />
      ) : null}
      <Path d={d} stroke={c.text.secondary} strokeWidth={1.5} fill="none" strokeLinejoin="round" strokeLinecap="round" />
      <Circle cx={x(pts.length - 1)} cy={y(last)} r={labelled ? 3.5 : 2.5} fill={c.text.primary} />
    </Svg>
  );
  if (!labelled) {
    return (
      <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width, height }}>
        {chart}
      </View>
    );
  }
  const first = pts[0];
  const label =
    series.line === undefined
      ? t`Price on each check, from ${unit}${first} to ${unit}${last}.`
      : t`Price on each check, from ${unit}${first} to ${unit}${last}. ${lineName}: ${unit}${series.line}.`;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.wrap}>
      <View style={styles.labels}>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>{`${unit}${first}`}</Text>
        <Text variant="subheadline.strong" style={styles.tabular}>{t`${unit}${last} now`}</Text>
      </View>
      {chart}
      {series.line !== undefined ? <Text variant="footnote" style={[styles.tabular, { color: c.accent.text }]}>{t`${lineName}: ${unit}${line}`}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  labels: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  tabular: { fontVariant: ["tabular-nums"] },
});
