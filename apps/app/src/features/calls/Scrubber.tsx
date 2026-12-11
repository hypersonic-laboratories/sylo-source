/**
 * The call player's scrubber: the recording as one track (or, given `bars`, as the waveform of what was said, the business in one colour and
 * your Sylo in the other, ./wave.ts), what has played filled, each break (the stream lost, or a part that didn't open)
 * drawn as a gap in the track, and a thumb. A touch or a drag anywhere on it seeks; to assistive tech it is one adjustable control that moves
 * ten seconds a step and reads the time.
 */

import { t } from "@lingui/core/macro";
import { memo, useState } from "react";
import { type GestureResponderEvent, Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { clock } from "@/features/call/model";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type ScrubberBreak, seekFraction, skipTarget } from "./sync";
import type { WaveBar } from "./wave";

const TRACK = 4;
const THUMB = 14;
const STEP_MS = 10_000;

export function Scrubber({
  positionMs,
  durationMs,
  breaks,
  onSeek,
  disabled = false,
  bars,
  height = 44,
  timeText,
}: {
  positionMs: number;
  durationMs: number;
  breaks: readonly ScrubberBreak[];
  onSeek: (ms: number) => void;
  disabled?: boolean;
  /** Draw the waveform in place of the track: one bar each, the business in the secondary ink and your Sylo in your blue. */
  bars?: readonly WaveBar[];
  /** The waveform's height (the track's is its own 44 pt target). */
  height?: number;
  /** What a screen reader hears for the time, when the call's own clock (not the recording's) is the one shown beside it. */
  timeText?: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const fraction = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
  const seekAt = (event: GestureResponderEvent) => {
    if (disabled || width === 0) return;
    // the track and the thumb take no touches, so the point is always on this view's own frame
    onSeek(seekFraction({ breaks }, event.nativeEvent.locationX / width) * durationMs);
  };
  const step = (by: 1 | -1) => onSeek(skipTarget({ breaks, durationMs }, positionMs, by * STEP_MS));
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!by || disabled) return;
    e.preventDefault();
    step(by);
  };
  const time = timeText ?? `${clock(positionMs)} of ${clock(durationMs)}`;
  return (
    <View
      style={[styles.hit, bars === undefined ? null : { flexGrow: 0, flexShrink: 0, flexBasis: "auto", alignSelf: "stretch", height }]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderGrant={seekAt}
      onResponderMove={seekAt}
      onResponderTerminationRequest={() => false}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t`Recording`}
      accessibilityValue={{ min: 0, max: Math.round(durationMs / 1000), now: Math.round(positionMs / 1000), text: time }}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "increment" ? 1 : -1)}
      {...(Platform.OS === "web" ? ({ tabIndex: disabled ? -1 : 0, onKeyDown, role: "slider", "aria-valuetext": time } as object) : null)}
    >
      {bars === undefined ? (
        <>
          <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.border.default }]}>
            <View style={[styles.played, { width: `${fraction * 100}%`, backgroundColor: colors.accent.solid }]} />
            {breaks.map((gap) => (
              <View
                key={`${gap.from}-${gap.to}`}
                style={[
                  styles.break,
                  { left: `${gap.from * 100}%`, width: `${Math.max(0.6, (gap.to - gap.from) * 100)}%`, backgroundColor: colors.bg.surface },
                ]}
              />
            ))}
          </View>
          <View
            pointerEvents="none"
            style={[
              styles.thumb,
              { left: `${fraction * 100}%`, backgroundColor: disabled ? colors.text.tertiary : colors.accent.solid, borderColor: colors.bg.surface },
            ]}
          />
        </>
      ) : (
        <View pointerEvents="none" style={styles.bars}>
          {bars.map((bar, i) => (
            <WaveBarView
              key={i}
              level={bar.level}
              height={height}
              color={bar.who === "sylo" ? colors.accent.solid : colors.text.secondary}
              played={(i + 0.5) / bars.length <= fraction}
            />
          ))}
        </View>
      )}
    </View>
  );
}

/** One bar of the waveform. Memoised on plain values, so a position tick redraws only the bars it plays through, not all of them. */
const WaveBarView = memo(function WaveBarView({ level, height, color, played }: { level: number; height: number; color: string; played: boolean }) {
  return <View style={{ flex: 1, height: Math.max(3, level * height), borderRadius: 2, backgroundColor: color, opacity: played ? 1 : 0.32 }} />;
});

const styles = StyleSheet.create({
  // a 44 pt target around the 4 pt track
  hit: { flex: 1, height: 44, justifyContent: "center" },
  track: { height: TRACK, borderRadius: TRACK / 2, overflow: "hidden" },
  played: { position: "absolute", left: 0, top: 0, bottom: 0 },
  // a break is a cut in the track: the card's own colour, a hair wider than a pixel so a short one still shows
  break: { position: "absolute", top: 0, bottom: 0 },
  bars: { flex: 1, flexDirection: "row", alignItems: "center", gap: 2 },
  thumb: { position: "absolute", width: THUMB, height: THUMB, borderRadius: THUMB / 2, marginLeft: -THUMB / 2, borderWidth: 2, top: (44 - THUMB) / 2 },
});
