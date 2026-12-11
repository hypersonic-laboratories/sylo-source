// The Android Text stand-in's nudge (apps/app/metro/android-font-scale.js) follows the layout EPOCH, a count of layout changes
// (apps/app/metro/layout-epoch-core.js), and not the font scale: a font scale is a value, and 1.0 -> 2.0 -> 1.0 read at once is the value it was, so the
// native text got no new props and kept the size it had been measured at while the system was away (the rapid-flip defect, D6).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));

type Helper = {
  useFontScaledCap: (cap: number | null | undefined) => number;
  capForEpoch?: (cap: number | null | undefined, epoch: number) => number;
  NO_CAP: number;
  STEP: number;
  K: number;
};

/** The helper as Metro would run it, with a React Native that is a hand: Dimensions (get, and a change event we fire), PixelRatio and a clock. */
function load() {
  const fontScale = { current: 1 };
  const listeners: Array<(event: { window: { width: number; fontScale: number } }) => void> = [];
  const cache = new Map<string, { exports: unknown }>();
  const dimensions = {
    get: () => ({ width: 412, fontScale: fontScale.current }),
    addEventListener: (_event: string, listener: (event: { window: { width: number; fontScale: number } }) => void) => {
      listeners.push(listener);
      return { remove: () => listeners.splice(listeners.indexOf(listener), 1) };
    },
  };
  const modules: Record<string, unknown> = {
    react: {
      useSyncExternalStore: (subscribe: (onChange: () => void) => () => void, snapshot: () => number) => {
        const stop = subscribe(() => undefined);
        const value = snapshot();
        stop();
        return value;
      },
    },
    // biome-ignore lint/style/useNamingConvention: React Native's own export names.
    "react-native": { Dimensions: dimensions, Platform: { OS: "android" } },
    "react-native/Libraries/Utilities/Dimensions": { default: dimensions },
    "react-native/Libraries/Utilities/PixelRatio": { default: { getFontScale: () => fontScale.current } },
  };
  const run = (name: string): { exports: unknown } => {
    const key = name.replace(/^\.\//, "");
    const hit = cache.get(key);
    if (hit) {
      return hit;
    }
    const module = { exports: {} };
    cache.set(key, module);
    const require = (request: string): unknown => (request.startsWith("./") ? run(request).exports : modules[request]);
    vm.runInNewContext(readFileSync(`${APP}metro/${key}`, "utf8"), {
      module,
      require,
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    });
    return module;
  };
  const helper = run("android-font-scale.js").exports as Helper;
  return {
    helper,
    /** The system changes its text size and JavaScript hears of it, as MainActivity makes it. */
    change(scale: number) {
      fontScale.current = scale;
      for (const listener of [...listeners]) {
        listener({ window: { width: 412, fontScale: scale } });
      }
    },
    draw: (cap?: number) => helper.useFontScaledCap(cap),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the nudge of an Android text", () => {
  it("is another number after the text size went 1.0 -> 2.0 -> 1.0 between two draws (the flips were read as one)", () => {
    const { change, draw } = load();
    for (const cap of [undefined, 1, 1.5, 2]) {
      const before = draw(cap);
      change(2);
      change(1);
      expect(draw(cap)).not.toBe(before);
    }
  });

  it("is another number again after the settled trailing count, so text a commit put back stale is measured again", () => {
    const { change, draw } = load();
    draw(1.5);
    change(2);
    change(1);
    const during = draw(1.5);
    vi.advanceTimersByTime(34);
    expect(draw(1.5)).not.toBe(during);
  });

  it("is the same number while nothing changed, and for a no-op event", () => {
    const { change, draw } = load();
    const first = draw(2);
    expect(draw(2)).toBe(first);
    change(1);
    expect(draw(2)).toBe(first);
  });

  it("keeps the caller's cap (or none), and a cap of 0 or a missing one as no cap", () => {
    const { draw } = load();
    expect(draw(1.5)).toBeCloseTo(1.5, 3);
    expect(draw(2)).toBeCloseTo(2, 3);
    for (const cap of [0, undefined, null as unknown as undefined]) {
      expect(draw(cap)).toBeCloseTo(8, 3);
    }
  });
});

describe("the step of the nudge", () => {
  const f32 = Math.fround;
  const caps = [1, 1.2, 1.5, 2, 3, 8];

  it("is a different number for at least 32 consecutive epochs, after float32 rounding (the native side keeps a float)", () => {
    const { helper } = load();
    const at = helper.capForEpoch as NonNullable<Helper["capForEpoch"]>;
    for (const cap of [...caps, undefined]) {
      for (let start = 0; start < 200; start += 7) {
        const values = Array.from({ length: 32 }, (_, i) => f32(at(cap, start + i)));
        expect(new Set(values).size).toBe(32);
      }
    }
  });

  it("is at most 0.1 % of the smallest cap a caller passes (1)", () => {
    const { helper } = load();
    expect(helper.STEP * helper.K).toBeLessThanOrEqual(1e-3);
    const at = helper.capForEpoch as NonNullable<Helper["capForEpoch"]>;
    for (let epoch = 0; epoch < 500; epoch++) {
      expect(at(1, epoch) - 1).toBeLessThanOrEqual(1e-3);
    }
  });

  it("is at least ten times the float32 resolution at the no-cap value", () => {
    const { helper } = load();
    const resolution = f32(helper.NO_CAP * (1 + 2 ** -23)) - helper.NO_CAP;
    expect(resolution).toBeGreaterThan(0);
    // the spacing just above NO_CAP; a value below NO_CAP has finer spacing
    expect(helper.STEP).toBeGreaterThanOrEqual(10 * Math.max(resolution, helper.NO_CAP - f32(helper.NO_CAP * (1 - 2 ** -23))));
    expect(helper.NO_CAP).toBe(8);
  });

  it("stays above every font scale the system offers (Android's largest is 2.0), so a text with no cap of its own is never held down", () => {
    const { helper } = load();
    expect(helper.NO_CAP).toBeGreaterThanOrEqual(2);
  });
});
