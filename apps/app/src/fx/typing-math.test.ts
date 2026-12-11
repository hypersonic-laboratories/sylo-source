import { describe, expect, it } from "vitest";

import { PULSE_PERIOD, typingDot } from "./typing-math";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const readSource = (path: string) => fs.readFileSync(url.fileURLToPath(new URL(path, import.meta.url)), "utf8");

const times = Array.from({ length: 121 }, (_, k) => k * 0.05); // 0 to 6 s

describe("typingDot", () => {
  it("pulses in opacity alone when the app is calm: no travel, no scale, no colour walk", () => {
    for (const i of [0, 1, 2]) {
      const hues = new Set(times.map((t) => typingDot("pulse", t, i).hue));
      expect(hues.size).toBe(1);
      for (const t of times) expect(typingDot("pulse", t, i).scale).toBe(1);
    }
    // the three beads breathe together, so nothing seems to move across them
    for (const t of times) {
      const [a, b, c] = [0, 1, 2].map((i) => typingDot("pulse", t, i).opacity);
      expect(b).toBeCloseTo(a as number, 10);
      expect(c).toBeCloseTo(a as number, 10);
    }
  });

  it("changes visibly: the pulse spans most of the range and comes back each period", () => {
    const opacities = times.map((t) => typingDot("pulse", t, 0).opacity);
    expect(Math.min(...opacities)).toBeLessThan(0.58);
    expect(Math.max(...opacities)).toBeGreaterThan(0.97);
    expect(new Set(opacities.map((o) => o.toFixed(2))).size).toBeGreaterThan(10);
    expect(typingDot("pulse", PULSE_PERIOD, 0).opacity).toBeCloseTo(typingDot("pulse", 0, 0).opacity, 10);
  });

  it("keeps full motion's wave: scale and colour move, and the dots are out of step", () => {
    const scales = new Set(times.map((t) => typingDot("wave", t, 0).scale.toFixed(3)));
    const hues = new Set(times.map((t) => typingDot("wave", t, 0).hue.toFixed(3)));
    expect(scales.size).toBeGreaterThan(10);
    expect(hues.size).toBeGreaterThan(10);
    expect(typingDot("wave", 0.3, 0).opacity).not.toBeCloseTo(typingDot("wave", 0.3, 2).opacity, 3);
  });

  it("rests when still", () => {
    for (const i of [0, 1, 2]) {
      expect(new Set(times.map((t) => JSON.stringify(typingDot("still", t, i)))).size).toBe(1);
    }
  });
});

describe("TypingWave", () => {
  it("draws through the maths and the one motion gate, so reverting to still beads under Reduce Motion fails", () => {
    const source = readSource("./TypingWave.tsx");
    expect(source).toMatch(/import \{ typingDot \} from "\.\/typing-math"/);
    expect(source).toMatch(/useTypingMotion\(moving\)/);
    expect(source).not.toMatch(/useAmbientMotion/);
    // the clock runs for the pulse as well as the wave: only `still` stops it
    expect(source).toMatch(/const run = mode !== "still"/);
  });
});
