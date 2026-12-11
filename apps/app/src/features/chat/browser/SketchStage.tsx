/**
 * SketchStage: a playback (usePlayback) on screen: the page, the page it's leaving fading out under
 * it, Sylo's cursor and the ripple of its last click. The card shows it through a 16:10 window on the
 * page's top that pans to follow the cursor; the live view shows the whole page.
 *
 *   <SketchStage play={play} width={354} crop={221} cursor={20} label="Live view of Sylo’s browser: Check in" />
 *   <SketchStage play={play} width={370} minHeight={480} cursor={24} />
 *
 * - The window glides on `settle` when the cursor's next block is out of it, and starts at the top of
 *   each new page (Reduce Motion: it jumps).
 * - A new page fades in over the old one (220 ms `out`), so the frame never goes blank between pages.
 * - Where the window's edge cuts through the page (a label sliced in half, at its foot or, panned
 *   down, at its head), that edge fades into the page, so the cut reads as "the page goes on", never
 *   as a glitch; where an edge falls between blocks, nothing fades (a button that fits stays whole).
 *   The fades lie under Sylo's hand (the cursor and its ripple ride their own layer, panned with the
 *   page), and the window keeps the cursor clear of them.
 * - `cursor={0}` hides Sylo's hand (you have the wheel); it also stays out until Sylo first points at
 *   something (opening a site names nothing on the page).
 */
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";

import { cssEase, duration, ease, ms, type Style, springs, useReducedMotion, useTheme, withAlpha } from "@/design";

import { Cursor, Ripple } from "./Cursor";
import { PageSketch, pagePaper } from "./PageSketch";
import { PAGE_W, type PageLayout } from "./pages";
import { PAGE_FADE, type Playback } from "./usePlayback";

const FADE_IN = { from: { opacity: 0 }, to: { opacity: 1 } };
/** How far the page fades into the window at an edge that slices it. */
const FADE = 18;

export function SketchStage({
  play,
  width,
  crop,
  minHeight = 0,
  cursor = 20,
  label,
}: {
  play: Playback;
  width: number;
  crop?: number;
  minHeight?: number;
  cursor?: number;
  label?: string;
}) {
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const k = width / PAGE_W;
  const height = Math.max(play.geo.height * k, minHeight);
  const pan = useSharedValue(0);
  const url = play.page.url;
  const py = play.point.y * k;
  // the window shows part of a longer page: its edges may cut a block (then they fade, see below)
  const fade = crop && play.geo.height * k > crop + 1 ? FADE : 0;
  const headShown = useSharedValue(0);
  const footShown = useSharedValue(0);
  // the page's blocks, for the effect below (a new layout object comes with every render)
  const geoRef = useRef<PageLayout>(play.geo);
  useEffect(() => {
    geoRef.current = play.geo;
  });

  // the window follows the cursor: it moves only when the next block is out of view (a camera, not a
  // leash); each new page starts at its top; the first frame is placed, not animated
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!crop) return;
    const first = seen.current === null;
    const fresh = seen.current !== url;
    seen.current = url;
    const max = Math.max(0, play.geo.height * k - crop);
    const from = fresh && !first ? 0 : pan.get();
    // in view unless the ring itself would be cut (or sit in a faded edge); when it must move, keep
    // more of the page above it
    const ring = cursor / 2 + 6;
    const inView = py > from + ring + fade && py < from + crop - ring - fade;
    const to = inView || (fresh && !first) ? Math.min(from, max) : Math.min(max, Math.max(0, py - crop * 0.62));
    if (first || reduced) pan.set(to);
    else if (to !== pan.get()) pan.set(withSpring(to, springs.settle));
    // does an edge of the window, where the pan lands, slice a block? then that edge fades
    const slices = (y: number) => !!fade && Object.values(geoRef.current.rects).some((r) => r.y * k < y - 1 && (r.y + r.h) * k > y + 1);
    const show = (v: typeof headShown, on: boolean) => v.set(first || reduced ? +on : withTiming(+on, { duration: ms(duration.quick), easing: ease.out }));
    show(headShown, slices(to));
    show(footShown, slices(to + crop));
  }, [crop, url, py, k, play.geo.height, reduced, pan, cursor, fade, headShown, footShown]);
  const headStyle = useAnimatedStyle(() => ({ opacity: headShown.get() }));
  const footStyle = useAnimatedStyle(() => ({ opacity: footShown.get() }));
  const panStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -pan.get() }] }));

  const page = (
    <Animated.View style={[{ width, height }, crop ? panStyle : null]}>
      {play.leaving ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <PageSketch page={play.leaving.page} geo={play.leaving.geo} width={width} state={play.leaving.state} minHeight={height} />
        </View>
      ) : null}
      <Animated.View
        key={url}
        style={
          play.leaving
            ? ({
                animationName: FADE_IN,
                animationDuration: ms(PAGE_FADE),
                animationFillMode: "both",
                animationTimingFunction: cssEase.out,
              } as unknown as Style)
            : null
        }
      >
        <PageSketch
          page={play.page}
          geo={play.geo}
          width={width}
          state={play.state}
          typing={play.typing}
          pressed={play.pressed}
          minHeight={height}
          label={label}
        />
      </Animated.View>
    </Animated.View>
  );
  const hand = (
    <Animated.View pointerEvents="none" style={[styles.hand, { width, height }, crop ? panStyle : null]}>
      {play.ripple && cursor ? <Ripple key={play.ripple.key} x={play.ripple.x * k} y={play.ripple.y * k} size={cursor} /> : null}
      <Cursor x={play.point.x * k} y={py} size={cursor || 20} visible={cursor > 0 && play.pointed} />
    </Animated.View>
  );
  if (!crop)
    return (
      <View style={{ width, height }}>
        {page}
        {hand}
      </View>
    );
  const paper = pagePaper(colors, isDark);
  return (
    <View style={{ width, height: crop, overflow: "hidden" }}>
      {page}
      {fade ? (
        <>
          <Animated.View pointerEvents="none" style={[styles.head, { height: fade }, headStyle]}>
            <LinearGradient colors={[paper, withAlpha(paper, 0)]} style={StyleSheet.absoluteFill} />
          </Animated.View>
          <Animated.View pointerEvents="none" style={[styles.foot, { height: fade }, footStyle]}>
            <LinearGradient colors={[withAlpha(paper, 0), paper]} style={StyleSheet.absoluteFill} />
          </Animated.View>
        </>
      ) : null}
      {hand}
    </View>
  );
}

const styles = StyleSheet.create({
  hand: { position: "absolute", top: 0, left: 0 },
  head: { position: "absolute", left: 0, right: 0, top: 0 },
  foot: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
