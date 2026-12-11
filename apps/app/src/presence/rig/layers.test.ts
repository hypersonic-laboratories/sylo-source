import { describe, expect, it } from "vitest";

import { bodyStyle, eyesStyle, type LayerStyle, PIVOTS, rootStyle, stillPose, svgOpacity, svgTransform, type TransformStep, talkStyle } from "./layers";
import { poseOf, STATE, STATES } from "./pose";

type Point = [number, number];

/** Where an SVG transform list (translate, rotate, scale only) takes a point: the last step applies first, as SVG reads it. */
function applySvg(transform: string | undefined, [x, y]: Point): Point {
  if (!transform) return [x, y];
  const steps = [...transform.matchAll(/(translate|rotate|scale)\(([^)]*)\)/g)].map((m) => ({ op: m[1], args: m[2].split(" ").map(Number) }));
  let px = x;
  let py = y;
  for (const { op, args } of steps.reverse()) {
    if (op === "translate") {
      px += args[0];
      py += args[1] ?? 0;
    } else if (op === "scale") {
      px *= args[0];
      py *= args[1] ?? args[0];
    } else {
      const a = (args[0] * Math.PI) / 180;
      [px, py] = [px * Math.cos(a) - py * Math.sin(a), px * Math.sin(a) + py * Math.cos(a)];
    }
  }
  return [px, py];
}

/** Where a view's transform (about its transformOrigin) takes a point: CSS's and React Native's rule, written out step by step. */
function applyView(steps: readonly TransformStep[], [ox, oy]: Point, [x, y]: Point): Point {
  let px = x - ox;
  let py = y - oy;
  for (const step of [...steps].reverse()) {
    const [key, value] = Object.entries(step)[0];
    const v = typeof value === "number" ? value : Number(String(value).replace("deg", ""));
    if (key === "translateX") px += v;
    else if (key === "translateY") py += v;
    else if (key === "scale") [px, py] = [px * v, py * v];
    else if (key === "scaleX") px *= v;
    else if (key === "scaleY") py *= v;
    else if (key === "rotate") {
      const a = (v * Math.PI) / 180;
      [px, py] = [px * Math.cos(a) - py * Math.sin(a), px * Math.sin(a) + py * Math.cos(a)];
    }
  }
  return [px + ox, py + oy];
}

const SAMPLES: Point[] = [
  [0, 0],
  [200, 200],
  [67, 160],
  [133, 40],
  [100, 100],
];

describe("svgTransform", () => {
  it("moves every point where the view's transform about its pivot would", () => {
    const style: LayerStyle = {
      transform: [{ rotate: "-148deg" }, { translateX: 3.4 }, { scaleY: 1.03 }, { scaleX: 0.98 }, { translateY: -2 }, { scale: 1.1 }],
    };
    for (const pivot of [
      [133, 126],
      [100, 184],
      [0, 0],
    ] as Point[]) {
      const svg = svgTransform(style, pivot);
      for (const point of SAMPLES) {
        const [ax, ay] = applySvg(svg, point);
        const [bx, by] = applyView(style.transform ?? [], pivot, point);
        expect(ax).toBeCloseTo(bx, 3);
        expect(ay).toBeCloseTo(by, 3);
      }
    }
  });

  it("is nothing for a layer at rest", () => {
    expect(svgTransform({}, [100, 100])).toBeUndefined();
    expect(svgTransform({ opacity: 0.5, transform: [{ rotate: "0deg" }, { scaleY: 1 }, { translateX: 0 }] }, [100, 100])).toBeUndefined();
  });

  it("refuses what a flat picture can't draw: the root's turn in depth", () => {
    expect(() => svgTransform(rootStyle(poseOf(STATE.working, 0, true), 200, 1), [100, 186])).toThrow(/flat/);
    expect(() => svgTransform({ transform: [{ rotate: "0.5rad" } as unknown as TransformStep] }, [0, 0])).toThrow(/degrees/);
  });
});

describe("stillPose", () => {
  it("draws every layer of every state flat, with finite numbers", () => {
    for (const state of STATES) {
      const still = stillPose(state);
      const layers: [string, LayerStyle][] = [
        ...Object.entries(still.character),
        ["shadow", still.shadow],
        ["sparkles", still.sparkles],
        ["think", still.fx.think],
        ["zzz", still.fx.zzz],
        ["alert", still.fx.alert],
        ...still.fx.bubbles.map((each, i): [string, LayerStyle] => [`bubble${i}`, each]),
        ...still.fx.dots.map((each, i): [string, LayerStyle] => [`dot${i}`, each]),
      ];
      for (const [name, style] of layers) {
        const pivot = PIVOTS[name as keyof typeof PIVOTS] ?? [100, 100];
        const svg = svgTransform(style, pivot);
        expect(svg ?? "", `${state} ${name}`).not.toMatch(/NaN|Infinity/);
        if (style.opacity !== undefined) expect(Number.isFinite(style.opacity), `${state} ${name}`).toBe(true);
      }
      expect(Number.isFinite(still.turn) && Number.isFinite(still.hop)).toBe(true);
    }
  });

  it("is the moving rig stopped at the state's resting pose: no blink, the talking mouth half open", () => {
    const p = poseOf(STATE.working, 0, true);
    const still = stillPose("working");
    expect(still.character.body).toEqual(bodyStyle(p));
    expect(still.character.eyes).toEqual(eyesStyle(p, 1, 0));
    expect(still.character.talk).toEqual(talkStyle(p, 1, 0, true));
    expect(still.character.talk.transform).toContainEqual({ scaleY: 0.5 });
    expect(still.turn).toBe(27);
  });

  it("turns in depth only where the rig does, so most stills are one flat picture", () => {
    const flat = STATES.filter((state) => stillPose(state).turn === 0);
    expect(flat).toEqual(expect.arrayContaining(["idle", "happy", "sleeping", "guard", "needsYou", "phoneTalk"]));
    expect(stillPose("thinking").turn).toBe(7);
    expect(stillPose("wave").turn).toBe(6);
  });

  it("shows the effects a state has, still: the cloud thinking, the z's asleep, the alert when it needs you", () => {
    expect(svgOpacity(stillPose("thinking").fx.think)).toBeUndefined();
    expect(svgOpacity(stillPose("sleeping").fx.zzz)).toBeUndefined();
    expect(svgOpacity(stillPose("needsYou").fx.alert)).toBeUndefined();
    expect(svgOpacity(stillPose("idle").fx.think)).toBe(0);
    expect(svgOpacity(stillPose("happy").sparkles)).toBeUndefined();
    expect(svgOpacity(stillPose("idle").sparkles)).toBe(0);
  });
});

describe("svgOpacity", () => {
  it("leaves a full layer alone, clamps, and says 0 for a layer not drawn", () => {
    expect(svgOpacity({})).toBeUndefined();
    expect(svgOpacity({ opacity: 1.04 })).toBeUndefined();
    expect(svgOpacity({ opacity: 0.4 })).toBe(0.4);
    expect(svgOpacity({ opacity: -0.01 })).toBe(0);
  });
});
