// Work a background pass leaves is asked for again no sooner than the background floor: an alarm whose sweep never ends used to ask for the next in 30 s,
// and a pass that always leaves work kept the object busy 70 to 90 times an hour.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Runs } from "@sylo/loop/runs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_FLOOR_MS } from "./object-limits.ts";
import { SweepDesk } from "./sweep-desk.ts";
import { syloStub } from "./sylo.ts";

vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  ALARM_BUDGET_MS: 1500,
  ALARM_STEP_MS: 300,
  ALARM_PASS_MS: 300,
  ALARM_PASS_ROOM_MS: 50,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the alarm after a background pass left work", () => {
  it("is no sooner than the background floor", { timeout: 20_000 }, async () => {
    const name = "alarm floor";
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(SweepDesk.prototype, "alarm").mockImplementation(() => new Promise<void>(() => {}));
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(syloStub(env, name))).toBe(true);
    const next = await runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.getAlarm());
    expect(next).not.toBeNull();
    expect((next ?? 0) - Date.now()).toBeGreaterThan(BACKGROUND_FLOOR_MS - 10_000);
  });

  it("is still soon when a step a person may wait on left work", { timeout: 20_000 }, async () => {
    const name = "alarm floor drive";
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(Runs.prototype, "drive").mockImplementation(() => new Promise<void>(() => {}));
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    expect(await runDurableObjectAlarm(syloStub(env, name))).toBe(true);
    const next = await runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.getAlarm());
    expect(next).not.toBeNull();
    expect((next ?? 0) - Date.now()).toBeLessThan(BACKGROUND_FLOOR_MS / 2);
  });
});
