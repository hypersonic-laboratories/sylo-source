// The Emergency Kit on real recovery words: required on a first device (no Not now), a true sentence and a way on where words can't be
// made, words made only at the peel, "I've saved it" only after they were looked at, the offer answered only by a save the account took,
// the account's words or a device that can't, and the words dropped whenever they stop being shown.
import { describe, expect, it, vi } from "vitest";

import type { DeviceProblem } from "../../../core/device/enroll";
import type { Recovery, RecoveryStatus, SaveResult } from "../../../core/recovery/recovery";
import { KIT_LINES, KitFlow } from "./flow";

const WORDS = Array.from({ length: 24 }, (_, i) => `sample${i + 1}`);

/** A Recovery as src/core's, answering as the test says, recording what was asked of it. */
function recovery(options: { status?: RecoveryStatus | "throws"; problem?: DeviceProblem; shows?: "none" | "throws"; saves?: SaveResult[] } = {}) {
  const calls: string[] = [];
  const saves = [...(options.saves ?? [])];
  let made = 0;
  const r: Recovery = {
    status: async () => {
      calls.push("status");
      if (options.status === "throws") throw new Error("offline");
      return options.status ?? { kind: "none" };
    },
    show: async () => {
      calls.push("show");
      if (options.shows === "none") return undefined;
      if (options.shows === "throws") throw new Error("core");
      made += 1;
      const words = WORDS.map((w) => `${w}-${made}`);
      return {
        words,
        save: async () => {
          calls.push(`save:${words[0]}`);
          return saves.shift() ?? { ok: true };
        },
      };
    },
    join: async () => ({ ok: true }),
    ...(options.problem === undefined ? {} : { deviceProblem: async () => options.problem }),
  };
  return { r, calls };
}

function kit(r: Recovery | undefined) {
  const answered = vi.fn();
  const flow = new KitFlow(() => r, answered);
  return { flow, answered };
}

/** To the open Kit with its words on screen and looked at. */
async function opened(options: Parameters<typeof recovery>[0] = {}) {
  const rec = recovery(options);
  const k = kit(rec.r);
  await k.flow.start();
  await k.flow.peel();
  k.flow.seen();
  return { ...k, ...rec };
}

describe("before the envelope", () => {
  it("shows the sealed Kit where the account has no words yet, and makes none before the peel", async () => {
    const { r, calls } = recovery();
    const { flow, answered } = kit(r);
    expect(flow.view.phase).toBe("checking");
    await flow.start();
    expect(flow.view).toMatchObject({ phase: "kit", opened: false, words: null, line: null });
    expect(calls).toEqual(["status"]);
    expect(answered).not.toHaveBeenCalled();
  });

  it("goes on at once, showing nothing, where the account has its words already", async () => {
    const { r, calls } = recovery({ status: { kind: "made", at: 1 } });
    const { flow, answered } = kit(r);
    await flow.start();
    expect(answered).toHaveBeenCalledTimes(1);
    expect(flow.view.phase).toBe("answered");
    expect(calls).not.toContain("show");
  });

  it("never makes words over ones the account may have when it couldn't say: Try again reads it again", async () => {
    let status: RecoveryStatus | "throws" = "throws";
    const r: Recovery = { ...recovery().r, status: async () => (status === "throws" ? Promise.reject(new Error("offline")) : status) };
    const { flow, answered } = kit(r);
    await flow.start();
    expect(flow.view).toMatchObject({ phase: "unreachable", line: KIT_LINES.unreachable });
    await flow.peel();
    expect(flow.view.opened).toBe(false);
    status = { kind: "unknown" };
    await flow.retry();
    expect(flow.view.phase).toBe("unreachable");
    status = { kind: "none" };
    await flow.retry();
    expect(flow.view.phase).toBe("kit");
    // nothing here answers the offer: there's no way past but the Kit
    flow.goOn();
    expect(answered).not.toHaveBeenCalled();
  });

  it("says truly that this device can't make words, and Continue goes on, where there's no Recovery", async () => {
    const { flow, answered } = kit(undefined);
    await flow.start();
    expect(flow.view).toMatchObject({ phase: "cannot", line: KIT_LINES.cannot });
    flow.goOn();
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("says why where this phone couldn't make its device, as src/core does, and goes on", async () => {
    const { r, calls } = recovery({ problem: "no_screen_lock" });
    const { flow, answered } = kit(r);
    await flow.start();
    expect(flow.view.phase).toBe("cannot");
    expect(flow.view.line).toContain("Set a screen lock");
    expect(calls).toEqual([]);
    flow.goOn();
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("has no Not now: Continue answers nothing while the Kit is there to save", async () => {
    const { flow, answered } = kit(recovery().r);
    await flow.start();
    flow.goOn();
    await flow.peel();
    flow.goOn();
    flow.seen();
    flow.goOn();
    expect(answered).not.toHaveBeenCalled();
    expect(flow.view.phase).toBe("kit");
  });

  it("answers on Not now only where the offer has one (the computer path), dropping the words unsaved, and never twice or mid-save", async () => {
    const { flow, answered, calls } = await opened();
    expect(flow.view.words).toHaveLength(24);
    flow.notNow();
    expect(answered).toHaveBeenCalledTimes(1);
    expect(flow.view).toMatchObject({ phase: "answered", words: null });
    flow.notNow();
    expect(answered).toHaveBeenCalledTimes(1);
    expect(calls.some((call) => call.startsWith("save:"))).toBe(false);
    // a save under way is let finish: Not now waits for it
    const saving = await opened({ saves: [] });
    const save = saving.flow.save();
    saving.flow.notNow();
    await save;
    expect(saving.answered).toHaveBeenCalledTimes(1);
    expect(saving.calls.filter((call) => call.startsWith("save:"))).toHaveLength(1);
  });

  it("reads again when the session's Recovery arrives late, but never from under words on screen", async () => {
    let r: Recovery | undefined;
    const answered = vi.fn();
    const flow = new KitFlow(() => r, answered);
    await flow.start();
    expect(flow.view.phase).toBe("cannot");
    const rec = recovery();
    r = rec.r;
    await flow.start();
    expect(flow.view.phase).toBe("kit");
    await flow.peel();
    await flow.start();
    expect(flow.view).toMatchObject({ phase: "kit", opened: true });
    expect(flow.view.words).toHaveLength(24);
    expect(rec.calls).toEqual(["status", "status", "show"]);
  });

  it("drops a read that a later one overtook", async () => {
    const answers: ((s: RecoveryStatus) => void)[] = [];
    const slow: Recovery = { ...recovery().r, status: () => new Promise((resolve) => answers.push(resolve)) };
    const { flow, answered } = kit(slow);
    const first = flow.start();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const second = flow.start();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.({ kind: "none" });
    await second;
    answers[0]?.({ kind: "made", at: 1 });
    await first;
    expect(flow.view.phase).toBe("kit");
    expect(answered).not.toHaveBeenCalled();
  });
});

describe("the words", () => {
  it("are made at the peel, shown fogged, and saved only after they were looked at", async () => {
    const { r, calls } = recovery();
    const { flow, answered } = kit(r);
    await flow.start();
    await flow.peel();
    expect(flow.view).toMatchObject({ opened: true, making: false, seen: false });
    expect(flow.view.words).toEqual(WORDS.map((w) => `${w}-1`));
    await flow.save();
    expect(calls).toEqual(["status", "status", "show"]);
    flow.seen();
    await flow.save();
    expect(calls).toEqual(["status", "status", "show", "save:sample1-1"]);
    expect(answered).toHaveBeenCalledTimes(1);
    // answered: the words are gone from what the screen draws
    expect(flow.view).toMatchObject({ phase: "answered", words: null });
  });

  it("saves once however often I've saved it is pressed", async () => {
    const { flow, calls, answered } = await opened();
    await Promise.all([flow.save(), flow.save()]);
    expect(calls.filter((c) => c.startsWith("save"))).toHaveLength(1);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("keeps the same words to save again when the connection failed", async () => {
    const { flow, calls, answered } = await opened({ saves: [{ ok: false, problem: "network" }] });
    await flow.save();
    expect(flow.view).toMatchObject({ phase: "kit", line: KIT_LINES.network, saving: false, seen: true });
    expect(flow.view.words?.[0]).toBe("sample1-1");
    expect(answered).not.toHaveBeenCalled();
    await flow.save();
    expect(calls).toEqual(["status", "status", "show", "save:sample1-1", "save:sample1-1"]);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("drops refused words, makes new ones on asking, and only those are saved", async () => {
    const { flow, calls, answered } = await opened({ saves: [{ ok: false, problem: "refused" }] });
    await flow.save();
    expect(flow.view).toMatchObject({ refused: true, words: null, seen: false, line: KIT_LINES.refused });
    await flow.save();
    expect(calls.filter((c) => c.startsWith("save"))).toHaveLength(1);
    await flow.makeAgain();
    expect(flow.view.words?.[0]).toBe("sample1-2");
    flow.seen();
    await flow.save();
    // the account is read again before new words are made: it still has none
    expect(calls).toEqual(["status", "status", "show", "save:sample1-1", "status", "show", "save:sample1-2"]);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("draws new words on a fresh card, fogged, so 'I've saved it' waits on a look at them and then comes", async () => {
    const { flow } = await opened({ saves: [{ ok: false, problem: "refused" }] });
    const first = flow.view.batch;
    await flow.save();
    await flow.makeAgain();
    // the card that showed the refused words is replaced: its fog, Show words and its once-only "seen" start over for the new ones
    expect(flow.view.batch).not.toBe(first);
    expect(flow.view.seen).toBe(false);
  });

  it("never makes new words over ones the account has gained since: read again first, and go on if it has them", async () => {
    let status: RecoveryStatus = { kind: "none" };
    const rec = recovery({ saves: [{ ok: false, problem: "refused" }] });
    const r: Recovery = {
      ...rec.r,
      status: async () => {
        rec.calls.push("status");
        return status;
      },
    };
    const { flow, answered } = kit(r);
    await flow.start();
    await flow.peel();
    flow.seen();
    await flow.save();
    expect(flow.view.refused).toBe(true);
    // words made meanwhile (another device on the account, or the refused save landed after all)
    status = { kind: "made", at: 2 };
    await flow.makeAgain();
    expect(rec.calls.filter((c) => c === "show")).toHaveLength(1);
    expect(flow.view).toMatchObject({ phase: "answered", words: null });
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("makes no new words when the account can't be read after a refusal, and says so, keeping the way on", async () => {
    let status: RecoveryStatus = { kind: "none" };
    const rec = recovery({ saves: [{ ok: false, problem: "refused" }] });
    let reads = 0;
    const r: Recovery = {
      ...rec.r,
      status: async () => {
        reads += 1;
        return status;
      },
    };
    const { flow, answered } = kit(r);
    await flow.start();
    await flow.peel();
    flow.seen();
    await flow.save();
    status = { kind: "unknown" };
    reads = 0;
    const asked = flow.makeAgain();
    // asked twice while the account is read: read once; and nothing goes on from under the read
    await flow.makeAgain();
    flow.goOn();
    expect(answered).not.toHaveBeenCalled();
    await asked;
    expect(reads).toBe(1);
    expect(rec.calls.filter((c) => c === "show")).toHaveLength(1);
    expect(flow.view).toMatchObject({ phase: "kit", refused: true, words: null, making: false, line: KIT_LINES.unreachable });
    flow.goOn();
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("lets someone whose words were refused go on without them, and nowhere else", async () => {
    const { flow, answered } = await opened({ saves: [{ ok: false, problem: "refused" }] });
    flow.goOn();
    expect(answered).not.toHaveBeenCalled();
    await flow.save();
    flow.goOn();
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("counts a save that threw as refused, never as saved", async () => {
    const { r } = recovery();
    const throwing: Recovery = {
      ...r,
      show: async () => ({
        words: WORDS,
        save: () => Promise.reject(new Error("core")),
      }),
    };
    const { flow, answered } = kit(throwing);
    await flow.start();
    await flow.peel();
    flow.seen();
    await flow.save();
    expect(flow.view.refused).toBe(true);
    expect(answered).not.toHaveBeenCalled();
  });

  it("says truly that this device can't make words, and goes on, when the core makes none at the peel", async () => {
    const { flow, answered } = kit(recovery({ shows: "none" }).r);
    await flow.start();
    await flow.peel();
    expect(flow.view).toMatchObject({ phase: "cannot", line: KIT_LINES.cannot, words: null });
    flow.goOn();
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("lets making words be tried again when the core failed outright", async () => {
    const rec = recovery({ shows: "throws" });
    const { flow, answered } = kit(rec.r);
    await flow.start();
    await flow.peel();
    expect(flow.view).toMatchObject({ phase: "kit", line: KIT_LINES.makeFailed, words: null, making: false });
    flow.goOn();
    expect(answered).not.toHaveBeenCalled();
    await flow.makeAgain();
    expect(rec.calls.filter((c) => c === "show")).toHaveLength(2);
  });

  it("go when the screen leaves, a late answer moves nothing, and coming back starts sealed", async () => {
    const { flow, answered } = await opened();
    flow.leave();
    expect(flow.view).toMatchObject({ phase: "checking", words: null, opened: false });
    await flow.save();
    expect(answered).not.toHaveBeenCalled();

    let finish: (r: SaveResult) => void = () => {};
    const slow: Recovery = { ...recovery().r, show: async () => ({ words: WORDS, save: () => new Promise((resolve) => (finish = resolve)) }) };
    const k = kit(slow);
    await k.flow.start();
    await k.flow.peel();
    k.flow.seen();
    const saving = k.flow.save();
    k.flow.leave();
    finish({ ok: true });
    await saving;
    expect(k.answered).not.toHaveBeenCalled();
    expect(k.flow.view.words).toBeNull();
  });

  it("made after the screen left are never shown", async () => {
    let made: (shown: Awaited<ReturnType<Recovery["show"]>>) => void = () => {};
    const slow: Recovery = { ...recovery().r, show: () => new Promise((resolve) => (made = resolve)) };
    const { flow } = kit(slow);
    await flow.start();
    const peeling = flow.peel();
    flow.leave();
    made({ words: WORDS, save: async () => ({ ok: true }) });
    await peeling;
    expect(flow.view.words).toBeNull();
    flow.seen();
    expect(flow.view.seen).toBe(false);
  });

  it("never puts a word in a line", async () => {
    for (const saves of [[{ ok: false, problem: "network" } as const], [{ ok: false, problem: "refused" } as const]]) {
      const { flow } = await opened({ saves });
      await flow.save();
      for (const word of WORDS) expect(flow.view.line ?? "").not.toContain(word);
    }
  });
});

describe("the account read again at the peel", () => {
  /** A Recovery whose status answers from a script, one per read; the last answer repeats. */
  function scripted(statuses: Array<RecoveryStatus | "throws">) {
    const calls: string[] = [];
    const base = recovery().r;
    const r: Recovery = {
      ...base,
      status: async () => {
        calls.push("status");
        const next = statuses.length > 1 ? statuses.shift() : statuses[0];
        if (next === "throws") throw new Error("offline");
        return next as RecoveryStatus;
      },
      show: async () => {
        calls.push("show");
        return base.show();
      },
    };
    return { r, calls };
  }

  it("goes on, making nothing, where words were saved on another device while this one sat sealed", async () => {
    const { r, calls } = scripted([{ kind: "none" }, { kind: "made", at: 5 }]);
    const { flow, answered } = kit(r);
    await flow.start();
    expect(flow.view.phase).toBe("kit");
    await flow.peel();
    expect(calls).toEqual(["status", "status"]);
    expect(answered).toHaveBeenCalledTimes(1);
    expect(flow.alreadyHad).toBe(true);
    expect(flow.view).toMatchObject({ phase: "answered", words: null });
  });

  it("closes the envelope again, makes nothing and says it can't read the account, where the second read fails", async () => {
    const { r, calls } = scripted([{ kind: "none" }, "throws", { kind: "none" }]);
    const { flow, answered } = kit(r);
    await flow.start();
    await flow.peel();
    expect(calls).not.toContain("show");
    expect(flow.view).toMatchObject({ phase: "unreachable", opened: false, making: false, words: null, line: KIT_LINES.unreachable });
    expect(answered).not.toHaveBeenCalled();
    // Try again reads it, and the Kit is there to peel once the account says it has none
    await flow.retry();
    expect(flow.view.phase).toBe("kit");
    await flow.peel();
    expect(flow.view.words).not.toBeNull();
  });

  it("is not already-had when the words were saved here", async () => {
    const { flow, answered } = await opened();
    await flow.save();
    expect(answered).toHaveBeenCalledTimes(1);
    expect(flow.alreadyHad).toBe(false);
  });

  it("is already-had where the account had them at the start, and where a new making finds them", async () => {
    const start = kit(recovery({ status: { kind: "made", at: 1 } }).r);
    await start.flow.start();
    expect(start.flow.alreadyHad).toBe(true);
  });
});
