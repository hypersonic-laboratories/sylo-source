/**
 * Play on the growth timeline runs the cursor from the first fact to the end of the period. What the cursor shows changes a day at a time (the pages and
 * facts as they stood that day, and the day's words), but it was moved every frame, so the screen drew ~60 times a second for the 3.5 to 6 s of a play.
 * The hook runs here in a real React root, with the display's frames and clock stood in.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../fx/test-hook-root";
import { DAY } from "../../things/time";

vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));

const { makeFixture } = await import("../tab/fixture");
const { buildIndex } = await import("./aggregate");
const { useGrowth } = await import("./use-growth");

const display = { queue: new Map<number, (t: number) => void>(), next: 1, now: 0 };

beforeEach(() => {
  display.queue.clear();
  display.now = 1000;
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    const id = display.next++;
    display.queue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => display.queue.delete(id));
  vi.spyOn(performance, "now").mockImplementation(() => display.now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Play on the growth timeline", () => {
  // a month of history: about 30 days for the cursor to cross
  const fx = makeFixture({ pages: 20, facts: 150, seed: 5, months: 1, busyWeek: 1 });
  const index = buildIndex(fx.facts, fx.pages, fx.now);

  // the break: setCursor with a new moment every frame drew the screen every frame though the day it showed was the same
  it("moves the cursor, and draws, once a day it crosses, not once a frame", () => {
    let g: ReturnType<typeof useGrowth> | null = null;
    let draws = 0;
    const Probe = () => {
      draws += 1;
      g = useGrowth(index, { mode: "month" }, false);
      return null;
    };
    const root = hookRoot();
    root.render(createElement(Probe));
    const start = draws;
    (g as unknown as ReturnType<typeof useGrowth>).play();
    root.flush();
    let frames = 0;
    while (display.queue.size > 0 && frames < 2000) {
      display.now += 1000 / 60;
      const due = [...display.queue.values()];
      display.queue.clear();
      for (const cb of due) cb(display.now);
      root.flush();
      frames += 1;
    }
    const end = g as unknown as ReturnType<typeof useGrowth>;
    root.unmount();
    const days = Math.ceil((end.period.end - index.begin) / DAY);
    expect(end.playing).toBe(false);
    expect(frames).toBeGreaterThan(days * 3);
    // a draw as it starts, one for each day it crosses, one as it ends
    expect(draws - start).toBeLessThanOrEqual(days + 3);
  });
});
