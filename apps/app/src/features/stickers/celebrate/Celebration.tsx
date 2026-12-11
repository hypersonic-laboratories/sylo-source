/**
 * One celebration card, played over everything: a sticker earned. The host (./CelebrationHost) mounts it when the gate opens and unmounts
 * it when it calls `onDone`. The timeline is ./sequence's:
 *
 *                 ·  ▪   ·  ▫  ▪            paper bits in the creature's palette burst from behind it at the peak, and fall
 *              ▫     ╭──────╮◸  ·           the sticker rises from below, turning, on `pop`; settles to its tilt on `plush`;
 *                ▪   │ (◕‿◕)│    ▪          the backing's corner (◸) peels off; foil and holo sweep once
 *                    ╰──────╯  [+4 more]    a fan: the rest stacked behind it
 *          ╭──────────────────────────╮
 *          │        Plugged in        │     the words rise 8 pt and fade in at 450 ms
 *          │ You connected your first │
 *          │         account.         │
 *          │ Memory pack: 3 of 10     │     as the words land, the pack's bar fills from 2 to 3 (`plush`)
 *          │ ▕██████░░░░░░░░░░░░░░▏   │
 *          │ 14 of 52 collected       │     quieter; a fan or the summary shows this line alone
 *          │ [        Keep it       ] │
 *          │         See all          │     kept as Keep it keeps it, then the book opens (Your Sylo's Achievements)
 *          ╰──────────────────────────╯
 *
 * - A tap anywhere skips to the end (the haptic still plays, once); once there, a tap anywhere keeps it, as Keep it does. Kept: the words go,
 *   the backdrop lifts, and the sticker flies on `glide` to the target that wins (./targets: the bust in Chat's header by default), which
 *   squashes once as it lands; with no target on screen it shrinks and fades where it is. Its ids are said seen as the flight starts.
 * - Everything moves on the UI thread (Reanimated shared values composed in one style per layer; Skia's confetti); the JS thread only
 *   starts the beats and fires the haptic.
 * - The progress under the words (../progress.ts, through ./sequence `cardProgress`): how many of the pack and of the whole book are
 *   collected, read once from the book as the card opens. Counts of what the book shows only (a dormant sticker never counts); none before
 *   the book has reached this device.
 * - Reduce Motion: no rise, turn, peel, confetti, sweep, fill or flight: the card crossfades in place (200 ms) with the haptic, and Keep it
 *   fades it.
 * - Screen readers: the overlay is modal (iOS: accessibilityViewIsModal; the web: a modal dialog), focus lands on the title, and it
 *   announces "New sticker: Plugged in. You connected your first account. Hello pack: 2 of 6. 9 of 30 collected."; the escape gesture (iOS),
 *   Escape (the web) and Back (Android) keep it.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, BackHandler, findNodeHandle, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { cancelAnimation, useAnimatedReaction, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { announce, FloatScope, haptic, ms, radius, spring, tween, useReducedMotion, useTheme } from "@/design";
import { openYourSylo } from "@/features/sylo/open";
import { Confetti } from "@/fx/Confetti";
import { confettiSeed } from "@/fx/confetti-physics";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useCreatureArt } from "@/presence/media/art";
import { speciesArt } from "@/presence/rig/species";
import { Button, lastWordsTogether, ModalBackdrop, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { useFontScale } from "@/ui/useFontScale";

import { PACK_NAMES, PROGRESS_WORDS } from "../../../core/stickers/words";
import { earnedStickerImage } from "../art/image";
import { artFor, stickerTilt } from "../art/model";
import { useStickerLook } from "../art/use-sticker-look";
import { BUILD_HAS } from "../build";
import { ProgressBar, useClimbing } from "../ProgressMeter";
import { type CelebrationProgress, progressStacks } from "../progress";
import { thisBuildsStickers } from "../source";
import { CelebrationSticker } from "./CelebrationSticker";
import { Peel } from "./Peel";
import type { QueuedSticker } from "./queue";
import { cardProgress, cardWords, keepLabel, SEQUENCE, seeAllLabel, spokenWith } from "./sequence";
import { keepShowing, type ShowingCard } from "./store";
import { currentTarget, flight, measuredWithin, type Rect, type StickerTarget } from "./targets";

const WEB = Platform.OS === "web";
const S = SEQUENCE;

/** The sticker's size on the card (pt): the detail sheet's 200, less on a narrow phone. */
const MAX_STICKER = 200;
/** The words' card. */
const CARD_MAX = 340;

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function Celebration(props: Parameters<typeof CelebrationLayer>[0]) {
  return (
    <FloatScope>
      <CelebrationLayer {...props} />
    </FloatScope>
  );
}

function CelebrationLayer({ card, onDone }: { card: ShowingCard; onDone: () => void }) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const win = useWindowDimensions();
  const reduced = useReducedMotion();
  // every sticker is drawn in the creature the person has now, whichever one it was earned in
  const species = useStickerLook();
  const { show } = card;
  const words = useMemo(() => cardWords(show), [show]);
  // how far along the collection is, read once as the card opens (the book then marks it seen; the counts stay what they were here)
  const [progress] = useState(() => cardProgress(show, thisBuildsStickers.read(), BUILD_HAS));
  const spoken = spokenWith(words, progress);

  const top: QueuedSticker = show.kind === "summary" ? (show.stickers[0] as QueuedSticker) : show.sticker;
  const behind: readonly QueuedSticker[] = show.kind === "summary" ? show.stickers.slice(1, 3) : show.kind === "fan" ? show.rest.slice(0, 2) : [];
  const size = Math.round(Math.min(MAX_STICKER, win.width * 0.5));
  // the tilt it sits at in the book, so it lands in the book the way it settles here
  const tilt = stickerTilt(top.id);
  const palette = useMemo(() => {
    const art = speciesArt(species);
    return [art.body, art.light, art.paw, art.blush, c.accent.solid, "#FFD25E"];
  }, [species, c.accent.solid]);

  // ── the beats, as shared values: everything moves on the UI thread
  const dim = useSharedValue(0);
  const rise = useSharedValue(reduced ? 1 : 0);
  const settle = useSharedValue(reduced ? 1 : 0);
  const peel = useSharedValue(reduced ? 1 : 0);
  const wordsIn = useSharedValue(reduced ? 1 : 0);
  const calm = useSharedValue(reduced ? 0 : 1);
  const leave = useSharedValue(0);
  const fly = useSharedValue(0);
  const gone = useSharedValue(1);
  const aim = useSharedValue({ dx: 0, dy: 0, scale: 1 });

  const [burst, setBurst] = useState(false);
  const [sweep, setSweep] = useState(false);
  const [origin, setOrigin] = useState({ x: win.width / 2, y: win.height / 2 });
  const [told, setTold] = useState("");

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const settled = useRef(false);
  const leaving = useRef(false);
  const buzzed = useRef(false);
  const landing = useRef<StickerTarget | null>(null);
  const rootRef = useRef<View>(null);
  const boxRef = useRef<View>(null);
  const titleRef = useRef<View>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const after = (at: number, fn: () => void) => timers.current.push(setTimeout(fn, ms(at)));
  const clearTimers = () => {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
  };
  // the success haptic: once, on the visual peak (a skip before it plays it then)
  const buzz = () => {
    if (buzzed.current) return;
    buzzed.current = true;
    haptic("success");
  };

  // said, and the focus on the title: once, as the words arrive (or at once, when a tap skips there first)
  const toldRef = useRef(false);
  const tell = () => {
    if (toldRef.current) return;
    toldRef.current = true;
    setTold(spoken);
    if (Platform.OS === "ios") announce(spoken);
    else if (Platform.OS === "android") AccessibilityInfo.announceForAccessibility(spoken);
    const node = titleRef.current;
    if (!node) return;
    if (WEB) (node as unknown as { focus?: (o?: object) => void }).focus?.({ preventScroll: true });
    else {
      const tag = findNodeHandle(node);
      if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
    }
  };

  // ── it plays
  useEffect(() => {
    dim.set(withTiming(S.dim, tween(S.dimMs)));
    if (reduced) {
      calm.set(withTiming(1, tween(S.calmMs)));
      after(S.calmMs, () => {
        buzz();
        settled.current = true;
      });
    } else {
      rise.set(withSpring(1, spring("pop")));
      settle.set(withDelay(ms(S.settleAt), withSpring(1, spring("plush"))));
      peel.set(withDelay(ms(S.peelAt), withTiming(1, tween(S.peelMs))));
      wordsIn.set(withDelay(ms(S.wordsAt), withTiming(1, tween(S.wordsMs))));
      after(S.peakAt, () => {
        buzz();
        setBurst(true);
        setSweep(true);
      });
      after(S.endAt, () => {
        settled.current = true;
        setBurst(false);
      });
    }
    // said, and focus on the title, as the words arrive
    after(reduced ? 0 : S.wordsAt, tell);
    return clearTimers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── a tap before the end: everything at its end, at once
  const skip = () => {
    if (settled.current || leaving.current) return;
    settled.current = true;
    clearTimers();
    for (const v of [dim, rise, settle, peel, wordsIn, calm]) cancelAnimation(v);
    dim.set(S.dim);
    rise.set(1);
    settle.set(1);
    peel.set(1);
    wordsIn.set(1);
    calm.set(1);
    setBurst(false);
    setSweep(false);
    buzz();
    // the timer that would have said it is gone: said now
    tell();
  };

  // gone: the host takes the card away (the app's focus goes back where it was as it does: ./CelebrationCover)
  const finished = useRef(false);
  // See all: the card is kept as Keep it keeps it, and the book opens once the sticker has landed
  const toBook = useRef(false);
  const finish = () => {
    clearTimers();
    if (finished.current) return;
    finished.current = true;
    onDoneRef.current();
    if (toBook.current) openYourSylo({ section: "achievements" });
  };

  const land = () => {
    landing.current?.land();
    landing.current = null;
    after(120, finish);
  };
  useAnimatedReaction(
    () => fly.get() > 0.9,
    (now, before) => {
      if (now && !before) scheduleOnRN(land);
    },
  );

  // ── kept: the words go, the backdrop lifts, and the sticker flies home
  const keep = async () => {
    if (leaving.current) return;
    leaving.current = true;
    settled.current = true;
    clearTimers();
    buzz();
    keepShowing();
    if (reduced) {
      calm.set(withTiming(0, tween(S.calmMs)));
      dim.set(withTiming(0, tween(S.calmMs)));
      // no flight, but it is still where the sticker went: the target hears it arrive (it doesn't squash under Reduce Motion)
      after(S.calmMs, () => {
        currentTarget()?.target.land();
        finish();
      });
      return;
    }
    leave.set(withTiming(1, tween(S.leaveMs)));
    dim.set(withTiming(0, tween(400)));
    const target = currentTarget();
    // never waits on a view gone from the screen: a measure that doesn't answer is nothing, and the sticker fades where it is
    const [to, from] = await Promise.all([measuredWithin(target ? target.target.measure() : Promise.resolve(null)), measuredWithin(measure(boxRef.current))]);
    if (target && to && from) {
      landing.current = target.target;
      aim.set(flight(from, to));
      fly.set(withSpring(1, spring("glide")));
      // never stuck: a flight that doesn't land by then finishes anyway
      after(900, finish);
    } else {
      gone.set(withTiming(0, tween(250)));
      after(260, finish);
    }
  };
  const keepNow = () => {
    keep().catch(() => finish());
  };

  // the escape gesture's twins: Escape on the web (over every layer: nothing under the card closes with it, @/ui/escape), Back on Android
  useEscape(true, keepNow);
  useEffect(() => {
    if (WEB) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      keepNow();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // where the confetti bursts from: the sticker's centre, in the overlay's own coordinates
  const place = () => {
    Promise.all([measure(rootRef.current), measure(boxRef.current)])
      .then(([root, box]) => {
        if (root && box) setOrigin({ x: box.x - root.x + box.w / 2, y: box.y - root.y + box.h / 2 });
      })
      .catch(() => {});
  };

  // ── the layers' styles
  const backdrop = useAnimatedStyle(() => ({ opacity: dim.get() }));
  const stickerStyle = useAnimatedStyle(() => {
    const r = rise.get();
    const s = settle.get();
    const f = fly.get();
    const a = aim.get();
    const g = gone.get();
    const scale0 = S.riseFrom.scale + (S.risePeak.scale - S.riseFrom.scale) * r + (1 - S.risePeak.scale) * s;
    const rot0 = S.riseFrom.rotate + (S.risePeak.rotate - S.riseFrom.rotate) * r + (tilt - S.risePeak.rotate) * s;
    const flyFade = f < 0.7 ? 1 : Math.max(0, 1 - (f - 0.7) / 0.3);
    return {
      opacity: Math.min(1, r * 4) * calm.get() * flyFade * g,
      transform: [
        { translateX: a.dx * f },
        { translateY: (1 - r) * S.riseFrom.y + a.dy * f },
        { rotate: `${rot0 * (1 - f)}deg` },
        { scale: Math.max(0.01, scale0 * (1 + (a.scale - 1) * f) * (0.6 + 0.4 * g)) },
      ],
    };
  });
  const wordsStyle = useAnimatedStyle(() => ({
    opacity: wordsIn.get() * calm.get() * (1 - leave.get()),
    transform: [{ translateY: (1 - wordsIn.get()) * S.wordsRise }],
  }));

  const shape = artFor(top.id).shape;
  // the peel lies on what the sticker is drawn as: the filmed image's own die-cut, or the drawn shape
  const art = useCreatureArt();
  const cardW = Math.min(CARD_MAX, win.width - 32);
  const fanSpread = size * 0.16;

  return (
    <View
      ref={rootRef}
      style={StyleSheet.absoluteFill}
      onLayout={place}
      accessibilityViewIsModal
      onAccessibilityEscape={keepNow}
      role="dialog"
      aria-modal
      aria-label={words.title}
      testID="sticker-celebration"
    >
      {/* the page behind is blurred and darkened by the shared backdrop (@/ui/ModalBackdrop), so the card and its sticker stand clear of it */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, backdrop]}>
        <ModalBackdrop flat />
      </Animated.View>
      {/* a tap anywhere: to the end, then kept (never a button of its own to a screen reader: Keep it is) */}
      <Pressable style={StyleSheet.absoluteFill} onPress={() => (settled.current ? keepNow() : skip())} accessible={false} focusable={false} />
      {reduced ? null : (
        <Confetti
          play={burst}
          origin={origin}
          colors={palette}
          seed={confettiSeed(top.id)}
          count={S.confettiCount}
          life={S.confettiMs}
          style={StyleSheet.absoluteFill}
        />
      )}
      <View style={styles.center} pointerEvents="box-none">
        <View ref={boxRef} style={{ width: size, height: size }} pointerEvents="none" onLayout={place} collapsable={false}>
          <Animated.View style={[StyleSheet.absoluteFill, stickerStyle]}>
            {behind.map((each, i) => (
              <View
                key={each.id}
                style={[
                  StyleSheet.absoluteFill,
                  { transform: [{ translateX: (i === 0 ? -1 : 1) * fanSpread }, { translateY: 6 }, { rotate: `${i === 0 ? -10 : 10}deg` }, { scale: 0.9 }] },
                ]}
              >
                <CelebrationSticker id={each.id} size={size} species={species} />
              </View>
            ))}
            <CelebrationSticker id={top.id} size={size} species={species} sweep={sweep} />
            {reduced ? null : <Peel shape={shape} size={size} p={peel} image={earnedStickerImage(art, species, top.id)} />}
            {words.more ? (
              <View style={[styles.more, { backgroundColor: c.accent.solid }]}>
                <Text variant="caption.strong" style={styles.moreText} maxFontSizeMultiplier={1.4}>
                  {words.more}
                </Text>
              </View>
            ) : null}
          </Animated.View>
        </View>
        <Animated.View
          style={[styles.card, { width: cardW, backgroundColor: c.bg.surfaceRaised, boxShadow: theme.elevation.lift }, wordsStyle]}
          pointerEvents="box-none"
        >
          <View
            ref={titleRef}
            accessible
            accessibilityRole="header"
            role="heading"
            accessibilityLabel={[words.title, words.line, words.about, progress?.spoken].filter(Boolean).join(" ")}
            {...(WEB ? { tabIndex: -1, style: styles.noRing } : null)}
          >
            <Text variant="title.2" align="center">
              {lastWordsTogether(words.title)}
            </Text>
            {words.line ? (
              <Text variant="body" color="secondary" align="center" style={styles.line}>
                {lastWordsTogether(words.line)}
              </Text>
            ) : null}
            {words.about ? (
              <Text variant="footnote" color="secondary" align="center" style={styles.line}>
                {lastWordsTogether(words.about)}
              </Text>
            ) : null}
          </View>
          {progress ? <Progress progress={progress} /> : null}
          {/* still unseen (the words not in yet), a press where it will be skips to the end like any tap; it never keeps unseen */}
          <Button label={keepLabel()} variant="ink" onPress={() => (toldRef.current ? keepNow() : skip())} haptic={null} style={styles.keep} />
          <Button
            label={seeAllLabel()}
            variant="ghost"
            size="compact"
            onPress={() => {
              if (!toldRef.current) return skip();
              toBook.current = true;
              keepNow();
            }}
            style={styles.seeAll}
          />
        </Animated.View>
      </View>
      {/* the web's announcement: a live region, filled as the words arrive */}
      {WEB ? (
        <Text aria-live="assertive" role="status" style={styles.hidden}>
          {told}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * How far along the collection is, under the card's words: the pack's line and its bar climbing from before this card to with it, then the
 * total, quieter. The fan and the summary: the total alone. Said as part of the title (its label), so hidden from a screen reader here.
 */
function Progress({ progress }: { progress: CelebrationProgress }) {
  useLanguageUpdates();
  const { pack, total } = progress;
  const packHave = useClimbing(pack ?? total, S.progressAt);
  const totalHave = useClimbing(total, S.progressAt);
  const left = pack ? PROGRESS_WORDS.pack(packHave, pack.of, PACK_NAMES[pack.pack]) : undefined;
  const right = PROGRESS_WORDS.totalLong(totalHave, total.of);
  // at a large text size the two counts stack, so neither is squeezed into breaking inside a word; the layout swaps `flexDirection`, never a basis
  const stacked = progressStacks(useFontScale());
  return (
    <View style={styles.progress} accessible={false} importantForAccessibility="no-hide-descendants" aria-hidden>
      {/* one line: the pack on the left, the whole book on the right; the bar under it fills as the numbers climb */}
      <View style={stacked ? styles.countsStacked : styles.counts}>
        {left ? (
          <Text variant="footnote" style={[styles.tabular, styles.strong]}>
            {left}
          </Text>
        ) : null}
        <Text
          variant="footnote"
          color="secondary"
          align={left ? (stacked ? "left" : "right") : "center"}
          style={[styles.tabular, stacked ? undefined : styles.total]}
        >
          {right}
        </Text>
      </View>
      <ProgressBar count={pack ?? total} delay={S.progressAt} height={6} />
    </View>
  );
}

/** A view's box in window coordinates, or null before it's laid out. */
function measure(node: View | null): Promise<Rect | null> {
  return new Promise((resolve) => {
    if (!node) {
      resolve(null);
      return;
    }
    node.measureInWindow((x, y, w, h) => resolve(w > 0 && h > 0 ? { x, y, w, h } : null));
  });
}

const styles = StyleSheet.create({
  center: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, alignItems: "center", justifyContent: "center", gap: 28, paddingHorizontal: 16 },
  card: { borderRadius: radius.card, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 16, alignItems: "stretch" },
  line: { marginTop: 6 },
  keep: { marginTop: 18 },
  seeAll: { marginTop: 6, alignSelf: "center" },
  progress: { marginTop: 18, gap: 8 },
  counts: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 12, rowGap: 2 },
  countsStacked: { flexDirection: "column", alignItems: "stretch", rowGap: 2 },
  total: { flexShrink: 1, flexGrow: 1 },
  strong: { fontWeight: "600" },
  // the numbers climb without the line shifting under them
  tabular: { fontVariant: ["tabular-nums"] },
  more: { position: "absolute", bottom: 4, end: -6, borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 4 },
  moreText: { color: "#FFFFFF" },
  noRing: { outlineStyle: "none" } as object,
  hidden: { position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 },
});
