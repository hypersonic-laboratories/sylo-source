/**
 * FocusText (native): one display line that focuses in, glyph by glyph (10 "RevealText":
 * a Skia-drawn line with the real native Text carrying the accessible label and Dynamic Type).
 *
 *   const p = useSharedValue(0);  p.set(withTiming(1, { duration: 400 }));
 *   <FocusText text="Hi, I’m your Sylo." variant="display.xl" align="center" progress={p} />
 *
 * How (iOS has no view blur; Skia can only blur what it draws):
 * 1. The real native Text lays out (SF, kerning, Dynamic Type, wrapping) inside a padded box that is
 *    rendered but kept invisible.
 * 2. Once laid out, the box is snapshotted (`makeImageFromView`) and its ink is segmented into glyph
 *    clusters per line (columns with any coverage, split on fully transparent columns), so the pieces
 *    keep the real kerning instead of re-setting each glyph as its own Text.
 * 3. Still at mount, on the JS thread and on the CPU, each cluster is pre-blurred twice (σ 10 and
 *    σ 3.5 pt) into two small atlases. The reveal then needs no image filters at all: each glyph
 *    crossfades soft -> softer -> sharp while it rises and fades in. No per-frame blur, no offscreen
 *    layers, no GPU shader compiled mid-moment (a live blur cost a ~400 ms first-use stall).
 * 4. At progress 1 the canvas draws nothing and the native Text (pixel-identical) shows: the swap
 *    happens at rest, so it is invisible.
 *
 * Reduce Motion: no snapshot, no blur, no rise; the native line fades with `progress`.
 * If the snapshot fails, the same fade is the fallback.
 *
 * Composition: View(a11y header) > View(line box) > Animated.View(native opacity) > View(ref) > Text
 *                                                 + Canvas(absolute, padded for blur bleed) > Picture
 */
import { Canvas, ClipOp, createPicture, makeImageFromView, Picture, type SkImage, Skia, type SkRect, TileMode } from "@shopify/react-native-skia";
import { type ComponentRef, type RefObject, useEffect, useRef, useState } from "react";
import { type LayoutChangeEvent, StyleSheet, Text, type TextLayoutEvent, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useDerivedValue } from "react-native-reanimated";

import { curves } from "../design/motion";
import { useTheme } from "../design/theme";
import { typeScale } from "../design/typography";
import { resolveTextColor } from "../ui/Text";
import type { FocusTextProps } from "./FocusText.types";

/** Snapshot padding (pt): room for overhangs, descenders and accents outside the Text's box. */
const INK_PAD = 14;
// why: 10 pt reads as "out of focus" at display sizes without smearing letters into each other
const BLUR = 10;
/** The middle focus step (σ, pt): three steps read as a continuous pull at 260 ms per glyph. */
const BLUR_MID = 3.5;
/** Blur reach (pt) kept around each cluster in the atlases (3σ). */
const REACH = BLUR * 3;
/** Canvas bleed (pt) beyond the snapshot so the softest glyphs aren't cut by the canvas edge. */
const BLEED = REACH;
const RISE = 6;
/** Each cluster takes 65% of the line's time; the starts spread over the other 35%. */
const EACH = 0.65;
const SPREAD = 0.35;

const outFn = Easing.bezierFn(...curves.out);

type Piece = { x: number; y: number; w: number; h: number };
type Cell = { src: SkRect; dst: SkRect; softSrc: SkRect; softDst: SkRect };
type Snap = { image: SkImage; soft: SkImage; mid: SkImage; cells: Cell[]; w: number; h: number };

export function FocusText({
  text,
  variant = "display",
  color = "primary",
  align = "start",
  progress,
  reduced = false,
  accessibilityLabel,
  style,
}: FocusTextProps) {
  const theme = useTheme();
  const { maxFontSizeMultiplier, ...tokenStyle } = typeScale[variant];
  const textColor = resolveTextColor(theme, color);

  const ref = useRef<ComponentRef<typeof View>>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const [lines, setLines] = useState<{ y: number; h: number }[] | null>(null);
  const [snap, setSnap] = useState<Snap | null>(null);

  // Snapshot once laid out (and again if the text, colour or size changes).
  const linesKey = lines ? lines.map((l) => `${l.y.toFixed(1)}:${l.h.toFixed(1)}`).join("|") : "";
  useEffect(() => {
    if (reduced || !box || !lines || box.w <= 0) return;
    let cancelled = false;
    // why: two frames so the Text has actually been drawn before it is captured
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        makeImageFromView(ref as unknown as RefObject<number | null>)
          .then((image) => {
            if (cancelled || !image) return;
            const next = prepare(image, box, lines);
            if (next) setSnap(next);
          })
          .catch(() => {});
      }),
    );
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, box?.w, box?.h, linesKey, text, textColor]);

  const ready = !!snap && !reduced;
  const nativeStyle = useAnimatedStyle(() => {
    const p = progress.get();
    // Snapshot ready: the native line appears only at rest (the canvas owns the reveal).
    return { opacity: ready ? (p >= 1 ? 1 : 0) : Math.min(1, Math.max(0, p)) };
  });

  const picture = useDerivedValue(() =>
    createPicture((canvas) => {
      const p = progress.get();
      if (!snap || p <= 0 || p >= 1) return;
      const paint = Skia.Paint();
      const n = snap.cells.length;
      for (let i = 0; i < n; i++) {
        const cell = snap.cells[i];
        const start = n > 1 ? (i / (n - 1)) * SPREAD : 0;
        const q = Math.min(1, Math.max(0, (p - start) / EACH));
        if (q <= 0) continue;
        if (q >= 1) {
          paint.setAlphaf(1);
          canvas.drawImageRect(snap.image, cell.src, cell.dst, paint);
          continue;
        }
        const e = outFn(q);
        // why: opacity arrives faster than focus, so a glyph is legible-but-soft before it is sharp
        const a = Math.min(1, q * 1.8);
        // focus 0..1 across three steps: soft (σ 10) -> mid (σ 3.5) -> sharp
        const f = e * 2;
        const wSoft = Math.max(0, 1 - f);
        const wMid = f <= 1 ? f : 2 - f;
        const wSharp = Math.max(0, f - 1);
        canvas.save();
        canvas.translate(0, (1 - e) * RISE);
        if (wSoft > 0.01) {
          paint.setAlphaf(a * wSoft);
          canvas.drawImageRect(snap.soft, cell.softSrc, cell.softDst, paint);
        }
        if (wMid > 0.01) {
          paint.setAlphaf(a * wMid);
          canvas.drawImageRect(snap.mid, cell.softSrc, cell.softDst, paint);
        }
        if (wSharp > 0.01) {
          paint.setAlphaf(a * wSharp);
          canvas.drawImageRect(snap.image, cell.src, cell.dst, paint);
        }
        canvas.restore();
      }
    }),
  );

  const onBox = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox((b) => (b && Math.abs(b.w - width) < 0.5 && Math.abs(b.h - height) < 0.5 ? b : { w: width, h: height }));
  };
  const onTextLayout = (e: TextLayoutEvent) => {
    setLines(e.nativeEvent.lines.map((l) => ({ y: l.y + INK_PAD, h: l.height })));
  };

  return (
    <View accessible accessibilityRole="header" accessibilityLabel={accessibilityLabel ?? text} style={[align === "center" && styles.center, style]}>
      {/* the line’s own box: the canvas is positioned against it, whatever the alignment */}
      <View>
        <Animated.View style={nativeStyle} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          {/* why: the padding gives the snapshot room for ink outside the Text’s box; the negative
              margin cancels it so the line occupies exactly its own layout */}
          <View ref={ref} collapsable={false} onLayout={onBox} style={styles.inkBox}>
            <Text
              maxFontSizeMultiplier={maxFontSizeMultiplier}
              onTextLayout={onTextLayout}
              // why: a wrapped display line never strands one word (AX sizes)
              lineBreakStrategyIOS="push-out"
              style={[tokenStyle, { color: textColor, textAlign: align === "center" ? "center" : "left" }]}
            >
              {text}
            </Text>
          </View>
        </Animated.View>
        {ready && snap ? (
          <Canvas
            pointerEvents="none"
            style={{ position: "absolute", left: -INK_PAD - BLEED, top: -INK_PAD - BLEED, width: snap.w + BLEED * 2, height: snap.h + BLEED * 2 }}
          >
            <Picture picture={picture} />
          </Canvas>
        ) : null}
      </View>
    </View>
  );
}

/** Segment the snapshot and pre-blur every cluster into two atlases (CPU, JS thread, once). */
function prepare(image: SkImage, box: { w: number; h: number }, lines: { y: number; h: number }[]): Snap | null {
  const pieces = segment(image, box, lines);
  if (!pieces.length) return null;
  const sx = image.width() / box.w;
  const sy = image.height() / box.h;
  const cpu = image.makeNonTextureImage() ?? image;
  const reachX = Math.ceil(REACH * sx);
  const reachY = Math.ceil(REACH * sy);

  // Atlas cells laid side by side, each with the blur's reach around it.
  let x = 0;
  let maxH = 0;
  const atlas = pieces.map((p) => {
    const w = Math.ceil(p.w * sx) + reachX * 2;
    const h = Math.ceil(p.h * sy) + reachY * 2;
    const r = { x, w, h };
    x += w;
    maxH = Math.max(maxH, h);
    return r;
  });
  const bake = (sigma: number) => {
    const surface = Skia.Surface.Make(x, maxH);
    if (!surface) return null;
    const c = surface.getCanvas();
    const paint = Skia.Paint();
    paint.setImageFilter(Skia.ImageFilter.MakeBlur(sigma * sx, sigma * sy, TileMode.Decal, null));
    pieces.forEach((p, i) => {
      const a = atlas[i];
      c.save();
      c.clipRect(Skia.XYWHRect(a.x, 0, a.w, a.h), ClipOp.Intersect, false);
      c.drawImageRect(cpu, Skia.XYWHRect(p.x * sx, p.y * sy, p.w * sx, p.h * sy), Skia.XYWHRect(a.x + reachX, reachY, p.w * sx, p.h * sy), paint);
      c.restore();
    });
    surface.flush();
    return surface.makeImageSnapshot();
  };
  const soft = bake(BLUR);
  const mid = bake(BLUR_MID);
  if (!soft || !mid) return null;

  const cells: Cell[] = pieces.map((p, i) => {
    const a = atlas[i];
    return {
      src: Skia.XYWHRect(p.x * sx, p.y * sy, p.w * sx, p.h * sy),
      dst: Skia.XYWHRect(p.x + BLEED, p.y + BLEED, p.w, p.h),
      softSrc: Skia.XYWHRect(a.x, 0, a.w, a.h),
      softDst: Skia.XYWHRect(p.x + BLEED - reachX / sx, p.y + BLEED - reachY / sy, a.w / sx, a.h / sy),
    };
  });
  return { image, soft, mid, cells, w: box.w, h: box.h };
}

/**
 * Split the snapshot's ink into glyph clusters, line by line, left to right (pt units, snapshot
 * space). Columns with any coverage are ink; a fully transparent column ends a cluster, so the cut
 * always falls in empty space and no anti-aliased edge is lost.
 */
function segment(image: SkImage, box: { w: number; h: number }, lines: { y: number; h: number }[]): Piece[] {
  const W = image.width();
  const H = image.height();
  const px = image.readPixels();
  if (!px || W <= 0 || H <= 0) return [];
  const sx = W / box.w;
  const sy = H / box.h;
  const pieces: Piece[] = [];
  lines.forEach((line, li) => {
    // Band: the line box, stretched to the midpoints with its neighbours (descenders, accents).
    const prev = lines[li - 1];
    const next = lines[li + 1];
    const top = prev ? (prev.y + prev.h + line.y) / 2 : 0;
    const bottom = next ? (line.y + line.h + next.y) / 2 : box.h;
    const y0 = Math.max(0, Math.floor(top * sy));
    const y1 = Math.min(H, Math.ceil(bottom * sy));
    let runStart = -1;
    const flush = (end: number) => {
      if (runStart < 0) return;
      pieces.push({ x: runStart / sx, y: y0 / sy, w: (end - runStart) / sx, h: (y1 - y0) / sy });
      runStart = -1;
    };
    for (let x = 0; x < W; x++) {
      let ink = false;
      for (let y = y0; y < y1; y++) {
        if (px[(y * W + x) * 4 + 3] > 0) {
          ink = true;
          break;
        }
      }
      if (ink && runStart < 0) runStart = x;
      else if (!ink) flush(x);
    }
    flush(W);
  });
  return pieces;
}

const styles = StyleSheet.create({
  center: { alignItems: "center" },
  inkBox: { padding: INK_PAD, margin: -INK_PAD },
});
