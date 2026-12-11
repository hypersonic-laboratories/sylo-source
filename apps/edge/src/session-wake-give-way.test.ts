// A coding session's wake that comes due while the alarm runs its background passes, end to end in workerd. The wake asks for the drive as a turn does: the pass gives
// way and the alarm returns, so the next alarm starts the wake's turn at once, not once the pass has run its course. Limits are shortened here, in proportion, as in
// `alarm-give-way.test.ts`.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { Turns } from "@sylo/loop/chats";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteLanesHost } from "./remote-lanes.ts";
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

// The object's host for its coding sessions' lanes, kept as the object builds it: the test asks for a wake through it, as `RemoteLanes` does when a session finishes.
const lanes = vi.hoisted(() => ({ hosts: [] as RemoteLanesHost[] }));
vi.mock("./remote-lanes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./remote-lanes.ts")>();
  class Kept extends original.RemoteLanes {
    constructor(host: RemoteLanesHost) {
      super(host);
      lanes.hosts.push(host);
    }
  }
  // biome-ignore lint/style/useNamingConvention: the module's own export, a class, which the mock replaces.
  return { ...original, RemoteLanes: Kept };
});

/** How long a pass runs here: a long pass, in proportion to the minutes one may take. */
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

function laneHost(): RemoteLanesHost {
  const host = lanes.hosts.at(-1);
  if (host === undefined) {
    throw new Error("the object built no lanes");
  }
  return host;
}

afterEach(() => {
  vi.restoreAllMocks();
  lanes.hosts.length = 0;
});

/** Runs the alarm while a long pass holds it, and resolves once that pass has begun, with the alarm's end and the drives seen so far. */
async function inPasses(name: string): Promise<{ readonly alarm: Promise<number>; readonly drives: number[] }> {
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
  const alarm = runDurableObjectAlarm(syloStub(env, name)).then((ran) => {
    expect(ran).toBe(true);
    return Date.now();
  });
  await vi.waitFor(() => expect(sweep).toHaveBeenCalled(), { timeout: 5000, interval: 20 });
  return { alarm, drives };
}

describe("a coding session's wake while the alarm is busy", () => {
  it("that is offered during the passes: the pass gives way, and the next alarm drives the wake's turn at once", { timeout: 30_000 }, async () => {
    const name = "wake gives way";
    const device = await connect(name);
    await device.open();
    const logged = watchLog();
    const { alarm, drives } = await inPasses(name);
    const before = drives.length;
    const wokeAt = Date.now();
    await runInDurableObject(syloStub(env, name), async () => {
      laneHost().wakeNow?.();
    });
    const returnedAt = await alarm;
    expect(returnedAt - wokeAt).toBeLessThan(PASS_MS / 2);
    expect(logged.filter((line) => line.event === "alarm.step_gave_way").map((line) => line.step)).toEqual(["pass:sweep"]);
    await vi.waitFor(() => expect(drives.length).toBeGreaterThan(before), { timeout: PASS_MS / 2, interval: 20 });
    expect((drives[before] ?? Number.POSITIVE_INFINITY) - wokeAt).toBeLessThan(PASS_MS / 2);
  });

  it("whose fold falls due during the passes: the pass gives way then, not when it has run its course", { timeout: 30_000 }, async () => {
    const name = "fold gives way";
    const device = await connect(name);
    await device.open();
    const logged = watchLog();
    const { alarm, drives } = await inPasses(name);
    const before = drives.length;
    const due = Date.now() + 1000;
    await runInDurableObject(syloStub(env, name), async () => {
      laneHost().wakeAt?.(due);
    });
    const returnedAt = await alarm;
    expect(returnedAt).toBeGreaterThanOrEqual(due);
    expect(returnedAt - due).toBeLessThan(PASS_MS / 2);
    expect(logged.filter((line) => line.event === "alarm.step_gave_way").map((line) => line.step)).toEqual(["pass:sweep"]);
    await vi.waitFor(() => expect(drives.length).toBeGreaterThan(before), { timeout: PASS_MS / 2, interval: 20 });
  });
});
