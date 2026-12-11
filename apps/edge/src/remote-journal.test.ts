// The Remote half of the journal (remote-journal.ts): one item for each run or session for each day, updated and never appended, built from what
// a host reports; and the desk telling its sink as reports arrive. The item store is J2's: here the sink is a list.

import { remoteSource } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { RemoteDayItems, type RemoteJournalItem, type RemoteJournalReport, remoteDayItem } from "./remote-journal.ts";
import { rig, start } from "./test-remote.ts";

const RUN = "r0000000000000001";
const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";
const DAY = "2026-11-04";

function report(overrides: Partial<RemoteJournalReport> = {}): RemoteJournalReport {
  return {
    at: 1_000,
    hostId: "mac-1",
    computer: "Studio Mac",
    run: RUN,
    title: "Fix the failing test",
    folder: "~/Developer/app",
    state: "working",
    ...overrides,
  };
}

describe("remoteDayItem", () => {
  it("makes one item for a unit and a day from the first report: the first line asked, going, and where", () => {
    expect(remoteDayItem(undefined, report(), DAY)).toEqual({
      id: `remote:${RUN}:${DAY}`,
      at: 1_000,
      day: DAY,
      kind: "remote",
      source: { app: "remote", by: "app", computer: report().hostId, session: RUN },
      ask: "Fix the failing test",
      state: "going",
      computer: "Studio Mac",
      folder: "~/Developer/app",
    });
  });

  it("updates the same item as the unit goes on: the ask stays, the last words and the end come in, and a replay changes nothing", () => {
    const first = remoteDayItem(undefined, report(), DAY);
    const waiting = remoteDayItem(first, report({ at: 2_000, state: "waiting", title: "something else" }), DAY);
    expect(waiting).toMatchObject({ id: first.id, ask: "Fix the failing test", state: "waiting", at: 2_000 });
    const ended = remoteDayItem(waiting, report({ at: 3_000, state: "ended", exit: 0, text: "All tests pass now.\n" }), DAY);
    expect(ended).toMatchObject({ state: "done", done: "All tests pass now.", at: 3_000 });
    // An earlier report arriving late is a replay; a later "working" never brings an ended unit back.
    expect(remoteDayItem(ended, report({ at: 2_500, state: "waiting" }), DAY)).toBe(ended);
    expect(remoteDayItem(ended, report({ at: 3_500, state: "working" }), DAY)).toMatchObject({ state: "done", done: "All tests pass now." });
  });

  it("words how a run ended: failed with an exit code, stopped without one, and cuts the ask and the done words to their limits", () => {
    expect(remoteDayItem(undefined, report({ state: "ended", exit: 2 }), DAY).state).toBe("failed");
    expect(remoteDayItem(undefined, report({ state: "ended" }), DAY).state).toBe("stopped");
    const long = remoteDayItem(undefined, report({ title: "a".repeat(400), state: "ended", exit: 0, text: "b".repeat(900) }), DAY);
    expect(Array.from(long.ask ?? "")).toHaveLength(280);
    expect(Array.from(long.done ?? "")).toHaveLength(400);
    expect(long.ask?.endsWith("…")).toBe(true);
  });

  it("names its origin by the one source a Remote unit has, the host's id and the unit's", () => {
    const item = remoteDayItem(
      undefined,
      { at: 1, hostId: "mac-1", session: SESSION, title: "Tidy the styles", folder: "~/Developer/site", state: "waiting" },
      DAY,
    );
    expect(item).toMatchObject({ id: `remote:${SESSION}:${DAY}`, state: "waiting", source: remoteSource("mac-1", SESSION) });
    expect(item).not.toHaveProperty("refs");
    expect(item).not.toHaveProperty("origin");
  });
});

describe("RemoteDayItems", () => {
  it("writes an item when it changes and once for each change, per unit and per day, in the person's day", async () => {
    const written: RemoteJournalItem[] = [];
    const days = new Map([
      [1_000, "2026-11-04"],
      [2_000, "2026-11-04"],
      [90_000_000, "2026-11-05"],
    ]);
    const items = new RemoteDayItems(
      (at) => days.get(at) ?? "2026-11-04",
      (item) => void written.push(item),
    );
    await items.report(report());
    await items.report(report({ at: 2_000 }));
    expect(written.map((each) => each.state)).toEqual(["going"]);
    await items.report(report({ at: 2_000, state: "ended", exit: 0, text: "Done." }));
    expect(written.map((each) => each.state)).toEqual(["going", "done"]);
    // The next day is a new item for the same run.
    await items.report(report({ at: 90_000_000, state: "waiting" }));
    expect(written.at(-1)).toMatchObject({ id: `remote:${RUN}:2026-11-05`, day: "2026-11-05", state: "waiting" });
    items.forget(RUN);
    await items.report(report());
    expect(written.at(-1)).toMatchObject({ id: `remote:${RUN}:2026-11-04`, state: "going" });
  });
});

describe("the desk's report to its journal", () => {
  it("tells the sink where a run is as the host reports it, with the first line asked and the last words", async () => {
    const told: RemoteJournalReport[] = [];
    const r = await rig({ script: [{ say: "working on it" }, { end: 0 }], hostWords: true, journal: { report: (each) => void told.push(each) } });
    const run = await start(r, "rq-1", "Fix the failing test\nthen run it");
    await r.told(await r.fake.tick());
    await r.told(await r.fake.tick());
    expect(told.length).toBeGreaterThan(0);
    expect(
      told.every((each) => each.run === run && each.title === "Fix the failing test" && each.computer === "Test Mac" && each.folder === "~/Developer/app"),
    ).toBe(true);
    expect(told.at(-1)).toMatchObject({ state: "ended", exit: 0 });
  });

  it("does not let a failing sink stop a report", async () => {
    const failures: unknown[] = [];
    const r = await rig({
      script: [{ end: 0 }],
      journal: { report: () => Promise.reject(new Error("the store is away")) },
      onFailed: (error) => void failures.push(error),
    });
    await start(r);
    await r.told(await r.fake.tick());
    await expect.poll(() => failures.length).toBeGreaterThan(0);
  });
});
