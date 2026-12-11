import { describe, expect, test } from "vitest";
import { type Bucket, upload } from "./upload.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const HASH = (n: number) => String(n).repeat(64).slice(0, 64);

function bucket(initial: Record<string, string> = {}) {
  const store = new Map<string, Uint8Array>(Object.entries(initial).map(([key, value]) => [key, bytes(value)]));
  const writes: string[] = [];
  const impl: Bucket = {
    get: async (key) => store.get(key),
    put: async (key, value, options) => {
      if (options.onlyNew && store.has(key)) {
        throw new Error("exists");
      }
      writes.push(key);
      store.set(key, value);
    },
  };
  return { impl, writes, store };
}

const publication = {
  indexHash: HASH(1),
  index: bytes("index"),
  blobs: new Map([
    [HASH(3), bytes("three")],
    [HASH(2), bytes("two")],
  ]),
  head: bytes("head"),
};

describe("uploading a publication", () => {
  test("writes the index, then every blob, and the head last", async () => {
    const b = bucket();
    expect(await upload(b.impl, publication)).toBe(4);
    expect(b.writes).toEqual([`index/${HASH(1)}`, `blob/${HASH(2)}`, `blob/${HASH(3)}`, "head"]);
  });

  test("a key that holds other bytes stops it before a single write", async () => {
    const b = bucket({ [`blob/${HASH(3)}`]: "other bytes" });
    await expect(upload(b.impl, publication)).rejects.toThrow(/other bytes: a named file never changes, so nothing was uploaded/);
    expect(b.writes).toEqual([]);
    expect(b.store.has("head")).toBe(false);
  });

  test("files that are already served with the same bytes are not written again, and the head still goes last", async () => {
    const b = bucket({ [`index/${HASH(1)}`]: "index", [`blob/${HASH(2)}`]: "two" });
    await upload(b.impl, publication);
    expect(b.writes).toEqual([`blob/${HASH(3)}`, "head"]);
  });

  test("files are written only if new, and the head may replace the old one", async () => {
    const puts: [string, boolean][] = [];
    const impl: Bucket = { get: async () => undefined, put: async (key, _v, o) => void puts.push([key, o.onlyNew]) };
    await upload(impl, publication);
    expect(puts.filter(([key]) => key !== "head").every(([, onlyNew]) => onlyNew)).toBe(true);
    expect(puts.at(-1)).toEqual(["head", false]);
  });

  test("a head that fails to write after the files leaves them served", async () => {
    const b = bucket();
    const failing: Bucket = { get: b.impl.get, put: async (key, value, o) => (key === "head" ? Promise.reject(new Error("down")) : b.impl.put(key, value, o)) };
    await expect(upload(failing, publication)).rejects.toThrow("down");
    expect(b.writes).toEqual([`index/${HASH(1)}`, `blob/${HASH(2)}`, `blob/${HASH(3)}`]);
  });
});
