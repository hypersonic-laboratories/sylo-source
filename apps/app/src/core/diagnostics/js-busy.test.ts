import { describe, expect, it } from "vitest";
import { type BusyPorts, BusyProfile, busyLines, isBusyLink, waitsForResume } from "./js-busy.ts";

/** A promise's method, named by a constant so the lint takes the stub for what it is. */
const THEN = "then";
const PROMISE = "Promise";

function rig() {
  let clock = 0;
  const stackText = [
    "Error",
    "    at siteOf (address at index.android.bundle:1:10)",
    "    at wrapper (address at index.android.bundle:1:20)",
    "    at hot (address at index.android.bundle:1:30)",
    "    at caller (address at index.android.bundle:1:40)",
  ].join("\n");
  const ports: BusyPorts = { now: () => clock, stack: () => stackText, locate: () => undefined };
  const queued: (() => void)[] = [];
  const target: Record<string, unknown> = {
    setTimeout: (cb: () => void) => queued.push(cb),
    setInterval: (cb: () => void) => queued.push(cb),
    [PROMISE]: { prototype: Object.fromEntries([[THEN, (cb: () => void) => queued.push(cb)]]) },
  };
  const profile = new BusyProfile(ports);
  profile.install(target);
  return { profile, target, queued, advance: (ms: number) => (clock += ms) };
}

describe("BusyProfile", () => {
  it("names the place that scheduled the work and how long it held the thread", () => {
    const { profile, target, queued, advance } = rig();
    profile.start();
    for (let i = 0; i < 3; i += 1) {
      (target.setTimeout as (cb: () => void, ms: number) => void)(() => advance(10), 0);
    }
    for (const cb of queued) {
      cb();
    }
    advance(70);
    const report = profile.stop();
    expect(report.windowMs).toBe(100);
    expect(report.busyMs).toBe(30);
    expect(report.byTime[0]).toMatchObject({ kind: "timeout", calls: 3, ms: 30, maxMs: 10 });
    expect(report.byTime[0]?.site).toContain("hot (@1:30)");
    expect(busyLines(report)[0]).toBe("window 100 ms, callbacks held the thread 30 ms (30%)");
  });

  it("notes nothing, and takes no stack, while no profile runs (an interval is the one thing seen from its making)", () => {
    const { profile, target, queued } = rig();
    let ran = 0;
    (target.setTimeout as (cb: () => void, ms: number) => void)(() => (ran += 1), 0);
    (target.setInterval as (cb: () => void, ms: number) => void)(() => (ran += 1), 1000);
    profile.start();
    for (const cb of queued) {
      cb();
    }
    const report = profile.stop();
    expect(ran).toBe(2);
    expect(report.byTime.map((r) => r.kind)).toEqual(["interval"]);
  });

  it("counts a promise's next step and puts every original back", () => {
    const { profile, target, queued } = rig();
    const original = target.setTimeout;
    const thenWas = (target.Promise as { prototype: { then: unknown } }).prototype.then;
    profile.start();
    Reflect.get((target.Promise as { prototype: object }).prototype, THEN)(() => undefined);
    for (const cb of queued) {
      cb();
    }
    expect(profile.stop().byCalls[0]?.kind).toBe("promise");
    profile.uninstall();
    expect(target.setTimeout).not.toBe(original);
    expect((target.Promise as { prototype: { then: unknown } }).prototype.then).not.toBe(thenWas);
  });
});

/** A fiber as React keeps one, as far as the profile reads it. */
interface Made {
  tag: number;
  flags: number;
  type: unknown;
  alternate: Made | null;
  child: Made | null;
  sibling: Made | null;
}
const fiber = (name: string, flags: number, was: Made | null, child: Made | null = null, sibling: Made | null = null): Made => {
  const type = Object.defineProperty(() => null, "name", { value: name });
  return { tag: 0, flags, type, alternate: was, child, sibling };
};

describe("what React drew", () => {
  const hookOf = (target: Record<string, unknown>) =>
    Reflect.get(target, "__REACT_DEVTOOLS_GLOBAL_HOOK__") as {
      inject(): number;
      onCommitFiberRoot(id: number, root: { current: Made }): void;
      supportsFiber: boolean;
    };

  it("counts the commits and the components that ran, and leaves a subtree React did not touch out", () => {
    const { profile, target, queued, advance } = rig();
    profile.watchCommits(target);
    const hook = hookOf(target);
    expect(hook.supportsFiber).toBe(true);
    expect(hook.inject()).toBe(1);
    // an untouched subtree: the same child as before, whose own mark is from an older commit
    const stale = fiber("Stale", 1, null);
    const kept = fiber("Kept", 0, { ...fiber("Kept", 0, null), child: stale }, stale);
    const row = fiber("Row", 1, fiber("Row", 0, null), null, kept);
    const fresh = fiber("Fresh", 1, null, null, row);
    const list = fiber("List", 1, fiber("List", 0, null), fresh);
    const root: Made = { tag: 3, flags: 0, type: null, alternate: null, child: list, sibling: null };
    profile.start();
    (target.setTimeout as (cb: () => void, ms: number) => void)(() => {
      hook.onCommitFiberRoot(1, { current: root });
      hook.onCommitFiberRoot(1, { current: root });
      advance(40);
    }, 0);
    for (const cb of queued) {
      cb();
    }
    const drawn = profile.stop().drawn;
    expect(drawn?.commits).toBe(2);
    expect(drawn?.ran).toEqual(["List x2", "Row x2", "+Fresh x2"]);
    expect(drawn?.longest).toMatchObject([{ ms: 40, commits: 2, ran: ["List x2", "Row x2", "+Fresh x2"], began: ["List x2"] }]);
    expect(drawn?.longest[0]?.site).toContain("hot (@1:30)");
    expect(busyLines(profile.stop()).some((line) => line.startsWith("React committed"))).toBe(true);
  });

  it("says nothing of React where it was not watched, counts nothing while no profile runs, and leaves another hook alone", () => {
    const { profile, target } = rig();
    expect(profile.stop().drawn).toBeUndefined();
    profile.watchCommits(target);
    hookOf(target).onCommitFiberRoot(1, { current: fiber("App", 1, null) });
    profile.start();
    expect(profile.stop().drawn).toMatchObject({ commits: 0, ran: [] });
    const taken = { theirs: true };
    const other = rig();
    other.target.__REACT_DEVTOOLS_GLOBAL_HOOK__ = taken;
    other.profile.watchCommits(other.target);
    expect(other.target.__REACT_DEVTOOLS_GLOBAL_HOOK__).toBe(taken);
  });
});

describe("the busy link", () => {
  it("waits for a return from the background when it says so", () => {
    expect(waitsForResume("sylo-dev://busy?resume")).toBe(true);
    expect(waitsForResume("sylo-dev://busy?x&resume")).toBe(true);
    expect(waitsForResume("sylo-dev://busy")).toBe(false);
    expect(waitsForResume("sylo-dev://busy?resumed")).toBe(false);
    expect(isBusyLink("sylo-dev://busy?resume")).toBe(true);
  });

  it("is the dev scheme's busy and nothing else", () => {
    expect(isBusyLink("sylo-dev://busy")).toBe(true);
    expect(isBusyLink("sylo-dev://busy/")).toBe(true);
    expect(isBusyLink("sylo-dev://settings/developer")).toBe(false);
    expect(isBusyLink("sylo-dev://busybody")).toBe(false);
    expect(isBusyLink(null)).toBe(false);
  });
});
