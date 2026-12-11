import { describe, expect, it, vi } from "vitest";
import { createFirstFrame, FIRST_FRAME_CAP_MS, FIRST_FRAME_HARD_CAP_MS, type FirstFrameEvent, HOLDING, nextFirstFrame, type Reveal } from "./first-frame.ts";

/** A hold over a clock the test turns, and what it said when it ended. */
function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const gate = createFirstFrame({
    capMs: FIRST_FRAME_CAP_MS,
    hardCapMs: FIRST_FRAME_HARD_CAP_MS,
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const revealed: Reveal[] = [];
  gate.onReveal((by) => void revealed.push(by));
  gate.begin();
  return { gate, revealed };
}

describe("the launch screen's hold", () => {
  it("waits with a kept chat until its rows are drawn, then leaves on that frame", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "kept", found: true });
    expect(gate.state()).toEqual({ kind: "holding", kept: "found", mounted: false, capDue: false });
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS - 1);
    expect(revealed).toEqual([]);
    gate.send({ kind: "drawn" });
    expect(revealed).toEqual(["drawn"]);
    // the cap that was running is gone, and an ended hold stays ended
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS);
    gate.send({ kind: "none" });
    expect(revealed).toEqual(["drawn"]);
    vi.useRealTimers();
  });

  it("leaves at once when the cache is read and the chat has no rows (a new account)", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "kept", found: false });
    expect(revealed).toEqual(["none"]);
    vi.useRealTimers();
  });

  it("opens anyway when the cap runs out with the kept chat still on its way, and never sooner", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "mounted" });
    gate.send({ kind: "kept", found: true });
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS - 1);
    expect(revealed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revealed).toEqual(["capped"]);
    expect(gate.state()).toEqual({ kind: "revealed", by: "capped" });
    // rows that are drawn after the cap change nothing
    gate.send({ kind: "drawn" });
    expect(revealed).toEqual(["capped"]);
    vi.useRealTimers();
  });

  it("opens anyway when nothing was ever heard from the cache", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "mounted" });
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS);
    expect(revealed).toEqual(["capped"]);
    vi.useRealTimers();
  });

  it("waits past the cap for the chat list to be on screen, so it never opens onto a blank screen, then opens onto its placeholder", () => {
    const { gate, revealed } = setup();
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS * 2);
    expect(revealed).toEqual([]);
    expect(gate.state()).toMatchObject({ kind: "holding", capDue: true });
    gate.send({ kind: "mounted" });
    expect(revealed).toEqual(["capped"]);
    vi.useRealTimers();
  });

  it("never holds past the hard cap, even when the chat list is never on screen and nothing was said (a launch onto another app's screen)", () => {
    const { gate, revealed } = setup();
    vi.advanceTimersByTime(FIRST_FRAME_HARD_CAP_MS - 1);
    expect(revealed).toEqual([]);
    vi.advanceTimersByTime(1);
    // its own reason, so a screen nobody signals from is told from a phone whose keys are slow
    expect(revealed).toEqual(["stuck"]);
    // an ended hold stays ended, and its hard cap is gone with it
    gate.send({ kind: "mounted" });
    expect(revealed).toEqual(["stuck"]);
    vi.useRealTimers();
  });

  it("drops the hard cap once the hold has ended some other way", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "away" });
    vi.advanceTimersByTime(FIRST_FRAME_HARD_CAP_MS * 2);
    expect(revealed).toEqual(["away"]);
    vi.useRealTimers();
  });

  it("still leaves at once past the cap when the keys fail or the app opens elsewhere", () => {
    const { gate, revealed } = setup();
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS);
    gate.send({ kind: "none" });
    expect(revealed).toEqual(["none"]);
    vi.useRealTimers();
  });

  it("leaves at once when the keys won't open, with no wait for the cap", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "none" });
    expect(revealed).toEqual(["none"]);
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS);
    expect(revealed).toEqual(["none"]);
    vi.useRealTimers();
  });

  it("leaves at once when the app opens somewhere other than the chat", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "away" });
    expect(revealed).toEqual(["away"]);
    vi.useRealTimers();
  });

  it("leaves on rows drawn from the connection when the cache said nothing", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "drawn" });
    expect(revealed).toEqual(["drawn"]);
    vi.useRealTimers();
  });

  it("tells a listener that comes after the end at once, and each listener once", () => {
    const { gate } = setup();
    gate.send({ kind: "none" });
    const late = vi.fn();
    gate.onReveal(late);
    expect(late).toHaveBeenCalledExactlyOnceWith("none");
    gate.send({ kind: "cap" });
    expect(late).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("says how long it has held, from its start, on its own clock", () => {
    let clock = 5000;
    const gate = createFirstFrame({ capMs: FIRST_FRAME_CAP_MS, hardCapMs: FIRST_FRAME_HARD_CAP_MS, later: () => () => {}, now: () => clock });
    expect(gate.heldMs()).toBe(0);
    gate.begin();
    clock = 5800;
    expect(gate.heldMs()).toBe(800);
  });

  it("starts its cap once", () => {
    const { gate, revealed } = setup();
    gate.send({ kind: "mounted" });
    vi.advanceTimersByTime(FIRST_FRAME_CAP_MS - 10);
    gate.begin();
    vi.advanceTimersByTime(10);
    expect(revealed).toEqual(["capped"]);
    vi.useRealTimers();
  });
});

describe("the hold's steps", () => {
  const events: FirstFrameEvent[] = [
    { kind: "kept", found: true },
    { kind: "kept", found: false },
    { kind: "mounted" },
    { kind: "drawn" },
    { kind: "none" },
    { kind: "away" },
    { kind: "cap" },
  ];
  it("never go back once the hold has ended", () => {
    const ended = events.map((first) => nextFirstFrame(HOLDING, first)).filter((state) => state.kind === "revealed");
    expect(ended.length).toBeGreaterThan(0);
    for (const state of ended) {
      for (const next of events) {
        expect(nextFirstFrame(state, next)).toBe(state);
      }
    }
  });
});
