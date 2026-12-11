/**
 * The stage's measurements and the keyboard (./stage-geometry.ts), through the real hook in a headless React root: however the layout reports itself while the
 * keyboard slides, the phone turns or a window is resized, the screen draws a bounded number of times, and what it settles on is the stage's height before
 * the keyboard, for the window it is in.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type HookRoot, hookRoot } from "../../../../fx/test-hook-root";
import { chromeFolds, emptyGeometry, geometryAfter, type KeyboardWords, LIFT_MIN, type Size, type StageGeometry, useStageGeometry } from "./stage-geometry";

/** A keyboard the test moves: the screen's two events. */
function keyboardRig() {
  const shows = new Set<() => void>();
  const hides = new Set<() => void>();
  const words: KeyboardWords = {
    onShow: (listener) => {
      shows.add(listener);
      return () => shows.delete(listener);
    },
    onHide: (listener) => {
      hides.add(listener);
      return () => hides.delete(listener);
    },
  };
  return {
    words,
    show: () => {
      for (const listener of [...shows]) listener();
    },
    hide: () => {
      for (const listener of [...hides]) listener();
    },
    listeners: () => shows.size + hides.size,
  };
}

let root: HookRoot;
let draws = 0;
let unmounted = false;
let geometry!: StageGeometry;
let window: Size = { width: 400, height: 800 };
const kb = keyboardRig();

function Probe() {
  draws++;
  geometry = useStageGeometry(window, kb.words);
  return null;
}
const draw = () => root.render(createElement(Probe));
// what the layout and the keyboard say reaches React as updates it schedules itself: committed before the test looks
const measure = (size: Size) => {
  geometry.measure(size);
  root.flush();
};
const show = () => {
  kb.show();
  root.flush();
};
const hide = () => {
  kb.hide();
  root.flush();
};

afterEach(() => {
  // (the keyboard is one for every test: a screen left mounted would go on listening to it)
  if (!unmounted) root.unmount();
});

beforeEach(() => {
  unmounted = false;
  root = hookRoot();
  draws = 0;
  window = { width: 400, height: 800 };
  draw();
  draws = 0;
});

describe("what the layout reports", () => {
  it("a measurement already known draws nothing, whatever the fraction it comes in", () => {
    measure({ width: 376, height: 600 });
    expect(draws).toBe(1);
    expect(geometry.size).toEqual({ width: 376, height: 600 });
    for (let i = 0; i < 200; i++) {
      measure({ width: 376 + (i % 2) * 0.3, height: 600 - (i % 2) * 0.2 });
    }
    root.flush();
    // (React draws the screen once more to find the first of them says nothing new, and drops every other before it draws)
    expect(draws).toBeLessThanOrEqual(2);
    expect(
      geometryAfter(geometryAfter(emptyGeometry, { type: "laid", size: { width: 5, height: 6 }, window: "w" }), {
        type: "laid",
        size: { width: 5.2, height: 5.9 },
        window: "w",
      }).size,
    ).toEqual({
      width: 5,
      height: 6,
    });
  });

  it("takes the stage's height with no keyboard as the height the picture is fitted to", () => {
    measure({ width: 376, height: 600 });
    expect(geometry.fitHeight).toBe(600);
    expect(geometry.raised).toBe(false);
    expect(geometry.lifted).toBe(false);
  });
});

describe("the keyboard takes the bottom of the stage", () => {
  it("keeps the height from before it, though the stage shrinks while the keyboard slides in", () => {
    measure({ width: 376, height: 600 });
    show();
    // the keyboard is up as it starts to come: the frames of its slide do not become the stage's height
    for (const h of [560, 500, 430, 380, 340, 330]) measure({ width: 376, height: h });
    expect(geometry.raised).toBe(true);
    expect(geometry.fitHeight).toBe(600);
    expect(geometry.lifted).toBe(true);
    expect(geometry.size.height).toBe(330);
  });

  it("is not lifted by a sliver of lost height (a floating keyboard, a split screen)", () => {
    measure({ width: 376, height: 600 });
    show();
    measure({ width: 376, height: 600 - LIFT_MIN });
    expect(geometry.lifted).toBe(false);
    measure({ width: 376, height: 600 - LIFT_MIN - 1 });
    expect(geometry.lifted).toBe(true);
  });

  it("grows back to the height from before when the keyboard has gone", () => {
    measure({ width: 376, height: 600 });
    show();
    measure({ width: 376, height: 330 });
    hide();
    for (const h of [330, 420, 560, 600]) measure({ width: 376, height: h });
    expect(geometry.raised).toBe(false);
    expect(geometry.lifted).toBe(false);
    expect(geometry.fitHeight).toBe(600);
  });

  it("a hide and a show that say what is known draw nothing", () => {
    show();
    const before = draws;
    show();
    show();
    root.flush();
    expect(draws).toBeLessThanOrEqual(before + 1);
  });
});

describe("the window changes under the keyboard", () => {
  it("one window's height never stands for another's: turned to landscape with the keyboard up, the picture is not fitted to the portrait height", () => {
    measure({ width: 376, height: 600 });
    show();
    measure({ width: 376, height: 330 });
    expect(geometry.lifted).toBe(true);
    window = { width: 800, height: 400 };
    draw();
    // the stage is measured in its new window with the keyboard still up: no height is known for it, so the picture fits what is there
    measure({ width: 640, height: 190 });
    expect(geometry.fitHeight).toBe(0);
    expect(geometry.lifted).toBe(false);
    // the keyboard goes: the new window's own height is taken
    hide();
    measure({ width: 640, height: 360 });
    expect(geometry.fitHeight).toBe(360);
    // and with it back, lifted by the new window's measure
    show();
    measure({ width: 640, height: 150 });
    expect(geometry.lifted).toBe(true);
    expect(geometry.fitHeight).toBe(360);
  });
});

describe("what comes from a measurement never feeds the layout that gave it", () => {
  /**
   * The portrait screen's layout as a function of the keyboard: the header and the footer take their room, and the footer's own padding depends on what the screen
   * says. The footer's padding follows `raised` (the keyboard's event); were it to follow `lifted` (worked out from the stage's height) a keyboard that takes
   * about `LIFT_MIN` would change the stage by the padding's difference, which changes `lifted`, which changes the padding, for as long as the screen is open.
   */
  const layoutOf = (g: StageGeometry, keyboardHeight: number, padding: (g: StageGeometry) => number): Size => ({
    width: 376,
    height: 800 - 120 - 60 - padding(g) - (g.raised ? keyboardHeight : 0),
  });

  function settle(keyboardHeight: number, padding: (g: StageGeometry) => number, limit: number): number {
    measure(layoutOf(geometry, keyboardHeight, padding));
    show();
    let seen = "";
    for (let pass = 0; pass < limit; pass++) {
      const now = layoutOf(geometry, keyboardHeight, padding);
      const key = `${now.width}x${now.height}`;
      if (key === seen) {
        break;
      }
      seen = key;
      measure(now);
    }
    return draws;
  }

  it("settles at once with the footer following the keyboard's event, at a keyboard that takes about the lift", () => {
    const drawn = settle(LIFT_MIN + 20, (g) => (g.raised ? 8 : 40), 50);
    expect(drawn).toBeLessThanOrEqual(5);
  });

  it("(the shape it replaced did not: a footer following `lifted` never settles at that keyboard)", () => {
    const drawn = settle(LIFT_MIN + 20, (g) => (g.lifted ? 8 : 40), 50);
    expect(drawn).toBeGreaterThan(20);
  });
});

describe("the listeners", () => {
  it("are taken away with the screen", () => {
    expect(kb.listeners()).toBe(2);
    root.unmount();
    unmounted = true;
    expect(kb.listeners()).toBe(0);
  });
});

describe("what folds away round the stage", () => {
  it("everything but the stage goes in landscape while the keyboard is up, and nothing in portrait or without the keyboard", () => {
    expect(chromeFolds(true, true)).toBe(true);
    expect(chromeFolds(true, false)).toBe(false);
    expect(chromeFolds(false, true)).toBe(false);
    expect(chromeFolds(false, false)).toBe(false);
  });
});
