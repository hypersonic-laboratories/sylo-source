import { afterEach, describe, expect, it, vi } from "vitest";

import { currentTarget, flight, MEASURE_MS, measuredWithin, registerStickerTarget, type StickerTarget } from "./targets";

const target = (): StickerTarget => ({ measure: async () => null, land: () => {} });
const offs: (() => void)[] = [];
const register = (...args: Parameters<typeof registerStickerTarget>) => {
  const off = registerStickerTarget(...args);
  offs.push(off);
  return off;
};

afterEach(() => {
  for (const off of offs.splice(0)) off();
});

describe("sticker targets", () => {
  it("has none until a screen registers one", () => {
    expect(currentTarget()).toBeNull();
  });

  it("flies to the bust by default", () => {
    const bust = target();
    register("bust", bust);
    expect(currentTarget()?.target).toBe(bust);
  });

  it("prefers the book, then the guide's creature, over the bust", () => {
    register("bust", target());
    const guide = target();
    register("guide", guide);
    expect(currentTarget()?.name).toBe("guide");
    const book = target();
    const off = register("book", book);
    expect(currentTarget()?.target).toBe(book);
    off();
    expect(currentTarget()?.target).toBe(guide);
  });

  it("takes the latest of a kind, and falls back when it leaves", () => {
    const old = target();
    const fresh = target();
    register("bust", old);
    const off = register("bust", fresh);
    expect(currentTarget()?.target).toBe(fresh);
    off();
    expect(currentTarget()?.target).toBe(old);
  });

  it("unregisters once, however often it's called", () => {
    const off = register("bust", target());
    off();
    off();
    expect(currentTarget()).toBeNull();
  });

  it("travels centre to centre and lands at the target's size", () => {
    const from = { x: 100, y: 300, w: 200, h: 200 };
    const to = { x: 170, y: 50, w: 52, h: 52 };
    expect(flight(from, to)).toEqual({ dx: -4, dy: -324, scale: 0.26 });
  });

  it("never shrinks to nothing", () => {
    expect(flight({ x: 0, y: 0, w: 200, h: 200 }, { x: 0, y: 0, w: 2, h: 2 }).scale).toBe(0.08);
    expect(flight({ x: 0, y: 0, w: 0, h: 0 }, { x: 0, y: 0, w: 50, h: 50 }).scale).toBe(0.2);
  });
});

describe("a measure that never answers", () => {
  it("is nothing after a short wait (a view gone from the screen never calls back, and the card must still go)", async () => {
    vi.useFakeTimers();
    try {
      const never = new Promise<null>(() => {});
      let got: unknown = "pending";
      void measuredWithin(never).then((rect) => {
        got = rect;
      });
      await vi.advanceTimersByTimeAsync(MEASURE_MS - 1);
      expect(got).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(got).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is the box when it answers in time, and nothing when it fails", async () => {
    const box = { x: 1, y: 2, w: 3, h: 4 };
    await expect(measuredWithin(Promise.resolve(box))).resolves.toEqual(box);
    await expect(measuredWithin(Promise.reject(new Error("gone")))).resolves.toBeNull();
  });

  it("leaves no timer behind once it has answered", async () => {
    vi.useFakeTimers();
    try {
      await measuredWithin(Promise.resolve(null));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
