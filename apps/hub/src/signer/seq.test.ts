import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { acquire, admit, MAX_HEADS_PER_HOUR, nextSeq, readState, writeState } from "./seq.ts";

// What runs just before one file call of the process under test: another process's whole attempt, at a chosen point of this one's.
const step = vi.hoisted(() => ({ calls: 0, at: -1, other: undefined as (() => void) | undefined }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const stepped =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      if (step.calls++ === step.at) {
        const { other } = step;
        step.other = undefined;
        other?.();
      }
      return call(...args);
    };
  return {
    ...real,
    linkSync: stepped(real.linkSync),
    unlinkSync: stepped(real.unlinkSync),
    renameSync: stepped(real.renameSync),
    readdirSync: stepped(real.readdirSync as (path: string) => string[]),
    readFileSync: stepped(real.readFileSync as (path: string, encoding: "utf8") => string),
  };
});

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "hub-seq-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("seq", () => {
  test("is one above the higher of the counter and the live head, across restarts", () => {
    const file = join(temp(), "staging.json");
    expect(nextSeq({ recorded: readState(file).seq, live: 0 })).toBe(1);
    writeState(file, { seq: 5, signed: [] });
    expect(nextSeq({ recorded: readState(file).seq, live: 3 })).toBe(6);
    // a counter lost with the host: the live head is above it
    expect(nextSeq({ recorded: 0, live: 41 })).toBe(42);
    expect(nextSeq({ recorded: 50, live: 41 })).toBe(51);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.new`)).toBe(false);
  });

  test("at most 12 heads an hour", () => {
    const now = 10_000_000;
    const full = { seq: 1, signed: Array.from({ length: MAX_HEADS_PER_HOUR }, (_, i) => now - i * 1000) };
    expect(admit(full, now).ok).toBe(false);
    expect(admit(full, now + 3_600_000 - 1000 * (MAX_HEADS_PER_HOUR - 1) + 1).ok).toBe(true);
  });
});

describe("the lock", () => {
  test("a second process cannot take it while the first is alive", () => {
    const file = join(temp(), "staging.lock");
    const first = acquire(file, 111, () => true);
    expect(first).toBeDefined();
    expect(acquire(file, 222, () => true)).toBeUndefined();
    first?.release();
    expect(acquire(file, 222, () => true)).toBeDefined();
  });

  test("a lock of a process that is gone is taken over", () => {
    const file = join(temp(), "staging.lock");
    acquire(file, 111, () => true);
    expect(acquire(file, 222, (pid) => pid !== 111)).toBeDefined();
  });
});

describe("a stale lock two processes find at once", () => {
  const gone = 111;
  const isAlive = (pid: number): boolean => pid !== gone;
  /** Process 222 takes the lock, and `other` runs whole just before its call number `at`; the calls 222 made in all. */
  const taking = (file: string, at: number, other: () => void) => {
    Object.assign(step, { calls: 0, at, other });
    const mine = acquire(file, 222, isAlive);
    const { calls } = step;
    Object.assign(step, { at: -1, other: undefined });
    return { mine, calls };
  };

  test("is taken by one of them, wherever in the first one's attempt the second makes its own", () => {
    let last = 1;
    for (let at = 0; at < last; at++) {
      const file = join(temp(), "staging.lock");
      acquire(file, gone, () => true);
      let theirs: ReturnType<typeof acquire>;
      const { mine, calls } = taking(file, at, () => {
        theirs = acquire(file, 333, isAlive);
      });
      last = Math.max(last, calls);
      expect([mine, theirs].filter((lock) => lock !== undefined).length, `the other at call ${at}`).toBe(1);
      expect(acquire(file, 444, isAlive), `a third after call ${at}`).toBeUndefined();
      (mine ?? theirs)?.release();
      expect(acquire(file, 444, isAlive), `a third once released, call ${at}`).toBeDefined();
    }
    expect(last).toBeGreaterThan(4);
  });

  test("is not taken by one that slept while others took it, gave it back and took it again", () => {
    let last = 1;
    for (let at = 0; at < last; at++) {
      const file = join(temp(), "staging.lock");
      acquire(file, gone, () => true);
      let holder: ReturnType<typeof acquire>;
      const { mine, calls } = taking(file, at, () => {
        acquire(file, 333, isAlive)?.release();
        holder = acquire(file, 555, isAlive);
      });
      last = Math.max(last, calls);
      expect([mine, holder].filter((lock) => lock !== undefined).length, `the others at call ${at}`).toBe(1);
    }
  });

  test("leaves one file behind, however often it is taken", () => {
    const dir = temp();
    const file = join(dir, "staging.lock");
    for (let i = 0; i < 5; i++) {
      acquire(file, 222, isAlive)?.release();
    }
    expect(readdirSync(dir)).toHaveLength(1);
  });
});

describe("a lock this process holds no longer", () => {
  test("is taken again when it could not be given back, and by no other process", () => {
    const dir = temp();
    const file = join(dir, "staging.lock");
    const lock = acquire(file, 222, () => true);
    expect(acquire(file, 222, () => true)).toBeUndefined();
    chmodSync(dir, 0o500);
    expect(() => lock?.release()).toThrow();
    chmodSync(dir, 0o700);
    expect(acquire(file, 333, () => true)).toBeUndefined();
    expect(acquire(file, 222, () => true)).toBeDefined();
  });
});

describe("the lock file", () => {
  test("an empty or unreadable lock is someone else's, never taken over as stale", () => {
    const file = join(temp(), "staging.lock");
    writeFileSync(file, "");
    expect(acquire(file, 222, () => false)).toBeUndefined();
  });
});
