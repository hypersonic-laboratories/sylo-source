import { describe, expect, it } from "vitest";

import { bubbleView, seekFraction, voiceSaid } from "./bubble-model";
import type { PlaybackView } from "./playback";

const idle: PlaybackView = { phase: "idle", progress: 0, rate: 1 };

describe("bubbleView", () => {
  it("plays a message that kept its clip, and reads its length", () => {
    const view = bubbleView({ ms: 7400, clip: "c1" }, idle, false);
    expect(view).toMatchObject({
      playable: true,
      glyph: "play",
      playLabel: "Play",
      clock: "0:07",
      played: 0,
      showRate: false,
      status: "ready",
      spoken: "Voice message, 0:07",
    });
  });

  it("is words alone when your Sylo kept no audio, or lost it", () => {
    expect(bubbleView({ ms: 3000 }, idle, false).playable).toBe(false);
    expect(bubbleView({ ms: 3000, clip: "c1" }, idle, true).playable).toBe(false);
  });

  it("says, once, that the recording was not kept, when your Sylo's store was full or a password was said in it; the words were sent all the same", () => {
    expect(bubbleView({ ms: 3000 }, idle, false).notKept).toBe("The recording wasn’t kept. Your words were sent.");
    expect(bubbleView({ ms: 3000, clip: "c1" }, idle, false).notKept).toBeUndefined();
    expect(bubbleView({ ms: 3000, local: { phase: "sending" } }, idle, false).notKept).toBeUndefined();
    expect(bubbleView({ ms: 3000, local: { phase: "failed", code: "busy", again: true } }, idle, false).notKept).toBeUndefined();
  });

  it("says what chat says when the day's paid work is used up, and lets the take be sent again", () => {
    const view = bubbleView({ ms: 4000, local: { phase: "failed", code: "day_limit", again: true } }, idle, false);
    expect(view.failure?.words).toMatch(/^I’ve reached my limit for today/);
    expect(view.failure?.again).toBe(true);
  });

  it("counts up while it plays and offers the speed", () => {
    const view = bubbleView({ ms: 10000, clip: "c1" }, { phase: "playing", progress: 0.5, rate: 1.5 }, false);
    expect(view).toMatchObject({ glyph: "pause", playLabel: "Pause", clock: "0:05", played: 0.5, showRate: true });
    expect(bubbleView({ ms: 10000, clip: "c1" }, { phase: "paused", progress: 0.25, rate: 1 }, false)).toMatchObject({
      glyph: "play",
      clock: "0:02",
      showRate: true,
    });
  });

  it("shows a clip on its way, and one that could not be played", () => {
    expect(bubbleView({ ms: 4000, clip: "c1" }, { phase: "loading", progress: 0, rate: 1 }, false)).toMatchObject({
      glyph: "loading",
      playLabel: "Loading",
      clock: "0:04",
    });
    expect(bubbleView({ ms: 4000, clip: "c1" }, { phase: "error", progress: 0, rate: 1 }, false)).toMatchObject({ glyph: "retry", playable: true });
  });

  it("does not play a take that is not a message yet", () => {
    expect(bubbleView({ ms: 4000, clip: "c1", local: { phase: "sending" } }, idle, false)).toMatchObject({ status: "sending", playable: false });
  });

  it("says why a take was turned away, and whether tapping tries again", () => {
    const again = bubbleView({ ms: 4000, local: { phase: "failed", code: "offline", again: true } }, idle, false);
    expect(again).toMatchObject({ status: "failed", playable: false, failure: { words: "Couldn’t send. Tap to retry", again: true } });
    const heard = bubbleView({ ms: 4000, local: { phase: "failed", code: "nothing_heard", again: false } }, idle, false);
    expect(heard.failure).toEqual({ words: "Didn’t catch that", again: false });
  });
});

describe("voiceSaid", () => {
  it("puts the length before the words", () => {
    expect(voiceSaid("Voice message, 0:07", "Pick up milk")).toBe("Voice message, 0:07: Pick up milk");
    expect(voiceSaid("Voice message, 0:07", "")).toBe("Voice message, 0:07");
  });
});

describe("seekFraction", () => {
  it("is where in the bars a tap lands", () => {
    expect(seekFraction(50, 200)).toBe(0.25);
    expect(seekFraction(-5, 200)).toBe(0);
    expect(seekFraction(250, 200)).toBe(1);
    expect(seekFraction(10, 0)).toBe(0);
  });
});
