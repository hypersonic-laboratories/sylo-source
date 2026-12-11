/**
 * The globe being born: the first time a person's globe exists (onboarding, after their import is filed by who or what each note is
 * about), a full-screen moment over the guide in which it is built for the first time from what came in, on the live globe's own model and
 * renderer (features/mepedia/globe, `birth`), never a video or a picture. Then back to the guide, or on by the walk where the import was the
 * last thing to do (the guide decides).
 *
 *                         ·  ·    ·
 *                    ·   ╭───────╮  ·            you a point of light; a sphere gathering round you from scattered points;
 *                       ╱ Maya ◉ ╲               meridians drawing on; the pages ring by ring, closest first, each popping
 *                      │  ◉ You   │  ·           with its name a beat after; connections arcing in; one pass of light
 *                       ╲ ◉ Lisbon╱
 *                        ╰───────╯
 *              23 people, places and things      the count lands as it settles (the true count of subjects)
 *                from what you brought in
 *       (◕‿◕) ╭──────────────────────────────╮   the creature, perched, says one line
 *             │ That's your world so far. …  │
 *   [                 Continue                 ]
 *
 * - Timing is ./birth's plan (under four seconds); a tap anywhere completes it at once (the settled globe and the count), and after that
 *   the globe turns slowly and can be turned by hand. A light haptic as each ring arrives, one success haptic as it settles (one, a tap
 *   included).
 * - Reduce Motion: never built; the settled globe, its count and its line fade in together.
 * - Screen readers: the moment is modal; while it plays, one button reads the count and the first few names and completes it, with a
 *   Continue action; once settled, focus moves to the count (the same words, the same action), then the Continue button.
 * - Never blocks: Continue appears as it settles, and a tap gets there at once.
 * - Dev (the sample-data build, through the guide's dev states): `&at=<s>` holds it at that moment; `window.__syloBorn` (web) reads and
 *   moves its clock, and says the frame times it measured (headless checks: a hidden tab draws about a frame a second).
 */

import { t } from "@lingui/core/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import { type AccessibilityActionEvent, AccessibilityInfo, findNodeHandle, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { duration, haptic, layout, ms, radius, springs, tween, useTheme } from "@/design";
import { birthPlan, ringArrived, ringsAt } from "@/features/mepedia/globe/birth";
import { useGlobeCamera } from "@/features/mepedia/globe/camera";
import { Globe } from "@/features/mepedia/globe/Globe";
import { useGlobeModel } from "@/features/mepedia/globe/model";
import type { PageEntry } from "@/features/mepedia/pages/source";
import { drawnPages } from "@/features/mepedia/pages/view";
import { bornCount, bornFrom, bornLabel, bornLine, firstNames } from "@/features/onboarding/guide/born";
import { Perch } from "@/features/onboarding/Perch";
import { useWideStep } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, lastWordsTogether, Text } from "@/ui";

/** After it has settled, the clock runs on this long (s) for the slow sway; far longer than anyone stays. */
const SWAY_FOR = 900;
/** The creature's box (pt), as the guide's perch. */
const PERCH = 56;
/** The count's landing: a short rise on ease-out. */
const LAND_RISE = 6;
/** The count's room under the globe, and the stage's beyond the globe (names under the lowest discs, a breath above). */
const COUNT_H = 80;
const STAGE_PAD = 76;
/** The creature's hop as it settles (pt). */
const HOP = 10;

export type GlobeBornProps = {
  /** The person's pages as they stood when it began (You among them, closest first): held, so nothing moves under the moment. */
  pages: readonly PageEntry[];
  reduced: boolean;
  /** The creature's name, for its line to a screen reader. */
  name: string;
  /** Continue: the guide takes it from here (back to the guide, or on by the walk). */
  onDone: () => void;
  /** Dev: hold it at this moment (s). */
  at?: number;
};

export function GlobeBorn({ pages, reduced, name, onDone, at }: GlobeBornProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const wide = useWideStep();
  const win = useWindowDimensions();
  const drawn = useMemo(() => drawnPages(pages), [pages]);
  const model = useGlobeModel(drawn, wide ? "wide" : "phone");
  const plan = useMemo(
    () =>
      birthPlan(
        model.pages.map((p) => p.ring),
        model.links.length,
      ),
    [model],
  );
  const camera = useGlobeCamera(reduced);
  const count = pages.filter((p) => p.id !== "you").length;
  const names = firstNames(pages);
  const label = bornLabel(count, names, count > names.length);
  const line = bornLine(count);

  // ── the stage: the globe as big as the room allows (names hang under the discs at its foot), it and the count centred in what the
  // creature and Continue leave, so a tall phone never strands the globe far above its count
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const r0 = room.w ? Math.round(Math.max(90, Math.min(room.w / 2 - 30, (room.h - COUNT_H - STAGE_PAD) / 2, wide ? 250 : 190))) : 0;
  const stage = { w: room.w, h: r0 ? Math.min(room.h - COUNT_H, 2 * r0 + STAGE_PAD) : 0 };

  // ── the clock: 0 → total on its own beat (linear: every curve is the plan's own), then on slowly for the sway
  const clock = useSharedValue(at ?? (reduced ? plan.total : 0));
  const jumped = useSharedValue(false);
  const [settled, setSettled] = useState(() => reduced || (at ?? 0) >= plan.settle);
  const thanked = useRef(false);
  // the creature watches from its perch the whole time, and hops once as it settles (never under Reduce Motion)
  const tilt = useSharedValue(0);
  const hop = useSharedValue(0);
  const settle = () => {
    setSettled(true);
    if (thanked.current) return;
    thanked.current = true;
    haptic("success");
    if (!reduced) hop.set(withSequence(withTiming(-HOP, tween(duration.fast)), withSpring(0, springs.plush)));
  };
  // it starts once the globe is on the stage and has painted once (the stage is measured first): never a clock running over nothing
  const staged = r0 > 0;
  useEffect(() => {
    if (at !== undefined || reduced) {
      if (reduced) settle();
      return;
    }
    // a tap before the stage was measured has already jumped to the end (and set off the sway): the build never starts over after it
    if (!staged || clock.get() >= plan.total) return;
    const raf = requestAnimationFrame(() =>
      clock.set(withSequence(withTiming(plan.total, tween(plan.total * 1000, "linear")), withTiming(plan.total + SWAY_FOR, tween(SWAY_FOR * 1000, "linear")))),
    );
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimation(clock);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staged]);

  /** A tap: straight to the settled globe and its count, then the sway as if it had played. */
  const complete = () => {
    if (clock.get() >= plan.total) return;
    jumped.set(true);
    cancelAnimation(clock);
    clock.set(plan.total);
    if (!reduced && at === undefined) clock.set(withTiming(plan.total + SWAY_FOR, tween(SWAY_FOR * 1000, "linear")));
  };

  // a light haptic as each ring starts to arrive (never on a tap's jump), and the settle (the success haptic, the count, Continue)
  useAnimatedReaction(
    () => ringsAt(plan, clock.get()),
    (now, before) => {
      if (ringArrived(before, now) && !jumped.get()) scheduleOnRN(haptic, "commit");
    },
  );
  useAnimatedReaction(
    () => clock.get() >= plan.settle,
    (now, before) => {
      if (now && before === false) scheduleOnRN(settle);
    },
  );

  // ── coming and going: the moment fades in over the guide (the finished globe with it, under Reduce Motion), and out on Continue
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.set(withTiming(1, tween(reduced ? 300 : duration.fast)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const leaving = useRef(false);
  // the fade out's end calls the guide back; a moment gone before it (a sign-out mid-fade) never does
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  const done = () => {
    if (leaving.current) return;
    leaving.current = true;
    shown.set(withTiming(0, tween(duration.fast)));
    leaveTimer.current = setTimeout(onDone, ms(duration.fast));
  };
  const fade = useAnimatedStyle(() => ({ opacity: shown.get() }));

  // the count lands, and the creature's line and Continue follow it (under Reduce Motion all at once, with no travel)
  const land = useSharedValue(settled ? 1 : 0);
  useEffect(() => {
    if (settled) land.set(withTiming(1, tween(reduced ? duration.crossfade : duration.medium)));
  }, [settled, reduced, land]);
  const landStyle = useAnimatedStyle(() => ({ opacity: land.get(), transform: [{ translateY: reduced ? 0 : (1 - land.get()) * LAND_RISE }] }));
  const after = useSharedValue(settled ? 1 : 0);
  useEffect(() => {
    if (settled) after.set(withTiming(1, tween(reduced ? duration.crossfade : duration.fast)));
  }, [settled, reduced, after]);
  const afterStyle = useAnimatedStyle(() => ({ opacity: after.get() }));

  // once settled, a screen reader's focus (the web: the keyboard's) moves to the count, Continue next
  const countRef = useRef<View>(null);
  useEffect(() => {
    if (!settled) return;
    const timer = setTimeout(() => {
      const node = countRef.current;
      if (!node) return;
      if (Platform.OS === "web") (node as unknown as { focus?: (o?: object) => void }).focus?.({ preventScroll: true });
      else {
        const tag = findNodeHandle(node);
        if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
      }
    }, ms(150));
    return () => clearTimeout(timer);
  }, [settled]);
  // the web: the keyboard's focus comes into the moment as it opens (it was on the guide behind), so Enter or Space completes it
  const skipRef = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || settled) return;
    (skipRef.current as unknown as { focus?: (o?: object) => void } | null)?.focus?.({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const actions = [{ name: "continue", label: t`Continue` }];
  const onAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === "continue") done();
    else if (e.nativeEvent.actionName === "activate") complete();
  };

  // dev (web): the clock, to read and move, and the frames measured while it plays
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== "web") return;
    const frames: number[] = [];
    let last = 0;
    let raf = 0;
    const tick = (now: number) => {
      if (last > 0 && clock.get() > 0 && clock.get() < plan.total) frames.push(now - last);
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    (window as unknown as { __syloBorn?: unknown }).__syloBorn = {
      plan,
      at: () => clock.get(),
      hold: (s: number) => {
        cancelAnimation(clock);
        clock.set(s);
      },
      complete,
      frames: () => [...frames],
    };
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan]);

  const columnW = wide ? Math.min(win.width - 48, 640) : undefined;

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: c.bg.canvas }, fade]}
      accessibilityViewIsModal
      aria-modal
      testID="globe-born"
    >
      <View style={[styles.column, { paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 16) }, columnW ? { width: columnW } : null]}>
        <View style={styles.middle} onLayout={(e) => setRoom({ w: Math.round(e.nativeEvent.layout.width), h: Math.round(e.nativeEvent.layout.height) })}>
          <View style={{ height: stage.h }}>
            {r0 ? (
              <Globe
                model={model}
                width={stage.w}
                height={stage.h}
                cx={stage.w / 2}
                cy={stage.h / 2}
                r0={r0}
                camera={camera}
                selected={null}
                focus={null}
                hovered={null}
                reveal={false}
                focused
                reduced={reduced}
                onPress={() => {}}
                sharesScroll={false}
                wheelZooms={false}
                accessibilityLabel={label}
                birth={{ plan, t: clock }}
              />
            ) : null}
          </View>

          <Animated.View style={[styles.count, landStyle]} pointerEvents="none">
            {settled ? (
              <View
                ref={countRef}
                accessible
                role="heading"
                accessibilityRole="header"
                accessibilityLabel={label}
                accessibilityActions={actions}
                onAccessibilityAction={onAction}
                // the web: focus lands here once (never a Tab stop of its own), with no ring
                {...(Platform.OS === "web" ? { tabIndex: -1, style: styles.noRing } : null)}
              >
                <Text variant="title.2" align="center" style={styles.tabular}>
                  {bornCount(count)}
                </Text>
                <Text variant="body" color="secondary" align="center">
                  {bornFrom()}
                </Text>
              </View>
            ) : null}
          </Animated.View>
        </View>

        <View style={styles.perchRow} pointerEvents="none">
          {/* it watches from its perch the whole time (decorative: its words carry the meaning, and the web needs telling too) */}
          <View style={styles.ledge} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Perch tilt={tilt} hop={hop} size={PERCH} mood={settled ? "pleased" : "idle"} />
          </View>
          {/* and says its one line as it settles (out of a screen reader's reach until it's shown: opacity alone hides it from no one) */}
          <Animated.View
            style={[styles.bubble, { backgroundColor: c.bg.surfaceRaised, boxShadow: theme.elevation.card }, afterStyle]}
            accessibilityElementsHidden={!settled}
            importantForAccessibility={settled ? "auto" : "no-hide-descendants"}
            aria-hidden={!settled}
          >
            <View style={[styles.tail, { backgroundColor: c.bg.surfaceRaised }]} />
            <Text variant="callout" accessibilityLabel={settled ? `${name} says: ${line.words}` : ""} lineBreakStrategyIOS="push-out">
              {lastWordsTogether(line.words)}
            </Text>
          </Animated.View>
        </View>

        <Animated.View
          style={afterStyle}
          pointerEvents={settled ? "auto" : "none"}
          accessibilityElementsHidden={!settled}
          importantForAccessibility={settled ? "auto" : "no-hide-descendants"}
          aria-hidden={!settled}
        >
          <Button variant="ink" label={t`Continue`} onPress={done} disabled={!settled} accessibilityHint={t`Goes on`} testID="globe-born-continue" />
        </Animated.View>
      </View>

      {/* while it plays: a tap anywhere completes it (one button to a screen reader: the count and names, and Continue) */}
      {settled ? null : (
        <Pressable
          ref={skipRef}
          style={StyleSheet.absoluteFill}
          onPress={complete}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t`Shows it at once`}
          accessibilityActions={[{ name: "activate" }, ...actions]}
          onAccessibilityAction={onAction}
          testID="globe-born-skip"
        />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { zIndex: 10, alignItems: "center" },
  column: { flex: 1, width: "100%", maxWidth: layout.onboardingColumn + 160, paddingHorizontal: layout.gutter.compact },
  middle: { flex: 1, minHeight: 300, justifyContent: "center" },
  count: { height: COUNT_H - 18, gap: 2, marginBottom: 18 },
  tabular: { fontVariant: ["tabular-nums"] },
  noRing: { outlineStyle: "none" } as object,
  perchRow: { flexDirection: "row", alignItems: "flex-end", gap: 10, marginBottom: 14 },
  ledge: { width: PERCH, height: PERCH + HOP + 4, justifyContent: "flex-end" },
  bubble: {
    flex: 1,
    alignSelf: "flex-start",
    marginBottom: PERCH * 0.3,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
  },
  tail: { position: "absolute", left: -5, bottom: 12, width: 12, height: 12, borderRadius: 2, transform: [{ rotate: "45deg" }] },
});
