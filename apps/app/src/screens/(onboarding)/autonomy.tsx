/**
 * Autonomy, onboarding's last step: how much your Sylo does on its own. Your Sylo (the creature that just hatched) sits on a dial of
 * three stops; each stop says its consequence in one line. Proactive is picked to begin with. Continue sets the level through your Sylo
 * (client protocol, rules 222 to 233), and once your Sylo says it is set, Chat opens, where your Sylo speaks first.
 *
 *   AUTONOMY
 *   How much should I do on my own?
 *   Change it anytime in Settings.
 *                 (creature)                   perched on the track, over the stop picked; it hops along as the stop changes
 *   ( Conservative | Proactive | Transcendence )
 *   Gets on with it. Sending or paying still needs your yes.
 *   [ Continue ]                               Setting… while your Sylo answers
 *
 *   failed:  the reason in one line, then [ Not now ] [ Try again ], an even pair: never a dead end
 *   slow:    on its way and not landing yet, said in one line, then [ Not now ] [ Setting… ]: it still goes, and still moves on
 *
 * What the step does is ./features/onboarding/autonomy/flow.ts (tested there and in the walk): a level held already (chosen on another
 * device, or here before a quit) goes straight on to Chat; an older Sylo, with no level, too. Transcendence's line is the truth: it acts first
 * and tells the person after, sign-ins included, payments and changes to the Vault still asking; its calls are within limits signed in Settings › Autonomy.
 *
 * - No way back: the guide behind it is finished, and this is the walk's last screen.
 * - Reduce Motion: the creature is placed, not carried; the meaning swaps without travel.
 * - Accessibility: a radiogroup of three radios, each carrying its line; the creature is decoration.
 * - Dev: ?state=<features/autonomy/dev.ts's states> (never, loading, silent, offline, older, unavailable, slow, busy, refused, changed,
 *   held, …) on the real holder over a pretend chat, &rm=1 for Reduce Motion. The sample-data build sets the level on the device.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type LayoutChangeEvent, ScrollView, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, distance, duration, haptic, layout, ms, springs, useReducedMotion, useTheme } from "@/design";
import { isAutonomyDevState, standInAutonomy } from "@/features/autonomy/dev";
import { useAutonomySource } from "@/features/autonomy/use-autonomy";
import { AutonomyTrack, TRACK_INSET } from "@/features/onboarding/autonomy/AutonomyTrack";
import { LEVEL, LEVELS } from "@/features/onboarding/autonomy/copy";
import { AutonomyStep } from "@/features/onboarding/autonomy/flow";
import { Perch } from "@/features/onboarding/Perch";
import { StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { leftAutonomy, STEP_ROUTE, sentenceCase, useAgentName } from "@/state/onboarding";
import { BrandHeading, Button, StatusVeil, Text, useScrolled } from "@/ui";
import { NEVER_INSET } from "@/ui/scroll-inset";

/** The creature on the dial. */
const PERCH = 72;
/** How far its feet tuck behind the track's top edge. */
const TUCK = 6;

export default function AutonomyStepScreen() {
  useLanguageUpdates();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [scrolled, onScroll] = useScrolled();
  const reduced = useReducedMotion();
  const params = useLocalSearchParams<{ state?: string; rm?: string }>();
  const dev = __DEV__ && isAutonomyDevState(params.state) ? params.state : undefined;
  useDevReduceMotion(params.rm);
  const wide = useWideStep();
  const name = useAgentName();

  // dev: the stand-in goes up before the step reads its first level (in the first render), and down when the step goes
  useState(() => (dev === undefined ? undefined : standInAutonomy(dev)));
  useEffect(() => (dev === undefined ? undefined : () => void standInAutonomy(undefined)), [dev]);

  const source = useAutonomySource();
  // where the walk goes once the step is done: replaced in after the step has mounted (a level held already moves on at once, and a
  // navigation inside the first commit, or a Redirect across to the app's stack, finds that stack not ready to take it)
  const [onward, setOnward] = useState<Href | null>(null);
  useEffect(() => {
    if (onward === null) return;
    const frame = requestAnimationFrame(() => router.replace(onward));
    return () => cancelAnimationFrame(frame);
  }, [onward]);
  // one step per source: a session that signs in under it reads afresh
  const step = useMemo(
    () =>
      new AutonomyStep(
        source,
        () => {
          // no `?state=` on the way: React Navigation reads a `state` param as a nested navigator's state, and the app's stack breaks on it
          setOnward(STEP_ROUTE[leftAutonomy()] as Href);
        },
        name,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source],
  );
  useEffect(() => {
    step.start();
    return () => step.stop();
  }, [step]);
  const view = useSyncExternalStore(step.subscribe, () => step.view);

  const [live, setLive] = useState<number | null>(null);
  const index = live ?? LEVELS.indexOf(view.picked);
  const preview = LEVELS[index];

  // the meaning is spoken as it changes (iOS ignores liveRegion); the first is already on screen
  const said = useRef(preview);
  useEffect(() => {
    if (said.current === preview) return;
    said.current = preview;
    announce(`${LEVEL[preview].title}. ${LEVEL[preview].meaning}`, { shownIn: "live-region" });
  }, [preview]);
  useEffect(() => {
    if (view.line) announce(view.line);
  }, [view.phase, view.line]);

  const choose = (i: number, via: "tap" | "drag") => {
    setLive(null);
    if (via === "tap" && LEVELS[i] !== view.picked) haptic("select");
    step.pick(LEVELS[i]);
  };

  const setting = view.phase === "setting";
  const failed = view.phase === "failed";
  const travel = reduced ? 0 : distance.base;
  const Name = sentenceCase(name);
  const pickedTitle = LEVEL[view.picked].title;
  // on its way and not landing yet (slow, not connected, your Sylo asleep): it still goes, and Not now is offered beside it
  const stuck = setting && view.line !== undefined;
  // Continue alone, or an even pair: Try again (or Setting… while it is still on its way) beside Not now, the same size; Not now goes on with the
  // level your Sylo holds. The act keeps its place, so it is the same button throughout: it never comes back undimmed for a moment as the
  // pair forms around it
  const footer = (
    <View style={styles.pair}>
      {failed || stuck ? (
        <View style={styles.half}>
          <Button
            variant="secondary"
            label={t`Not now`}
            onPress={() => step.notNow()}
            haptic={null}
            accessibilityHint={t`Opens your chat. Change it later in Settings.`}
          />
        </View>
      ) : null}
      <View style={styles.half}>
        <Button
          label={failed ? t`Try again` : setting ? t`Setting…` : t`Continue`}
          loading={setting}
          onPress={() => step.go()}
          accessibilityHint={failed ? t`Sets ${pickedTitle}` : t`Sets ${pickedTitle} and opens your chat with ${Name}`}
        />
      </View>
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.bg.canvas }]}>
      <ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentInsetAdjustmentBehavior={NEVER_INSET}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.scroll, wide && WIDE.scroll]}
      >
        <WideRoom above padded={WIDE.scroll.paddingVertical + insets.top} />
        <View style={[wide ? styles.contentWide : styles.content, { paddingTop: insets.top, paddingBottom: wide ? 0 : 24 }]}>
          <View style={styles.column}>
            <StepTop />
            <BrandHeading eyebrow={t`Autonomy`} title={t`How much should I do on my own?`} lede={t`Change it anytime in Settings.`} />

            <View style={styles.control}>
              <Dial index={index} reduced={reduced}>
                <AutonomyTrack
                  index={index}
                  transcendent={view.picked === "transcendence"}
                  reduced={reduced}
                  onPreview={setLive}
                  onCommit={choose}
                  disabled={setting}
                />
              </Dial>
              <View style={styles.meaning}>
                {/* the first meaning is there at mount: it sits still (only a change swaps) */}
                <LayoutAnimationConfig skipEntering>
                  <Animated.View key={preview} entering={swapEnter(travel)} exiting={swapExit(travel)}>
                    <Text variant="subheadline" color="secondary" accessibilityLiveRegion="polite" lineBreakStrategyIOS="push-out">
                      {LEVEL[preview].meaning}
                    </Text>
                  </Animated.View>
                </LayoutAnimationConfig>
                {view.line ? (
                  <Text variant="footnote" color={failed ? "danger" : "tertiary"} lineBreakStrategyIOS="push-out" style={styles.problem}>
                    {view.line}
                  </Text>
                ) : null}
              </View>
            </View>
            {wide ? <View style={WIDE.under}>{footer}</View> : null}
          </View>
        </View>
        <WideRoom />
      </ScrollView>
      <StatusVeil shown={scrolled} />

      {wide ? null : (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={styles.column}>{footer}</View>
        </View>
      )}
    </View>
  );
}

/**
 * The track with your Sylo perched on it, over the stop picked: carried along on `settle` as the stop changes, with a small hop and a
 * lean toward where it goes (placed, with neither, under Reduce Motion). Decorative: the radios carry the meaning.
 */
function Dial({ index, reduced, children }: { index: number; reduced: boolean; children: React.ReactNode }) {
  const [width, setWidth] = useState(0);
  const x = useSharedValue(0);
  const tilt = useSharedValue(0);
  const hop = useSharedValue(0);
  const placed = useRef(false);
  const was = useRef(index);
  const centre = (w: number, i: number) => TRACK_INSET + (i + 0.5) * ((w - TRACK_INSET * 2) / 3) - PERCH / 2;

  const onLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    setWidth(w);
    x.set(centre(w, index));
    placed.current = true;
  };

  useEffect(() => {
    const from = was.current;
    was.current = index;
    if (!placed.current || !width || from === index) return;
    const to = centre(width, index);
    if (reduced) {
      x.set(to);
      return;
    }
    x.set(withSpring(to, springs.settle));
    const lean = index > from ? 8 : -8;
    tilt.set(withSequence(withTiming(lean, { duration: ms(duration.quick) }), withSpring(0, springs.settle)));
    hop.set(withSequence(withTiming(-10, { duration: ms(duration.quick) }), withSpring(0, springs.settle)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, width, reduced]);

  const carried = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  return (
    <View style={styles.dial} onLayout={onLayout}>
      {width ? (
        <Animated.View pointerEvents="none" style={[styles.perchRow, carried]}>
          <Perch tilt={tilt} hop={hop} size={PERCH} mood={LEVEL[LEVELS[index]].mood} rise riseDelay={300} />
        </Animated.View>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flex: 1, paddingHorizontal: layout.gutter.compact },
  contentWide: { paddingHorizontal: layout.gutter.compact },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  // room above the track for your Sylo, perched
  control: { marginTop: 32 + PERCH - TUCK, gap: 12 },
  dial: { position: "relative" },
  // drawn before the track, so its feet tuck behind the track's top edge
  perchRow: { position: "absolute", left: 0, top: -PERCH + TUCK, width: PERCH, height: PERCH, zIndex: 0 },
  // two lines of subheadline reserved, so a one-line meaning never moves what's below it
  meaning: { minHeight: 40 },
  problem: { marginTop: 8 },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  pair: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
});
