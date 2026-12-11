/**
 * The time of day under Appearance's preview while the Sylo sky is on: slide through the day and the preview card shows the sky, its words and its
 * glass at that hour. Nothing is chosen: the app keeps the sky of now, and leaving the page (or Now) puts the card back.
 *
 *          Morning · 7:45 AM              [ Now ]
 *   ━━━━━━━━━━━━━━━━━━━○──────────────────────────
 *
 * The slider moves in quarter hours (`STEP_MIN`): the sky itself turns over tens of minutes, so a finer step only redraws the card for nothing. It
 * starts at the time now, so the first touch moves away from what is on screen, not from midnight. A screen reader hears the time, not "40%".
 */
import { useLingui } from "@lingui/react/macro";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";

import { dayValue, periodAt } from "@/design/sky";
import { Button, Text } from "@/ui";
import { Slider } from "@/ui/Slider";

import { DAY_MIN, dateAt, nowMinutes, STEP_MIN, snapMinutes } from "./sky-time";
import { skyPeriodWord } from "./words";

/** `minutes`: the hour peeked at, null for now. `onChange`: a new hour (null: back to now). */
export function SkyTime({ minutes, onChange }: { minutes: number | null; onChange: (minutes: number | null) => void }) {
  const { t, i18n } = useLingui();
  const shown = minutes ?? nowMinutes();
  const value = useSharedValue(shown);
  // Now (or leaving and coming back): the thumb goes to the time now
  useEffect(() => {
    if (minutes === null) value.set(nowMinutes());
  }, [minutes, value]);
  const clock = (m: number) => dateAt(m).toLocaleTimeString(i18n.locale, { hour: "numeric", minute: "2-digit" });
  const part = (m: number) => skyPeriodWord(periodAt(dayValue(m)));
  const period = part(shown);
  const time = clock(shown);
  const take = (v: number) => {
    const m = snapMinutes(v);
    onChange(m === nowMinutes() ? null : m);
  };
  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.said}>
          {minutes === null ? t`Now · ${period}` : t`${period} · ${time}`}
        </Text>
        {minutes !== null ? <Button label={t`Now`} variant="ghost" size="compact" onPress={() => onChange(null)} /> : null}
      </View>
      <Slider
        label={t`Time of day`}
        value={value}
        min={0}
        max={DAY_MIN}
        steps={DAY_MIN / STEP_MIN}
        onStep={take}
        onRelease={take}
        // the time the label shows (and the card), never one worked back from the thumb's rounded share of the track
        valueText={() => t`${time}, ${period}`}
        testID="sky-time"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // the preview's own control, under it and centred, as the Light | Dark peek sits
  wrap: { marginTop: 12, alignSelf: "center", width: "100%", maxWidth: 360, paddingHorizontal: 16 },
  // the Now button's height, held whether it is there or not, so the slider does not move when it comes
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 36 },
  said: { flexShrink: 1, fontVariant: ["tabular-nums"] },
});
