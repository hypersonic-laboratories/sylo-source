// A tab's safe-area bottom on the iPhone's system bar (./tab-bottom.ts): what a tab's pages read before UIKit has told the tab how tall the bar is, and after.
// On a phone, moving through the bar's tabs was "sometimes fast, other times glitchy". The first visit to a tab drew its page for the window's
// inset alone and again for the bar's a few frames later; a return visit drew once.
import { describe, expect, test } from "vitest";

import { barFloor, createBarBottomMemory, hasBar, tabBottom } from "./tab-bottom";

// the app's tests have no Node types: the one call this makes, typed here (as tab-switch-cost.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

/** The veil under the bar (./NavVeil.tsx) draws nothing under this many points of safe area: read from its source, so the test moves with it. */
const VEIL_FROM = Number(/if \(bottom < (\d+)\) return null;/.exec(fs.readFileSync(new URL("./NavVeil.tsx", import.meta.url), "utf8"))?.[1]);
const veilDraws = (bottom: number) => bottom >= VEIL_FROM;

/** An iPhone with a home indicator: the window's inset, and the bar's as UIKit reports it (the window's plus a standard bar). */
const WINDOW = 34;
const BAR = 83;
/** The bar with the presence accessory over it. */
const WITH_ACCESSORY = 139;

describe("the bar's inset a tab stands on before UIKit tells it", () => {
  test("is the one known on this device", () => {
    expect(barFloor(WINDOW, 83)).toBe(83);
    expect(barFloor(WINDOW, 90)).toBe(90);
  });

  test("is the window's inset plus a standard bar when nothing is known: what an iPhone with a home indicator reports", () => {
    expect(barFloor(WINDOW, null)).toBe(BAR);
    // a home-button iPhone: no inset of its own under the bar
    expect(barFloor(0, null)).toBe(49);
  });

  test("never takes a figure that has no bar in it (an inset kept from a launch before the bar laid out)", () => {
    expect(barFloor(WINDOW, 34)).toBe(BAR);
    expect(barFloor(WINDOW, 0)).toBe(BAR);
  });
});

describe("a tab's bottom", () => {
  const floor = barFloor(WINDOW, null);

  test("the first frame of a tab never shown is already above the bar (the bug: it read the window's 34, and the veil under the bar was not drawn)", () => {
    const told = hasBar(WINDOW, WINDOW);
    expect(told).toBe(false);
    const first = tabBottom({ safeBottom: WINDOW, told, floor });
    expect(first).toBe(BAR);
    expect(VEIL_FROM).toBeGreaterThan(0);
    expect(veilDraws(WINDOW)).toBe(false);
    expect(veilDraws(first)).toBe(true);
  });

  test("UIKit's first word moves nothing when it agrees with the stand-in, so the page is not drawn again", () => {
    const before = tabBottom({ safeBottom: WINDOW, told: false, floor });
    const after = tabBottom({ safeBottom: BAR, told: hasBar(BAR, WINDOW), floor });
    expect(after).toBe(before);
  });

  test("once told, the page reads UIKit's figure as it is: the accessory over the bar, and gone again", () => {
    expect(tabBottom({ safeBottom: WITH_ACCESSORY, told: true, floor })).toBe(WITH_ACCESSORY);
    expect(tabBottom({ safeBottom: BAR, told: true, floor })).toBe(BAR);
  });

  test("once told, a bar that stands aside (a call docked in its place) reads as the window again, as before", () => {
    expect(tabBottom({ safeBottom: WINDOW, told: true, floor })).toBe(WINDOW);
  });
});

describe("what the bar's inset is known to be", () => {
  test("nothing on a first launch; then what Chat last measured on this device", () => {
    const memory = createBarBottomMemory();
    expect(memory.get()).toBeNull();
    memory.remember(83);
    expect(memory.get()).toBe(83);
  });

  test("nothing kept reads as nothing known", () => {
    const memory = createBarBottomMemory();
    memory.remember(undefined);
    expect(memory.get()).toBeNull();
    memory.remember(0);
    expect(memory.get()).toBeNull();
  });

  test("a reading of this run wins over the one kept from the last (a bar that changed height)", () => {
    const memory = createBarBottomMemory();
    memory.remember(83);
    memory.saw(90);
    expect(memory.get()).toBe(90);
  });

  test("the smallest reading of the run is the bar's: one taken with the accessory up gives way to one without, never the other way round", () => {
    const memory = createBarBottomMemory();
    memory.saw(WITH_ACCESSORY);
    expect(memory.get()).toBe(WITH_ACCESSORY);
    memory.saw(BAR);
    expect(memory.get()).toBe(BAR);
    memory.saw(WITH_ACCESSORY);
    expect(memory.get()).toBe(BAR);
  });

  test("tells the tabs still waiting only when the figure they stand on changes", () => {
    const memory = createBarBottomMemory();
    let heard = 0;
    const stop = memory.subscribe(() => {
      heard += 1;
    });
    memory.remember(83);
    expect(heard).toBe(1);
    // the first tab shown reads what was remembered: nothing changes for the others
    memory.saw(83);
    expect(heard).toBe(1);
    memory.saw(83);
    memory.saw(WITH_ACCESSORY);
    expect(heard).toBe(1);
    stop();
    memory.saw(80);
    expect(heard).toBe(1);
    expect(memory.get()).toBe(80);
  });
});
