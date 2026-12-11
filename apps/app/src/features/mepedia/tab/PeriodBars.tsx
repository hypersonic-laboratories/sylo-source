/**
 * The timeline, drawn at the grain of the pill (./buckets). Day is 24 hourly bars, Week seven daily, Month its
 * days, Year twelve months. The chart reads the way Screen Time's does: bars rising from a baseline, one dashed gridline at the top with its
 * number, a label every few bars, the picked bar lit. A tap picks a bar (the graph and the lists below follow it, a second tap lets go), a drag
 * slides along them, and Play runs the bars from the first to the last, each one filling in as the graph grows to what it held then.
 *
 *   ( ▶ )   40 ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄
 *              ▁ ▂ ▁ ▃ ▂ ▁ ▁ ▂ ▅ ▂ ▁ ▁ ▂ ▁ ▃ ▂
 *              12 AM       6 AM       12 PM       6 PM
 *
 * Bars are drawn once for a period (memo on the bars, the size and the colours); a frame of play or a drag moves only which bar is lit.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { memo, useMemo, useState } from "react";
import { type GestureResponderEvent, type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Svg, { Line, Rect } from "react-native-svg";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { type BarSet, heightsOf, niceTop, stepPick } from "./buckets";
import { factsOf } from "./pipeline";

export type PeriodBarsProps = {
  set: BarSet;
  /** The bar the person picked, if one. */
  picked: number | null;
  /** While playing (or paused part way): bars up to and including this one are filled. -1: not playing. */
  played: number;
  playing: boolean;
  onPick: (i: number | null) => void;
  onPlay: () => void;
  /** Taller bars where the chart is the point (the wide web, the sticky strip's full state). */
  height?: number;
  /** The play button sits beside the chart (default) or is left out (the caller draws its own). */
  play?: "left" | "none";
  label: string;
  /** Hide the labels and the grid (the collapsed strip). */
  mini?: boolean;
};

const AXIS_W = 30;

export const PeriodBars = memo(function PeriodBars({
  set,
  picked,
  played,
  playing,
  onPick,
  onPlay,
  height = 104,
  play = "left",
  label,
  mini = false,
}: PeriodBarsProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [w, setW] = useState(0);
  const heights = useMemo(() => heightsOf(set), [set]);
  const top = niceTop(set.max);
  const chartW = Math.max(0, w - (mini ? 0 : AXIS_W));
  const n = set.bars.length;
  const slot = chartW / Math.max(1, n);
  const gap = set.grain === "hour" ? 2 : set.grain === "month" ? 8 : set.bars.length > 10 ? 2 : 9;
  const bw = Math.max(2, slot - gap);
  const pickedBar = picked === null ? undefined : set.bars[picked];
  const valueText = pickedBar === undefined ? factsOf(set.total) : t`${{ title: pickedBar.title }}, ${{ facts: factsOf(pickedBar.facts) }}`;
  const pick = (e: GestureResponderEvent) => {
    if (chartW <= 0) return;
    const i = Math.max(0, Math.min(n - 1, Math.floor(e.nativeEvent.locationX / slot)));
    if (set.bars[i]?.future) return;
    onPick(i);
  };
  // a screen reader's increment and decrement, and the arrow keys on the web, step the pick bar by bar
  const stepBy = (dir: 1 | -1) => {
    const next = stepPick(set, picked, dir);
    if (next !== picked) onPick(next);
  };
  const onKey = (e: { key: string; preventDefault: () => void }) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (dir !== 0) {
      e.preventDefault();
      stepBy(dir);
    } else if (e.key === "Escape" && picked !== null) onPick(null);
  };
  const lit = picked ?? (playing || played >= 0 ? played : null);
  return (
    <View style={styles.row}>
      {play === "left" ? (
        <PressableScale
          onPress={onPlay}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={playing ? t`Pause` : t`Play the growth`}
          accessibilityHint={t`Runs the bars from the first to the last while the graph grows`}
          style={[styles.play, { backgroundColor: colors.accent.subtle, marginTop: mini ? 0 : height - 44 + 12 }]}
        >
          <SymbolView
            name={playing ? { ios: "pause.fill", android: "pause", web: "pause" } : { ios: "play.fill", android: "play_arrow", web: "play_arrow" }}
            size={16}
            tintColor={colors.accent.text}
          />
        </PressableScale>
      ) : null}
      <View style={styles.grow}>
        <View
          onLayout={(e: LayoutChangeEvent) => setW(Math.floor(e.nativeEvent.layout.width))}
          style={{ height: height + (mini ? 0 : 6), cursor: "pointer" } as object}
          {...({ tabIndex: 0, onKeyDown: onKey } as object)}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={pick}
          onResponderMove={pick}
          onResponderTerminationRequest={() => false}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(e) => stepBy(e.nativeEvent.actionName === "decrement" ? -1 : 1)}
          accessibilityValue={{ text: valueText }}
        >
          {w > 0 ? (
            <Svg width={w} height={height + (mini ? 0 : 6)}>
              {!mini ? (
                <>
                  <Line x1={0} x2={chartW} y1={4} y2={4} stroke={colors.border.default} strokeWidth={1} strokeDasharray="2 4" />
                  <Line x1={0} x2={chartW} y1={height} y2={height} stroke={colors.border.default} strokeWidth={1} />
                </>
              ) : null}
              {set.bars.map((b, i) => {
                const h = Math.max(b.future ? 1.5 : 2, Math.round((heights[i] ?? 0) * (height - 6)));
                const on = lit === i;
                const passed = picked === null && played >= 0 && i <= played;
                const fill = colors.accent.solid;
                const opacity = b.future ? 0.18 : on ? 1 : passed ? 0.6 : picked !== null ? 0.3 : 0.85;
                return (
                  <Rect key={b.start} x={i * slot + gap / 2} y={height - h} width={bw} height={h} rx={Math.min(3, bw / 2)} fill={fill} fillOpacity={opacity} />
                );
              })}
            </Svg>
          ) : null}
          {!mini && w > 0 ? (
            <View pointerEvents="none" style={[styles.axis, { left: chartW + 6 }]}>
              <Text variant="caption" color="tertiary" style={styles.tabular}>
                {top}
              </Text>
            </View>
          ) : null}
        </View>
        {!mini ? (
          <View style={[styles.marks, { width: chartW }]} pointerEvents="none">
            {set.marks.map((m) => (
              <Text
                key={m.at}
                variant="caption"
                color={lit === m.at ? "primary" : "tertiary"}
                style={[styles.mark, { left: m.at * slot + slot / 2 - 20, width: 40 }]}
                align="center"
              >
                {m.label}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  grow: { flex: 1 },
  play: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  axis: { position: "absolute", top: -1 },
  marks: { height: 16, marginTop: 0 },
  mark: { position: "absolute", top: 0, fontVariant: ["tabular-nums"] },
  tabular: { fontVariant: ["tabular-nums"] },
});
