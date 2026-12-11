/**
 * EdgeFade: content that scrolls under a floating header fades into the page. One recipe on every platform (iOS, Android, the web, and the desktop
 * apps, which render the web build): the page's background colour over the content, strongest at the window's top and eased out to nothing at the
 * foot, through the measured stops of edgeFadeCurve.ts. No tint but the page's own colour, so the top is never darker than the page; no band, no
 * visible edge. No backdrop blur either, but for one place: an iPhone's header (`haze`), where what passes under it is blurred and the colour over it
 * is thinner, so a message is still there under the clock, out of focus (./EdgeBlur.ios.tsx).
 *
 *   <EdgeFade shown={scrolledUnder} style={{ position: "absolute", top: 0, left: 0, right: 0, height }} />
 *
 * Fills its box (a gradient the box's height tall); `edge` says which side is the strong end. `shown` eases it in and out, so a header over an empty
 * page leaves nothing to see.
 */
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, type LayoutChangeEvent, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";
import { cssEase, duration } from "../design/motion";
import { usePhotoEdge } from "../design/photo-edge";
import { skyColorAt } from "../design/sky";
import { useSky } from "../design/sky-store";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { useReduceTransparency } from "../design/useReducedMotion";
import { EdgeBlur } from "./EdgeBlur";
import { BLUR_BELOW, dimmedStops, drawnStops, type FadeStop, fadeGradient } from "./edgeFadeCurve";
import { skyVeil, type VeilBox } from "./skyVeilSlot";

export type EdgeFadeProps = {
  /** Which side is the strong end, where the page's colour covers most (default top). */
  edge?: "top" | "bottom";
  /** The colour it fades into: the page's background (default the canvas; a page on the grouped ground passes that). */
  color?: string;
  /** Drawn (default true); off, it eases out. */
  shown?: boolean;
  /** How much of it is drawn, 0 to 1, as a page scrolls under the header (nav/useScrollEdge): it follows the scroll itself, with no re-render, and `shown` is ignored. */
  progress?: SharedValue<number>;
  /** The status bar's height (the safe-area top) and the box's height, for a fade that starts the curve below the status bar (the top edge only); both or neither. */
  strip?: number;
  height?: number;
  /** A header's fade on an iPhone: blur what passes under it and draw the colour thinner (the top edge under a status bar only; nothing elsewhere, nor under Reduce Transparency). */
  haze?: boolean;
  /** Where the box sits (usually absolute, the header's height); EdgeFade fills it. */
  style?: ViewStyleProp;
  /**
   * The page's own ground, whole, with no fade: the band under a floating control (the web's composer), where on the sky or a picture the page's
   * colour is no colour at all and what scrolls past would show through. The sky or the picture itself there, as the fade beside it draws it.
   */
  solid?: boolean;
};

const SOLID: readonly FadeStop[] = [
  { at: 0, alpha: 1 },
  { at: 1, alpha: 1 },
];

/** Listener ids are numbers in one map per value; Reanimated's own are small, these are not. */
let nextListener = 1_000_000;

/** How many frames a fade on a background reads its place again on the web after it could have moved: about 0.75 s, longer than the shell's moves. */
const SETTLE_FRAMES = 45;

export function EdgeFade({ edge = "top", color, shown = true, progress, strip = 0, height = 0, haze = false, style, solid = false }: EdgeFadeProps) {
  const { colors, sky, background, scheme } = useTheme();
  const reduce = useReduceTransparency();
  const blurred = haze && Platform.OS === "ios" && edge === "top" && strip > 0 && height > 0 && !reduce;
  // On the Sylo sky the page is clear: the fade is the sky itself where the fade sits (SkyVeil: its gradient, stars and sun, faded through the
  // same curve), so the words dissolve into what is behind them and no flat band covers the sun or the stars. It needs the box's place in the window, measured;
  // until then (a frame), the sky's colour at that edge. A fade given its own colour (a card's, a sheet's) keeps it.
  const onSky = sky && color === undefined;
  const { width: screenW, height: screenH } = useWindowDimensions();
  const [veil, setVeil] = useState<VeilBox | null>(null);
  const box = useRef<View>(null);
  const settling = useRef(0);
  const measure = useCallback((_?: LayoutChangeEvent) => {
    const read = () =>
      box.current?.measureInWindow((x, y, width, h) => {
        setVeil((was) => (was && was.x === x && was.y === y && was.width === width && was.height === h ? was : { x, y, width, height: h }));
      });
    read();
    // The web (and the Mac, Windows and Linux apps): a box is often measured while what holds it is still moving into place (a rail opening beside
    // the page, a page sliding in, a window dragged across the width where the layout changes), and a box that then moves without changing size
    // fires no layout. The fade's copy of what is behind it stayed that far off: unseen on a plain sky, a doubled edge on a picture. So it is read
    // again on each frame for a moment after anything that could have moved it.
    if (Platform.OS !== "web" || typeof requestAnimationFrame !== "function") return;
    cancelAnimationFrame(settling.current);
    let left = SETTLE_FRAMES;
    const next = () => {
      read();
      left -= 1;
      if (left > 0) settling.current = requestAnimationFrame(next);
    };
    settling.current = requestAnimationFrame(next);
  }, []);
  // and again when the window changes size, or the keyboard moves a fade pinned above it: a box that moves without changing size fires no layout
  useEffect(() => {
    if (!onSky) return;
    measure();
    const subs = (["keyboardDidShow", "keyboardDidHide"] as const).map((e) => Keyboard.addListener(e, () => measure()));
    return () => {
      subs.forEach((sub) => sub.remove());
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(settling.current);
    };
  }, [onSky, measure, screenW, screenH]);
  const skyEdge = useSky((st) => (onSky && veil === null && st.sky ? skyColorAt(st.sky.colors, edge === "top" ? 0 : 1) : undefined));
  // a picture as the background: until the box is measured, the picture's own colour at that edge
  const photoEdge = usePhotoEdge(onSky && veil === null && background === "photo", scheme, edge);
  const stops = useMemo(() => {
    if (solid) return SOLID;
    const drawn = drawnStops(edge, strip, height);
    return blurred ? dimmedStops(drawn) : drawn;
  }, [edge, strip, height, blurred, solid]);
  const followed = useAnimatedStyle(() => ({ opacity: progress ? progress.value : 1 }));
  const gradient = fadeGradient(photoEdge ?? skyEdge ?? color ?? colors.bg.canvas, edge, stops);
  const layer = useRef<unknown>(null);
  // The web (and so the Mac, Windows and Linux apps, which render it) writes the opacity to the element in the scroll event itself. Reanimated applies
  // a style on the next animation frame, and a window that runs none (off screen, behind another, a web view that throttles a hidden page) left the
  // fade at 0 for ever. With frames running, the animated style writes the same value a moment later. The element is also right when it mounts on a
  // page that is already scrolled.
  useEffect(() => {
    const node = layer.current as HTMLElement | null;
    if (Platform.OS !== "web" || !progress || !node?.style) return;
    const draw = (value: number) => {
      node.style.opacity = String(Math.min(1, Math.max(0, value)));
    };
    draw(progress.value);
    const id = nextListener++;
    progress.addListener(id, draw);
    return () => progress.removeListener(id);
  }, [progress]);
  const Veil = onSky && veil ? skyVeil() : null;
  const fill =
    Veil && veil ? (
      <Veil edge={edge} stops={stops} at={veil} />
    ) : (
      <LinearGradient
        colors={gradient.map((g) => g.color) as unknown as [string, string, ...string[]]}
        locations={gradient.map((g) => g.at) as unknown as [number, number, ...number[]]}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
    );
  return (
    <View
      pointerEvents="none"
      // decoration: screen readers skip it
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={style}
      ref={onSky ? box : undefined}
      onLayout={onSky ? measure : undefined}
    >
      {/* under the colour, and outside the layer whose opacity moves: a blur view under a fading parent draws wrong */}
      {blurred ? <EdgeBlur height={height + BLUR_BELOW} /> : null}
      {Platform.OS === "web" && progress ? (
        // a plain element on the web: its opacity is the effect above's, not a style Reanimated applies on a frame
        <View ref={layer as never} style={[StyleSheet.absoluteFill, { opacity: 0 }]}>
          {fill}
        </View>
      ) : (
        <Animated.View style={progress ? [StyleSheet.absoluteFill, followed] : [StyleSheet.absoluteFill, styles.ease, { opacity: shown ? 1 : 0 }]}>
          {fill}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  ease: { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
});
