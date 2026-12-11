import { afterEach, describe, expect, it } from "vitest";
import {
  findLast,
  findLastIndex,
  installPolyfills,
  isWellFormed,
  POLYFILLED,
  toReversed,
  toSorted,
  toSpliced,
  toWellFormed,
  withItem,
  withResolvers,
} from "./polyfills.ts";

const STRINGS = ["", "plain text", "\u{1F600} paired", "\ud800", "lone high \ud83d then text", "\ude00 lone low", "😀\ud83d", "\udc00\ud800"];

describe("isWellFormed and toWellFormed", () => {
  it.each(STRINGS)("answer as the built-ins do for %j", (text) => {
    expect(isWellFormed(text)).toBe(text.isWellFormed());
    expect(toWellFormed(text)).toBe(text.toWellFormed());
  });
});

describe("the array copies", () => {
  // biome-ignore lint/suspicious/noSparseArray: holes read as undefined in the copies, as the built-ins have it
  const lists: unknown[][] = [[], [3, 1, 2], [10, 9, 1, "b", "a"], [2, undefined, 1], [1, , 3]];
  it.each(lists)("toSorted, toReversed and with match the built-ins for %j", (...list) => {
    expect(toSorted(list)).toEqual(list.toSorted());
    expect(toSorted(list as number[], (one, other) => (other ?? 0) - (one ?? 0))).toEqual(
      (list as number[]).toSorted((one, other) => (other ?? 0) - (one ?? 0)),
    );
    expect(toReversed(list)).toEqual(list.toReversed());
    if (list.length > 0) {
      expect(withItem(list, -1, "x")).toEqual(list.with(-1, "x"));
      expect(withItem(list, 0, "x")).toEqual(list.with(0, "x"));
    }
  });

  it("leaves the original as it was", () => {
    const list = [3, 1, 2];
    toSorted(list);
    toReversed(list);
    toSpliced(list, 0, 1);
    withItem(list, 0, 9);
    expect(list).toEqual([3, 1, 2]);
  });

  it.each([[[]], [[1]], [[1, 2]], [[1, 2, "a", "b"]], [[-1]], [[0, 0, "x"]], [[5, 1]]] as unknown[][][])(
    "toSpliced reads its arguments as the built-in does for %j",
    (args) => {
      const list = [1, 2, 3, 4];
      expect(toSpliced(list, ...args)).toEqual(list.toSpliced(...(args as [number, number, ...number[]])));
    },
  );

  it("with refuses an index outside, as the built-in does", () => {
    expect(() => withItem([1, 2], 2, 0)).toThrow(RangeError);
    expect(() => withItem([1, 2], -3, 0)).toThrow(RangeError);
    expect(() => [1, 2].with(2, 0)).toThrow(RangeError);
  });

  it("toSorted refuses a comparison that isn't a function, as the built-in does", () => {
    expect(() => toSorted([2, 1], 5 as never)).toThrow(TypeError);
    expect(() => [2, 1].toSorted(5 as never)).toThrow(TypeError);
  });

  it("findLast and findLastIndex match the built-ins", () => {
    const list = [1, 4, 2, 6, 3];
    const even = (value: number) => value % 2 === 0;
    expect(findLast(list, even)).toBe(list.findLast(even));
    expect(findLastIndex(list, even)).toBe(list.findLastIndex(even));
    expect(findLast(list, (value) => value > 9)).toBe(undefined);
    expect(findLastIndex(list, (value) => value > 9)).toBe(-1);
  });
});

describe("withResolvers", () => {
  it("hands out a promise its resolve settles", async () => {
    const { promise, resolve } = withResolvers<number>();
    resolve(7);
    await expect(promise).resolves.toBe(7);
  });

  it("hands out a promise its reject settles", async () => {
    const { promise, reject } = withResolvers<number>();
    reject(new Error("no"));
    await expect(promise).rejects.toThrow("no");
  });
});

describe("installPolyfills", () => {
  const owners = new Map<string, object>([
    ["String", String.prototype],
    ["Array", Array.prototype],
    ["Promise", Promise],
  ]);
  const where = (name: string) => {
    const parts = name.split(".");
    const owner = owners.get(parts[0] ?? "");
    const key = parts.at(-1) ?? "";
    if (owner === undefined) {
      throw new Error(`no owner for ${name}`);
    }
    return { owner, key };
  };
  const saved = POLYFILLED.map((name) => {
    const { owner, key } = where(name);
    return { owner, key, descriptor: Object.getOwnPropertyDescriptor(owner, key) };
  });

  afterEach(() => {
    for (const { owner, key, descriptor } of saved) {
      if (descriptor !== undefined) {
        Object.defineProperty(owner, key, descriptor);
      }
    }
  });

  it("installs every method an engine lacks, as a built-in would be, and each one works", async () => {
    for (const { owner, key } of saved) {
      delete (owner as Record<string, unknown>)[key];
      expect(typeof (owner as Record<string, unknown>)[key]).toBe("undefined");
    }
    installPolyfills();
    for (const { owner, key } of saved) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, key);
      expect(typeof descriptor?.value, key).toBe("function");
      expect(descriptor?.enumerable, key).toBe(false);
    }
    // The line that broke Mepedia on phones (packages/mepedia/src/article.ts) runs on the polyfill.
    expect([{ line: 3 }, { line: 1 }].toSorted((a, b) => a.line - b.line)).toEqual([{ line: 1 }, { line: 3 }]);
    expect([1, 2, 3].toReversed()).toEqual([3, 2, 1]);
    expect([1, 2, 3].toSpliced(1, 1)).toEqual([1, 3]);
    expect([1, 2, 3].with(1, 9)).toEqual([1, 9, 3]);
    expect([1, 2, 3].findLast((value) => value < 3)).toBe(2);
    expect([1, 2, 3].findLastIndex((value) => value < 3)).toBe(1);
    expect("a\ud800".toWellFormed()).toBe("a�");
    expect("a\ud800".isWellFormed()).toBe(false);
    const { promise, resolve } = Promise.withResolvers<string>();
    resolve("done");
    await expect(promise).resolves.toBe("done");
    // Arrays never list a polyfill among their own keys.
    for (const key in []) {
      expect.unreachable(`listed ${key}`);
    }
  });

  it("leaves a built-in alone where the engine has it", () => {
    const before = Array.prototype.toSorted;
    installPolyfills();
    expect(Array.prototype.toSorted).toBe(before);
  });
});
