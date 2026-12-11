/**
 * `plainCopy` (./plain.ts) is what every input of the verifier passes through once: what it keeps is plain data it owns, and what is not plain data it refuses, so the checks and
 * the use of a value read the same thing.
 */
import { describe, expect, it } from "vitest";

import { plainCopy } from "./plain";

describe("plain data, copied once", () => {
  it("copies objects, arrays and primitives deeply into values nobody else holds", () => {
    const given = { a: "x", b: [1, 2, { c: true }], d: null, e: undefined, f: { g: [] as unknown[] } };
    const copy = plainCopy(given);
    expect(copy).toEqual(given);
    expect(copy).not.toBe(given);
    expect(copy.b).not.toBe(given.b);
    expect(copy.f.g).not.toBe(given.f.g);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  });

  it("reads each member exactly once", () => {
    const reads: string[] = [];
    const watched = new Proxy(
      { a: "1", b: "2" },
      {
        get: (target, key) => (reads.push(String(key)), Reflect.get(target, key)),
        getOwnPropertyDescriptor: (target, key) => (reads.push(`own ${String(key)}`), Reflect.getOwnPropertyDescriptor(target, key)),
      },
    );
    plainCopy(watched);
    expect(reads.filter((read) => read === "own a")).toHaveLength(1);
    expect(reads.filter((read) => read === "own b")).toHaveLength(1);
  });

  it("refuses a getter or a setter, without calling it", () => {
    let called = 0;
    expect(() =>
      plainCopy({
        get a() {
          called += 1;
          return "x";
        },
      }),
    ).toThrow(TypeError);
    expect(() =>
      plainCopy({
        nested: {
          set a(_: string) {
            called += 1;
          },
        },
      }),
    ).toThrow(TypeError);
    expect(called).toBe(0);
  });

  it("refuses what is not data: a class instance, a function, a symbol key or value, a cycle, an unbounded depth, a non-finite number", () => {
    class Held {
      x = 1;
    }
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    let deep: unknown = "end";
    for (let i = 0; i < 100; i++) deep = { deep };
    for (const value of [
      new Held(),
      () => 1,
      { [Symbol("k")]: 1 },
      Symbol("v"),
      cycle,
      deep,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      new Map(),
      new Date(),
      new String("x"),
    ]) {
      expect(() => plainCopy(value), String(value)).toThrow(TypeError);
    }
  });

  it("does not let a `__proto__` member become the copy's prototype", () => {
    const copy = plainCopy(JSON.parse('{"__proto__":{"polluted":true},"a":1}')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(copy).sort()).toEqual(["__proto__", "a"]);
  });
});
