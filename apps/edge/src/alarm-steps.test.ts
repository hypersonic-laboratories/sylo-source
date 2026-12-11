import { describe, expect, it } from "vitest";
import { AlarmSteps } from "./alarm-steps.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { answering, TimedOut, within } from "./within.ts";

function steps(lostMs = 60_000): { readonly steps: AlarmSteps; readonly logged: [LogEvent, LogFields][]; readonly endedLate: string[] } {
  const logged: [LogEvent, LogFields][] = [];
  const endedLate: string[] = [];
  const alarm = new AlarmSteps({ log: (event, fields) => logged.push([event, fields]), now: Date.now, lostMs, endedLate: (name) => endedLate.push(name) });
  return { steps: alarm, logged, endedLate };
}

const never = (): Promise<void> => new Promise<void>(() => {});

describe("an alarm's steps", () => {
  it("ends a step that ends in its budget, and passes on its failure", async () => {
    const { steps: alarm, logged } = steps();
    expect(await alarm.run("pass:sweep", 1000, async () => {})).toBe("ended");
    await expect(alarm.run("pass:feed", 1000, () => Promise.reject(new Error("upstream")))).rejects.toThrow("upstream");
    await expect(
      alarm.run("pass:ideas", 1000, () => {
        throw new Error("at once");
      }),
    ).rejects.toThrow("at once");
    expect(logged).toEqual([]);
    expect(alarm.leftRunning).toBe(false);
  });

  it("leaves a step past its budget running, names it, skips it while it runs and runs it again once it ended", async () => {
    const { steps: alarm, logged, endedLate } = steps();
    const hung = Promise.withResolvers<void>();
    const started = Date.now();
    expect(await alarm.run("pass:sweep", 50, () => hung.promise)).toBe("overran");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(logged).toEqual([["alarm.step_overran", { step: "pass:sweep", ms: expect.any(Number) }]]);
    expect(alarm.leftRunning).toBe(true);

    let ran = false;
    expect(
      await alarm.run("pass:sweep", 50, async () => {
        ran = true;
      }),
    ).toBe("skipped");
    expect(ran).toBe(false);
    expect(logged.at(-1)).toEqual(["alarm.step_skipped", { step: "pass:sweep", ms: expect.any(Number) }]);
    // Another step is not held back by it.
    expect(await alarm.run("pass:feed", 50, async () => {})).toBe("ended");

    hung.resolve();
    await expect.poll(() => alarm.leftRunning).toBe(false);
    expect(logged.at(-1)).toEqual(["alarm.step_ended_late", { step: "pass:sweep", ms: expect.any(Number), outcome: "ok" }]);
    expect(endedLate).toEqual(["pass:sweep"]);
    expect(
      await alarm.run("pass:sweep", 50, async () => {
        ran = true;
      }),
    ).toBe("ended");
    expect(ran).toBe(true);
  });

  it("leaves a step running when the person's work comes due, names it, and skips it while it runs", async () => {
    const { steps: alarm, logged, endedLate } = steps();
    const hung = Promise.withResolvers<void>();
    const due = Promise.withResolvers<void>();
    const started = Date.now();
    const outcome = alarm.run("pass:feed", 60_000, () => hung.promise, { giveWay: due.promise });
    due.resolve();
    expect(await outcome).toBe("gave_way");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(logged).toEqual([["alarm.step_gave_way", { step: "pass:feed", ms: expect.any(Number) }]]);
    expect(await alarm.run("pass:feed", 50, async () => {})).toBe("skipped");
    hung.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(endedLate).toEqual(["pass:feed"]);
    expect(alarm.leftRunning).toBe(false);
  });

  it("counts a step that gave way only while it runs and is not taken for lost, so a hung one can't hold the others back for good", async () => {
    const { steps: alarm } = steps(80);
    expect(alarm.gaveWayRunning).toBe(false);
    // One that ends: counted while it runs, then not.
    const ends = Promise.withResolvers<void>();
    expect(await alarm.run("pass:feed", 60_000, () => ends.promise, { giveWay: Promise.resolve() })).toBe("gave_way");
    expect(alarm.gaveWayRunning).toBe(true);
    ends.resolve();
    await expect.poll(() => alarm.gaveWayRunning).toBe(false);
    // One that never settles: counted until it has run past the limit, then not, though it is still left running.
    expect(await alarm.run("pass:sweep", 60_000, never, { giveWay: Promise.resolve() })).toBe("gave_way");
    expect(alarm.gaveWayRunning).toBe(true);
    await expect.poll(() => alarm.gaveWayRunning, { interval: 10 }).toBe(false);
    expect(alarm.leftRunning).toBe(true);
    // A pass that gave way, then taken for lost and run afresh to its end: not counted, whatever became of the first.
    expect(await alarm.run("pass:ideas", 60_000, never, { giveWay: Promise.resolve() })).toBe("gave_way");
    expect(alarm.gaveWayRunning).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await alarm.run("pass:ideas", 60_000, async () => {})).toBe("ended");
    expect(alarm.gaveWayRunning).toBe(false);
  });

  it("starts a step made to run beside itself, and one left running so long it is taken for lost", async () => {
    const beside = steps();
    expect(await beside.steps.run("drive", 20, never, { besideItself: true })).toBe("overran");
    expect(await beside.steps.run("drive", 20, async () => {}, { besideItself: true })).toBe("ended");

    const lost = steps(0);
    expect(await lost.steps.run("pass:sweep", 20, never)).toBe("overran");
    expect(await lost.steps.run("pass:sweep", 20, async () => {})).toBe("ended");
  });

  it("logs a step left running that then fails by its error's name only", async () => {
    const { steps: alarm, logged } = steps();
    const hung = Promise.withResolvers<void>();
    expect(await alarm.run("calls", 20, () => hung.promise)).toBe("overran");
    hung.reject(new TypeError("a provider's words"));
    await expect.poll(() => alarm.leftRunning).toBe(false);
    expect(logged.at(-1)).toEqual(["alarm.step_ended_late", { step: "calls", ms: expect.any(Number), outcome: "failed", error: "TypeError" }]);
  });

  it("says when every step still running has ended, a step left running and one in its budget alike, or that the wait ran out first", async () => {
    const { steps: alarm } = steps();
    expect(await alarm.ended(0)).toBe(true);
    const left = Promise.withResolvers<void>();
    const current = Promise.withResolvers<void>();
    expect(await alarm.run("pass:sweep", 20, () => left.promise)).toBe("overran");
    const running = alarm.run("drive", 60_000, () => current.promise);
    expect(await alarm.ended(50)).toBe(false);
    let ended: boolean | undefined;
    const waiting = alarm.ended(10_000).then((answer) => {
      ended = answer;
    });
    left.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toBeUndefined();
    current.reject(new Error("a failure ends it too"));
    await expect(running).rejects.toThrow("a failure ends it too");
    await waiting;
    expect(ended).toBe(true);
  });
});

describe("a wait with an end", () => {
  it("answers as its work does, and fails naming what it waited on once it has waited too long", async () => {
    expect(await within(Promise.resolve(7), 50, "storage.sync")).toBe(7);
    const late = within(new Promise<never>(() => {}), 20, "storage.sync");
    await expect(late).rejects.toBeInstanceOf(TimedOut);
    await expect(late).rejects.toMatchObject({ what: "storage.sync", ms: 20 });
  });

  it("holds each call of an object that answers later to its limit, and leaves the rest of it alone", async () => {
    const object = {
      id: "call-1",
      quick: async (n: number) => n + 1,
      hangs: (): Promise<void> => new Promise<void>(() => {}),
      plain: (n: number) => n * 2,
    };
    const held = answering(object, 20, "phone_call");
    expect(held.id).toBe("call-1");
    expect(held.plain(4)).toBe(8);
    expect(await held.quick(1)).toBe(2);
    await expect(held.hangs()).rejects.toMatchObject({ what: "phone_call.hangs", ms: 20 });
  });
});
