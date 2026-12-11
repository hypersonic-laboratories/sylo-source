/**
 * Keys, with "Keys forged here": the prototype's, on the mock key maker (the sample-data build; the signed-in build's is
 * features/onboarding/keys, on the device src/core really makes). Design intent:
 *  1. Three beats on one stage, never a cut: explain → forge → receipt. The heading line, the stage
 *     and the lower slot stay put; only what's in them changes (morph, don't cut).
 *  2. Explainer (security checkpoint): the hedgehog holds the shield; three clay keys sit in a list,
 *     each one a thing this flow really makes (pod key, passkey, Emergency Kit). No grant here.
 *  3. "Continue": the keys lift off the list and take orbit around the shield (glide, 60 ms apart),
 *     while the hedgehog hands over to the shield. The mascot is gone before any grant.
 *  4. Hold (⚑ A/B with tap): the orbit tightens toward the ring and *speeds up* (ω ∝ 1/r²), the glow
 *     rises to .6, the Sylo Light ring closes in 1.2 s; three `select` ticks then `arm`. Let go early
 *     and it drains in 250 ms: slow where you decide, fast where it answers.
 *  5. Honest: the forge waits on the mock key maker. Slower than the
 *     animation? The keys keep orbiting, "Still forging…". Cancelled? They loosen back, no scold.
 *  6. Fuse: the keys spiral into the shield, its seams flare with light, `pop` + `heavy` on contact.
 *  7. Receipt: a clay wax seal stamps a small card "Made on this iPhone · date" + "Your keys are made
 *     on this device." (squash + 600 ms sheen + `success`). The device family is read, never assumed.
 *     The prototype footnote shows in every beat: every claim on screen must be true in this build.
 *  8. Deep gradient once (Make my keys); everything else ink. One moving light (the ring).
 *  9. Reduce Motion: no orbit or travel; keys crossfade, ring/glow still fill, stamp fades in.
 * 10. Dev: ?state=explainer|forge|still|done · ?variant=hold|tap · ?autoplay=hold|tap|1 · &slow=1 · &rm=1.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, Stack, useLocalSearchParams } from "expo-router";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedReaction,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { announce, distance, duration, ease, haptic, layout, ms, springs, useReducedMotion, useScreenReader, useTheme } from "@/design";
import { ForgeButton } from "@/features/keys/ForgeButton";
import { ForgeStage, useForgeValues } from "@/features/keys/ForgeStage";
import { KEY_ART, KEY_ASPECT, KEY_ORDER, type KeyId } from "@/features/keys/keyArt";
import { StampCard } from "@/features/keys/StampCard";
import { backTo } from "@/features/onboarding/back-to";
import { useStepBack } from "@/features/onboarding/no-way-back";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { WideRoom } from "@/features/onboarding/WideRoom";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { familyWord } from "@/features/settings/account-lines";
import { ShimmerText } from "@/fx/ShimmerText";
import { useLanguageUpdates } from "@/i18n/Provider";
import { deviceFamily, formatMadeOn, keys } from "@/keys/mock";
import { STEP_ROUTE, useOnboarding } from "@/state/onboarding";
import { Button, Clay, StatusVeil, Text, useScrolled } from "@/ui";
import { useBiometryName } from "@/ui/useBiometryName";

type Phase = "explainer" | "forge" | "done";
type Busy = null | "holding" | "forging" | "still" | "fusing";
type DevState = "explainer" | "forge" | "still" | "done";

const HOLD_MS = 1200;
const FORGE_BEAT = 600; // the tight, fast orbit between commit and fuse
const SLOT_H = 38; // key height in the explainer rows
const LOWER_H = 172; // the lower slot: rows (explainer) · status (forge) · receipt (done)
// why fixed: stage + lower are one group, centred between the lede and the footer; a constant height
// keeps the stage still between beats (the keys fly from measured row slots to the orbit)
const STAGE_H = 200;
/** How long after one move a second press is taken for the same one (ms), as every step guards its own. */
const MOVE_GUARD_MS = 800;

export function PrototypeKeys() {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  // at large sizes a step outgrows the window and its words scroll under the clock: the veil covers them
  const [scrolled, onScroll] = useScrolled();
  const { width: winW } = useWindowDimensions();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; variant?: string; slow?: string; rm?: string }>();
  const dev = __DEV__ ? (params.state as DevState | undefined) : undefined;
  const autoplay = __DEV__ ? params.autoplay : undefined;
  const variant: "hold" | "tap" = params.variant === "tap" || autoplay === "tap" ? "tap" : "hold";
  const slow = __DEV__ && params.slow === "1";
  useDevReduceMotion(params.rm);
  const reduced = useReducedMotion();
  const sr = useScreenReader();
  const bio = useBiometryName();
  const family = deviceFamily();
  // what you could lose: the device (on the web, "lose this browser" isn't something people say)
  const lost = family === "browser" ? t`device` : familyWord(family);

  const startPhase: Phase = dev === "done" ? "done" : dev === "forge" || dev === "still" ? "forge" : "explainer";
  const [phase, setPhase] = useState<Phase>(startPhase);
  const [busy, setBusy] = useState<Busy>(dev === "still" ? "still" : null);
  const [note, setNote] = useState<string | null>(null);
  const [madeAt, setMadeAt] = useState<number>(() => useOnboarding.getState().keysMadeAt ?? Date.now());
  const [stampPlay, setStampPlay] = useState(false);

  const inForge = startPhase !== "explainer";
  const v = useForgeValues({
    fly: inForge ? 1 : 0,
    tight: dev === "still" ? 1 : dev === "done" ? 1 : 0,
    fuse: dev === "done" ? 1 : 0,
    shieldIn: inForge ? 1 : 0,
  });
  const holding = useSharedValue(false);

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = useCallback((fn: () => void, wait: number) => {
    timers.current.push(setTimeout(fn, ms(wait)));
  }, []);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  // ── measure the explainer row slots (window coords) relative to the stage centre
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

  // ── haptic ramp while holding: three `select` ticks at 25/50/75%, `arm` at 100% (Pulsar ramp
  // in the design; expo-haptics can only tick, so the ramp is approximated by detents)
  useAnimatedReaction(
    () => Math.floor(v.tight.get() * 4),
    (cur, prev) => {
      if (holding.get() && prev !== null && cur > prev && cur >= 1 && cur <= 3) scheduleOnRN(haptic, "select");
    },
  );

  // ── explainer -> forge: the keys take off from the list
  const toForge = () => {
    setPhase("forge");
    setNote(null);
    v.shieldIn.set(
      reduced ? withTiming(1, { duration: ms(duration.crossfade), easing: ease.out, reduceMotion: ReduceMotion.Never }) : withSpring(1, springs.settle),
    );
    v.fly.forEach((f, i) =>
      f.set(
        reduced
          ? withTiming(1, { duration: ms(duration.crossfade), easing: ease.out, reduceMotion: ReduceMotion.Never })
          : // why: 60 ms apart reads as three objects lifting off, not one block (stagger for causality)
            withDelay(ms(i * 60), withSpring(1, springs.glide)),
      ),
    );
  };
  const toExplainer = () => {
    setPhase("explainer");
    setNote(null);
    v.tight.set(withTiming(0, { duration: ms(duration.quick), easing: ease.out }));
    v.shieldIn.set(withTiming(0, { duration: ms(duration.fast), easing: ease.out }));
    v.fly.forEach((f) => f.set(reduced ? withTiming(0, { duration: ms(duration.quick), easing: ease.out }) : withSpring(0, springs.settle)));
  };

  const forge = async () => {
    let genDone = false;
    const gen = keys.createKeys({ delayMs: slow ? 4200 : undefined }).then((r) => {
      genDone = true;
      return r;
    });
    // why: the tight orbit is one short beat (a presentation minimum, like ActionButton's 400 ms
    // pending floor), never a fake hold: if the keys aren't ready by its end, say so and keep orbiting
    await new Promise((r) => setTimeout(r, ms(FORGE_BEAT)));
    if (!alive.current) return;
    if (!genDone) setBusy("still");
    const res = await gen;
    if (!alive.current) return;
    fuse(res.createdAt);
  };

  const cancel = (message: string | null) => {
    setBusy(null);
    setNote(message);
    // leaving is quick
    v.tight.set(withTiming(0, { duration: ms(duration.fast), easing: ease.out }));
  };

  const armed = () => {
    holding.set(false);
    haptic("arm");
    setBusy("forging");
    forge();
  };

  const holdStart = () => {
    if (busy && busy !== "holding") return;
    setNote(null);
    setBusy("holding");
    holding.set(true);
    v.tight.set(
      // why Never: the hold is user-paced progress, not decoration; under Reduce Motion it must still
      // take 1.2 s (System would complete it instantly and forge on press-in)
      withTiming(1, { duration: ms(HOLD_MS), easing: ease.linear, reduceMotion: ReduceMotion.Never }, (done) => {
        "worklet";
        if (done) scheduleOnRN(armed);
      }),
    );
  };
  const holdEnd = () => {
    if (busy !== "holding") return;
    if (v.tight.get() >= 1) return; // armed already scheduled
    holding.set(false);
    // a release under a quarter is a tap: teach the hold, once, in words (never only by motion)
    cancel(v.tight.get() < 0.25 ? t`Keep holding until the ring closes.` : null);
  };
  const tapActivate = () => {
    if (busy) return;
    setNote(null);
    setBusy("forging");
    // the tap: the orbit tightens on its own while the keys are made
    v.tight.set(
      reduced
        ? withTiming(1, { duration: ms(duration.crossfade), easing: ease.out, reduceMotion: ReduceMotion.Never })
        : withTiming(1, { duration: ms(600), easing: ease.out }),
    );
    // the tap's one haptic (one per user action; the button itself stays silent)
    haptic("arm");
    forge();
  };

  // ── fuse -> receipt
  const fuse = (at: number) => {
    setBusy("fusing");
    setMadeAt(at);
    useOnboarding.getState().set({ keysMadeAt: at });
    const fade = { duration: ms(duration.crossfade), easing: ease.out, reduceMotion: ReduceMotion.Never };
    // why: inOut, not ease-in: the spiral still starts at once, and the keys arrive together
    v.fuse.set(reduced ? withTiming(1, fade) : withTiming(1, { duration: ms(420), easing: ease.inOut }));
    later(
      () => {
        haptic("heavy"); // the frame the keys meet the shield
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
        setPhase("done");
        setBusy(null);
        setStampPlay(true);
      },
      reduced ? 260 : 700,
    );
  };

  // ── done -> Kit: one press, one move (a second tap as the Kit comes in would push it twice)
  const movedAt = useRef(0);
  const next = useCallback(() => {
    if (Date.now() - movedAt.current < MOVE_GUARD_MS) return;
    movedAt.current = Date.now();
    const step = useOnboarding.getState().advance("keys");
    router.push(`${STEP_ROUTE[step]}${autoplay === "1" ? "?autoplay=1" : ""}` as Href);
  }, [autoplay]);

  // ── dev autoplay
  useEffect(() => {
    if (!__DEV__ || !autoplay || dev) return;
    later(() => toForge(), 900);
    if (variant === "tap") later(() => tapActivate(), 2300);
    else later(() => holdStart(), 2300);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (__DEV__ && autoplay === "1" && phase === "done" && !dev) later(next, 2200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // ── copy
  const heading = {
    explainer: {
      // "made here" held together: the title never leaves "here." alone on its last line
      title: t`Three keys, made here.`,
      lede: t`Your keys are made on this device. While sealed, nobody can open your pod without your keys, including us.`,
    },
    forge: {
      title: t`Make your keys.`,
      lede: variant === "hold" ? t`Hold the button until the ring closes.` : t`Tap the button.`,
    },
    done: { title: t`Your keys are made.`, lede: t`Next, your Emergency Kit: the way back in if you lose this ${lost}.` },
  }[phase];

  const rows: Record<KeyId, string> = {
    pod: t`Encrypts your pod in storage.`,
    passkey: t`Opens your pod with ${bio}.`,
    kit: t`24 words, in case you lose this ${lost}.`,
  };

  const status = busy === "holding" ? t`Keep holding…` : busy === "still" ? t`Still forging…` : busy === "forging" ? t`Forging…` : note;

  const travel = reduced ? 0 : distance.base;
  const column = Math.min(winW - layout.gutter.compact * 2, layout.onboardingColumn);
  // a wide web window: one centred composition, the button under the stage (features/onboarding/wide)
  const wide = useWideStep();

  const back = phase === "explainer" ? () => (router.canGoBack() ? router.back() : backTo("/phone-code")) : phase === "forge" ? toExplainer : undefined;
  // why: mid-forge the way back is unavailable; it fades (150 ms) instead of popping out
  const backHidden = phase === "forge" && !!busy;
  // the forge has no swipe back (Stack.Screen below), so Android's Back does what the arrow does there, and nothing mid-forge
  useStepBack(phase === "forge" && !busy ? toExplainer : undefined);

  // status lines are spoken (iOS ignores liveRegion): errors and the cancel note at once, the rest politely
  useEffect(() => {
    if (phase === "forge" && status) announce(status, { assertive: status === note, shownIn: "live-region" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const hero = <Clay name="ill-privacy" size={128} pop={startPhase === "explainer"} delay={120} />;

  let footer: ReactNode;
  if (phase === "explainer") footer = <Button label={t`Continue`} onPress={toForge} />;
  else if (phase === "forge")
    footer = (
      <ForgeButton
        label={t`Make my keys`}
        variant={variant}
        progress={v.tight}
        busy={!!busy && busy !== "holding"}
        onHoldStart={holdStart}
        onHoldEnd={holdEnd}
        onActivate={tapActivate}
        // why: VoiceOver activates with one double-tap, so it never needs to hold
        accessibilityHint={sr || variant === "tap" ? t`Makes your keys.` : t`Press and hold until the ring closes.`}
      />
    );
  else footer = <Button label={t`Continue`} onPress={next} />;

  const footerBlock = (
    <>
      {/* why every beat: every claim must be literally true, and this
          build’s keys are a mock, so the qualifier sits under the explainer’s claims too */}
      {/* capped (1.6x): the footer never scrolls, and at AX5 three lines of it left the page a
          sliver to scroll in; it still reads at 21 pt */}
      <Text variant="footnote" color="tertiary" align="center" style={styles.proto} maxFontSizeMultiplier={1.6}>
        <Trans>Prototype keys: nothing is encrypted yet.</Trans>
      </Text>
      {/* the button swaps in place, the old one leaving as the new arrives (it vanished in one
          frame before); the slot keeps the hero CTA’s height, so the line above never hops 6 pt */}
      <View style={styles.cta}>
        <LayoutAnimationConfig skipEntering>
          <Animated.View key={phase === "forge" ? "forge" : `ink-${phase}`} entering={swapEnter(travel)} exiting={swapExit(travel)}>
            {footer}
          </Animated.View>
        </LayoutAnimationConfig>
      </View>
    </>
  );

  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      {/* why: once keys exist (or are being made), swiping back to the code step would lie about state */}
      <Stack.Screen options={{ gestureEnabled: phase === "explainer" }} />
      <ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        style={styles.fill}
        // why: at accessibility text sizes the column outgrows the screen; it scrolls, the footer stays
        contentContainerStyle={[styles.scroll, { width: column, paddingTop: insets.top }, wide && WIDE.scroll]}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
        scrollEnabled
      >
        <WideRoom above padded={insets.top} />
        {back ? <StepTop onBack={back} hidden={backHidden} /> : <StepTop />}

        {/* heading: the eyebrow holds still; title and lede swap in place */}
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

        {/* stage + lower slot: one group, centred in the room between the lede and the footer */}
        <View style={wide ? styles.groupWide : styles.group}>
          <ForgeStage stageRef={stageRef} v={v} orbiting={phase === "forge"} reduced={reduced} hero={hero} onLayout={measure} style={styles.stage} />

          <View style={[styles.lower, { minHeight: LOWER_H }]}>
            {phase === "explainer" ? (
              <Animated.View key="rows" exiting={swapExit(travel)} style={styles.rows} onLayout={measure}>
                {KEY_ORDER.map((id, i) => (
                  <View key={id} style={styles.row} accessible accessibilityLabel={`${KEY_ART[id].title}. ${rows[id]}`}>
                    <View ref={slotRefs[i]} style={[styles.slot, { width: SLOT_H * KEY_ASPECT + 18 }]} />
                    <View style={styles.rowText}>
                      <Text variant="headline">{KEY_ART[id].title}</Text>
                      <Text variant="subheadline" color="secondary">
                        {rows[id]}
                      </Text>
                    </View>
                  </View>
                ))}
              </Animated.View>
            ) : phase === "forge" ? (
              <Animated.View key="status" entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.statusWrap}>
                <View style={styles.status} accessibilityLiveRegion={note && status === note ? "assertive" : "polite"}>
                  {/* the first line comes in with the status block around it (one rise, not two); a new line swaps in place */}
                  <LayoutAnimationConfig skipEntering>
                    {status ? (
                      <Animated.View key={status} entering={swapEnter(travel)} exiting={swapExit(travel)}>
                        {busy === "still" ? (
                          <ShimmerText text={status} variant="subheadline" color="secondary" />
                        ) : (
                          <Text variant="subheadline" color="secondary" align="center">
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
                <StampCard family={family} madeOn={formatMadeOn(madeAt)} play={stampPlay} reduced={reduced} />
              </View>
            )}
          </View>
        </View>
        {wide ? <View style={WIDE.under}>{footerBlock}</View> : null}
        <WideRoom />
      </ScrollView>
      <StatusVeil shown={scrolled} />
      {back ? <StepBack onBack={back} hidden={backHidden} /> : null}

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
  ledeSlot: { marginTop: 4, minHeight: 66 },
  scroll: { flexGrow: 1, alignSelf: "center", paddingBottom: 16 },
  group: { flexGrow: 1, justifyContent: "center", paddingTop: 16 },
  // a wide web window: the group sits in the composition (the scroll centres the whole of it)
  groupWide: { paddingTop: 16 },
  stage: { height: STAGE_H },
  lower: { justifyContent: "flex-start" },
  proto: { marginBottom: 12 },
  rows: { gap: 14 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  slot: { height: SLOT_H + 4 },
  rowText: { flex: 1, gap: 2 },
  // why 20: the status reads as the stage's caption, just under the orbit, not a line in a void
  statusWrap: { alignItems: "center", paddingTop: 20 },
  status: { minHeight: 22, alignItems: "center", justifyContent: "center" },
  receipt: { paddingTop: 12 },
  footer: { paddingTop: 12 },
  // the 56 pt hero face (Make my keys) and the 50 pt ink one (Continue) share one bottom edge
  cta: { minHeight: layout.hero, justifyContent: "flex-end" },
});
