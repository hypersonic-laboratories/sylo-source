import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquire, defaultSlots, HELD_ENV, heavySlot, startOf, tryAcquire } from "./heavy-slots.ts";

let dir: string;
let outer: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "heavy-slots-"));
  // a run inside a slot (prepush's) has this set, which would make heavySlot a no-op here
  outer = process.env[HELD_ENV];
  delete process.env[HELD_ENV];
});
afterEach(() => {
  if (outer !== undefined) {
    process.env[HELD_ENV] = outer;
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("heavy slots", () => {
  it("defaults to a quarter of the cores, at least one, and obeys SYLO_HEAVY_SLOTS", () => {
    expect(defaultSlots({}, 16)).toBe(4);
    expect(defaultSlots({}, 2)).toBe(1);
    expect(defaultSlots({ SYLO_HEAVY_SLOTS: "7" }, 16)).toBe(7);
    expect(defaultSlots({ SYLO_HEAVY_SLOTS: "nope" }, 16)).toBe(4);
  });

  it("gives out N slots and no more, and a released slot is taken again", () => {
    const a = tryAcquire({ dir, slots: 2, label: "a" });
    const b = tryAcquire({ dir, slots: 2, label: "b" });
    const c = tryAcquire({ dir, slots: 2, label: "c" });
    expect([a.slot?.index, b.slot?.index, c.slot]).toEqual([0, 1, undefined]);
    expect(c.blockers.map((each) => each.label)).toEqual(["a", "b"]);
    a.slot?.release();
    expect(tryAcquire({ dir, slots: 2, label: "d" }).slot?.index).toBe(0);
  });

  it("reclaims a slot whose holder is dead, and one whose pid was reused (another start time)", () => {
    const dead = spawnSync(process.execPath, ["-e", ""]);
    mkdirSync(join(dir, "slot-0"));
    writeFileSync(
      join(dir, "slot-0", "held.json"),
      JSON.stringify({ label: "gone", since: "x", holders: [{ pid: dead.pid, started: "Mon Jan  1 00:00:00 2001" }] }),
    );
    mkdirSync(join(dir, "slot-1"));
    writeFileSync(
      join(dir, "slot-1", "held.json"),
      JSON.stringify({ label: "reused", since: "x", holders: [{ pid: process.pid, started: "Mon Jan  1 00:00:00 2001" }] }),
    );
    const got = tryAcquire({ dir, slots: 2, label: "me" });
    expect(got.slot?.index).toBe(0);
    expect(tryAcquire({ dir, slots: 2, label: "next" }).slot?.index).toBe(1);
  });

  // As on Windows, which has no /bin/ps to ask.
  it("reads no start time where there is no ps, rather than throwing", () => {
    expect(startOf(process.pid, join(dir, "no-ps-here"))).toBe("");
  });

  it("keeps a slot while any holder lives, and treats a folder nobody has written yet as held", () => {
    const mine = { pid: process.pid, started: startOf(process.pid) };
    mkdirSync(join(dir, "slot-0"));
    writeFileSync(
      join(dir, "slot-0", "held.json"),
      JSON.stringify({ label: "wrapper gone, child alive", since: "x", holders: [{ pid: 999999, started: "none" }, mine] }),
    );
    mkdirSync(join(dir, "slot-1"));
    const got = tryAcquire({ dir, slots: 2, label: "me" });
    expect(got.slot).toBeUndefined();
  });

  it("waits, says who holds the slot, and goes when it frees", async () => {
    const first = tryAcquire({ dir, slots: 1, label: "first" }).slot;
    const said: string[] = [];
    const waiting = acquire({ dir, slots: 1, label: "second", say: (line) => said.push(line), pollMs: [20, 40] });
    await new Promise((done) => setTimeout(done, 100));
    first?.release();
    const slot = await waiting;
    expect(said[0]).toMatch(/^heavy: waiting for a build slot \(held by first, pid \d+/);
    expect(said.at(-1)).toMatch(/got build slot 0/);
    slot.release();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("gives up after timeoutMs", async () => {
    tryAcquire({ dir, slots: 1, label: "first" });
    await expect(acquire({ dir, slots: 1, say: () => {}, pollMs: [10, 10], timeoutMs: 50 })).rejects.toThrow(/no build slot/);
  });

  it("heavySlot holds a slot around the work, releases it on a throw, and does not nest", async () => {
    await expect(
      heavySlot(
        "outer",
        async () => {
          expect(tryAcquire({ dir, slots: 1 }).slot).toBeUndefined();
          await heavySlot("inner", () => "ran", { dir, slots: 1 });
          throw new Error("boom");
        },
        { dir, slots: 1 },
      ),
    ).rejects.toThrow("boom");
    expect(process.env[HELD_ENV]).toBeUndefined();
    expect(tryAcquire({ dir, slots: 1 }).slot?.index).toBe(0);
  });

  it("the command line holds a slot for the life of its command and frees it after", async () => {
    const script = join(import.meta.dirname, "heavy-slots.ts");
    const env: NodeJS.ProcessEnv = { ...process.env, SYLO_HEAVY_DIR: dir, SYLO_HEAVY_SLOTS: "1" };
    delete env[HELD_ENV];
    const child = spawn(process.execPath, [script, "run", "sleeper", "--", "sleep", "1"], { env, stdio: "ignore" });
    const closed = new Promise<number | null>((done) => child.on("close", done));
    await new Promise((done) => setTimeout(done, 400));
    const during = spawnSync(process.execPath, [script, "status"], { env, encoding: "utf8" });
    expect(during.stdout).toMatch(/slot 0: sleeper, pid \d+/);
    expect(await closed).toBe(0);
    const after = spawnSync(process.execPath, [script, "status"], { env, encoding: "utf8" });
    expect(after.stdout).toMatch(/slot 0: free/);
    const failing = spawnSync(process.execPath, [script, "run", "x", "--", "sh", "-c", "exit 3"], { env });
    expect(failing.status).toBe(3);
  });
});
