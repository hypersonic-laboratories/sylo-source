// Who may start a run of a pod app's server code (spec A.2.3; invariants 16 and 21): the lab mode, an installed app that names the function, and exactly one ground, an open
// connection or an occurrence being served for this app and function. Nothing else reaches the sandbox; the stub counts how often it is asked.
import { appManifest } from "@sylo/bundle/manifest";
import { routineTimes, type ScheduleEntry, type SignedSchedule } from "@sylo/bundle/schedule";
import { describe, expect, it, vi } from "vitest";
import type { AppReply, InstalledApp } from "./calls.ts";
import { AppRuns, RUNS_PER_APP, type RunsHost, SIGNED_RUNS_A_DAY } from "./runs.ts";
import type { ServerJob, ServerSandbox } from "./server-sandbox.ts";
import { MapKv } from "./test-rig.ts";
import { AppSchedules } from "./triggers.ts";

const signal = new AbortController().signal;

const manifest = appManifest.parse({
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Limits",
  description: "Shows limits.",
  by: "Me",
  can: ["Read"],
  cannot: ["Write"],
  app: {
    view: "view/index.html",
    capabilities: [{ api: "background", why: "Refresh" }],
    server: {
      entry: "server/index.js",
      functions: ["refresh", "daily"],
      schedule: [
        { run: "refresh", every: "30m" },
        { run: "daily", at: ["08:00", "08:05"] },
      ],
    },
  },
});

const scheduled = (schedule: readonly ScheduleEntry[] | undefined) =>
  schedule === undefined ? manifest : appManifest.parse({ ...manifest, app: { ...manifest.app, server: { ...manifest.app.server, schedule } } });

/** The manifest's interval entry, and the times a routine of it is signed for. */
const Every = { run: "refresh", every: "30m" } as const;
const EveryTimes = routineTimes(Every, "UTC");

interface RigState {
  offered: boolean;
  connected: boolean;
  occurrence: { app: string; run: string; schedule?: SignedSchedule | undefined } | undefined;
  hang: boolean;
  now: number;
  methods: string[];
  /** The app's schedule in place of the manifest's. */
  schedule?: readonly ScheduleEntry[];
}

function rig(overrides: Partial<RigState> = {}) {
  const state: RigState = {
    now: 1_800_000_000_000,
    offered: true,
    connected: true,
    occurrence: undefined,
    hang: false,
    methods: [],
    ...overrides,
  };
  const releases: (() => void)[] = [];
  const dispatch = vi.fn(
    async (_run: string, _call: string, _app: string, _method: string, _args: Readonly<Record<string, unknown>>, _signal: AbortSignal): Promise<AppReply> => ({
      ok: true,
      result: null,
    }),
  );
  const log = vi.fn();
  const run = vi.fn(async (job: ServerJob) => {
    for (const method of state.methods) {
      await job.call(method, {});
    }
    if (state.hang) {
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
    }
    return { ok: true as const, result: { done: 1 }, calls: 0, fetches: 0 };
  });
  const sandbox: ServerSandbox = { run };
  const host: RunsHost = {
    offered: () => state.offered,
    installed: (app): InstalledApp | undefined => (app === "usage" ? { version: 1, title: "Usage", manifest: scheduled(state.schedule) } : undefined),
    code: () => ({ hash: "a".repeat(64), modules: { "index.js": "export function refresh() {}" } }),
    connected: () => state.connected,
    occurrence: () => state.occurrence,
    sandbox: () => sandbox,
    dispatch,
    kv: new MapKv(),
    now: () => state.now,
    log,
  };
  return {
    host,
    runs: new AppRuns(host),
    run,
    dispatch,
    log,
    state,
    release: () => {
      for (const resolve of releases.splice(0)) {
        resolve();
      }
    },
  };
}

const start = (r: ReturnType<typeof rig>, who: Parameters<AppRuns["start"]>[0]["who"], fn = "refresh", app = "usage") => r.runs.start({ app, fn, who, signal });

describe("who may start a run", () => {
  it("runs for an open connection", async () => {
    const r = rig();
    expect(await start(r, { kind: "schedule", entry: Every })).toEqual({ ok: true, result: { done: 1 } });
    expect(await start(r, { kind: "view" })).toEqual({ ok: true, result: { done: 1 } });
    expect(r.run).toHaveBeenCalledTimes(2);
  });

  it("is refused with no connection and no occurrence, before the sandbox is asked", async () => {
    const r = rig({ connected: false });
    expect(await start(r, { kind: "schedule", entry: Every })).toEqual({ ok: false, code: "not_now" });
    expect(await start(r, { kind: "view" })).toEqual({ ok: false, code: "not_now" });
    expect(await start(r, { kind: "routine", routine: "r1" })).toEqual({ ok: false, code: "not_now" });
    expect(r.run).not.toHaveBeenCalled();
  });

  it("runs for a served occurrence that names exactly this app and function, with no connection", async () => {
    const r = rig({ connected: false, occurrence: { app: "usage", run: "refresh" } });
    expect((await start(r, { kind: "routine", routine: "r1" })).ok).toBe(true);
    r.state.occurrence = { app: "usage", run: "other" };
    expect(await start(r, { kind: "routine", routine: "r1" })).toEqual({ ok: false, code: "not_now" });
    r.state.occurrence = { app: "ghost", run: "refresh" };
    expect(await start(r, { kind: "routine", routine: "r1" })).toEqual({ ok: false, code: "not_now" });
    expect(r.run).toHaveBeenCalledTimes(1);
  });

  it("is refused outside lab, for an app not installed, and for a function the manifest does not list", async () => {
    const r = rig();
    expect(await start(r, { kind: "view" }, "nope")).toEqual({ ok: false, code: "not_found" });
    expect(await start(r, { kind: "view" }, "refresh", "ghost")).toEqual({ ok: false, code: "not_found" });
    r.state.offered = false;
    expect(await start(r, { kind: "view" })).toEqual({ ok: false, code: "not_available" });
    expect(r.run).not.toHaveBeenCalled();
  });

  it("holds an app to two runs at once and says busy for the next", async () => {
    const r = rig({ hang: true });
    const pending = Array.from({ length: RUNS_PER_APP }, () => start(r, { kind: "view" }));
    await Promise.resolve();
    expect(r.runs.busy("usage")).toBe(true);
    expect(await start(r, { kind: "view" })).toEqual({ ok: false, code: "busy" });
    // Every run it started ends before the test does: nothing is left pending at teardown.
    r.release();
    expect((await Promise.all(pending)).every((reply) => reply.ok)).toBe(true);
  });

  it("gives each call of a run an id of its own, counts them and the refusals by code in its log line", async () => {
    const r = rig({ methods: ["host.fetch", "host.fetch", "kv.get"] });
    r.dispatch.mockImplementation(async (_run, _call, _app, method) => (method === "host.fetch" ? { ok: false, code: "no_host" } : { ok: true, result: null }));
    await start(r, { kind: "view" });
    const ids = r.dispatch.mock.calls.map((each) => each[1]);
    expect(new Set(ids).size).toBe(3);
    expect(new Set(r.dispatch.mock.calls.map((each) => each[0])).size).toBe(1);
    expect(r.log).toHaveBeenCalledWith("podapp.run", expect.objectContaining({ calls: 3, refused: "no_host:2" }));
  });

  it("records each run without its words", async () => {
    const r = rig();
    await start(r, { kind: "view" });
    expect(r.runs.history("usage")).toEqual([{ at: 1_800_000_000_000, trigger: "view", fn: "refresh", outcome: "ok", ms: 0, fetches: 0 }]);
    expect(r.runs.lastRun("usage", "refresh")).toBe(1_800_000_000_000);
  });
});

describe("how often a schedule may run", () => {
  const Minute = 60_000;

  it("keeps a signed run to 30 minutes after the last and an awake one to 15", async () => {
    const r = rig({ occurrence: { app: "usage", run: "refresh", schedule: EveryTimes } });
    expect((await start(r, { kind: "routine", routine: "r1" })).ok).toBe(true);
    r.state.now += 20 * Minute;
    expect(await start(r, { kind: "routine", routine: "r1" })).toEqual({ ok: false, code: "busy" });
    r.state.now += 10 * Minute;
    expect((await start(r, { kind: "routine", routine: "r1" })).ok).toBe(true);
    expect((await start(r, { kind: "schedule", entry: Every })).ok).toBe(true);
    r.state.now += 10 * Minute;
    expect(await start(r, { kind: "schedule", entry: Every })).toEqual({ ok: false, code: "busy" });
    r.state.now += 5 * Minute;
    expect((await start(r, { kind: "schedule", entry: Every })).ok).toBe(true);
  });

  it("spends at most 48 signed runs of an app in a day, the count surviving a new desk, and gives the day back at midnight", async () => {
    const Day = 86_400_000;
    const r = rig({ occurrence: { app: "usage", run: "refresh", schedule: EveryTimes } });
    r.state.now = Math.floor(r.state.now / Day) * Day + Minute;
    let runs = r.runs;
    for (let n = 0; n < SIGNED_RUNS_A_DAY; n += 1) {
      expect((await start({ ...r, runs }, { kind: "routine", routine: "r1" })).ok).toBe(true);
      r.state.now += 28 * Minute;
      // A reset of the object keeps the count: the desk is made again over the same store.
      runs = new AppRuns(r.host);
    }
    expect(await start({ ...r, runs }, { kind: "routine", routine: "r1" })).toEqual({ ok: false, code: "busy" });
    r.state.now = (Math.floor(r.state.now / Day) + 1) * Day + Minute;
    expect((await start({ ...r, runs }, { kind: "routine", routine: "r1" })).ok).toBe(true);
  });

  it("keeps no gap between runs of an entry that names times of day, only of an interval", async () => {
    const r = rig({ occurrence: { app: "usage", run: "daily" } });
    expect((await start(r, { kind: "routine", routine: "r1" }, "daily")).ok).toBe(true);
    r.state.now += 5 * 60_000;
    expect((await start(r, { kind: "routine", routine: "r1" }, "daily")).ok).toBe(true);
  });

  // One function on an interval and at a time of day, in either order: the gap is the interval's, between its own runs.
  const At = { run: "refresh", at: ["08:10"] };
  const Both = [
    { order: "the interval first", schedule: [Every, At] },
    { order: "the time of day first", schedule: [At, Every] },
  ] as const;

  it.each(Both)("runs a signed time of day soon after an interval's run, and the interval's next on time, with $order", async ({ schedule }) => {
    const r = rig({ connected: false, schedule });
    const served = async (entry: ScheduleEntry) => {
      r.state.occurrence = { app: "usage", run: "refresh", schedule: routineTimes(entry, "UTC") };
      return (await start(r, { kind: "routine", routine: "at" in entry ? "r-at" : "r-every" })).ok;
    };
    expect(await served(Every)).toBe(true);
    r.state.now += 10 * Minute;
    expect(await served(At)).toBe(true);
    r.state.now += 10 * Minute;
    expect(await served(Every)).toBe(false);
    r.state.now += 10 * Minute;
    expect(await served(Every)).toBe(true);
  });

  it.each(Both)("runs a time of day at its time while a screen is open, soon after an interval's run, with $order", async ({ schedule }) => {
    const r = rig({ schedule });
    r.state.now = Date.UTC(2026, 10, 11, 8, 0, 0);
    const installed = r.host.installed("usage");
    const schedules = new AppSchedules({
      runs: r.runs,
      apps: () => (installed === undefined ? [] : [{ id: "usage", app: installed.manifest.app, granted: ["background"] }]),
      connected: () => true,
      zone: () => "UTC",
      now: () => r.state.now,
      wakeAt: () => undefined,
    });
    const ranAt = () => r.runs.history("usage").map((each) => new Date(each.at).toISOString().slice(11, 16));
    await schedules.tick();
    r.state.now += 10 * Minute;
    await schedules.tick();
    expect(ranAt()).toEqual(["08:00", "08:10"]);
  });
});
