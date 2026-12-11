// A turn the alarm starts before its drive step, while a step before the drive still runs, end to end in workerd with a scripted model: its
// tools are given the slice's end, as a turn the drive step starts is, so a box read or a computer started then keeps to it.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlarmSteps } from "./alarm-steps.ts";
import { BoxReads } from "./box/reads.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  // Work that comes due starts inside the alarm with a minute of its slice left, which is not shortened.
  SLICE_MS: 120_000,
  DRIVE_GRACE_MS: 500,
  ALARM_BUDGET_MS: 125_000,
  ALARM_STEP_MS: 6000,
  ALARM_PASS_MS: 15_000,
  ALARM_PASS_ROOM_MS: 50,
  ALARM_AGAIN_MS: 60_000,
}));

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

describe("a turn started before the alarm's drive step", () => {
  it("gives its tools the slice's end while the step before the drive still runs", { timeout: 30_000 }, async () => {
    model.streamFn = scriptedModel([{ text: ["Done."] }]).streamFn;
    const name = "early turn";
    const device = await connect(name);
    await device.open();
    // The first step before the drive hangs past its budget, so the turn starts and ends while it runs.
    let stepEnded = false;
    const run = AlarmSteps.prototype.run;
    vi.spyOn(AlarmSteps.prototype, "run").mockImplementation(function (this: AlarmSteps, step, budgetMs, work, options) {
      if (step !== "calls") {
        return run.call(this, step, budgetMs, work, options);
      }
      return run.call(
        this,
        step,
        budgetMs,
        () =>
          new Promise<void>((resolve) =>
            setTimeout(() => {
              stepEnded = true;
              resolve();
            }, 8000),
          ),
        options,
      );
    });
    // What the turn's box reads were told of the slice, read as its tools were made.
    const ends: { readonly endsAt: number | undefined; readonly inStep: boolean }[] = [];
    const reads = BoxReads.prototype.reads;
    vi.spyOn(BoxReads.prototype, "reads").mockImplementation(function (this: BoxReads, place) {
      if (place.origin === "turn") {
        ends.push({ endsAt: place.sliceEndsAt(), inStep: !stepEnded });
      }
      return reads.call(this, place);
    });
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
    const sentAt = Date.now();
    device.send({ type: "send", clientMessageId: "msg-1", text: "Try it here" });
    await device.until((frame) => frame.type === "ack");
    const set = await runInDurableObject(syloStub(env, name), async (_instance, state) => state.storage.getAlarm());
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, (set ?? 0) - Date.now())));
    const alarm = runDurableObjectAlarm(syloStub(env, name));
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 5000);
    expect(ends.length).toBeGreaterThan(0);
    expect(ends[0]?.inStep).toBe(true);
    expect(ends[0]?.endsAt).toBeGreaterThan(sentAt);
    await alarm;
  });
});
