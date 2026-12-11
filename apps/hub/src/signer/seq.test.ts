import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { acquire, admit, MAX_HEADS_PER_HOUR, nextSeq, readState, writeState } from "./seq.ts";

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

describe("the lock file", () => {
  test("an empty or unreadable lock is someone else's, never taken over as stale", () => {
    const file = join(temp(), "staging.lock");
    writeFileSync(file, "");
    expect(acquire(file, 222, () => false)).toBeUndefined();
  });
});
