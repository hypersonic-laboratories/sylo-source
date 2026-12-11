// The frame the renderers draw, through a recording painter: the egg and its contact shadow while it's whole, the ring filling to exactly
// how cracked it is while held, the pieces once it breaks, the calm twin fading rather than breaking, the highlight staying with the light.
import { describe, expect, it } from "vitest";

import { eggGeo } from "./geometry";
import { eggPose, hexA, type Painter, paintEgg } from "./paint";
import { eggLook } from "./palette";
import { createSim, hatchNow, type Sim, stepSim, touchDown } from "./sim";

type Call = { op: string; args: unknown[]; alpha: number };

/** A painter that writes down what it was asked to draw, with the opacity in force at the time. */
function recorder(): { p: Painter; calls: Call[] } {
  const calls: Call[] = [];
  let ga = 1;
  const stack: number[] = [];
  const rec =
    (op: string) =>
    (...args: unknown[]) => {
      calls.push({ op, args, alpha: ga });
    };
  const p: Painter = {
    save: () => stack.push(ga),
    restore: () => {
      ga = stack.pop() ?? 1;
    },
    translate: rec("translate"),
    rotate: rec("rotate"),
    scale: rec("scale"),
    alpha: (a) => {
      ga = a;
    },
    path: rec("path"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    quadTo: rec("quadTo"),
    close: rec("close"),
    rect: rec("rect"),
    oval: rec("oval"),
    arc: rec("arc"),
    fill: rec("fill"),
    stroke: rec("stroke"),
    fillRadial: rec("fillRadial"),
    clip: rec("clip"),
  };
  return { p, calls };
}

const SEED = 21;
const geo = eggGeo(SEED);
const meta = geo.pieces.map(({ cx, cy, r }) => ({ cx, cy, r }));
const look = eggLook({ body: "#C9733F", light: "#F6E8D6" }, false);
const stage = { bx: 187, gy: 460, creature: 176 };

function landed(twin: "full" | "calm" = "full"): Sim {
  const s = createSim({ twin, seed: SEED, drop: 600 });
  for (let i = 0; i < 200; i++) stepSim(s, 1 / 120, meta);
  return s;
}
function draw(s: Sim) {
  const { p, calls } = recorder();
  paintEgg(p, s, look, geo, stage);
  return calls;
}
const shadows = (calls: Call[]) => calls.filter((c) => c.op === "fillRadial" && String((c.args[3] as string[])[0]).startsWith("rgba(0,0,0,"));
const shells = (calls: Call[]) => calls.filter((c) => c.op === "fillRadial" && (c.args[3] as string[])[0] === look.shellHi);

describe("a frame of the egg", () => {
  it("while it sits: the shell and a visible contact shadow under it", () => {
    const calls = draw(landed());
    expect(shells(calls).length).toBe(1);
    const shadow = shadows(calls);
    expect(shadow.length).toBe(1);
    expect(shadow[0].alpha).toBeGreaterThan(0.9);
  });

  it("high in the air: the shadow is fainter", () => {
    const s = createSim({ twin: "full", seed: SEED, drop: 600 });
    for (let i = 0; i < 50; i++) stepSim(s, 1 / 120, meta); // dropping, far above the ground
    expect(s.y).toBeLessThan(-300);
    expect(shadows(draw(s))[0].alpha).toBeLessThan(0.6);
  });

  it("while held: the ring fills to exactly how cracked it is", () => {
    const s = landed();
    touchDown(s, 10, -90);
    for (let i = 0; i < 80; i++) stepSim(s, 1 / 120, meta);
    const arcs = draw(s).filter((c) => c.op === "arc");
    expect(arcs.length).toBe(2); // the track, then the fill
    const [, , , start, sweep] = arcs[1].args as number[];
    expect(start).toBeCloseTo(-Math.PI / 2);
    expect(sweep).toBeCloseTo(Math.PI * 2 * s.damage, 5);
    expect(s.damage).toBeGreaterThan(0.3);
  });

  it("not held: no ring", () => {
    expect(draw(landed()).filter((c) => c.op === "arc").length).toBe(0);
  });

  it("once it breaks: no whole egg, a shell body for each piece in flight", () => {
    const s = landed();
    hatchNow(s);
    for (let i = 0; i < 30; i++) stepSim(s, 1 / 120, meta);
    expect(s.broke).toBe(true);
    const calls = draw(s);
    const shellPieces = s.pieces.filter((p) => p.k >= 0).length;
    expect(shellPieces).toBe(5);
    expect(shells(calls).length).toBe(shellPieces);
  });

  it("the calm twin never breaks: the egg fades out where the full one flies apart", () => {
    const s = landed("calm");
    hatchNow(s);
    for (let i = 0; i < 12; i++) stepSim(s, 1 / 120, meta); // 0.1 s into a 0.3 s fade
    const body = shells(draw(s));
    expect(body.length).toBe(1);
    expect(body[0].alpha).toBeGreaterThan(0.4);
    expect(body[0].alpha).toBeLessThan(0.8);
    for (let i = 0; i < 60; i++) stepSim(s, 1 / 120, meta);
    expect(shells(draw(s)).length).toBe(0);
  });

  it("the creature's shadow stays on the ground as it hops out, smaller and fainter at the top of the hop", () => {
    const at = (h: number) => {
      const s = landed();
      hatchNow(s);
      for (let i = 0; i < Math.round(h * 120); i++) stepSim(s, 1 / 120, meta);
      const calls = draw(s);
      const mine = shadows(calls).at(-1) as Call;
      const where = calls
        .slice(0, calls.indexOf(mine))
        .filter((c) => c.op === "translate")
        .at(-1) as Call;
      return { x: where.args[0] as number, y: where.args[1] as number, r: mine.args[2] as number, alpha: mine.alpha };
    };
    const top = at(0.12 + 0.09 + 0.21); // the top of the hop
    const down = at(2); // landed and settled
    for (const sh of [top, down]) {
      expect(sh.x).toBeCloseTo(stage.bx, 5);
      expect(sh.y).toBeCloseTo(stage.gy + 1, 5);
    }
    expect(top.r).toBeLessThan(down.r * 0.9);
    expect(top.alpha).toBeLessThan(down.alpha * 0.85);
    expect(down.r).toBeCloseTo(176 * (58 / 200), 0);
  });

  it("light: the shell shades toward its rim all round and its outline is drawn at the look's width; dark: no rim shade", () => {
    const strokeOf = (calls: Call[], color: string) => calls.filter((c) => c.op === "stroke" && c.args[0] === color);
    const rims = (calls: Call[], l: typeof look) =>
      calls.filter((c) => c.op === "fillRadial" && (c.args[3] as string[]).at(-1) === hexA(l.rimShade, l.rimShadeAlpha));
    const calls = draw(landed());
    expect(look.rimShadeAlpha).toBeGreaterThan(0);
    expect(rims(calls, look).length).toBe(1);
    const outline = strokeOf(calls, look.edge).find((c) => c.args[1] === look.edgeAlpha);
    expect(outline?.args[2]).toBe(look.edgeWidth);
    expect(look.edgeWidth).toBeGreaterThan(1);
    const dark = eggLook({ body: "#C9733F", light: "#F6E8D6" }, true);
    const { p, calls: darkCalls } = recorder();
    paintEgg(p, landed(), dark, geo, stage);
    const radials = (cs: Call[]) => cs.filter((c) => c.op === "fillRadial").length;
    expect(radials(calls) - radials(darkCalls)).toBe(1); // the same frame, less the rim shade
  });

  it("the highlight stays with the light: as the egg rocks right, it slides left across the shell", () => {
    const s = landed();
    const at = (rot: number) => {
      s.rot.x = rot;
      const calls = draw(s);
      const sheen = calls.find((c) => c.op === "fillRadial" && (c.args[3] as string[])[0] === "rgba(255,255,255,0.63)");
      return (sheen?.args[0] as number) ?? Number.NaN;
    };
    expect(at(8)).toBeLessThan(at(-8));
    s.rot.x = 8;
    expect(eggPose(s).rot).toBeCloseTo((8 * Math.PI) / 180, 5);
  });
});
