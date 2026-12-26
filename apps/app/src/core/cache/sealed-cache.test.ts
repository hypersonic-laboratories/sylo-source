import { describe, expect, it } from "vitest";
import { type CacheSealer, type CacheShelf, SealedCache } from "./sealed-cache.ts";

/** A shelf in memory, and a stand-in seal that binds each envelope to its owner and slot the way the core's context does. */
function shelf(): CacheShelf & { readonly bytes: Map<string, Uint8Array>; readonly texts: Map<string, string> } {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    bytes,
    texts,
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => texts.set(key, value),
    remove: (key) => {
      bytes.delete(key);
      texts.delete(key);
    },
    clear: () => {
      bytes.clear();
      texts.clear();
    },
  };
}

function sealer(owner: string): CacheSealer {
  const head = (slot: string) => new TextEncoder().encode(`${owner}|${slot}|`);
  return {
    owner,
    seal: (slot, plaintext) => new Uint8Array([...head(slot), ...plaintext.map((b) => b ^ 0x5a)]),
    open: (slot, envelope) => {
      const h = head(slot);
      if (envelope.length < h.length || h.some((b, i) => envelope[i] !== b)) {
        return undefined;
      }
      return envelope.slice(h.length).map((b) => b ^ 0x5a);
    },
  };
}

const isList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

describe("the sealed cache", () => {
  it("keeps a value sealed and reads it back", () => {
    const where = shelf();
    const cache = new SealedCache(where, sealer("a.d1"));
    expect(cache.write("feed", ["one", "two"])).toBe(true);
    expect(cache.read("feed", isList)).toEqual(["one", "two"]);
    // nothing of the value, nor the slot's name, lies on the shelf in the clear: the index naming the slots is sealed too
    expect([...where.bytes.keys(), ...where.texts.keys()].join(" ")).not.toContain("feed");
    for (const value of where.bytes.values()) {
      expect(new TextDecoder().decode(value)).not.toMatch(/one|"feed"/);
    }
  });

  it("reads back what another run of the app kept on the same shelf", () => {
    const where = shelf();
    new SealedCache(where, sealer("a.d1")).write("page:person:jane-doe", ["one"]);
    expect(new SealedCache(where, sealer("a.d1")).read("page:person:jane-doe", isList)).toEqual(["one"]);
  });

  it("clears a shelf whose index doesn't open, and never throws when the shelf refuses a write", () => {
    const where = shelf();
    new SealedCache(where, sealer("a.d1")).write("feed", ["one"]);
    where.bytes.set("index", new Uint8Array([9, 9, 9]));
    const reopened = new SealedCache(where, sealer("a.d1"));
    expect(reopened.read("feed", isList)).toBeUndefined();
    expect(where.bytes.size).toBe(0);
    const full = {
      ...shelf(),
      setBytes: () => {
        throw new Error("quota");
      },
    };
    const cache = new SealedCache(full, sealer("a.d1"));
    expect(cache.write("feed", ["one"])).toBe(false);
    expect(cache.read("feed", isList)).toBeUndefined();
  });

  it("says a new slot isn't kept when the shelf takes the value and not the index that names it", () => {
    const where = shelf();
    const full = new Set<string>();
    const filling: CacheShelf = {
      ...where,
      setBytes: (key, value) => {
        if (full.has(key)) {
          throw new Error("the storage is full");
        }
        where.setBytes(key, value);
      },
    };
    const cache = new SealedCache(filling, sealer("a.d1"));
    expect(cache.write("feed", ["one"])).toBe(true);
    full.add("index");
    expect(cache.write("today", ["two"])).toBe(false);
    expect([cache.has("today"), where.bytes.size]).toEqual([false, 2]);
    // a slot the index has already is kept with the value alone
    expect(cache.write("feed", ["three"])).toBe(true);
    expect(new SealedCache(where, sealer("a.d1")).read("feed", isList)).toEqual(["three"]);
    full.clear();
    expect(cache.write("today", ["two"])).toBe(true);
    expect(new SealedCache(where, sealer("a.d1")).read("today", isList)).toEqual(["two"]);
  });

  it("names the slots of one kind, and no kind that only begins the same", () => {
    const cache = new SealedCache(shelf(), sealer("a.d1"));
    for (const slot of ["page:1", "page:1:2", "page:10", "pages"]) {
      cache.write(slot, []);
    }
    expect(cache.slotsOf("page")).toEqual(["page:1", "page:1:2", "page:10"]);
    expect(cache.slotsOf("page:1")).toEqual(["page:1", "page:1:2"]);
  });

  it("wipes a shelf kept for another account or device before reading anything", () => {
    const where = shelf();
    new SealedCache(where, sealer("a.d1")).write("feed", ["one"]);
    const other = new SealedCache(where, sealer("b.d2"));
    expect(other.read("feed", isList)).toBeUndefined();
    expect(where.bytes.size).toBe(0);
  });

  it("drops a slot that doesn't open or doesn't read as asked", () => {
    const where = shelf();
    const cache = new SealedCache(where, sealer("a.d1"));
    cache.write("feed", ["one"]);
    where.bytes.set("s:1", new Uint8Array([1, 2, 3]));
    expect(cache.read("feed", isList)).toBeUndefined();
    expect(where.bytes.has("s:1")).toBe(false);
    cache.write("ideas", { not: "a list" });
    expect(cache.read("ideas", isList)).toBeUndefined();
    expect(cache.size()).toBe(0);
  });

  it("refuses a slot over its limit and drops the least recently written past the total", () => {
    let now = 0;
    const cache = new SealedCache(shelf(), sealer("a.d1"), { total: 130, slot: 120 }, () => now++);
    expect(cache.write("big", ["x".repeat(200)])).toBe(false);
    cache.write("one", ["a".repeat(40)]);
    cache.write("two", ["b".repeat(40)]);
    cache.write("three", ["c".repeat(40)]);
    expect(cache.read("one", isList)).toBeUndefined();
    expect(cache.read("three", isList)).toEqual(["c".repeat(40)]);
    expect(cache.size()).toBeLessThanOrEqual(130);
  });

  it("takes only well-formed slot names", () => {
    const cache = new SealedCache(shelf(), sealer("a.d1"));
    expect(cache.write("chat", [])).toBe(true);
    expect(cache.write("mepedia:page:abc_123", [])).toBe(true);
    expect(cache.write("#index", [])).toBe(false);
    expect(cache.write("Trip to Lisbon", [])).toBe(false);
  });
});
