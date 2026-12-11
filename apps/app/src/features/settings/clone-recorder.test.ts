import { describe, expect, test } from "vitest";

import { type Recorded, type Recording, VoiceStartError } from "../voice/recording";
import { CloneRecorder } from "./clone-recorder";

function fakeRecording(take: Partial<Recorded> = {}) {
  let ended: (() => void) | undefined;
  let disposed = 0;
  const recording: Recording = {
    stop: async () => ({ bytes: new Uint8Array([1, 2, 3]), format: "m4a", ms: 21_000, peak: 0.5, metered: true, ...take }),
    dispose: () => {
      disposed += 1;
    },
    level: () => 0.4,
    metered: () => true,
    onEnded: (callback) => {
      ended = callback;
    },
  };
  return { recording, end: () => ended?.(), disposed: () => disposed };
}

describe("recording the take", () => {
  test("records live, reads the time and level, and holds the take once stopped", async () => {
    let now = 1000;
    const fake = fakeRecording();
    let quieted = 0;
    const recorder = new CloneRecorder({ open: async () => fake.recording, now: () => now, limitMs: 30_000, quiet: () => (quieted += 1) });
    await recorder.start();
    expect(recorder.getView().phase).toBe("recording");
    expect(quieted).toBe(1);
    now += 12_000;
    recorder.tick();
    expect(recorder.getView()).toMatchObject({ elapsedMs: 12_000, level: 0.4 });
    const take = await recorder.stop();
    expect(take?.ms).toBe(21_000);
    expect(recorder.getView()).toMatchObject({ phase: "taken", elapsedMs: 21_000 });
  });

  test("stops by itself at the limit, and keeps the take's length within it", async () => {
    let now = 0;
    const recorder = new CloneRecorder({ open: async () => fakeRecording({ ms: 30_400 }).recording, now: () => now, limitMs: 30_000 });
    await recorder.start();
    now = 30_000;
    recorder.tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(recorder.getView()).toMatchObject({ phase: "taken", elapsedMs: 30_000 });
  });

  test("a microphone taken away ends the take with what was recorded", async () => {
    const fake = fakeRecording();
    const recorder = new CloneRecorder({ open: async () => fake.recording, limitMs: 30_000 });
    await recorder.start();
    fake.end();
    await Promise.resolve();
    await Promise.resolve();
    expect(recorder.getView().phase).toBe("taken");
  });

  test("says why it couldn't record", async () => {
    const recorder = new CloneRecorder({
      open: async () => {
        throw new VoiceStartError("blocked");
      },
      limitMs: 30_000,
    });
    await recorder.start();
    expect(recorder.getView()).toMatchObject({ phase: "failed", failure: "blocked" });
  });

  test("a recorder that opens after the person let go is closed at once, and a take let go is gone", async () => {
    const fake = fakeRecording();
    let open: (value: Recording) => void = () => undefined;
    const recorder = new CloneRecorder({ open: () => new Promise((resolve) => (open = resolve)), limitMs: 30_000 });
    const started = recorder.start();
    recorder.discard();
    open(fake.recording);
    await started;
    expect(fake.disposed()).toBe(1);
    expect(recorder.getView().phase).toBe("idle");
  });
});
