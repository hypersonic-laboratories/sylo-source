/**
 * The egg's canvas on iOS and Android: one Skia picture recorded on the UI thread each time the sim changes (the
 * screen's frame loop moves it), painted through the shared painter (paint.ts). No React render per frame.
 */
import { Canvas, ClipOp, createPicture, PaintStyle, Picture, type SkCanvas, Skia, StrokeCap, StrokeJoin, TileMode } from "@shopify/react-native-skia";
import { useDerivedValue } from "react-native-reanimated";

import type { EggCanvasProps } from "./EggCanvas.types";
import { type Painter, paintEgg } from "./paint";

/** The painter over a Skia canvas (made inside the worklet, so every call stays on the UI thread). */
function skiaPainter(c: SkCanvas): Painter {
  "worklet";
  let path = Skia.Path.Make();
  let ga = 1;
  const stack: number[] = [];
  const deg = 180 / Math.PI;
  const paint = (a: number) => {
    const p = Skia.Paint();
    p.setAntiAlias(true);
    p.setAlphaf(Math.max(0, Math.min(1, a)));
    return p;
  };
  return {
    save: () => {
      c.save();
      stack.push(ga);
    },
    restore: () => {
      c.restore();
      ga = stack.pop() ?? 1;
    },
    translate: (x, y) => c.translate(x, y),
    rotate: (rad) => c.rotate(rad * deg, 0, 0),
    scale: (x, y) => c.scale(x, y),
    alpha: (a) => {
      ga = a;
    },
    path: () => {
      path = Skia.Path.Make();
    },
    moveTo: (x, y) => {
      path.moveTo(x, y);
    },
    lineTo: (x, y) => {
      path.lineTo(x, y);
    },
    quadTo: (cx, cy, x, y) => {
      path.quadTo(cx, cy, x, y);
    },
    close: () => {
      path.close();
    },
    rect: (x, y, w, h) => {
      path.addRect(Skia.XYWHRect(x, y, w, h));
    },
    oval: (cx, cy, rx, ry) => {
      path.addOval(Skia.XYWHRect(cx - rx, cy - ry, rx * 2, ry * 2));
    },
    arc: (cx, cy, r, start, sweep) => {
      path.addArc(Skia.XYWHRect(cx - r, cy - r, r * 2, r * 2), start * deg, sweep * deg);
    },
    fill: (color, a) => {
      const p = Skia.Paint();
      p.setAntiAlias(true);
      p.setColor(Skia.Color(color));
      p.setAlphaf(Math.max(0, Math.min(1, a * ga)));
      c.drawPath(path, p);
    },
    stroke: (color, a, width) => {
      const p = Skia.Paint();
      p.setAntiAlias(true);
      p.setColor(Skia.Color(color));
      p.setAlphaf(Math.max(0, Math.min(1, a * ga)));
      p.setStyle(PaintStyle.Stroke);
      p.setStrokeWidth(width);
      p.setStrokeCap(StrokeCap.Round);
      p.setStrokeJoin(StrokeJoin.Round);
      c.drawPath(path, p);
    },
    fillRadial: (cx, cy, r, colors, stops) => {
      const p = paint(ga);
      p.setShader(
        Skia.Shader.MakeRadialGradient(
          Skia.Point(cx, cy),
          Math.max(0.01, r),
          colors.map((k) => Skia.Color(k)),
          stops,
          TileMode.Clamp,
        ),
      );
      c.drawPath(path, p);
    },
    clip: () => c.clipPath(path, ClipOp.Intersect, true),
  };
}

export function EggCanvas({ sim, look, geo, stage, width, height }: EggCanvasProps) {
  const picture = useDerivedValue(() => {
    const s = sim.get();
    return createPicture((canvas) => paintEgg(skiaPainter(canvas), s, look, geo, stage), { x: 0, y: 0, width, height });
  });
  return (
    <Canvas style={{ width, height }} pointerEvents="none">
      <Picture picture={picture} />
    </Canvas>
  );
}
