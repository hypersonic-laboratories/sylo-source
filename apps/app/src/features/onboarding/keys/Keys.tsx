/**
 * Keys on the device really made: the prototype's three beats on one stage (explain -> forge -> receipt), driven by KeysFlow, which watches
 * src/core's report of the device being made (core/device/making.ts). Design intent, as the prototype's, with what is true in this build:
 *  1. Explain: three clay keys in a list, each a thing that exists here: the device key, the key an approval asks with under its true name
 *     (Face ID, Touch ID, a fingerprint, the passcode, or the plain fact that a browser asks nothing), and the Emergency Kit, next.
 *  2. Continue: the keys lift off the list and take orbit (glide, 60 ms apart); the orbit tightens and the ring closes once (600 ms).
 *  3. Honest: the keys were made as the person signed in (or joined), before this screen existed. The fuse waits on the report, never on a
 *     timer: made already, they fuse as soon as the ring has closed; still enrolling, they keep orbiting, "Making your keys…", then "Still
 *     making…"; failed, they loosen back and the core's own sentence shows, with Try again where the core retries and Continue always.
 *  4. Receipt: the wax seal stamps "Made on this iPhone": where the device key lives and what an approval asks for, the day, and how long
 *     the keys took where that's known.
 *  5. A device kept from before this launch (a quit at Keys): the receipt at once, nothing replayed.
 *  6. Reduce Motion: no orbit or travel; keys crossfade, the ring still fills, the stamp fades in. The forge is a progress bar to assistive
 *     tech, its status announced; every button is a full-height Button.
 * No back: sign-in has no true way back, and the keys exist.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { LayoutAnimationConfig, ReduceMotion, withDelay, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { announce, distance, duration, ease, haptic, layout, ms, springs, useReducedMotion, useTheme } from "@/design";
import { ForgeStage, useForgeValues } from "@/features/keys/ForgeStage";
import { KEY_ASPECT, KEY_ORDER, type KeyId } from "@/features/keys/keyArt";
import { StampCard } from "@/features/keys/StampCard";
import { StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { ShimmerText } from "@/fx/ShimmerText";
import { useLanguageUpdates } from "@/i18n/Provider";
import { formatMadeOn } from "@/keys/mock";
import { Button, Clay, StatusVeil, Text, useScrolled } from "@/ui";
import type { KeysFlow } from "./flow";
import { type KeysPlace, keysTruth, seconds } from "./receipt";
import { forgeStatus, headingFor, lowerFirst } from "./words";

const SLOT_H = 38; // key height in the explainer rows
const LOWER_H = 172; // the lower slot: rows (explainer) · status (forge) · receipt (done)
const STAGE_H = 200;
/** The ring closing once the keys are in orbit: the forge's one beat. */
const RING_MS = 600;
/** How long "Making your keys…" reads before it says the wait is longer than usual. */
const STILL_MS = 1500;

export type KeysProps = {
  flow: KeysFlow;
  place: KeysPlace;
  /** When the device was made, as this device kept it (a quit at Keys): the receipt's day. */
  madeAt: number | null;
};

export function Keys({ flow, place, madeAt }: KeysProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const [scrolled, onScroll] = useScrolled();
  const { width: winW } = useWindowDimensions();
  const reduced = useReducedMotion();
  const view = useSyncExternalStore(flow.subscribe, flow.getView, flow.getView);
  const { phase, truth } = view;
  const made = truth.kind === "made" ? truth : undefined;
  const words = keysTruth(made?.custody, made?.how ?? "start", place);

  const startPhase = useRef(phase).current;
  const v = useForgeValues({
    fly: startPhase === "explain" ? 0 : 1,
    tight: startPhase === "done" ? 1 : 0,
    fuse: startPhase === "done" ? 1 : 0,
    shieldIn: startPhase === "explain" ? 0 : 1,
  });
  const [closed, setClosed] = useState(startPhase === "done");
  const [fusing, setFusing] = useState(false);
  const [stampPlay, setStampPlay] = useState(false);
  const [still, setStill] = useState(false);

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = useCallback((fn: () => void, wait: number) => {
    timers.current.push(setTimeout(fn, ms(wait)));
  }, []);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // ── measure the explainer row slots (window coords) relative to the stage centre, so the keys lift off where they're read about
  const stageRef = useRef<ComponentRef<typeof View>>(null);
  const slotRefs = [useRef<ComponentRef<typeof View>>(null), useRef<ComponentRef<typeof View>>(null), useRef<ComponentRef<typeof View>>(null)];
  const measure = useCallback(() => {
    requestAnimationFrame(() => {
      stageRef.current?.measureInWindow((sx, sy, sw, sh) => {
        const ccx = sx + sw / 2;
        const ccy = sy + sh / 2;
        const out = [0, 0, 0, 0, 0, 0];
        let n = 0;
        slotRefs.forEach((r, i) =>
          r.current?.measureInWindow((x, y, w, h) => {
            out[i * 2] = x + w / 2 - ccx;
            out[i * 2 + 1] = y + h / 2 - ccy;
            if (++n === 3) v.slots.set(out);
          }),
        );
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    v.slotH.set(SLOT_H);
  }, [v.slotH]);

  const scheduleClosed = useCallback(() => setClosed(true), []);
  const fade = useCallback(
    (to: number, wait = duration.crossfade) => withTiming(to, { duration: ms(wait), easing: ease.out, reduceMotion: ReduceMotion.Never }),
    [],
  );

  // ── explain -> forge: the keys take off from the list, then the ring closes once
  // a forge the screen opened on (a failure, a dev state) starts here too: the keys are in orbit already, the ring closes
  const forgeStarted = useRef(startPhase === "done");
  useEffect(() => {
    if (phase !== "forge" || forgeStarted.current) return;
    forgeStarted.current = true;
    v.shieldIn.set(reduced ? fade(1) : withSpring(1, springs.settle));
    v.fly.forEach((f, i) => f.set(reduced ? fade(1) : withDelay(ms(i * 60), withSpring(1, springs.glide))));
    if (truth.kind === "failed") return;
    haptic("arm");
    // why Never: the ring is the forge's progress, not decoration: under Reduce Motion it still closes, faster
    v.tight.set(
      withDelay(
        ms(reduced ? 0 : 240),
        withTiming(1, { duration: ms(reduced ? duration.crossfade : RING_MS), easing: ease.out, reduceMotion: ReduceMotion.Never }, (done) => {
          "worklet";
          if (done) scheduleOnRN(scheduleClosed);
        }),
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // ── the wait: only when the report says it's still under way, and only past a beat of reading
  useEffect(() => {
    setStill(false);
    if (phase !== "forge" || truth.kind !== "making") return;
    const t = setTimeout(() => setStill(true), ms(STILL_MS));
    return () => clearTimeout(t);
  }, [phase, truth.kind]);

  // ── a failure: the keys loosen back (quickly: leaving is quick); a retry closes the ring again
  useEffect(() => {
    if (phase !== "forge") return;
    if (truth.kind === "failed") {
      setClosed(false);
      v.tight.set(withTiming(0, { duration: ms(duration.fast), easing: ease.out }));
    } else if (!closed && forgeStarted.current) {
      v.tight.set(
        withTiming(1, { duration: ms(reduced ? duration.crossfade : RING_MS), easing: ease.out, reduceMotion: ReduceMotion.Never }, (done) => {
          "worklet";
          if (done) scheduleOnRN(scheduleClosed);
        }),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truth.kind]);

  // ── fuse -> receipt: when the ring has closed and the report says made, never before
  useEffect(() => {
    if (phase !== "forge" || !closed || truth.kind !== "made" || fusing) return;
    setFusing(true);
    v.fuse.set(reduced ? fade(1) : withTiming(1, { duration: ms(420), easing: ease.inOut }));
    later(
      () => {
        haptic("heavy");
        if (!reduced) {
          v.bump.set(withSequence(withTiming(1, { duration: ms(90), easing: ease.out }), withSpring(0, springs.pop)));
          v.open.set(withSequence(withTiming(0.8, { duration: ms(140), easing: ease.out }), withTiming(0, { duration: ms(700), easing: ease.sylo })));
        }
        v.flare.set(0);
        v.flare.set(withTiming(1, { duration: ms(560), easing: ease.out }));
      },
      reduced ? 120 : 330,
    );
    later(
      () => {
        flow.fused();
        setStampPlay(true);
      },
      reduced ? 260 : 700,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, closed, truth.kind]);

  // ── copy
  const status = forgeStatus(truth, still);
  const heading = headingFor(phase, truth, words.lost);
  const rows: Record<KeyId, { title: string; line: string }> = { pod: words.key, passkey: words.presence, kit: words.kit };

  // the forge is spoken as it goes (iOS ignores liveRegion): a failure at once, the rest politely
  useEffect(() => {
    // (a step not ready with no sentence of the core's to give says its heading)
    if (phase === "forge") announce(status ?? heading.title, { assertive: truth.kind === "failed", shownIn: "live-region" });
    if (phase === "done") announce(heading.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, phase]);

  // what the progress bar says: the report, as the status line says it
  const forgeValue = phase === "done" ? heading.title : (status ?? (phase === "explain" ? t`Not started` : heading.title));
  const forgeBusy = phase === "forge" && truth.kind !== "failed";

  const travel = reduced ? 0 : distance.base;
  const column = Math.min(winW - layout.gutter.compact * 2, layout.onboardingColumn);
  const wide = useWideStep();

  const hero = <Clay name="ill-privacy" size={128} pop={startPhase === "explain"} delay={120} />;

  let footer: ReactNode;
  if (phase === "explain") footer = <Button label={t`Continue`} onPress={() => flow.go()} />;
  else if (phase === "forge" && truth.kind === "failed")
    footer = (
      <View style={styles.pair}>
        {/* why: only where the core can be asked now; once asked, it waits on the core's next word rather than asking twice */}
        {truth.canRetry ? <Button label={t`Try again`} loading={view.retried} disabled={view.retried} onPress={() => flow.retry()} /> : null}
        <Button
          label={t`Continue`}
          variant={truth.canRetry ? "secondary" : "ink"}
          onPress={() => flow.goOn()}
          accessibilityHint={t`Goes on without your keys for now`}
        />
      </View>
    );
  else if (phase === "forge") footer = <Button label={t`Continue`} loading disabled accessibilityHint={t`Waits until your keys are made`} />;
  else footer = <Button label={t`Continue`} onPress={() => flow.goOn()} />;

  const footerKey = phase === "forge" && truth.kind === "failed" ? "failed" : phase;
  const footerBlock = (
    <View style={styles.cta}>
      <LayoutAnimationConfig skipEntering>
        <Animated.View key={footerKey} entering={swapEnter(travel)} exiting={swapExit(travel)}>
          {footer}
        </Animated.View>
      </LayoutAnimationConfig>
    </View>
  );

  const madeDay = made?.at ?? madeAt;
  // only a join with the words is timed from its start: a pairing's began on the screen before
  const keysTook = made?.keysMs !== undefined ? seconds(made.keysMs) : undefined;
  const joinTook = made?.how === "join" && made.tookMs !== undefined ? seconds(made.tookMs) : undefined;
  const took = keysTook !== undefined ? t`keys in ${keysTook}` : joinTook !== undefined ? t`joined in ${joinTook}` : null;
  const deviceKeyWhere = lowerFirst(words.key.where);
  const receiptDay = [madeDay === null || madeDay === undefined ? null : formatMadeOn(madeDay), took].filter(Boolean).join(" · ");

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      {/* why: signed in and the keys exist: there's no true way back to the code */}
      <Stack.Screen options={{ gestureEnabled: false }} />
      <ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        contentContainerStyle={[styles.scroll, { width: column, paddingTop: insets.top }, wide && WIDE.scroll]}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
      >
        <WideRoom above padded={insets.top} />
        <StepTop />

        <View style={styles.heading}>
          <Text variant="eyebrow">
            <Trans>Your keys</Trans>
          </Text>
          <View style={styles.titleSlot}>
            {/* the step's first heading sits still as the page comes in; a new beat's swaps in place */}
            <LayoutAnimationConfig skipEntering>
              <Animated.View key={heading.title} entering={swapEnter(travel)} exiting={swapExit(travel)}>
                <Text variant="display" accessibilityRole="header">
                  {heading.title}
                </Text>
              </Animated.View>
            </LayoutAnimationConfig>
          </View>
          <View style={styles.ledeSlot}>
            <LayoutAnimationConfig skipEntering>
              <Animated.View key={heading.lede} entering={swapEnter(travel)} exiting={swapExit(travel)}>
                <Text variant="body" color="tertiary">
                  {heading.lede}
                </Text>
              </Animated.View>
            </LayoutAnimationConfig>
          </View>
        </View>

        <View style={wide ? styles.groupWide : styles.group}>
          {/* the forge, to assistive tech: one progress bar whose value is what the report says */}
          {/* (react-native-web reads the aria- props, not accessibilityValue's text or accessibilityState's busy) */}
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t`Your keys`}
            accessibilityValue={{ text: forgeValue }}
            accessibilityState={{ busy: forgeBusy }}
            aria-valuetext={forgeValue}
            aria-busy={forgeBusy}
          >
            <ForgeStage
              stageRef={stageRef}
              v={v}
              orbiting={phase === "forge" && !fusing}
              reduced={reduced}
              hero={hero}
              onLayout={measure}
              style={styles.stage}
            />
          </View>

          <View style={[styles.lower, { minHeight: LOWER_H }]}>
            {phase === "explain" ? (
              <Animated.View key="rows" exiting={swapExit(travel)} style={styles.rows} onLayout={measure}>
                {KEY_ORDER.map((id, i) => (
                  <View key={id} style={styles.row} accessible accessibilityLabel={`${rows[id].title}. ${rows[id].line}`}>
                    <View ref={slotRefs[i]} style={[styles.slot, { width: SLOT_H * KEY_ASPECT + 18 }]} />
                    <View style={styles.rowText}>
                      <Text variant="headline">{rows[id].title}</Text>
                      <Text variant="subheadline" color="secondary">
                        {rows[id].line}
                      </Text>
                    </View>
                  </View>
                ))}
              </Animated.View>
            ) : phase === "forge" ? (
              <Animated.View key="status" entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.statusWrap}>
                <View style={styles.status} accessibilityLiveRegion={truth.kind === "failed" ? "assertive" : "polite"}>
                  {/* the first line comes in with the status block around it (one rise, not two); a new line swaps in place */}
                  <LayoutAnimationConfig skipEntering>
                    {status ? (
                      <Animated.View key={status} entering={swapEnter(travel)} exiting={swapExit(travel)}>
                        {truth.kind === "making" ? (
                          // the shimmer draws its words in slices, which react-native-web doesn't hide from a screen reader: they're hidden
                          // here, and the live region reads the words once
                          <>
                            <View aria-hidden>
                              <ShimmerText text={status} variant="subheadline" color="secondary" />
                            </View>
                            <Text variant="subheadline" style={styles.spoken}>
                              {status}
                            </Text>
                          </>
                        ) : (
                          <Text variant="subheadline" color={truth.kind === "failed" ? "primary" : "secondary"} align="center">
                            {status}
                          </Text>
                        )}
                      </Animated.View>
                    ) : null}
                  </LayoutAnimationConfig>
                </View>
              </Animated.View>
            ) : (
              <View key="done" style={styles.receipt}>
                <StampCard
                  family={place.family}
                  title={words.made}
                  lines={[t`Device key: ${deviceKeyWhere}`, words.presence.receipt]}
                  madeOn={receiptDay}
                  play={stampPlay}
                  reduced={reduced}
                />
              </View>
            )}
          </View>
        </View>
        {wide ? <View style={WIDE.under}>{footerBlock}</View> : null}
        <WideRoom />
      </ScrollView>
      <StatusVeil shown={scrolled} />

      {wide ? null : <View style={[styles.footer, styles.column, { width: column, paddingBottom: Math.max(insets.bottom, 16) }]}>{footerBlock}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { alignSelf: "center" },
  heading: { gap: 12 },
  titleSlot: { minHeight: 44 },
  // why: the lede slot keeps the longest lede's height, so the stage never hops between beats
  ledeSlot: { marginTop: 4, minHeight: 48 },
  scroll: { flexGrow: 1, alignSelf: "center", paddingBottom: 16 },
  group: { flexGrow: 1, justifyContent: "center", paddingTop: 16 },
  groupWide: { paddingTop: 16 },
  stage: { height: STAGE_H },
  lower: { justifyContent: "flex-start" },
  rows: { gap: 14 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  slot: { height: SLOT_H + 4 },
  rowText: { flex: 1, gap: 2 },
  statusWrap: { alignItems: "center", paddingTop: 20 },
  status: { minHeight: 22, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  receipt: { paddingTop: 12 },
  footer: { paddingTop: 12 },
  cta: { minHeight: layout.hero, justifyContent: "flex-end" },
  pair: { gap: 10 },
  // read, not seen: the shimmer above is what's seen
  spoken: { position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 },
});
