/**
 * Play on Mepedia's timeline fills the bars in turn, one every 160 ms or so. It ran a frame loop that made the tab's place anew every frame, though the bar
 * reached changes only a few times a second, and the period, the bars and the period's facts were worked out again from that new place each time: the
 * whole tab drew every frame for the 2.6 to 5.2 s a play takes. The hook runs here in a real React root, with the display's frames and clock stood in.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../fx/test-hook-root";

const count = vi.hoisted(() => ({ scopes: 0, bars: 0 }));
vi.mock("@/i18n/Provider", () => ({ useLocale: () => "en" }));
vi.mock("./scope", async (actual) => {
  const real = await actual<typeof import("./scope")>();
  return {
    ...real,
    scopeOf: (...a: Parameters<typeof real.scopeOf>) => {
      count.scopes += 1;
      return real.scopeOf(...a);
    },
  };
});
vi.mock("./buckets", async (actual) => {
  const real = await actual<typeof import("./buckets")>();
  return {
    ...real,
    barsOf: (...a: Parameters<typeof real.barsOf>) => {
      count.bars += 1;
      return real.barsOf(...a);
    },
  };
});

const { demoFixture, tabDataOf } = await import("./fixture");
const { useTab } = await import("./use-tab");

/** The display: frames asked for, run 60 times a second on a clock the page reads. */
const display = { queue: new Map<number, (t: number) => void>(), next: 1, now: 0 };

beforeEach(() => {
  display.queue.clear();
  display.now = 1000;
  count.scopes = 0;
  count.bars = 0;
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

describe("Play on Mepedia's timeline", () => {
  const data = tabDataOf(demoFixture());

  /** The tab in its month, played to the end: how many times it drew during the play, and how many bars the play filled. */
  function play() {
    let tab: ReturnType<typeof useTab> | null = null;
    let draws = 0;
    const Probe = () => {
      draws += 1;
      tab = useTab(data, { mode: "month" });
      return null;
    };
    const root = hookRoot();
    root.render(createElement(Probe));
    const t = tab as unknown as ReturnType<typeof useTab>;
    const bars = t.set.bars.filter((b) => !b.future).length;
    const before = { draws, scopes: count.scopes, bars: count.bars };
    t.play();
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
    const after = tab as unknown as ReturnType<typeof useTab>;
    root.unmount();
    return { draws: draws - before.draws, scopes: count.scopes - before.scopes, barSets: count.bars - before.bars, bars, frames, done: !after.playing };
  }

  // the break: a new place every frame, though the bar it reached was the same, drew the tab ~60 times a second
  it("draws the tab once a bar is reached, not once a frame", () => {
    const p = play();
    expect(p.done).toBe(true);
    // the play ran for its length (a month's ~30 bars: 4.8 s, ~290 frames)
    expect(p.frames).toBeGreaterThan(200);
    // a draw as it starts, one for each bar it fills, one as it ends
    expect(p.draws).toBeLessThanOrEqual(p.bars + 3);
  });

  // the break: the period was memoised on the place object, so the bars and the period's facts were worked out again on every new place
  it("works the period's bars and facts out once, not again for each bar it fills", () => {
    const p = play();
    expect(p.scopes).toBe(0);
    expect(p.barSets).toBe(0);
  });
});
