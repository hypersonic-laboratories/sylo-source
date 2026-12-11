/**
 * A post's pictures, under its words and above its sources: one at the column's width, or square tiles (./pictures.ts has the
 * numbers). A post with no picture it can draw has no picture area at all: no card, no frame, no blank box (`pictureArea`). A picture is a
 * bone in its final shape until its bytes come (the post knows its size), fades in over the colour the post gave it, and leaves the post if it
 * is gone, can't be had or won't draw: the post never shows a broken image or an empty frame. Its words are the wire's, read by a screen reader
 * as the picture's description; a tap opens the post's pictures large (./PictureViewer.tsx), a swipe that starts on one scrolls the list and opens nothing.
 */

import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { useLayoutEffect } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useShallow } from "zustand/react/shallow";
import { cssEase, duration, ms, useAmbientMotion, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageFrame } from "@/nav/frame";
import { PressableScale } from "@/ui/PressableScale";
import { useTapOnly } from "@/ui/tap-slop";
import { type PictureState, pin, undrawable, usePictureStore, want } from "./media-store";
import { breathes, PICTURE_RADIUS, pictureArea, ROW_END, TILE_GAP } from "./pictures";
import type { FeedPicture } from "./shape";

/** The states of a post's pictures, in the order drawn; asks for them once the post is near the screen, and holds them while it shows. */
export function usePictures(media: readonly FeedPicture[], near: boolean, away = false): (PictureState | undefined)[] {
  const ids = media.map((m) => m.id);
  const key = ids.join(",");
  const states = usePictureStore(useShallow((s) => ids.map((id) => s.pictures[id])));
  useLayoutEffect(() => pin(ids), [key]);
  // `away`: the post is above the screen, and keeps the place of a picture that failed; coming back into view it asks for it again. This runs
  // before the screen is painted, so the failed picture is already coming again in the first frame and the post never closes up for one.
  useLayoutEffect(() => {
    if (near && !away) want(ids);
  }, [near, away, key]);
  return states;
}

export function FeedPictures({
  media,
  near,
  away,
  onOpen,
}: {
  media: readonly FeedPicture[];
  near: boolean;
  /** The post is wholly above the screen. */
  away: boolean;
  onOpen: (index: number) => void;
}) {
  const states = usePictures(media, near, away);
  const wide = usePageFrame().shared;
  const gutter = usePageFrame().gutter;
  const area = pictureArea(media, states, wide, away);
  if (area === null) return null;
  const { shown, layout } = area;
  const tile = (index: number, style: object) => (
    <Tile
      key={shown[index].picture.id}
      picture={shown[index].picture}
      state={shown[index].state}
      style={style}
      onPress={() => onOpen(media.indexOf(shown[index].picture))}
    />
  );
  if (layout.kind === "single") return <View style={styles.block}>{tile(0, { width: "100%", aspectRatio: layout.aspect })}</View>;
  if (layout.kind === "share") {
    return <View style={[styles.block, styles.pair]}>{shown.map((_, i) => tile(i, styles.half))}</View>;
  }
  // on a phone the row runs on to the screen's edge, which says "swipe"; the scroller's end has room to rest
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      snapToInterval={layout.tile + TILE_GAP}
      decelerationRate="fast"
      style={[styles.block, wide ? null : { marginEnd: -gutter }]}
      contentContainerStyle={[styles.row, { paddingEnd: ROW_END }]}
    >
      {shown.map((_, i) => tile(i, { width: layout.tile, height: layout.tile }))}
    </ScrollView>
  );
}

const BREATHE = { from: { opacity: 1 }, to: { opacity: 0.55 } };

function Tile({ picture, state, style, onPress }: { picture: FeedPicture; state: PictureState | undefined; style: object; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const ready = state?.status === "ready";
  const tap = useTapOnly(onPress);
  // the colour the post gave it holds the tile's place while the bytes come; it breathes slowly while they are on their way, and only while Feed is the
  // screen in front with the app open (the ambient gate: Reduce Motion, background, another tab in front); a tile not asked for yet holds still (./pictures.ts `breathes`)
  const breathing = useAmbientMotion(breathes(state));
  const bone = !breathing
    ? null
    : {
        animationName: BREATHE,
        animationDuration: 900,
        animationDirection: "alternate" as const,
        animationIterationCount: "infinite" as const,
        animationTimingFunction: cssEase.inOut,
      };
  return (
    <PressableScale
      onPress={tap.onPress}
      onTouchStart={tap.onTouchStart}
      onTouchMove={tap.onTouchMove}
      disabled={!ready}
      pressScale="pressSmall"
      accessibilityRole="imagebutton"
      accessibilityLabel={picture.alt}
      accessibilityHint={t`Shows the picture large`}
      accessibilityState={{ busy: !ready }}
      containerStyle={style}
      style={styles.fill}
    >
      <Animated.View style={[styles.fill, styles.clip, { backgroundColor: picture.tone ?? colors.bg.sunken }, ready ? null : bone]}>
        {state?.status === "ready" ? (
          <Image
            source={state.source}
            style={styles.fill}
            contentFit="cover"
            transition={reduced ? 0 : ms(duration.fast)}
            accessible={false}
            onError={() => undrawable(picture.id)}
          />
        ) : null}
      </Animated.View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: 12 },
  pair: { flexDirection: "row", gap: TILE_GAP },
  half: { flex: 1, aspectRatio: 1 },
  row: { gap: TILE_GAP },
  fill: { width: "100%", height: "100%" },
  clip: { borderRadius: PICTURE_RADIUS, borderCurve: "continuous", overflow: "hidden" },
});
