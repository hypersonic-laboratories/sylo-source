/**
 * Play on the import's timeline runs the cursor from the first fact to the end in PLAY_MS. What the screen draws from the cursor changes as the playhead
 * crosses into the next of the timeline's bars (the facts and pages as they stood, the moment's words), but the cursor was moved every frame, so the
 * screen drew ~60 times a second for the 5 s of a play. The playhead itself keeps travelling at the play's speed between those draws. The hook runs here
 * in a real React root, with the display's frames and clock stood in.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../fx/test-hook-root";
import { fractionOf, type Track } from "./import-track";
import { PLAY_MS, useImportScrub } from "./use-import-scrub";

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

/** A two-minute reading: a fact every second. */
const track: Track = {
  begin: 0,
  end: 120_000,
  times: Array.from({ length: 120 }, (_, i) => i * 1000 + 500),
  kinds: Array.from({ length: 120 }, () => undefined),
  before: [],
  made: [],
  births: [],
  slices: new Map(),
};

type Scrub = ReturnType<typeof useImportScrub>;

/** The hook in a root, its draws counted. */
function mount() {
  const seen = { g: null as Scrub | null, draws: 0 };
  const Probe = () => {
    seen.draws += 1;
    seen.g = useImportScrub(track, false);
    return null;
  };
  const root = hookRoot();
  root.render(createElement(Probe));
  return { root, seen, now: () => seen.g as Scrub };
}

/** One display frame (60 Hz): every callback asked for runs, and what they set is committed. */
function frame(root: ReturnType<typeof hookRoot>) {
  display.now += 1000 / 60;
  const due = [...display.queue.values()];
  display.queue.clear();
  for (const cb of due) cb(display.now);
  root.flush();
}

/** Where the playhead stands on this frame, 0 to 1: the play's run while there is one (the timeline glides along it), else the cursor. */
function playhead(g: Scrub): number {
  const run = (g as Scrub & { glide?: { from: number; to: number; start: number; length: number } | null }).glide;
  if (!run) return fractionOf(track, g.cursor);
  const gone = Math.min(1, Math.max(0, (display.now - run.start) / run.length));
  return run.from + (run.to - run.from) * gone;
}

describe("Play on the import's timeline", () => {
  // the break: setMoved with a new moment every frame drew the screen every frame though the bar it stood in was the same
  it("moves the cursor, and draws, once a bar it crosses, not once a frame", () => {
    const { root, seen, now } = mount();
    const start = seen.draws;
    now().play();
    root.flush();
    let frames = 0;
    while (display.queue.size > 0 && frames < 2000) {
      frame(root);
      frames += 1;
    }
    const end = now();
    root.unmount();
    expect(end.playing).toBe(false);
    expect(end.atEnd).toBe(true);
    // 5 s at 60 Hz
    expect(frames).toBeGreaterThan(290);
    // the timeline's 72 bars: a draw as it starts, one for each bar it crosses, one as it ends
    expect(seen.draws - start).toBeLessThanOrEqual(75);
  });

  // a control: the playhead keeps travelling at the play's speed, not in a bar's jumps
  it("moves the playhead a frame's share at a time while it plays", () => {
    const { root, now } = mount();
    now().play();
    root.flush();
    let last = playhead(now());
    let most = 0;
    for (let f = 0; f < 240; f += 1) {
      frame(root);
      const here = playhead(now());
      most = Math.max(most, here - last);
      last = here;
    }
    root.unmount();
    // a frame's share of a 5 s run is 1/300 of the timeline
    expect(most).toBeLessThanOrEqual(0.0035);
    expect(last).toBeGreaterThan(0.75);
  });

  // a control: a pause stands where the run is on that frame, not where the last draw left it
  it("pauses where the run is", () => {
    const { root, now } = mount();
    now().play();
    root.flush();
    for (let f = 0; f < 100; f += 1) frame(root);
    // the run started at 1000 ms on the display's clock; this frame is the last it was seen at
    const at = (display.now - 1000) / PLAY_MS;
    now().play();
    root.flush();
    const g = now();
    root.unmount();
    expect(g.playing).toBe(false);
    expect(Math.abs(fractionOf(track, g.cursor) - at)).toBeLessThan(0.0035);
  });
  // the break: a running import's track grows as facts land, and the run went on reading the one Play was pressed on, so the cursor (the graph,
  // the moment's words) fell behind the playhead, and a pause jumped the playhead back to it
  it("keeps the cursor on the playhead while a running import's track grows, and pauses there", () => {
    let current = track;
    const seen = { g: null as Scrub | null };
    const Probe = () => {
      seen.g = useImportScrub(current, false);
      return null;
    };
    const root = hookRoot();
    root.render(createElement(Probe));
    (seen.g as Scrub).play();
    root.flush();
    for (let f = 0; f < 150; f += 1) {
      current = { ...current, end: current.end + 200 };
      root.render(createElement(Probe));
      frame(root);
    }
    const at = (display.now - 1000) / PLAY_MS;
    (seen.g as Scrub).play();
    root.flush();
    const g = seen.g as Scrub;
    root.unmount();
    expect(g.playing).toBe(false);
    expect(Math.abs(fractionOf(current, g.cursor) - at)).toBeLessThan(0.0035);
  });
});
