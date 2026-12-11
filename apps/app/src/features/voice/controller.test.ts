import { MAX_VOICE_BYTES, MAX_VOICE_MS, SILENT_PEAK } from "@sylo/protocol/client/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type HandedTake,
  MIN_TAKE_MS,
  type TakeWriter,
  type TakeWriting,
  VoiceController,
  type VoicePhase,
  type VoiceState,
  type WriteResult,
} from "./controller";
import { BAR_MS } from "./level";
import { type Recorded, type Recording, VoiceStartError } from "./recording";

const BYTES = new Uint8Array([1, 2, 3, 4]);
const GOOD: Recorded = { bytes: BYTES, format: "webm", ms: 3000, peak: 0.6, metered: true };

function fakeRecording(take: Recorded = GOOD) {
  let ended: (() => void) | undefined;
  const r = {
    disposed: 0,
    stopped: 0,
    order: [] as string[],
    stop: async () => {
      r.stopped += 1;
      return take;
    },
    dispose() {
      r.disposed += 1;
      r.order.push("dispose");
    },
    level: () => 0.5,
    metered: () => true,
    onEnded(cb: () => void) {
      ended = cb;
    },
    end: () => ended?.(),
  };
  return r satisfies Recording & Record<string, unknown>;
}

function harness(take?: Recorded) {
  const rec = fakeRecording(take);
  const states: VoiceState[] = [];
  const takes: HandedTake[] = [];
  const opens: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  let hold = false;
  const controller = new VoiceController(
    () => (hold ? new Promise((resolve, reject) => opens.push({ resolve: () => resolve(rec), reject })) : Promise.resolve(rec)),
    (t) => takes.push(t),
    (s) => states.push(s),
  );
  return {
    c: controller,
    rec,
    states,
    takes,
    opens,
    phases: (): VoicePhase[] => states.map((s) => s.phase),
    /** The next start waits for `opens[n].resolve()` before the microphone opens. */
    slow: () => {
      hold = true;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe("tap to record", () => {
  it("records on a tap, stops into a take in hand, and sends it from there", async () => {
    const h = harness();
    await h.c.start();
    expect(h.c.state.phase).toBe("recording");
    expect(h.c.level()).toBe(0.5);
    expect(h.c.metered()).toBe(true);
    await h.c.stop();
    expect(h.c.state).toMatchObject({ phase: "stopped", ms: 3000 });
    expect(h.c.held()).toEqual({ bytes: BYTES, format: "webm", ms: 3000 });
    expect(h.takes).toHaveLength(0);
    expect(h.rec.disposed).toBe(1);
    await h.c.send();
    expect(h.phases()).toEqual(["requesting", "recording", "stopped", "sending", "idle"]);
    expect(h.takes).toEqual([{ bytes: BYTES, format: "webm", ms: 3000, peak: 0.6 }]);
    expect(h.c.held()).toBeUndefined();
  });

  it("sends while it is still recording: the take is stopped and handed over in one step", async () => {
    const h = harness();
    await h.c.start();
    await h.c.send();
    expect(h.phases()).toEqual(["requesting", "recording", "sending", "idle"]);
    expect(h.takes).toEqual([{ bytes: BYTES, format: "webm", ms: 3000, peak: 0.6 }]);
    expect(h.rec.stopped).toBe(1);
    expect(h.rec.disposed).toBe(1);
  });

  it("is thrown away by the cross while recording: nothing is sent and the recorder is let go unstopped", async () => {
    const h = harness();
    await h.c.start();
    vi.advanceTimersByTime(2000);
    h.c.cancel();
    expect(h.c.state.phase).toBe("idle");
    expect(h.rec.disposed).toBe(1);
    expect(h.rec.stopped).toBe(0);
    await vi.advanceTimersByTimeAsync(MAX_VOICE_MS);
    expect(h.takes).toHaveLength(0);
  });

  it("is thrown away by the cross from a stopped take, with nothing asked", async () => {
    const h = harness();
    await h.c.start();
    await h.c.stop();
    h.c.cancel();
    expect(h.c.state.phase).toBe("idle");
    expect(h.c.held()).toBeUndefined();
    await h.c.send();
    expect(h.takes).toHaveLength(0);
  });

  it("publishes idle before the recorder is torn down, so a recorder that fires its own ended on dispose keeps nothing", async () => {
    const h = harness();
    const rec = h.rec;
    let order = "";
    const dispose = rec.dispose.bind(rec);
    rec.dispose = () => {
      order += `[dispose after ${h.c.state.phase}]`;
      dispose();
      rec.end();
    };
    await h.c.start();
    h.c.cancel();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toBe("[dispose after idle]");
    expect(h.c.state.phase).toBe("idle");
    expect(h.takes).toHaveLength(0);
  });

  it("holds a send that comes while stop is still closing the file, and sends once", async () => {
    const h = harness();
    await h.c.start();
    const stopping = h.c.stop();
    const sending = h.c.send();
    await Promise.all([stopping, sending]);
    expect(h.takes).toHaveLength(1);
    expect(h.rec.stopped).toBe(1);
    expect(h.c.state.phase).toBe("idle");
  });

  it("hands over nothing when the cross comes while stop is still closing the file", async () => {
    const h = harness();
    await h.c.start();
    const stopping = h.c.stop();
    h.c.cancel();
    await stopping;
    expect(h.c.state.phase).toBe("idle");
    expect(h.takes).toHaveLength(0);
    expect(h.rec.disposed).toBe(1);
  });

  it("ignores a second stop and a send with no take", async () => {
    const h = harness();
    await h.c.send();
    await h.c.stop();
    expect(h.states).toHaveLength(0);
    await h.c.start();
    await h.c.stop();
    await h.c.stop();
    expect(h.rec.stopped).toBe(1);
    expect(h.phases()).toEqual(["requesting", "recording", "stopped"]);
  });

  it("starts again after a take went, a take was thrown away, or a take failed", async () => {
    const h = harness();
    await h.c.start();
    await h.c.send();
    await h.c.start();
    h.c.cancel();
    await h.c.start();
    expect(h.c.state.phase).toBe("recording");
  });
});

describe("a take shorter than a second", () => {
  it("is dropped at stop, before anything is uploaded", async () => {
    expect(MIN_TAKE_MS).toBe(1000);
    const h = harness({ ...GOOD, ms: MIN_TAKE_MS - 1 });
    await h.c.start();
    await h.c.stop();
    expect(h.c.state).toMatchObject({ phase: "error", failure: "empty" });
    expect(h.takes).toHaveLength(0);
  });

  it("is dropped by send too, and a second is enough", async () => {
    const short = harness({ ...GOOD, ms: 300 });
    await short.c.start();
    await short.c.send();
    expect(short.c.state).toMatchObject({ phase: "error", failure: "empty" });
    expect(short.takes).toHaveLength(0);
    const enough = harness({ ...GOOD, ms: MIN_TAKE_MS });
    await enough.c.start();
    await enough.c.send();
    expect(enough.takes).toHaveLength(1);
  });
});

describe("the microphone opening", () => {
  it("is closed on arrival when the take was thrown away first, and shows no take", async () => {
    const h = harness();
    h.slow();
    const started = h.c.start();
    expect(h.c.state.phase).toBe("requesting");
    h.c.cancel();
    expect(h.c.state.phase).toBe("idle");
    h.opens[0]?.resolve();
    await started;
    expect(h.rec.disposed).toBe(1);
    expect(h.c.state.phase).toBe("idle");
    expect(h.takes).toHaveLength(0);
  });

  it("lets a newer start win over a recorder still opening for an older one", async () => {
    const h = harness();
    h.slow();
    const first = h.c.start();
    h.c.cancel();
    const second = h.c.start();
    expect(h.opens).toHaveLength(2);
    h.opens[1]?.resolve();
    await second;
    expect(h.c.state.phase).toBe("recording");
    h.opens[0]?.resolve();
    await first;
    expect(h.c.state.phase).toBe("recording");
    expect(h.rec.disposed).toBe(1);
  });

  it("ignores a start while a take is on", async () => {
    const h = harness();
    await h.c.start();
    await h.c.start();
    expect(h.phases()).toEqual(["requesting", "recording"]);
  });

  it("takes taps again when it was let go of and revived, as strict mode does to an effect", async () => {
    const h = harness();
    h.c.dispose();
    h.c.revive();
    await h.c.start();
    expect(h.c.state.phase).toBe("recording");
  });
});

describe("an interruption", () => {
  it("keeps what was said when the app goes to the background: stopped, to come back to", async () => {
    const h = harness();
    await h.c.start();
    h.c.interrupt();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.c.state.phase).toBe("stopped");
    expect(h.takes).toHaveLength(0);
    await h.c.send();
    expect(h.takes).toHaveLength(1);
  });

  it("leaves a take still waiting for the microphone alone: the permission sheet hides the app while it asks", async () => {
    const h = harness();
    h.slow();
    const started = h.c.start();
    h.c.interrupt();
    expect(h.c.state.phase).toBe("requesting");
    h.opens[0]?.resolve();
    await started;
    expect(h.c.state.phase).toBe("recording");
  });

  it("keeps what was said when the system takes the microphone, a call for one, and never sends it unasked", async () => {
    const h = harness();
    await h.c.start();
    h.rec.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.c.state.phase).toBe("stopped");
    expect(h.takes).toHaveLength(0);
  });

  it("says the take failed when the recorder has nothing to give after the system took it", async () => {
    const h = harness();
    h.rec.stop = async () => {
      throw new Error("gone");
    };
    await h.c.start();
    h.rec.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.c.state).toMatchObject({ phase: "error", failure: "failed" });
  });

  it("stops at the length limit into a take in hand, and does not send it", async () => {
    const h = harness({ ...GOOD, ms: MAX_VOICE_MS + 5000 });
    await h.c.start();
    await vi.advanceTimersByTimeAsync(MAX_VOICE_MS);
    expect(h.c.state).toMatchObject({ phase: "stopped", ms: MAX_VOICE_MS });
    expect(h.takes).toHaveLength(0);
    await h.c.send();
    expect(h.takes[0]?.ms).toBe(MAX_VOICE_MS);
  });
});

describe("the level strip's bars", () => {
  it("keeps one bar per BAR_MS of the take, however often the level is read", async () => {
    const h = harness();
    let heard = 0;
    h.c.onBar(() => {
      heard += 1;
    });
    await h.c.start();
    await vi.advanceTimersByTimeAsync(BAR_MS * 20);
    expect(h.c.levels()).toHaveLength(20);
    expect(heard).toBe(20);
    await h.c.stop();
    await vi.advanceTimersByTimeAsync(BAR_MS * 5);
    expect(h.c.levels()).toHaveLength(20);
  });

  it("starts a take with no bars from the one before", async () => {
    const h = harness();
    await h.c.start();
    await vi.advanceTimersByTimeAsync(BAR_MS * 5);
    h.c.cancel();
    await h.c.start();
    expect(h.c.levels()).toHaveLength(0);
  });

  it("stops listening for bars when asked", async () => {
    const h = harness();
    let heard = 0;
    const off = h.c.onBar(() => {
      heard += 1;
    });
    await h.c.start();
    await vi.advanceTimersByTimeAsync(BAR_MS * 2);
    off();
    await vi.advanceTimersByTimeAsync(BAR_MS * 2);
    expect(heard).toBe(2);
  });
});

describe("what is not sent", () => {
  it("drops a metered take that never reached the silent level, uploading nothing", async () => {
    const h = harness({ ...GOOD, peak: SILENT_PEAK / 2 });
    await h.c.start();
    await h.c.stop();
    expect(h.c.state).toMatchObject({ phase: "error", failure: "silent" });
    expect(h.takes).toHaveLength(0);
  });

  it("keeps a take whose meter could not read the microphone, whatever its peak", async () => {
    const h = harness({ ...GOOD, peak: 0, metered: false });
    await h.c.start();
    await h.c.send();
    expect(h.takes).toHaveLength(1);
  });

  it("refuses an empty file and one larger than a take may be", async () => {
    const empty = harness({ ...GOOD, bytes: new Uint8Array(0) });
    await empty.c.start();
    await empty.c.send();
    expect(empty.c.state).toMatchObject({ phase: "error", failure: "empty" });
    const big = harness({ ...GOOD, bytes: new Uint8Array(MAX_VOICE_BYTES + 1) });
    await big.c.start();
    await big.c.send();
    expect(big.c.state).toMatchObject({ phase: "error", failure: "too_long" });
    expect(big.takes).toHaveLength(0);
  });

  it("says why when the microphone would not open, and a new start clears it", async () => {
    for (const code of ["denied", "blocked", "no_mic", "failed"] as const) {
      const c = new VoiceController(
        () => Promise.reject(new VoiceStartError(code)),
        () => {},
        () => {},
      );
      await c.start();
      expect(c.state).toMatchObject({ phase: "error", failure: code });
      c.dismiss();
      expect(c.state.phase).toBe("idle");
    }
    const c = new VoiceController(
      () => Promise.reject(new VoiceStartError("denied")),
      () => {},
      () => {},
    );
    await c.start();
    c.cancel();
    expect(c.state.phase).toBe("idle");
  });

  it("calls any other failure to open a failure to record", async () => {
    const c = new VoiceController(
      () => Promise.reject(new Error("boom")),
      () => {},
      () => {},
    );
    await c.start();
    expect(c.state).toMatchObject({ phase: "error", failure: "failed" });
  });

  it("fails the take when the recorder cannot stop", async () => {
    const h = harness();
    h.rec.stop = async () => {
      throw new Error("gone");
    };
    await h.c.start();
    await h.c.send();
    expect(h.c.state).toMatchObject({ phase: "error", failure: "failed" });
    expect(h.takes).toHaveLength(0);
    expect(h.rec.disposed).toBe(1);
  });
});

describe("disposing", () => {
  it("lets the microphone go and publishes nothing after", async () => {
    const h = harness();
    await h.c.start();
    h.c.dispose();
    const after = h.states.length;
    await h.c.send();
    await h.c.start();
    expect(h.rec.disposed).toBe(1);
    expect(h.states.length).toBe(after);
    expect(h.takes).toHaveLength(0);
  });

  it("closes a recorder that opens after the controller is gone", async () => {
    const h = harness();
    h.slow();
    const started = h.c.start();
    h.c.dispose();
    h.opens[0]?.resolve();
    await started;
    expect(h.rec.disposed).toBe(1);
    expect(h.takes).toHaveLength(0);
  });
});

/** A writer the test settles by hand, and a record of what it was asked. */
function writing(available = true) {
  const asked: HandedTake[] = [];
  const settlers: Array<(result: WriteResult) => void> = [];
  const cancelled: number[] = [];
  const writer: TakeWriter = {
    available: () => available,
    write: (take): TakeWriting => {
      asked.push(take);
      const at = settlers.length;
      return {
        result: new Promise<WriteResult>((resolve) => settlers.push(resolve)),
        cancel: () => void cancelled.push(at),
      };
    },
  };
  return { writer, asked, settlers, cancelled };
}

function writingHarness(w: ReturnType<typeof writing>) {
  const rec = fakeRecording();
  const states: VoiceState[] = [];
  const takes: HandedTake[] = [];
  const words: string[] = [];
  const controller = new VoiceController(
    () => Promise.resolve(rec),
    (t) => takes.push(t),
    (s) => states.push(s),
    w.writer,
    (text) => words.push(text),
  );
  return { c: controller, rec, states, takes, words, phases: (): VoicePhase[] => states.map((s) => s.phase) };
}

describe("stop writes the take down", () => {
  it("shows the live bars while recording, then writes the take down on stop and hands the words over, sending nothing", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    expect(h.c.state.phase).toBe("recording");
    expect(h.c.metered()).toBe(true);
    await h.c.stop();
    expect(h.c.state.phase).toBe("writing");
    expect(w.asked).toEqual([{ bytes: BYTES, format: "webm", ms: 3000, peak: 0.6 }]);
    w.settlers[0]?.({ ok: true, text: "  Call the dentist  " });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.phases()).toEqual(["requesting", "recording", "writing", "idle"]);
    expect(h.words).toEqual(["Call the dentist"]);
    expect(h.takes).toEqual([]);
    expect(h.c.held()).toBeUndefined();
  });

  it("is already writing on the press of stop, before the recorder has handed the file over", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    const stopping = h.c.stop();
    expect(h.c.state.phase).toBe("writing");
    await stopping;
    expect(h.phases().filter((p) => p === "writing")).toHaveLength(1);
  });

  it("keeps the take in hand, with why, when it cannot be written down, and sends it as a voice message from there", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    w.settlers[0]?.({ ok: false, code: "unavailable" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.c.state).toMatchObject({ phase: "stopped", ms: 3000, unwritten: "unavailable" });
    expect(h.c.held()).toEqual({ bytes: BYTES, format: "webm", ms: 3000 });
    expect(h.words).toEqual([]);
    await h.c.send();
    expect(h.takes).toEqual([{ bytes: BYTES, format: "webm", ms: 3000, peak: 0.6 }]);
  });

  it("calls words that are empty nothing heard, and keeps the take", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    w.settlers[0]?.({ ok: true, text: "   " });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.c.state).toMatchObject({ phase: "stopped", unwritten: "nothing_heard" });
    expect(h.words).toEqual([]);
  });

  it("writes the same take down again on request, and hands over the words of the second try", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    w.settlers[0]?.({ ok: false, code: "busy" });
    await vi.advanceTimersByTimeAsync(0);
    h.c.writeAgain();
    expect(h.c.state.phase).toBe("writing");
    expect(w.asked).toHaveLength(2);
    w.settlers[1]?.({ ok: true, text: "Second try" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.words).toEqual(["Second try"]);
    expect(h.c.state.phase).toBe("idle");
  });

  it("closes the note and keeps the take", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    w.settlers[0]?.({ ok: false, code: "unavailable" });
    await vi.advanceTimersByTimeAsync(0);
    h.c.dismissUnwritten();
    expect(h.c.state).toEqual({ phase: "stopped", ms: 3000 });
    expect(h.c.held()).toBeDefined();
    h.c.writeAgain();
    expect(h.c.state.phase).toBe("stopped");
  });

  it("is thrown away by the cross while it is being written down: the wait is let go and the words that come are not used", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    h.c.cancel();
    expect(h.c.state.phase).toBe("idle");
    expect(w.cancelled).toEqual([0]);
    w.settlers[0]?.({ ok: true, text: "too late" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.words).toEqual([]);
    expect(h.c.state.phase).toBe("idle");
  });

  it("takes no send while it is being written down", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    await h.c.send();
    expect(h.takes).toEqual([]);
    expect(h.c.state.phase).toBe("writing");
  });

  it("keeps the take in hand to listen to, as before, where nothing writes takes down", async () => {
    const w = writing(false);
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    expect(h.c.state).toMatchObject({ phase: "stopped", ms: 3000 });
    expect(w.asked).toEqual([]);
  });

  it("still sends a recording that is sent from the pill before it is stopped, as a voice message", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.send();
    expect(h.takes).toEqual([{ bytes: BYTES, format: "webm", ms: 3000, peak: 0.6 }]);
    expect(w.asked).toEqual([]);
  });

  it("lets the wait go when it is disposed while writing", async () => {
    const w = writing();
    const h = writingHarness(w);
    await h.c.start();
    await h.c.stop();
    h.c.dispose();
    expect(w.cancelled).toEqual([0]);
  });
});
