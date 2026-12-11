// A message and the alarm's steps before the drive, end to end in workerd. Those steps (a call's line time, routines and reminders coming due)
// may each take their whole budget, a minute apiece, as after a restart. The person's turn never waits for them, whether it comes while they
// run or its own alarm runs them: it starts inside the alarm at once. Limits are shortened here, in proportion.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Turns } from "@sylo/loop/chats";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlarmSteps } from "./alarm-steps.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  // Work that comes due starts inside the alarm with a minute of its slice left, which is not shortened.
  SLICE_MS: 120_000,
  DRIVE_GRACE_MS: 500,
  ALARM_BUDGET_MS: 125_000,
  ALARM_STEP_MS: 6000,
  ALARM_STEP_SLOW_MS: 1000,
  ALARM_PASS_MS: 15_000,
  ALARM_PASS_ROOM_MS: 50,
  ALARM_AGAIN_MS: 60_000,
}));

/** How long the first step before the drive runs here: past its budget, as a step that hangs does. */
const STEP_MS = 8000;
const STEP_BUDGET_MS = 6000;

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Records when each drive of this test's turns began, and makes the alarm's first step ("calls") hang past its budget. Spies are on the
 * prototypes, so only the drives of the turns that took this test's message count: an object an earlier case left may still drive its own.
 */
function hangFirstStep(stepMs = STEP_MS): { readonly drives: (since: number) => readonly number[]; readonly stepBegan: () => number | undefined } {
  let mine: Turns<unknown> | undefined;
  const admit = Turns.prototype.admit;
  vi.spyOn(Turns.prototype, "admit").mockImplementation(function (this: Turns<unknown>, message) {
    mine ??= this;
    admit.call(this, message);
  });
  // When each drive began; the turn itself is not what this measures.
  const drives: { readonly turns: Turns<unknown>; readonly at: number }[] = [];
  vi.spyOn(Turns.prototype, "drive").mockImplementation(async function (this: Turns<unknown>) {
    drives.push({ turns: this, at: Date.now() });
  });
  // The first step before the drive hangs, as one waiting on the frames' queue or the backend does: the real step's work is left out.
  let began: number | undefined;
  const run = AlarmSteps.prototype.run;
  vi.spyOn(AlarmSteps.prototype, "run").mockImplementation(function (this: AlarmSteps, step, budgetMs, work, options) {
    if (step !== "calls") {
      return run.call(this, step, budgetMs, work, options);
    }
    began ??= Date.now();
    return run.call(this, step, budgetMs, () => new Promise((resolve) => setTimeout(resolve, stepMs)), options);
  });
  return { drives: (since) => drives.filter((drive) => drive.turns === mine && drive.at >= since).map((drive) => drive.at), stepBegan: () => began };
}

describe("a message and the alarm's steps before the drive", () => {
  it("starts its turn at once when it comes while an alarm runs its steps", { timeout: 30_000 }, async () => {
    const name = "before the drive";
    const device = await connect(name);
    await device.open();
    const { drives, stepBegan } = hangFirstStep();
    // Set for later, so it runs here, when the test runs it, and not on its own before.
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    const alarm = runDurableObjectAlarm(syloStub(env, name));
    await vi.waitFor(() => expect(stepBegan()).toBeDefined(), { timeout: 5000, interval: 20 });
    const sentAt = Date.now();
    device.send({ type: "send", clientMessageId: "msg-1", text: "Try it here" });
    await device.until((frame) => frame.type === "ack");
    // The batch closes and the turn starts while the step still runs, long before its budget is spent.
    await vi.waitFor(() => expect(drives(sentAt).length).toBeGreaterThan(0), { timeout: STEP_BUDGET_MS / 2, interval: 20 });
    expect((drives(sentAt)[0] ?? Number.POSITIVE_INFINITY) - sentAt).toBeLessThan(STEP_BUDGET_MS / 2);
    expect(await alarm).toBe(true);
  });

  it("starts its turn at once when its own alarm runs the steps", { timeout: 30_000 }, async () => {
    const name = "own alarm";
    const device = await connect(name);
    await device.open();
    const { drives, stepBegan } = hangFirstStep();
    // No alarm runs or is set: the alarm the message asks for as its batch closes is the one that runs the steps.
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
    const sentAt = Date.now();
    device.send({ type: "send", clientMessageId: "msg-1", text: "Try it here" });
    await device.until((frame) => frame.type === "ack");
    const set = await runInDurableObject(syloStub(env, name), async (_instance, state) => state.storage.getAlarm());
    expect(set).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, (set ?? 0) - Date.now())));
    // Run here unless it already ran on its own.
    const alarm = runDurableObjectAlarm(syloStub(env, name));
    await vi.waitFor(() => expect(stepBegan()).toBeDefined(), { timeout: 5000, interval: 20 });
    await vi.waitFor(() => expect(drives(sentAt).length).toBeGreaterThan(0), { timeout: STEP_BUDGET_MS / 2, interval: 20 });
    expect((drives(sentAt)[0] ?? Number.POSITIVE_INFINITY) - sentAt).toBeLessThan(STEP_BUDGET_MS / 2);
    await alarm;
  });

  it("names a step that took long within its budget, so the next wait is told by what held it", { timeout: 30_000 }, async () => {
    const name = "slow step";
    const device = await connect(name);
    await device.open();
    hangFirstStep(1500);
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(syloStub(env, name))).toBe(true);
    const slow = await runInDurableObject(syloStub(env, name), async (_instance, state) =>
      state.storage.sql
        .exec<{ fields: string }>("SELECT fields FROM diagnostics WHERE event = 'alarm.step_slow'")
        .toArray()
        .map((row) => JSON.parse(row.fields) as { step: string; ms: number }),
    );
    expect(slow).toEqual([{ step: "calls", ms: expect.any(Number) }]);
    expect(slow[0]?.ms).toBeGreaterThanOrEqual(1500);
    expect(slow[0]?.ms).toBeLessThan(STEP_BUDGET_MS);
  });

  it("names only the steps before the drive: a background pass that takes as long is not logged", { timeout: 30_000 }, async () => {
    const name = "slow pass";
    const device = await connect(name);
    await device.open();
    // Every pass after the drive takes 1.5 s, as the slow step before does: past the bar, within their budget.
    const slowed: string[] = [];
    const run = AlarmSteps.prototype.run;
    vi.spyOn(AlarmSteps.prototype, "run").mockImplementation(function (this: AlarmSteps, step, budgetMs, work, options) {
      if (!step.startsWith("pass:")) {
        return run.call(this, step, budgetMs, work, options);
      }
      slowed.push(step);
      return run.call(this, step, budgetMs, () => new Promise((resolve) => setTimeout(resolve, 1500)), options);
    });
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(syloStub(env, name))).toBe(true);
    expect(slowed.length).toBeGreaterThan(0);
    const slow = await runInDurableObject(syloStub(env, name), async (_instance, state) =>
      state.storage.sql.exec<{ fields: string }>("SELECT fields FROM diagnostics WHERE event = 'alarm.step_slow'").toArray(),
    );
    expect(slow).toEqual([]);
  });
});
