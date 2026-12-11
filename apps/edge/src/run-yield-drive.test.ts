// A task that yields its slice is driven again at once, through the one place every ask to drive passes (`Sylo.#driveAt`), end to end in workerd.
// A browser task steps for about 3 minutes and yields; the alarm that launched it is often still open (its drive lingers for other work), and a
// yield that only asked for a fresh storage alarm waited there, doing nothing, until the browser watch's 4-minute stall check drove it (measured:
// 56 s of a 5-minute task). The runs' own `Runs.#close` does what is replayed here on a yield: `driveNext`, else `driveAt(now)`. The object leaves
// `driveNext` out, so the yield joins the open drive when it has `IN_ALARM_ROOM_MS` left, and asks for the next alarm otherwise.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Runs, type RunsHost } from "@sylo/loop/runs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sylo, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

// The runs host the object builds for its tasks, kept as the object hands it over.
const built = vi.hoisted(() => ({ host: undefined as RunsHost<never> | undefined }));
vi.mock("@sylo/loop/runs", async (importOriginal) => {
  const loop = await importOriginal<typeof import("@sylo/loop/runs")>();
  class Capturing extends loop.Runs<never> {
    constructor(host: RunsHost<never>, options?: ConstructorParameters<typeof loop.Runs>[1]) {
      super(host, options);
      // The routines' own runs are made with a host that holds no task keys; the object's are the ones that can ask the devices for one.
      if (host.keyFor !== undefined) {
        built.host = host;
      }
    }
  }
  // biome-ignore lint/style/useNamingConvention: the module's own export, a class, which the mock replaces.
  return { ...loop, Runs: Capturing };
});
// The alarm's slice is two seconds longer than the minute of room work due now needs to join it.
vi.mock("./object-limits.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./object-limits.ts")>()),
  SLICE_MS: 62_000,
  DRIVE_GRACE_MS: 500,
  ALARM_BUDGET_MS: 65_000,
  ALARM_STEP_MS: 6000,
  ALARM_PASS_MS: 15_000,
  ALARM_PASS_ROOM_MS: 50,
  ALARM_AGAIN_MS: 600_000,
}));

const YIELD_AFTER_MS = 150;
const HELD_MS = 700;
const SKEW_MS = 3000;

afterEach(() => {
  vi.restoreAllMocks();
});

/** What `Runs.#close` does when a run yields its slice. */
function yielded(): number {
  const host = built.host;
  if (host === undefined) {
    throw new Error("the object built no runs host");
  }
  const at = Date.now();
  if (host.driveNext === undefined) {
    host.driveAt(host.now());
  } else {
    host.driveNext();
  }
  return at;
}

/**
 * Runs one alarm whose drive is held open by one launch of the runs: at `YIELD_AFTER_MS` that launch yields (as `Runs.#close` would), the drive
 * stays open `HELD_MS` in all. `skew` moves the clock forward when it yields. Returns when each launch began and when the yield was asked.
 */
async function alarmWithYield(
  name: string,
  skew = 0,
): Promise<{ readonly launches: number[]; readonly yieldedAt: number; readonly next: number | null; readonly clock: () => number }> {
  const device = await connect(name);
  await device.open();
  const launches: number[] = [];
  let yieldedAt = 0;
  let offset = 0;
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => now() + offset);
  vi.spyOn(Runs.prototype, "drive").mockImplementation(() => {
    launches.push(Date.now());
    if (launches.length > 1) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        offset = skew;
        yieldedAt = yielded();
      }, YIELD_AFTER_MS);
      setTimeout(resolve, HELD_MS);
    });
  });
  // Cloudflare runs one alarm at a time: an alarm asked for while one runs waits for it to return. The test runtime starts it at once, which
  // would drive the task beside the open alarm and hide the wait this test is about.
  const alarm = Sylo.prototype.alarm;
  let queue: Promise<unknown> = Promise.resolve();
  vi.spyOn(Sylo.prototype, "alarm").mockImplementation(function (this: Sylo, info) {
    const run = queue.then(() => alarm.call(this, info));
    queue = run.catch(() => undefined);
    return run;
  });
  // Set for later, so it runs here, when the test runs it, and not on its own before.
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    await state.storage.setAlarm(now() + 3_600_000);
  });
  expect(await runDurableObjectAlarm(syloStub(env, name))).toBe(true);
  const next = await runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.getAlarm());
  return { launches, yieldedAt, next, clock: now };
}

describe("a task that yields its slice", () => {
  it("is driven again at once inside the alarm that is still open, not by the next alarm", { timeout: 30_000 }, async () => {
    const { launches, yieldedAt } = await alarmWithYield("yield drive room");
    // The alarm's own launch, then the yield's: the second came before the held drive ended, from the yield, not from a later alarm.
    expect(launches.length).toBeGreaterThanOrEqual(2);
    const again = launches[1] ?? Number.POSITIVE_INFINITY;
    expect(again - yieldedAt).toBeLessThan(200);
    expect(again - (launches[0] ?? 0)).toBeLessThan(HELD_MS);
  });

  it("is left to the next alarm when the open drive has under a minute of its slice left, which is asked for now", { timeout: 30_000 }, async () => {
    // The clock is moved on at the yield, so the drive's slice (62 s) has less than a minute left.
    const { launches, next, clock } = await alarmWithYield("yield drive no room", SKEW_MS);
    expect(launches).toHaveLength(1);
    // The next alarm is set for the yield's moment (the clock then), not for the alarm's own 10 minutes: the run does not wait there.
    expect(next).not.toBeNull();
    expect((next ?? Number.POSITIVE_INFINITY) - clock()).toBeLessThan(SKEW_MS + 2000);
  });
});
