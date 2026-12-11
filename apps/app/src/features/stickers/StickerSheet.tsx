/**
 * A sticker, up close (the stickers design, "A sticker (detail)"): the app's one sheet (@/ui/DetailSheet) over Your Sylo (/sylo/sticker/[id]):
 * a bottom sheet on a phone, a card on a wide window.
 *
 *            ( the sticker, 200 pt )          ← drag it to tilt it: the holo's rainbow and the foil's light follow; it springs back
 *                 Plugged in
 *          Earned October 14, 2026
 *     You connected your first account.
 *                   Hello
 *
 *   A locked one:  Like clockwork / How to earn it / Set up a routine. / what it brings you / [ Set up a routine ]
 *
 * - Earned: in the person's current creature, whichever one it was earned in; opening it here takes the book's blue dot off (this device's).
 * - Locked: the silhouette, its name, how to earn it, what it brings the person, and at most one button that goes where it can be earned
 *   (./go.ts: a page, or Chat with the words in the composer, never sent). A sticker that comes of using Sylo has no button.
 * - Secret: the dashed star, "Keep going. It'll find you." Nothing says which.
 * - The tilt: a drag turns the sticker in 3D (up to 18° each way) on the UI thread, and springs back on `plush` when let go. Reduce Motion:
 *   it doesn't tilt. The sticker is decorative to a screen reader; the words say it.
 * - A sticker the book wouldn't show (dormant, hidden in this build, or not in the book at all) has no sheet: it closes.
 */

import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedProps, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import Svg, { ClipPath, Defs, G, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { GO_WORDS, SHEET_WORDS } from "@/core/stickers/words";
import { spring, useReducedMotion } from "@/design";
import { leaveTo } from "@/features/sylo/parts";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { Species } from "@/presence/store";
import { RELEASE } from "@/release";
import { Button, DetailSheet, Text, useSheetClose } from "@/ui";
import { artFor, stickerTilt } from "./art/model";
import { StickerArt } from "./art/StickerArt";
import { shapePath } from "./art/shapes";
import { useStickerLook } from "./art/use-sticker-look";
import { artIdFor, type DetailView, detailView, type Go } from "./book";
import { useBookSeen } from "./book-seen";
import { BUILD_HAS } from "./build";
import { GO_TARGETS } from "./go";
import { useStickers } from "./source";

/** The sticker, up close (pt). */
const SIZE = 200;
/** The most it turns either way (degrees), and how far a finger travels for each degree. */
const MAX_TURN = 18;
const PT_PER_DEGREE = 5;

export function StickerSheet() {
  const params = useLocalSearchParams<{ id?: string }>();
  const book = useStickers();
  const view = detailView(params.id ?? "", book, BUILD_HAS);
  // a link straight to the sheet (the address bar, a reload) has nothing under it: the book takes its place
  const { leaving, close } = useSheetClose((RELEASE.yourSylo.stickers ? "/sylo?section=stickers" : "/sylo") as Href);

  // opened in the book here: its dot goes (this device's mark; the pod's `seen` is the celebration's)
  const earnedId = view?.state === "earned" ? view.id : null;
  useEffect(() => {
    if (earnedId) useBookSeen.getState().open(earnedId);
  }, [earnedId]);
  // nothing to show (a dormant or unknown id): leave, once the book has arrived to say so, or at once in a build without the book (a
  // stale link: the sheet would otherwise wait, blank, for a book that never comes)
  const missing = !view && (book.ready || !RELEASE.yourSylo.stickers);
  useEffect(() => {
    if (missing) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing]);

  if (!view) return null;
  const onGo = (go: Go) => {
    const target = GO_TARGETS[go];
    // the sheet goes first (on the web its dialog would otherwise stay over the place it leads to)
    if (target.kind === "push") close(() => router.push(target.href));
    else if (target.kind === "leave") close(() => leaveTo(target.href));
    else close(() => openInChat(target.text));
  };
  return (
    <DetailSheet label={view.name} leaving={leaving} onDismiss={() => close()} maxWidth={420}>
      <Body view={view} onGo={onGo} />
    </DetailSheet>
  );
}

function Body({ view, onGo }: { view: DetailView; onGo: (go: Go) => void }) {
  useLanguageUpdates();
  const species = useStickerLook();
  return (
    <View style={styles.body}>
      <Tilting id={artIdFor(view.id, view.state)} state={view.state} species={species} />
      <View style={styles.words}>
        <Text variant="title.2" align="center" accessibilityRole="header">
          {view.name}
        </Text>
        {view.when ? (
          <Text variant="subheadline" color="secondary" align="center">
            {view.when}
          </Text>
        ) : null}
        {view.state === "locked" && view.value ? (
          <Text variant="footnote" color="tertiary" align="center" style={styles.caption}>
            {SHEET_WORDS.how}
          </Text>
        ) : null}
        <Text variant="body" align="center" style={view.state === "locked" && view.value ? undefined : styles.line}>
          {view.line}
        </Text>
        {view.value ? (
          <Text variant="body" color="secondary" align="center" style={styles.value}>
            {view.value}
          </Text>
        ) : null}
        {view.pack ? (
          <Text variant="footnote" color="tertiary" align="center" style={styles.pack}>
            {view.pack}
          </Text>
        ) : null}
      </View>
      {view.go ? <Button variant="ink" label={GO_WORDS[view.go]} onPress={() => onGo(view.go!)} /> : null}
    </View>
  );
}

/** The sticker at 200 pt, tilting under a drag (earned only, and never under Reduce Motion), its finish following the light. */
function Tilting({ id, state, species }: { id: string; state: DetailView["state"]; species: Species }) {
  const reduced = useReducedMotion();
  const seed = state === "earned" ? stickerTilt(id) : 0;
  const turnX = useSharedValue(0);
  const turnY = useSharedValue(0);
  // the holo's rainbow follows the turn: the art takes it as a prop, so it is sent over in whole degrees, only when it changes
  const [holo, setHolo] = useState(seed);
  useAnimatedReaction(
    () => Math.round(seed + turnY.get() / 3),
    (now, before) => {
      if (now !== before) scheduleOnRN(setHolo, now);
    },
  );
  const clamp = (value: number) => {
    "worklet";
    return Math.max(-MAX_TURN, Math.min(MAX_TURN, value));
  };
  const pan = usePanGesture({
    enabled: state === "earned" && !reduced,
    maxPointers: 1,
    onUpdate: (e) => {
      "worklet";
      turnY.set(clamp(e.translationX / PT_PER_DEGREE));
      turnX.set(clamp(-e.translationY / PT_PER_DEGREE));
    },
    onFinalize: () => {
      "worklet";
      turnX.set(withSpring(0, spring("plush")));
      turnY.set(withSpring(0, spring("plush")));
    },
  });
  const turned = useAnimatedStyle(() => ({
    transform: [{ perspective: 700 }, { rotateX: `${turnX.get()}deg` }, { rotateY: `${turnY.get()}deg` }, { rotate: `${seed}deg` }],
  }));
  const art = artFor(id);
  const shiny = state === "earned" && art.finish !== "paper";
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.sticker, turned]}>
        <StickerArt id={id} size={SIZE} species={species} state={state} tilt={holo} />
        {shiny && !reduced ? <Glare shape={shapePath(art.shape).d} turnX={turnX} turnY={turnY} /> : null}
      </Animated.View>
    </GestureDetector>
  );
}

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedG = Animated.createAnimatedComponent(G);

/** The light on a foil or holo sticker as it turns: a soft band across its face that slides with the turn, and is gone at rest. */
function Glare({ shape, turnX, turnY }: { shape: string; turnX: SharedValue<number>; turnY: SharedValue<number> }) {
  const band = useAnimatedProps(() => ({ x: 60 - 20 - turnY.get() * 4 + turnX.get() * 2 }));
  const strength = useAnimatedProps(() => ({ opacity: Math.min(1, (Math.abs(turnX.get()) + Math.abs(turnY.get())) / MAX_TURN) }));
  return (
    <Svg width={SIZE} height={SIZE} viewBox="0 0 120 120" style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <ClipPath id="stickerSheetGlare">
          <Path d={shape} />
        </ClipPath>
        <LinearGradient id="stickerSheetBand" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0} />
          <Stop offset="0.5" stopColor="#FFFFFF" stopOpacity={0.55} />
          <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <AnimatedG clipPath="url(#stickerSheetGlare)" animatedProps={strength}>
        <G transform="rotate(24 60 60)">
          <AnimatedRect animatedProps={band} y={-40} width={40} height={200} fill="url(#stickerSheetBand)" />
        </G>
      </AnimatedG>
    </Svg>
  );
}

const styles = StyleSheet.create({
  body: { alignItems: "stretch", gap: 20 },
  // room round the sticker for its lean and its turn
  sticker: { width: SIZE, height: SIZE, alignSelf: "center", marginVertical: 8 },
  words: { gap: 6 },
  line: { marginTop: 4 },
  caption: { marginTop: 8 },
  value: { marginTop: 8 },
  pack: { marginTop: 6 },
});
