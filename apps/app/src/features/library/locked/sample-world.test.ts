import { describe, expect, it } from "vitest";
import { LockSession } from "./lock-session";
import { sampleWorld } from "./sample-world";

const PW = "a thing only I would say";
function rig(options = {}) {
  let now = 1_000_000;
  const world = sampleWorld({ ...options, now: () => now });
  const lock = new LockSession(world, { now: () => now, later: () => () => undefined, changed: () => undefined });
  return { world, lock, tick: (ms: number) => (now += ms) };
}

describe("a device with no platform check (a web passkey-less browser)", () => {
  it("opens with the password only, after the limits' waits", async () => {
    const { lock, world, tick } = rig({ platform: "web", check: false, password: PW });
    await lock.open();
    expect(lock.phase).toBe("closed"); // a tap and a check that does not exist open nothing
    for (let i = 0; i < 4; i++) await lock.openWithPassword("wrong password here");
    expect(lock.tried).toEqual({ kind: "wrong", left: 16 });
    await lock.openWithPassword("wrong password here");
    expect(lock.tried?.kind).toBe("wait");
    expect(world.hasPassword()).toBe(true);
    await lock.openWithPassword(PW);
    expect(lock.phase).toBe("closed"); // still waiting: not even tried
    tick(61_000);
    await lock.openWithPassword(PW);
    expect(lock.phase).toBe("open");
    expect(lock.entries.length).toBeGreaterThan(0);
  });
  it("turns the password off after 20 wrong tries, and says so", async () => {
    const { lock, tick } = rig({ platform: "web", check: false, password: PW });
    for (let i = 0; i < 20; i++) {
      await lock.openWithPassword("wrong password here");
      tick(3_700_000);
    }
    expect(lock.tried).toEqual({ kind: "off" });
    await lock.openWithPassword(PW);
    expect(lock.phase).toBe("closed");
  });
});

describe("moves across the boundary", () => {
  it("every way in and out asks a fresh check once Locked has closed", async () => {
    const { lock, world } = rig();
    await lock.open();
    lock.relock();
    let asked = 0;
    const check = world.check;
    world.check = async (reason) => {
      asked += 1;
      return check(reason);
    };
    expect((await world.moveIn(["f1"], null)).ok).toBe(true);
    world.drop();
    expect((await world.moveOut(["f1"], null)).ok).toBe(true);
    expect(asked).toBe(2);
  });
  it("a web passkey can't change the password; a phone can, and the rules apply first", async () => {
    expect(rig({ platform: "web", check: true }).world.canChangePassword()).toBe(false);
    const { world } = rig();
    expect(world.canChangePassword()).toBe(true);
    expect((await world.setPassword("short")).ok).toBe(false);
    expect((await world.setPassword("password1234")).ok).toBe(false);
    expect((await world.setPassword(PW)).ok).toBe(true);
    expect(world.hasPassword()).toBe(true);
    expect((await world.removePassword()).ok).toBe(true);
    expect(world.hasPassword()).toBe(false);
  });
});
