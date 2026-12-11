// When a pod app's functions run without a screen (spec A.2.4): an interval maps to the times a signed routine carries (30 minutes the floor, 48 times), a grant with `background`
// drafts one card for each entry, and the awake schedules run what is due only while a connection is open and the person allowed `background`.
import { appManifest } from "@sylo/bundle/manifest";
import { describe, expect, it, vi } from "vitest";
import type { AppRuns } from "./runs.ts";
import { AppSchedules, entryDue, intervalMinutes, MAX_STARTS_A_TICK, nextDue, routineTimes } from "./triggers.ts";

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
    capabilities: [
      { api: "net", why: "Read", origins: ["https://api.example.com"] },
      { api: "background", why: "Refresh" },
    ],
    server: {
      entry: "server/index.js",
      functions: ["refresh", "daily", "fast"],
      schedule: [
        { run: "refresh", every: "30m" },
        { run: "daily", at: ["08:00", "20:30"], days: [1, 2, 3, 4, 5] },
        { run: "fast", every: "15m" },
      ],
    },
  },
});
const MINUTE_MS = 60_000;
const schedule = manifest.app.server?.schedule ?? [];

describe("the signed form of a schedule", () => {
  it("maps 30 minutes to 48 times, an hour to 24, and refuses 15 minutes", () => {
    expect(routineTimes(schedule[0] as never, "Europe/Lisbon")?.at).toHaveLength(48);
    expect(routineTimes({ run: "x", every: "1h" }, "UTC")?.at).toEqual(Array.from({ length: 24 }, (_, n) => n * 60));
    expect(routineTimes(schedule[2] as never, "UTC")).toBeUndefined();
  });

  it("copies the times and weekdays of an `at` entry", () => {
    expect(routineTimes(schedule[1] as never, "UTC")).toEqual({ tz: "UTC", at: [480, 1230], days: [1, 2, 3, 4, 5] });
  });
});

describe("when an entry is due", () => {
  const now = Date.UTC(2026, 10, 11, 12, 0, 0);
  it("is due an interval after the last run, or at once when it never ran", () => {
    expect(intervalMinutes(schedule[0] as never)).toBe(30);
    expect(entryDue(schedule[0] as never, undefined, now, "UTC")).toBe(true);
    expect(entryDue(schedule[0] as never, now - 29 * 60_000, now, "UTC")).toBe(false);
    expect(entryDue(schedule[0] as never, now - 31 * 60_000, now, "UTC")).toBe(true);
    expect(nextDue(schedule[0] as never, now - 10 * 60_000, now, "UTC")).toBe(now + 20 * 60_000);
  });

  it("is due once a scheduled time has passed that no run covers, in the person's zone and on the named days", () => {
    // 2026-11-11 is a Wednesday: 08:00 UTC passed four hours ago.
    expect(entryDue(schedule[1] as never, undefined, now, "UTC")).toBe(true);
    expect(entryDue(schedule[1] as never, now - 60_000, now, "UTC")).toBe(false);
    // In Tokyo it is 21:00 and 20:30 has passed, 08:00 more than a day ago.
    expect(entryDue(schedule[1] as never, now - 2 * 3_600_000, now, "Asia/Tokyo")).toBe(true);
    // On a Saturday a weekday entry has no time of its own: it is due only for Friday's last time, and not once a run has covered it.
    const saturday = Date.UTC(2026, 10, 14, 12, 0, 0);
    expect(entryDue(schedule[1] as never, Date.UTC(2026, 10, 13, 21, 0), saturday, "UTC")).toBe(false);
    expect(nextDue(schedule[1] as never, Date.UTC(2026, 10, 13, 21, 0), saturday, "UTC")).toBe(Date.UTC(2026, 10, 16, 8, 0));
    expect(nextDue(schedule[1] as never, now, now, "UTC")).toBe(Date.UTC(2026, 10, 11, 20, 30));
  });
});

describe("the awake schedules", () => {
  function rig(options: { connected?: boolean; granted?: string[] } = {}) {
    const start = vi.fn(async () => ({ ok: true as const, result: null }));
    const runs = { start, lastRun: () => undefined, busy: () => false } as unknown as AppRuns;
    const wake = vi.fn();
    const schedules = new AppSchedules({
      runs,
      apps: () => [{ id: "usage", app: manifest.app, granted: options.granted ?? ["net", "background"] }],
      connected: () => options.connected ?? true,
      zone: () => "UTC",
      now: () => Date.UTC(2026, 10, 11, 12, 0, 0),
      wakeAt: wake,
    });
    return { schedules, start, wake };
  }

  it("runs what is due while a connection is open, and asks for the alarm of what comes next", async () => {
    const r = rig();
    await r.schedules.tick();
    expect(r.start.mock.calls.map((args) => (args as unknown as [{ fn: string }])[0].fn)).toEqual(["refresh", "daily", "fast"]);
    expect(r.wake).toHaveBeenCalled();
  });

  it("runs nothing with no connection, and nothing for an app not allowed background", async () => {
    const none = rig({ connected: false });
    await none.schedules.tick();
    const denied = rig({ granted: ["net"] });
    await denied.schedules.tick();
    expect(none.start).not.toHaveBeenCalled();
    expect(denied.start).not.toHaveBeenCalled();
  });

  it("reads the registry once and starts at most two apps a tick, serving the rest on the next ticks", async () => {
    const one = appManifest.parse({
      ...manifest,
      app: { ...manifest.app, server: { entry: "server/index.js", functions: ["refresh"], schedule: [{ run: "refresh", every: "30m" }] } },
    });
    const twelve = Array.from({ length: 12 }, (_, n) => ({ id: `app-${n}`, app: one.app, granted: ["background"] }));
    const start = vi.fn(async () => ({ ok: true as const, result: null }));
    const runs = { start, lastRun: () => undefined, busy: () => false } as unknown as AppRuns;
    const read = vi.fn(() => twelve);
    const wake = vi.fn();
    const now = Date.UTC(2026, 10, 11, 12, 0, 0);
    const schedules = new AppSchedules({ runs, apps: read, connected: () => true, zone: () => "UTC", now: () => now, wakeAt: wake });
    await schedules.tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(MAX_STARTS_A_TICK);
    expect(wake).toHaveBeenCalledWith(now + MINUTE_MS);
    for (let tick = 2; tick <= 6; tick += 1) {
      await schedules.tick();
      expect(read).toHaveBeenCalledTimes(tick);
      expect(start).toHaveBeenCalledTimes(tick * MAX_STARTS_A_TICK);
    }
    const ids = start.mock.calls.map((args) => (args as unknown as [{ app: string }])[0].app);
    expect(new Set(ids).size).toBe(12);
  });
});
