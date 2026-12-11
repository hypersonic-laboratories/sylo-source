/**
 * Which cards draw live: a card whose message is off screen is still, and only the newest brief on screen moves (./card-live). The list's own ids and the
 * cards' block keys meet here, as they do in the thread (a block key is its message's id, a colon and the block's place).
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "../../../fx/test-hook-root";
import { isNewestBrief, onScreen, publishVisibleMessages, rowOf, useCardLive, useLingering, useNewestBrief, useOnScreen } from "./card-live";

beforeEach(() => {
  useCardLive.setState({ visible: null, briefs: [] });
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("what is on screen", () => {
  it("finds a block's message by its id, not by a prefix of another id", () => {
    expect(rowOf(["m1", "m2"], "m2:0")).toBe(1);
    expect(rowOf(["m1"], "m10:0")).toBe(-1);
    expect(rowOf(["sylo:waiting:1"], "sylo:waiting:1:2:0")).toBe(0);
  });
  it("draws everything where no list tracks the thread", () => {
    expect(onScreen(null, "m1:0")).toBe(true);
    expect(onScreen([], "m1:0")).toBe(false);
  });
  it("makes the brief lowest on screen the newest, and only it", () => {
    const state = { visible: ["m1", "m2", "m3"], briefs: ["m1:0", "m3:0"] };
    expect(isNewestBrief(state, "m3:0")).toBe(true);
    expect(isNewestBrief(state, "m1:0")).toBe(false);
    // an older brief is the newest while the newer one is scrolled out of view
    expect(isNewestBrief({ visible: ["m1", "m2"], briefs: ["m1:0", "m3:0"] }, "m1:0")).toBe(true);
    expect(isNewestBrief({ visible: ["m1", "m2"], briefs: ["m1:0", "m3:0"] }, "m3:0")).toBe(false);
  });
});

function Probe({ blockKey, log }: { blockKey: string; log: (v: { shown: boolean; newest: boolean }) => void }) {
  log({ shown: useOnScreen(blockKey), newest: useNewestBrief(blockKey) });
  return null;
}

describe("the hooks", () => {
  it("follow what the list publishes, and a brief registers while it is mounted", () => {
    const seen: Record<string, { shown: boolean; newest: boolean }> = {};
    const root = hookRoot();
    root.render(
      createElement("div", null, [
        createElement(Probe, { key: "a", blockKey: "m1:0", log: (v) => void (seen.a = v) }),
        createElement(Probe, { key: "b", blockKey: "m3:0", log: (v) => void (seen.b = v) }),
      ]),
    );
    expect(useCardLive.getState().briefs).toEqual(["m1:0", "m3:0"]);
    publishVisibleMessages(["m1", "m2", "m3"]);
    root.flush();
    expect(seen).toEqual({ a: { shown: true, newest: false }, b: { shown: true, newest: true } });
    publishVisibleMessages(["m1", "m2"]);
    root.flush();
    expect(seen).toEqual({ a: { shown: true, newest: true }, b: { shown: false, newest: false } });
    root.unmount();
    expect(useCardLive.getState().briefs).toEqual([]);
  });

  it("keeps a card live for a moment after it leaves the screen, so a flick back does not build it again", () => {
    let shown = false;
    const Lingers = ({ on }: { on: boolean }) => {
      shown = useLingering(on, 2000);
      return null;
    };
    const root = hookRoot();
    root.render(createElement(Lingers, { on: true }));
    root.render(createElement(Lingers, { on: false }));
    expect(shown).toBe(true);
    vi.advanceTimersByTime(1999);
    root.flush();
    expect(shown).toBe(true);
    vi.advanceTimersByTime(2);
    root.flush();
    expect(shown).toBe(false);
    root.unmount();
  });
});
