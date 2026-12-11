// The shared players' pool: one player per key, counted by who holds it, let go a while after the last one does, and every looping player
// still held started again when the app comes back to the front (iOS and Android pause them as it goes to the back, and never resume them).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPlayerPool, type PooledPlayer } from "./pool";

type Fake = PooledPlayer & { plays: number; released: boolean };

function fake(loop: boolean): Fake {
  const p: Fake = {
    loop,
    plays: 0,
    released: false,
    play() {
      p.plays += 1;
    },
    release() {
      p.released = true;
    },
  };
  return p;
}

describe("the player pool", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("makes one player per key and hands the same one to everyone", () => {
    const pool = createPlayerPool<string, Fake>(2000);
    const make = vi.fn(() => fake(true));
    const a = pool.acquire("fox|idle|light", make);
    const b = pool.acquire("fox|idle|light", make);
    expect(a).toBe(b);
    expect(make).toHaveBeenCalledTimes(1);
    expect(pool.size()).toBe(1);
  });

  it("gives null, and holds nothing, when there is no such clip", () => {
    const pool = createPlayerPool<string, Fake>(2000);
    expect(pool.acquire("fox|nope|light", () => null)).toBeNull();
    expect(pool.size()).toBe(0);
  });

  it("lets a player go a while after its last holder does, and keeps it for a quick return", () => {
    const pool = createPlayerPool<string, Fake>(2000);
    const p = pool.acquire("k", () => fake(true)) as Fake;
    pool.acquire("k", () => fake(true));
    pool.release("k");
    vi.advanceTimersByTime(5000);
    expect(p.released).toBe(false);
    pool.release("k");
    vi.advanceTimersByTime(1000);
    // back within the grace: the same player, never released
    expect(pool.acquire("k", () => fake(true))).toBe(p);
    vi.advanceTimersByTime(5000);
    expect(p.released).toBe(false);
    pool.release("k");
    vi.advanceTimersByTime(2000);
    expect(p.released).toBe(true);
    expect(pool.size()).toBe(0);
  });

  it("releases by the player itself as well as by key", () => {
    const pool = createPlayerPool<number, Fake>(2000);
    const p = pool.acquire(7, () => fake(false)) as Fake;
    pool.releasePlayer(p);
    vi.advanceTimersByTime(2000);
    expect(p.released).toBe(true);
    // a stranger's player, or one already gone, is ignored
    expect(() => pool.releasePlayer(fake(true))).not.toThrow();
  });

  it("starts every looping player still held again when the app comes back, and nothing else", () => {
    const pool = createPlayerPool<string, Fake>(2000);
    const loop = pool.acquire("loop", () => fake(true)) as Fake;
    const once = pool.acquire("once", () => fake(false)) as Fake;
    const going = pool.acquire("going", () => fake(true)) as Fake;
    pool.release("going");
    const before = { loop: loop.plays, once: once.plays, going: going.plays };
    pool.resumeLoops();
    expect(loop.plays).toBe(before.loop + 1);
    // a one-shot isn't restarted (its end moves the creature on) and a player on its way out isn't woken
    expect(once.plays).toBe(before.once);
    expect(going.plays).toBe(before.going);
  });

  it("never lets a player that throws on release stop the pool", () => {
    const pool = createPlayerPool<string, Fake>(10);
    const p = fake(true);
    p.release = () => {
      throw new Error("already released");
    };
    pool.acquire("k", () => p);
    pool.release("k");
    expect(() => vi.advanceTimersByTime(10)).not.toThrow();
    expect(pool.size()).toBe(0);
  });
});
