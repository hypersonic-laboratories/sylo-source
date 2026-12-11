// What a fact weighs now, and what saying it again does to it: the numbers the editor and the readers rely on.
import { describe, expect, it } from "vitest";
import { BOOST_MAX_REPEATS, fromPercent, HALF_LIFE_LOW_DAYS, HALF_LIFE_MIDDLE_DAYS, reinforce, salience, toPercent } from "./salience.ts";
import type { Note } from "./store.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 16);
const note = (extra: Partial<Note> = {}): Note => ({ id: 1, at: NOW, by: "sylo", text: "Ana plays the cello", version: 1, ...extra });

describe("percent and hundredths", () => {
  it("go both ways for every whole percent without a rounding error", () => {
    for (let percent = 0; percent <= 100; percent++) {
      expect(toPercent(fromPercent(percent))).toBe(percent);
      expect(Math.round(fromPercent(percent) * 100) / 100).toBe(fromPercent(percent));
    }
    expect(fromPercent(7)).toBe(0.07);
    expect(toPercent(0.29)).toBe(29);
  });

  it("hold a value from outside the wire's range to it", () => {
    expect(fromPercent(-5)).toBe(0);
    expect(fromPercent(250)).toBe(1);
    expect(fromPercent(49.6)).toBe(0.5);
  });
});

describe("salience", () => {
  it("is the importance for a fact said now, 0.5 when it has none", () => {
    expect(salience(note(), NOW)).toBe(0.5);
    expect(salience(note({ importance: 0.9 }), NOW)).toBe(0.9);
  });

  it("does not decay from importance 0.7", () => {
    expect(salience(note({ importance: 0.7 }), NOW + 3650 * DAY)).toBe(0.7);
    expect(salience(note({ importance: 1 }), NOW + 3650 * DAY)).toBe(1);
  });

  it("halves every 180 days from 0.3 to below 0.7", () => {
    expect(HALF_LIFE_MIDDLE_DAYS).toBe(180);
    expect(salience(note({ importance: 0.6 }), NOW + 180 * DAY)).toBeCloseTo(0.3, 10);
    expect(salience(note({ importance: 0.3 }), NOW + 360 * DAY)).toBeCloseTo(0.075, 10);
    expect(salience(note({ importance: 0.69 }), NOW + 180 * DAY)).toBeCloseTo(0.345, 10);
  });

  it("halves every 30 days below 0.3", () => {
    expect(HALF_LIFE_LOW_DAYS).toBe(30);
    expect(salience(note({ importance: 0.2 }), NOW + 30 * DAY)).toBeCloseTo(0.1, 10);
    expect(salience(note({ importance: 0.29 }), NOW + 60 * DAY)).toBeCloseTo(0.0725, 10);
    expect(salience(note({ importance: 0.2 }), NOW + 300 * DAY)).toBeLessThan(0.05);
  });

  it("measures the age from when it was last said, else last changed, else kept", () => {
    const old = { at: NOW - 360 * DAY, importance: 0.6 };
    expect(salience(note(old), NOW)).toBeCloseTo(0.15, 10);
    expect(salience(note({ ...old, changed: NOW - 180 * DAY }), NOW)).toBeCloseTo(0.3, 10);
    expect(salience(note({ ...old, changed: NOW - 180 * DAY, lastSeen: NOW }), NOW)).toBeCloseTo(0.6, 10);
  });

  it("boosts a fact said again by 0.1 a time, up to five times", () => {
    expect(salience(note({ importance: 0.5, seen: 1 }), NOW)).toBe(0.5);
    expect(salience(note({ importance: 0.5, seen: 2 }), NOW)).toBeCloseTo(0.55, 10);
    expect(salience(note({ importance: 0.5, seen: 6 }), NOW)).toBeCloseTo(0.75, 10);
    expect(BOOST_MAX_REPEATS).toBe(5);
    expect(salience(note({ importance: 0.5, seen: 60 }), NOW)).toBeCloseTo(0.75, 10);
  });

  it("counts a clock before the fact as no age, and never stores anything", () => {
    const fact = note({ importance: 0.2 });
    const before = JSON.stringify(fact);
    expect(salience(fact, NOW - 100 * DAY)).toBe(0.2);
    salience(fact, NOW + 100 * DAY);
    expect(JSON.stringify(fact)).toBe(before);
  });
});

describe("saying a fact again", () => {
  it("counts one more, notes when, and raises the importance a step, capped at 1", () => {
    const first = reinforce(note({ importance: 0.5 }), NOW + 5);
    expect(first).toMatchObject({ seen: 2, lastSeen: NOW + 5, importance: 0.6, version: 2 });
    expect(reinforce(first, NOW + 9)).toMatchObject({ seen: 3, lastSeen: NOW + 9, importance: 0.7, version: 3 });
    expect(reinforce(note({ importance: 0.95 }), NOW).importance).toBe(1);
    expect(reinforce(note({ importance: 1 }), NOW).importance).toBe(1);
  });

  it("starts from 0.5 for a fact with no importance, and from once said", () => {
    expect(reinforce(note(), NOW + 1)).toMatchObject({ importance: 0.6, seen: 2 });
  });

  it("keeps hundredths exact however many times it runs", () => {
    let fact = note({ importance: 0.1 });
    for (let time = 0; time < 9; time++) {
      fact = reinforce(fact, NOW + time);
    }
    expect(fact.importance).toBe(1);
    let steps = note({ importance: 0.3 });
    for (let time = 0; time < 3; time++) {
      steps = reinforce(steps, NOW);
    }
    expect(steps.importance).toBe(0.6);
  });

  it("leaves the importance the person pinned, though it still counts and notes when", () => {
    const pinned = note({ importance: 0.2, importanceBy: "you" });
    expect(reinforce(pinned, NOW + 1)).toMatchObject({ importance: 0.2, importanceBy: "you", seen: 2, lastSeen: NOW + 1 });
    const bare = reinforce(note({ importanceBy: "you" }), NOW + 1);
    expect(bare).not.toHaveProperty("importance");
  });

  it("leaves who wrote the words, when they changed and whether it is faded as they were", () => {
    const fact = note({ by: "you", changed: NOW - 5, faded: true, sensitive: true });
    expect(reinforce(fact, NOW)).toMatchObject({ by: "you", changed: NOW - 5, faded: true, sensitive: true });
  });
});
