import { describe, expect, it, vi } from "vitest";
import { LOCK_IDLE_MS } from "./lock-rules";
import { type CheckResult, type LockCustody, type LockedEntry, LockSession } from "./lock-session";

const entry: LockedEntry = { id: "f1", kind: "file", name: "passport.pdf", size: 10, at: 1 };

function rig(over: Partial<LockCustody> = {}) {
  let now = 0;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const custody = {
    hasCheck: () => true,
    hasPassword: () => true,
    check: vi.fn(async (): Promise<CheckResult> => "passed"),
    tryPassword: vi.fn(async () => ({ kind: "ok" as const })),
    entries: vi.fn(async () => [entry]),
    drop: vi.fn(),
    ...over,
  } satisfies LockCustody;
  const dropRenders = vi.fn();
  const lock = new LockSession(custody, {
    now: () => now,
    later: (run, ms) => {
      const t = { at: now + ms, run, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    changed: () => undefined,
    dropRenders,
  });
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers) if (t.live && t.at <= now) (t.live = false), t.run();
  };
  return { lock, custody, dropRenders, advance };
}

describe("the list after a write", () => {
  it("is read again while open, so what a write changed is listed without opening Locked again", async () => {
    const added: LockedEntry = { id: "f2", kind: "file", name: "B.txt", size: 20, at: 2 };
    let held: readonly LockedEntry[] = [entry];
    const { lock, custody } = rig({ entries: vi.fn(async () => held) });
    await lock.open();
    held = [entry, added];
    await lock.reread();
    expect(lock.entries).toEqual([entry, added]);
    expect(custody.entries).toHaveBeenCalledTimes(2);
  });
  it("reads nothing while closed, and an answer that comes after a relock lists nothing", async () => {
    let release: () => void = () => undefined;
    let second = false;
    const entries = vi.fn(async (): Promise<readonly LockedEntry[]> => {
      if (!second) return [entry];
      return new Promise((resolve) => {
        release = () => resolve([entry]);
      });
    });
    const { lock, custody } = rig({ entries });
    await lock.reread();
    expect(custody.entries).not.toHaveBeenCalled();
    await lock.open();
    second = true;
    const reading = lock.reread();
    lock.relock();
    release();
    await reading;
    expect(lock.entries).toEqual([]);
  });
});

describe("a tap never opens Locked", () => {
  it("is closed after entering and shows nothing; only a passed check opens it", async () => {
    const { lock, custody } = rig();

    expect(lock.phase).toBe("closed");
    expect(lock.entries).toEqual([]);
    expect(custody.check).not.toHaveBeenCalled();
    await lock.open();
    expect(lock.phase).toBe("open");
    expect(lock.entries).toEqual([entry]);
  });
  it("a cancelled or failed check stays closed and reads nothing", async () => {
    for (const result of ["cancelled", "failed"] as const) {
      const { lock, custody } = rig({ check: async () => result });
      await lock.open();
      expect(lock.phase).toBe("closed");
      expect(lock.why).toBe(result);
      expect(custody.entries).not.toHaveBeenCalled();
    }
  });
  it("a device that has no copy and could not get one says so, never a silent tap", async () => {
    for (const result of ["missing", "unreadable"] as const) {
      const { lock } = rig({ check: async () => result });
      await lock.open();
      expect(lock.phase).toBe("closed");
      expect(lock.why).toBe(result);
    }
  });
  it("a device with no check never asks one", async () => {
    const { lock, custody } = rig({ hasCheck: () => false });
    await lock.open();
    expect(custody.check).not.toHaveBeenCalled();
    expect(lock.phase).toBe("closed");
  });
});

describe("relock", () => {
  const opened = async () => {
    const r = rig();
    await r.lock.open();
    return r;
  };
  it("leaving the view drops the secret, the entries and the renders", async () => {
    const { lock, custody, dropRenders } = await opened();
    lock.leave();
    expect(lock.phase).toBe("closed");
    expect(lock.entries).toEqual([]);
    expect(custody.drop).toHaveBeenCalled();
    expect(dropRenders).toHaveBeenCalled();
  });
  it("the app in the background relocks; a system sheet (inactive) does not", async () => {
    const { lock } = await opened();
    lock.appState("inactive");
    expect(lock.phase).toBe("open");
    lock.appState("background");
    expect(lock.phase).toBe("closed");
  });
  it("5 minutes with no touch relock, and a touch starts the time again", async () => {
    const { lock, advance } = await opened();
    advance(LOCK_IDLE_MS - 1000);
    lock.touch();
    advance(LOCK_IDLE_MS - 1000);
    expect(lock.phase).toBe("open");
    advance(1000);
    expect(lock.phase).toBe("closed");
  });
  it("a check that answers after a relock opens nothing and drops what it made", async () => {
    let finish: (v: CheckResult) => void = () => undefined;
    const { lock, custody } = rig({ check: () => new Promise<CheckResult>((r) => (finish = r)) });
    const opening = lock.open();
    lock.appState("background");
    finish("passed");
    await opening;
    expect(lock.phase).toBe("closed");
    expect(custody.entries).not.toHaveBeenCalled();
    // once at the relock, and once more for what the late pass put in memory
    expect(custody.drop).toHaveBeenCalledTimes(2);
  });
  it("a password try that answers ok after a relock opens nothing and drops the secret it made", async () => {
    let finish: (v: { kind: "ok" }) => void = () => undefined;
    const { lock, custody } = rig({ tryPassword: () => new Promise((r) => (finish = r)) });
    const opening = lock.openWithPassword("late one, typed long ago");
    lock.leave();
    finish({ kind: "ok" });
    await opening;
    expect(lock.phase).toBe("closed");
    expect(lock.entries).toEqual([]);
    expect(custody.entries).not.toHaveBeenCalled();
    expect(custody.drop).toHaveBeenCalledTimes(2);
  });
  it("a late answer of an old opening never drops the custody a newer opening holds", async () => {
    const finish: ((v: CheckResult) => void)[] = [];
    const { lock, custody } = rig({ check: () => new Promise<CheckResult>((r) => finish.push(r)) });
    const old = lock.open();
    lock.appState("background");
    const fresh = lock.open();
    expect(lock.phase).toBe("checking");
    vi.mocked(custody.drop).mockClear();
    finish[0]?.("passed");
    await old;
    expect(custody.drop).not.toHaveBeenCalled();
    expect(lock.phase).toBe("checking");
    finish[1]?.("passed");
    await fresh;
    expect(lock.phase).toBe("open");
    expect(lock.entries).toEqual([entry]);
    expect(custody.drop).not.toHaveBeenCalled();
  });
  it("a late password answer of an old opening never drops the custody a newer opening holds", async () => {
    const finish: ((v: { kind: "ok" }) => void)[] = [];
    const { lock, custody } = rig({ tryPassword: () => new Promise((r) => finish.push(r)) });
    const old = lock.openWithPassword("first");
    lock.leave();
    const fresh = lock.openWithPassword("second");
    vi.mocked(custody.drop).mockClear();
    finish[0]?.({ kind: "ok" });
    await old;
    expect(custody.drop).not.toHaveBeenCalled();
    finish[1]?.({ kind: "ok" });
    await fresh;
    expect(lock.phase).toBe("open");
  });
  it("items that are read after a relock are dropped and shown to nobody", async () => {
    let release: (v: LockedEntry[]) => void = () => undefined;
    const { lock, custody } = rig({ entries: () => new Promise<LockedEntry[]>((r) => (release = r)) });
    const opening = lock.open();
    await Promise.resolve();
    await Promise.resolve();
    lock.leave();
    release([entry]);
    await opening;
    expect(lock.entries).toEqual([]);
    expect(vi.mocked(custody.drop).mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the password", () => {
  it("a wrong try keeps it closed, says the tries left, and a wait blocks the next try until it is over", async () => {
    const answers = [{ kind: "wrong" as const, left: 4 }, { kind: "wait" as const, seconds: 60 }, { kind: "ok" as const }];
    const { lock, custody, advance } = rig({ tryPassword: vi.fn(async () => answers.shift() ?? { kind: "failed" as const }) });
    await lock.openWithPassword("a wrong one");
    expect(lock.tried).toEqual({ kind: "wrong", left: 4 });
    await lock.openWithPassword("another wrong one");
    expect(lock.waitLeft()).toBe(60);
    await lock.openWithPassword("tried too early");
    expect(custody.tryPassword).toHaveBeenCalledTimes(2);
    advance(60_000);
    await lock.openWithPassword("the right one");
    expect(lock.phase).toBe("open");
  });
});
