// A message that comes while the alarm runs its background passes, end to end in workerd. The passes come after the drive, and a pass may
// run for minutes (the feed's run, an article): the person's turn never waits for them. The pass gives way, the alarm returns, and the next
// alarm starts the turn at once. Limits are shortened here, in proportion.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Turns } from "@sylo/loop/chats";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SweepDesk } from "./sweep-desk.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  SLICE_MS: 20_000,
  DRIVE_GRACE_MS: 500,
  ALARM_BUDGET_MS: 25_000,
  ALARM_STEP_MS: 2000,
  ALARM_PASS_MS: 15_000,
  ALARM_PASS_ROOM_MS: 50,
  ALARM_AGAIN_MS: 60_000,
}));

/** How long a pass runs here: a long pass, in proportion to the four minutes one may take. */
const PASS_MS = 8000;

interface Logged {
  readonly event: string;
  readonly step?: string;
}

function watchLog(): Logged[] {
  const logged: Logged[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    if (typeof line === "string" && line.startsWith("{")) {
      logged.push(JSON.parse(line) as Logged);
    }
  });
  return logged;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a message while the alarm runs its passes", () => {
  it("starts its turn at once: the pass gives way and the alarm returns", { timeout: 30_000 }, async () => {
    const name = "passes give way";
    const device = await connect(name);
    await device.open();
    const logged = watchLog();
    // When each drive of the turns began; the turn itself is not what this measures.
    const drives: number[] = [];
    vi.spyOn(Turns.prototype, "drive").mockImplementation(async () => {
      drives.push(Date.now());
    });
    const sweep = vi.spyOn(SweepDesk.prototype, "alarm").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, PASS_MS));
    });

    // Set for later, so it runs here, when the test runs it, and not on its own before.
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    let returnedAt = 0;
    const alarm = runDurableObjectAlarm(syloStub(env, name)).then((ran) => {
      returnedAt = Date.now();
      return ran;
    });
    // Polled from the test's own context: the device's socket is not the object's to write to.
    await vi.waitFor(() => expect(sweep).toHaveBeenCalled(), { timeout: 5000, interval: 20 });
    const before = drives.length;
    const sentAt = Date.now();
    device.send({ type: "send", clientMessageId: "msg-1", text: "Why did it get timed out?" });
    await device.until((frame) => frame.type === "ack");
    expect(await alarm).toBe(true);
    // The alarm returned once the message's batch closed, not once the pass had run its course.
    expect(returnedAt - sentAt).toBeLessThan(PASS_MS / 2);
    expect(logged.filter((line) => line.event === "alarm.step_gave_way").map((line) => line.step)).toEqual(["pass:sweep"]);
    // The next alarm, which the turn asked for, comes due as the batch closes and drives it beside the pass still running.
    await vi.waitFor(() => expect(drives.length).toBeGreaterThan(before), { timeout: PASS_MS / 2, interval: 20 });
    expect((drives[before] ?? Number.POSITIVE_INFINITY) - sentAt).toBeLessThan(PASS_MS / 2);
  });
});
