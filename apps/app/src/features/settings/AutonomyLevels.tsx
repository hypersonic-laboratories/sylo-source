/**
 * Settings → Autonomy's levels: on the level your Sylo holds (features/autonomy/use-autonomy); a choice is sent at once, as every setting is,
 * and `onChoose` follows it (the page signs or withdraws the call envelope there). Why a level can't be changed is the one note under the card.
 *
 * Two pickers draw it, on the same state and the same press, with the same radios and testIDs (autonomy-conservative, -proactive,
 * -transcendence):
 *   - ./autonomy-slider/AutonomySlider: the vertical slider, calm at Conservative and coming alive toward Transcendence (the default)
 *   - ./AutonomyList: the radio list it replaced, kept as it was
 * The switch is RELEASE.settings.autonomySlider (release.ts): false puts the list back, in an over-the-air update (no native code differs).
 *
 * Dev (never in a store build): /settings/autonomy?picker=list|slider draws the one named whatever the switch says, and &rm=1 forces
 * Reduce Motion; both go with the page's own ?state= stand-ins.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";

import { announce, haptic, setA11yOverride } from "@/design";
import { useAutonomySource, useAutonomyState } from "@/features/autonomy/use-autonomy";
import { autonomySays, autonomyView } from "@/features/autonomy/words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { type Autonomy, useAgentName } from "@/state/onboarding";
import { Text } from "@/ui";

import { AutonomyList } from "./AutonomyList";
import { pickerOf, pressLevel } from "./autonomy-levels";
import { AutonomySlider } from "./autonomy-slider/AutonomySlider";

export function AutonomyLevels({ onChoose }: { onChoose?: (level: Autonomy) => void }) {
  useLanguageUpdates();
  const name = useAgentName();
  const source = useAutonomySource();
  const state = useAutonomyState(source);
  const view = autonomyView(state, name);
  const dev = useLocalSearchParams<{ picker?: string; rm?: string }>();
  const picker = pickerOf(RELEASE.settings.autonomySlider, dev.picker);
  useEffect(() => {
    if (dev.rm === "1") setA11yOverride({ reduceMotion: true });
  }, [dev.rm]);

  // what landed, once: a change made, or the level changed on another device (the first value is already on screen)
  const heard = useRef(state.said?.seq);
  useEffect(() => {
    const now = state.said;
    if (now === undefined || now.seq === heard.current) return;
    heard.current = now.seq;
    const line = autonomySays(now, state.shown?.level);
    if (line) announce(line);
  }, [state.said, state.shown?.level]);

  // true when the change went to your Sylo (the slider puts its thumb back on what is true when it didn't)
  const press = (level: Autonomy): boolean => {
    const sent = pressLevel({ disabled: view.disabled, shown: state.shown, source, ...(onChoose ? { onChoose } : {}) }, level);
    if (sent) haptic("select");
    return sent;
  };

  return (
    <View>
      {picker === "slider" ? <AutonomySlider view={view} press={press} /> : <AutonomyList view={view} press={press} />}
      {view.note ? (
        <Text
          variant="footnote"
          color={view.problem ? "danger" : "tertiary"}
          accessibilityLiveRegion="polite"
          lineBreakStrategyIOS="push-out"
          style={styles.note}
        >
          {view.note}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: 16, marginTop: 4 },
});
