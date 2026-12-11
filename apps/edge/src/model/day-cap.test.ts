import { describe, expect, it } from "vitest";
import { DayCap } from "./day-cap.ts";

describe("DayCap", () => {
  it("takes calls all or none, and starts a new UTC day from none", () => {
    let now = Date.UTC(2026, 10, 1, 12);
    const day = new DayCap(5, () => now);
    expect(day.take(3)).toBe(true);
    // Three more would pass the cap: none are taken, so two still are.
    expect(day.take(3)).toBe(false);
    expect(day.take(2)).toBe(true);
    expect(day.take()).toBe(false);
    now = Date.UTC(2026, 10, 2, 0, 1);
    expect(day.take(5)).toBe(true);
  });

  it("with a store, takes up the day and count an object that restarted left, and writes each take", () => {
    const now = Date.UTC(2026, 10, 1, 12);
    const kept = new Map<string, unknown>();
    const store = { get: (key: string) => kept.get(key), put: (key: string, value: unknown) => void kept.set(key, value) };
    const first = new DayCap(3, () => now, { store, key: "k" });
    expect(first.take(2)).toBe(true);
    expect(kept.get("k")).toEqual({ day: "2026-11-01", used: 2 });
    // A new object over the same store is the same day: one more is left, not three.
    const second = new DayCap(3, () => now, { store, key: "k" });
    expect(second.take(2)).toBe(false);
    expect(second.take()).toBe(true);
    expect(second.take()).toBe(false);
    // The next day starts from none, and a damaged value can only lose some of the day.
    expect(new DayCap(3, () => now + 86_400_000, { store, key: "k" }).take(3)).toBe(true);
    kept.set("bad", { day: 5, used: "many" });
    expect(new DayCap(1, () => now, { store, key: "bad" }).take()).toBe(true);
  });
});

describe("DayCap.giveBack", () => {
  it("restores what was taken, never below none, not across a UTC day, and keeps it across a restart", () => {
    let now = Date.UTC(2026, 10, 1, 12);
    const kept = new Map<string, unknown>();
    const store = { get: (key: string) => kept.get(key), put: (key: string, value: unknown) => void kept.set(key, value) };
    const day = new DayCap(4, () => now, { store, key: "k" });
    expect(day.take(4)).toBe(true);
    expect(day.take()).toBe(false);
    day.giveBack(3);
    expect(kept.get("k")).toEqual({ day: "2026-11-01", used: 1 });
    expect(new DayCap(4, () => now, { store, key: "k" }).take(3)).toBe(true);
    const fresh = new DayCap(4, () => now);
    fresh.giveBack(5);
    expect(fresh.take(4)).toBe(true);
    // A day later the count started from none: giving back what yesterday took must not raise today's room above the cap.
    const late = new DayCap(2, () => now);
    expect(late.take(2)).toBe(true);
    now = Date.UTC(2026, 10, 2, 1);
    late.giveBack(2);
    expect(late.take(2)).toBe(true);
    expect(late.take()).toBe(false);
  });
});
