import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { beat } from "./beat";

describe("beat", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("the first value goes at once, the latest of the ones after it when the beat ends", () => {
    const seen: number[] = [];
    const b = beat<number>((v) => seen.push(v), 250);
    b.push(1);
    b.push(2);
    b.push(3);
    expect(seen).toEqual([1]);
    vi.advanceTimersByTime(250);
    expect(seen).toEqual([1, 3]);
    vi.advanceTimersByTime(250);
    expect(seen).toEqual([1, 3]);
    b.push(4);
    expect(seen).toEqual([1, 3, 4]);
  });

  test("a value pushed mid-beat after a quiet one still waits for its beat", () => {
    const seen: number[] = [];
    const b = beat<number>((v) => seen.push(v), 250);
    b.push(1);
    vi.advanceTimersByTime(250);
    b.push(2);
    expect(seen).toEqual([1, 2]);
    b.push(3);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([1, 2]);
    vi.advanceTimersByTime(150);
    expect(seen).toEqual([1, 2, 3]);
  });

  test("stopped, nothing more goes", () => {
    const seen: number[] = [];
    const b = beat<number>((v) => seen.push(v), 250);
    b.push(1);
    b.push(2);
    b.stop();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([1]);
  });
});
