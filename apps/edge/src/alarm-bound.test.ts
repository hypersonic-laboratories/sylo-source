// An alarm with a step that never ends, end to end in workerd: the runs' drive and the sweep's pass hang for good. The alarm still ends inside
// its budget, names the steps it left, asks for the next alarm, and the object is never reset: its connection stays open and a new connection's
// hello is answered at once. Its limits are shortened here, in proportion.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Runs } from "@sylo/loop/runs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SweepDesk } from "./sweep-desk.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  SLICE_MS: 400,
  DRIVE_GRACE_MS: 100,
  ALARM_BUDGET_MS: 1500,
  ALARM_STEP_MS: 300,
  ALARM_PASS_MS: 300,
  ALARM_PASS_ROOM_MS: 50,
  ALARM_AGAIN_MS: 60_000,
}));

const BUDGET_MS = 1500;
const AGAIN_MS = 60_000;

interface Logged {
  readonly event: string;
  readonly step?: string;
}

/** The object's log lines, as it writes them to the console. */
function watchLog(): Logged[] {
  const logged: Logged[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    if (typeof line === "string" && line.startsWith("{")) {
      logged.push(JSON.parse(line) as Logged);
    }
  });
  return logged;
}

async function runAlarm(name: string): Promise<{ readonly ran: boolean; readonly ms: number; readonly next: number | null }> {
  // Set for later, so it runs here, when the test runs it, and not on its own before.
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  const started = Date.now();
  const ran = await runDurableObjectAlarm(syloStub(env, name));
  const ms = Date.now() - started;
  const next = await runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.getAlarm());
  return { ran, ms, next };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("an alarm with a step that never ends", () => {
  it("ends inside its budget, asks for the next alarm, and leaves the object and its connections up", { timeout: 20_000 }, async () => {
    const name = "alarm bound";
    const device = await connect(name);
    await device.open();
    // Marked in the object's memory: a reset object would come back without it.
    await runInDurableObject(syloStub(env, name), (instance) => {
      (instance as unknown as { marked?: boolean }).marked = true;
    });
    const logged = watchLog();
    const drive = vi.spyOn(Runs.prototype, "drive").mockImplementation(() => new Promise<void>(() => {}));
    const sweep = vi.spyOn(SweepDesk.prototype, "alarm").mockImplementation(() => new Promise<void>(() => {}));

    const first = await runAlarm(name);
    expect(first.ran).toBe(true);
    expect(drive).toHaveBeenCalled();
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(first.ms).toBeLessThan(BUDGET_MS + 1000);
    // Others may overrun budgets this short on a busy machine; the hung two always do.
    expect(logged.filter((line) => line.event === "alarm.step_overran").map((line) => line.step)).toEqual(expect.arrayContaining(["drive", "pass:sweep"]));
    // The next alarm is asked for, as the alarm left work running.
    expect(first.next).not.toBeNull();
    expect((first.next ?? 0) - Date.now()).toBeGreaterThan(AGAIN_MS / 2);

    // The object is the same one: its memory and its connection are as they were, and a new connection is answered at once.
    expect(await runInDurableObject(syloStub(env, name), (instance) => (instance as unknown as { marked?: boolean }).marked)).toBe(true);
    device.send({ type: "ping" });
    await device.until((frame) => frame.type === "pong", 2000);
    const second = await connect(name);
    const helloAt = Date.now();
    second.send({ type: "hello", minor: 0, afterSeq: 0, client: "test/1.0" });
    await second.until((frame) => frame.type === "welcome", 2000);
    expect(Date.now() - helloAt).toBeLessThan(1000);

    // The next alarm drives again beside the drive left running, skips the sweep still going, and ends inside its budget too.
    const again = await runAlarm(name);
    expect(again.ran).toBe(true);
    expect(again.ms).toBeLessThan(BUDGET_MS + 1000);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(drive.mock.calls.length).toBeGreaterThanOrEqual(2);
    // (a pass an earlier alarm left running holds the alarm's passes back: the sweep is deferred, not started beside itself)
    expect(logged.filter((line) => line.event === "alarm.step_skipped" || line.event === "alarm.step_deferred").map((line) => line.step)).toEqual(
      expect.arrayContaining(["pass:sweep"]),
    );
    expect(await runInDurableObject(syloStub(env, name), (instance) => (instance as unknown as { marked?: boolean }).marked)).toBe(true);
  });
});
