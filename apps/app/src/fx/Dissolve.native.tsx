/**
 * Dissolve (iOS and Android): something forgotten comes apart into the dust of its own ink and drifts off, drawn by Skia on the UI thread.
 *
 *   <Dissolve ref={dust} prepare={holding} seed={dustSeed(id)} reduced={reduced} onDone={close}><Text>{text}</Text></Dissolve>
 *   dust.current?.play()
 *
 * - The children are snapshotted once (`makeImageFromView`) and cut into specks (./dust) when `prepare` turns on (a hold has begun), or
 *   on `play()` if nothing prepared them; the real view hides on the frame the specks are drawn in its place, so the swap can't be seen. One sprite atlas, one draw call, transforms and alphas written into buffers
 *   from one clock on the UI thread: no React render per frame.
 * - The canvas reaches past the words up and to the trailing side, where the dust drifts; it never takes a touch.
 * - Reduce Motion, or a snapshot that fails: the words fade where they are, as long as a quick fade, and `onDone` still comes.
 */
import { Atlas, Canvas, makeImageFromView, type SkImage, Skia, type SkRect, useColorBuffer, useRSXformBuffer } from "@shopify/react-native-skia";
import { type ComponentRef, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { duration, ease, ms, tween } from "../design/motion";
import type { DissolveProps } from "./Dissolve.types";
import { DUST_MS, dustFromInk, type Speck, speckAt } from "./dust";

/** Room for the drift (pt) beyond the words: up, and towards the trailing side. */
const BLEED = 72;

type Snap = { image: SkImage; specks: Speck[]; sprites: SkRect[]; pxPerPt: number; w: number; h: number };

export function Dissolve({ children, prepare = false, onDone, seed = 1, reduced = false, style, ref }: DissolveProps) {
  const words = useRef<ComponentRef<typeof View>>(null);
  const widthPt = useRef(0);
  // the specks, cut once: ahead of time when `prepare` turns on (a snapshot and its cut take a few hundred ms on a slow phone), so the
  // canvas is already drawn, unseen, under the words when `play` comes, and the dust starts on that frame
  const [snap, setSnap] = useState<Snap | null>(null);
  const ready = useRef<Promise<Snap | null> | null>(null);
  const drawn = useRef(false);
  const waiting = useRef(false);
  const shown = useSharedValue(1);
  const dust = useSharedValue(0);
  const t = useSharedValue(0);
  // the latest onDone, read when the clock ends (never a stale one from the render that started it)
  const done = useRef(onDone);
  done.current = onDone;
  const finish = () => done.current?.();

  const take = () => {
    ready.current ??= makeImageFromView(words as unknown as RefObject<number | null>)
      .then((image) => (image ? cut(image, widthPt.current, seed) : null))
      .catch(() => null);
    return ready.current;
  };
  const fade = () => {
    shown.set(
      withTiming(0, tween(reduced ? duration.fast : duration.slow), (finished) => {
        "worklet";
        if (finished) scheduleOnRN(finish);
      }),
    );
  };
  // the specks take the words' place on one frame (two shared values set together), then the clock runs
  const start = () => {
    waiting.current = false;
    dust.set(1);
    shown.set(0);
    t.set(
      withTiming(1, { duration: ms(DUST_MS), easing: ease.linear }, (finished) => {
        "worklet";
        if (finished) scheduleOnRN(finish);
      }),
    );
  };

  useEffect(() => {
    if (!prepare || reduced) return;
    let cancelled = false;
    void take().then((next) => {
      if (!cancelled && next) setSnap(next);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepare, reduced]);

  // played from the act itself (no render between the hold filling and the dust), once
  const playing = useRef(false);
  useImperativeHandle(ref, () => ({
    play: () => {
      if (playing.current) return;
      playing.current = true;
      if (reduced) return fade();
      void take().then((next) => {
        if (!next) return fade();
        if (drawn.current) return start();
        // not prepared: the canvas draws once first, then the swap
        waiting.current = true;
        setSnap(next);
      });
    },
  }));

  const real = useAnimatedStyle(() => ({ opacity: shown.get() }));

  return (
    <View style={style}>
      <Animated.View style={real}>
        <View
          ref={words}
          collapsable={false}
          onLayout={(e) => {
            widthPt.current = e.nativeEvent.layout.width;
          }}
        >
          {children}
        </View>
      </Animated.View>
      {snap ? (
        <Dust
          snap={snap}
          t={t}
          shown={dust}
          onDrawn={() => {
            drawn.current = true;
            if (waiting.current) start();
          }}
        />
      ) : null}
    </View>
  );
}

function Dust({ snap, t, shown, onDrawn }: { snap: Snap; t: SharedValue<number>; shown: SharedValue<number>; onDrawn: () => void }) {
  const { specks, pxPerPt } = snap;
  const transforms = useRSXformBuffer(specks.length, (val, i) => {
    "worklet";
    const s = specks[i];
    if (!s) return;
    const at = speckAt(s, t.get());
    const k = at.scale / pxPerPt;
    const c = k * Math.cos(at.turn);
    const n = k * Math.sin(at.turn);
    const half = s.size / 2;
    // the sprite turns and shrinks about its own centre, which sits at the speck's place (pt, the canvas reaching BLEED past the words)
    val.set(c, n, BLEED + at.x - (c * half - n * half), BLEED + at.y - (n * half + c * half));
  });
  // each speck's fade: white at its alpha, multiplied into the sprite (modulate keeps the ink's own colour)
  const colors = useColorBuffer(specks.length, (val, i) => {
    "worklet";
    const s = specks[i];
    const a = s ? speckAt(s, t.get()).alpha : 0;
    val[0] = 1;
    val[1] = 1;
    val[2] = 1;
    val[3] = a;
  });
  useEffect(() => {
    // one frame for the canvas to draw before it may take the words' place
    const raf = requestAnimationFrame(onDrawn);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const seen = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.canvas, { width: snap.w + BLEED * 2, height: snap.h + BLEED * 2 }, seen]}
    >
      <Canvas style={StyleSheet.absoluteFill}>
        <Atlas image={snap.image} sprites={snap.sprites} transforms={transforms} colors={colors} colorBlendMode="modulate" />
      </Canvas>
    </Animated.View>
  );
}

/** Cut the snapshot into specks (JS thread, once per dissolve). `widthPt` is the snapshotted view's width in points. */
function cut(image: SkImage, widthPt: number, seed: number): Snap | null {
  const w = image.width();
  const h = image.height();
  const px = image.readPixels();
  if (!px || w <= 0 || h <= 0 || widthPt <= 0) return null;
  // the snapshot is in device pixels; the canvas draws in points
  const pxPerPt = w / widthPt;
  const specks = dustFromInk(px, w, h, pxPerPt, seed);
  if (!specks.length) return null;
  return {
    image,
    specks,
    sprites: specks.map((s) => Skia.XYWHRect(s.sx, s.sy, Math.min(s.size, w - s.sx), Math.min(s.size, h - s.sy))),
    pxPerPt,
    w: w / pxPerPt,
    h: h / pxPerPt,
  };
}

const styles = StyleSheet.create({
  canvas: { position: "absolute", left: -BLEED, top: -BLEED },
});
