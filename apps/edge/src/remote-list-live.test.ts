// A run that goes keeps its place on a device's list across a Mac's restart. The Mac, back, tells every run it still holds once more as if it had met it for the first time;
// that is no activity, so each run keeps the time of its real last one, and a list cut at its length drops what is gone before it drops a run that goes.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { cutList, type RemoteState } from "./remote.ts";
import { HOST, rig, start } from "./test-remote.ts";

const HOUR = 3_600_000;
const sessions = (frame: ServerFrame) => (frame as Extract<ServerFrame, { type: "remote_sessions" }>).sessions;

describe("a run across the Mac's restart", () => {
  it("keeps the time of its last activity when the Mac says the same state at the same place again, and takes a real change as news", async () => {
    const r = await rig({});
    const run = await start(r);
    const t0 = r.now;
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "waiting", cursor: 4 });
    const heard = sessions(await r.ask({ type: "remote_list", requestId: "rq-l1" })).find((each) => each.runId === run);
    expect(heard).toMatchObject({ state: "waiting", at: t0 });
    // the Mac restarts three hours later and tells the run again, unchanged
    r.now = t0 + 3 * HOUR;
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "waiting", cursor: 4 });
    const again = sessions(await r.ask({ type: "remote_list", requestId: "rq-l2" })).find((each) => each.runId === run);
    expect(again?.at).toBe(t0);
    // new output is activity
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "waiting", cursor: 5 });
    const moved = sessions(await r.ask({ type: "remote_list", requestId: "rq-l3" })).find((each) => each.runId === run);
    expect(moved?.at).toBe(t0 + 3 * HOUR);
    // and so is a changed state
    r.now = t0 + 4 * HOUR;
    await r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working", cursor: 5 });
    const worked = sessions(await r.ask({ type: "remote_list", requestId: "rq-l4" })).find((each) => each.runId === run);
    expect(worked).toMatchObject({ state: "working", at: t0 + 4 * HOUR });
  });
});

describe("a list cut at its length", () => {
  const row = (id: string, state: RemoteState, at: number, run = true) => ({ id, ...(run ? { run: id } : {}), state, at });

  it("keeps every run that has not ended before runs that are over or sessions of the person's own, however much newer those are", () => {
    const over = Array.from({ length: 60 }, (_, index) => row(`over-${index}`, "ended", 10_000 - index));
    const own = Array.from({ length: 10 }, (_, index) => row(`own-${index}`, "waiting", 9_000 - index, false));
    const live = [row("live-a", "waiting", 5), row("live-b", "working", 4), row("live-c", "asking", 3)];
    const all = [...over, ...own, ...live].sort((a, b) => b.at - a.at);
    const cut = cutList(all);
    expect(cut).toHaveLength(50);
    expect(cut.map((each) => each.id)).toEqual(expect.arrayContaining(["live-a", "live-b", "live-c"]));
    // the newest of the rest fill the places, and the order stays newest first
    expect(cut.slice(0, 3).map((each) => each.id)).toEqual(["over-0", "over-1", "over-2"]);
    expect(cut.map((each) => each.at)).toEqual([...cut.map((each) => each.at)].sort((a, b) => b - a));
  });

  it("keeps a session of the person's own that still goes, however quiet, before newer ones that are over", () => {
    const over = Array.from({ length: 60 }, (_, index) => row(`over-${index}`, "ended", 10_000 - index, false));
    const quiet = row("quiet", "waiting", 1, false);
    const cut = cutList([...over, quiet]);
    expect(cut).toHaveLength(50);
    expect(cut.map((each) => each.id)).toContain("quiet");
    expect(cut.at(-1)?.id).toBe("quiet");
  });

  it("is the list itself when it fits", () => {
    const few = [row("a", "ended", 3), row("b", "waiting", 2)];
    expect(cutList(few)).toEqual(few);
  });
});
