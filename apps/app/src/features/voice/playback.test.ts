import { describe, expect, it } from "vitest";

import { type Clip, ClipMissing } from "./clips";
import { Playback } from "./playback";
import type { ClipPlayer, PlayerEvents } from "./player";

const CLIP: Clip = { bytes: new Uint8Array([1]), format: "m4a" };

function harness() {
  const made: Array<{ events: PlayerEvents; player: ClipPlayer & { calls: string[]; disposed: boolean; rate: number } }> = [];
  let clip: () => Promise<Clip> = () => Promise.resolve(CLIP);
  const playback = new Playback({
    clip: () => clip(),
    make: (_clip, events) => {
      const calls: string[] = [];
      const player = {
        calls,
        disposed: false,
        rate: 1,
        play: () => calls.push("play"),
        pause: () => calls.push("pause"),
        seek: (ms: number) => calls.push(`seek ${ms}`),
        setRate(r: number) {
          player.rate = r;
        },
        dispose() {
          player.disposed = true;
        },
      };
      made.push({ events, player });
      return player;
    },
  });
  return {
    playback,
    made,
    clipIs: (fn: () => Promise<Clip>) => {
      clip = fn;
    },
  };
}

describe("playing a clip", () => {
  it("loads, plays, follows the player's progress, and rests at the start when it ends", async () => {
    const h = harness();
    const loading = h.playback.toggle("p:1", "c1", 10_000);
    expect(h.playback.viewOf("p:1").phase).toBe("loading");
    await loading;
    expect(h.playback.viewOf("p:1")).toEqual({ phase: "playing", progress: 0, rate: 1 });
    h.made[0]?.events.onProgress(2500);
    expect(h.playback.viewOf("p:1").progress).toBeCloseTo(0.25, 5);
    h.made[0]?.events.onEnded();
    expect(h.playback.viewOf("p:1")).toEqual({ phase: "idle", progress: 0, rate: 1 });
    expect(h.made[0]?.player.disposed).toBe(true);
  });

  it("pauses on the next press and goes on from where it paused", async () => {
    const h = harness();
    await h.playback.toggle("p:1", "c1", 10_000);
    h.made[0]?.events.onProgress(5000);
    await h.playback.toggle("p:1", "c1", 10_000);
    expect(h.playback.viewOf("p:1")).toMatchObject({ phase: "paused", progress: 0.5 });
    await h.playback.toggle("p:1", "c1", 10_000);
    expect(h.playback.viewOf("p:1")).toMatchObject({ phase: "playing", progress: 0.5 });
    expect(h.made[0]?.player.calls).toEqual(["play", "pause", "play"]);
    expect(h.made).toHaveLength(1);
  });

  it("plays one clip at a time: starting another lets the first go", async () => {
    const h = harness();
    await h.playback.toggle("p:1", "c1", 10_000);
    await h.playback.toggle("p:2", "c2", 5_000);
    expect(h.made[0]?.player.disposed).toBe(true);
    expect(h.playback.viewOf("p:1").phase).toBe("idle");
    expect(h.playback.viewOf("p:2").phase).toBe("playing");
  });

  it("pauses everything when a recording starts", async () => {
    const h = harness();
    await h.playback.toggle("p:1", "c1", 10_000);
    h.playback.pauseAll();
    expect(h.playback.viewOf("p:1").phase).toBe("paused");
    expect(h.made[0]?.player.calls).toContain("pause");
  });

  it("drops a clip that arrives after its bubble was no longer asked for", async () => {
    const h = harness();
    let arrive: (clip: Clip) => void = () => {};
    h.clipIs(() => new Promise((resolve) => (arrive = resolve)));
    const slow = h.playback.toggle("p:1", "c1", 10_000);
    h.playback.pauseAll();
    arrive(CLIP);
    await slow;
    expect(h.made).toHaveLength(0);
    expect(h.playback.viewOf("p:1").phase).toBe("idle");
  });

  it("seeks within the clip", async () => {
    const h = harness();
    await h.playback.toggle("p:1", "c1", 10_000);
    h.playback.seek("p:1", 0.5);
    expect(h.made[0]?.player.calls).toContain("seek 5000");
    expect(h.playback.viewOf("p:1").progress).toBe(0.5);
  });

  it("cycles 1×, 1.5×, 2× and back, for what plays now and next", async () => {
    const h = harness();
    await h.playback.toggle("p:1", "c1", 10_000);
    expect([h.playback.cycleRate(), h.playback.cycleRate(), h.playback.cycleRate()]).toEqual([1.5, 2, 1]);
    h.playback.cycleRate();
    expect(h.made[0]?.player.rate).toBe(1.5);
    await h.playback.toggle("p:2", "c2", 4000);
    expect(h.made[1]?.player.rate).toBe(1.5);
  });
});

describe("a clip that cannot be played", () => {
  it("is an error to try again when it was late or offline", async () => {
    const h = harness();
    h.clipIs(() => Promise.reject(new ClipMissing("late")));
    await h.playback.toggle("p:1", "c1", 10_000);
    expect(h.playback.viewOf("p:1").phase).toBe("error");
    expect(h.playback.isGone("c1")).toBe(false);
  });

  it("is known to be gone when your Sylo keeps none", async () => {
    const h = harness();
    h.clipIs(() => Promise.reject(new ClipMissing("gone")));
    await h.playback.toggle("p:1", "c1", 10_000);
    expect(h.playback.isGone("c1")).toBe(true);
  });

  it("is an error when the player fails", async () => {
    const h = harness();
    await h.playback.toggle("p:1", "c1", 10_000);
    h.made[0]?.events.onError();
    expect(h.playback.viewOf("p:1").phase).toBe("error");
    expect(h.made[0]?.player.disposed).toBe(true);
  });
});
