// The shared paging helper: a listing is read to its last page whatever its length, and ends early only for a backend that is wrong.
import { describe, expect, it } from "vitest";
import { CHAIN_BOUND, MAX_PAGES, type Page, PagingRefused, readPages } from "./paging.ts";

/** A listing of `total` numbers served `size` to a page, the cursor being the last number given. */
function listing(total: number, size: number) {
  const asked: (number | undefined)[] = [];
  const page = async (from: number | undefined): Promise<Page<number, number>> => {
    asked.push(from);
    const first = from === undefined ? 0 : from + 1;
    const items = Array.from({ length: Math.max(0, Math.min(size, total - first)) }, (_, i) => first + i);
    const last = items.at(-1);
    return { items, ...(last !== undefined && last + 1 < total ? { next: last } : {}) };
  };
  return { page, asked };
}

describe("reading every page", () => {
  it("reads a listing of any length: hundreds of pages, none dropped", async () => {
    const { page, asked } = listing(50_000, 100);
    const items = await readPages(page, { order: "rising" });
    expect(items).toHaveLength(50_000);
    expect(items[0]).toBe(0);
    expect(items.at(-1)).toBe(49_999);
    expect(asked).toHaveLength(500);
  });

  it("is empty for a listing with nothing in it, and reads one page", async () => {
    const { page, asked } = listing(0, 100);
    expect(await readPages(page, { order: "rising" })).toEqual([]);
    expect(asked).toEqual([undefined]);
  });

  it("starts at the cursor it is given", async () => {
    const asked: number[] = [];
    const items = await readPages<string, number>(
      async (from) => {
        asked.push(from ?? -1);
        return from === 7 ? { items: ["a"], next: 9 } : { items: ["b"] };
      },
      { start: 7, order: "rising" },
    );
    expect(items).toEqual(["a", "b"]);
    expect(asked).toEqual([7, 9]);
  });

  it("refuses a cursor that does not move on, after one repeat", async () => {
    const asked: (number | undefined)[] = [];
    const stuck = async (from: number | undefined): Promise<Page<number, number>> => {
      asked.push(from);
      return { items: [1], next: 5 };
    };
    await expect(readPages(stuck, { order: "rising" })).rejects.toMatchObject({ name: "PagingRefused", reason: "cursor" });
    // asked from nothing, then from 5, which answered 5 again
    expect(asked).toEqual([undefined, 5]);
  });

  it("refuses a page with nothing in it that names a next, after one ask, whatever the cursor does", async () => {
    const asked: (number | undefined)[] = [];
    const endless = async (from: number | undefined): Promise<Page<number, number>> => {
      asked.push(from);
      if (asked.length > 3000) {
        throw new Error("a listing that never ends was still being read");
      }
      return { items: [], next: (from ?? 0) + 1 };
    };
    await expect(readPages(endless, { order: "rising", bound: { items: 1000 } })).rejects.toMatchObject({ name: "PagingRefused", reason: "empty" });
    expect(asked).toHaveLength(1);
    await expect(readPages(endless, { order: "opaque" })).rejects.toMatchObject({ reason: "empty" });
    // a caller that drops entries judges the page by what the backend held, not by what it kept
    const dropped = async (from: number | undefined): Promise<Page<number, number>> => ({ items: [], held: 3, ...(from === undefined ? { next: 1 } : {}) });
    expect(await readPages(dropped, { order: "rising" })).toEqual([]);
    const none = async (): Promise<Page<number, number>> => ({ items: [], held: 0, next: 1 });
    await expect(readPages(none, { order: "rising" })).rejects.toMatchObject({ reason: "empty" });
  });

  it("refuses a read that names a next page after 1000 pages, one item a page, rising and opaque", async () => {
    const asked: number[] = [];
    const endless = async (from: number | undefined): Promise<Page<number, number>> => {
      asked.push(from ?? 0);
      if (asked.length > 3000) {
        throw new Error("a listing that never ends was still being read");
      }
      return { items: [asked.length], next: asked.length };
    };
    await expect(readPages(endless, { order: "rising" })).rejects.toMatchObject({ name: "PagingRefused", reason: "pages" });
    expect(asked).toHaveLength(MAX_PAGES);
    asked.length = 0;
    await expect(readPages(endless, { order: "opaque", pages: 7 })).rejects.toMatchObject({ reason: "pages" });
    expect(asked).toHaveLength(7);
  });

  it("reads a listing of exactly 1000 pages whole, and refuses one of 1001", async () => {
    const whole = listing(MAX_PAGES, 1);
    expect(await readPages(whole.page, { order: "rising" })).toHaveLength(MAX_PAGES);
    expect(whole.asked).toHaveLength(MAX_PAGES);
    await expect(readPages(listing(MAX_PAGES + 1, 1).page, { order: "rising" })).rejects.toMatchObject({ reason: "pages" });
  });

  it("refuses a rising cursor that goes back, and an opaque one that comes back", async () => {
    const backwards = async (from: number | undefined): Promise<Page<number, number>> => ({ items: [1], next: from === undefined ? 9 : from - 1 });
    await expect(readPages(backwards, { order: "rising" })).rejects.toBeInstanceOf(PagingRefused);
    const asked: string[] = [];
    const circle = async (from: string | undefined): Promise<Page<number, string>> => {
      asked.push(from ?? "");
      return { items: [1], next: from === "b" ? "a" : "b" };
    };
    await expect(readPages(circle, { order: "opaque" })).rejects.toMatchObject({ reason: "cursor" });
    // a, then b (which names a), and no more: never round again
    expect(asked).toEqual(["", "b", "a"]);
  });

  it("takes an opaque cursor that does not rise, so long as it is new", async () => {
    const order = ["m", "c", "x"];
    const items = await readPages<number, string>(
      async (from) => {
        const at = from === undefined ? 0 : order.indexOf(from) + 1;
        return { items: [at], ...(order[at] === undefined ? {} : { next: order[at] }) };
      },
      { order: "opaque" },
    );
    expect(items).toEqual([0, 1, 2, 3]);
  });

  it("passes on whatever the page throws", async () => {
    await expect(
      readPages(
        async () => {
          throw new Error("offline");
        },
        { order: "rising" },
      ),
    ).rejects.toThrow("offline");
  });
});

describe("a bound the spec sets", () => {
  it("lets a listing reach its bound, and refuses the one past it", async () => {
    const at = listing(1000, 100);
    expect(await readPages(at.page, { order: "rising", bound: { items: 1000 } })).toHaveLength(1000);
    const over = listing(1001, 100);
    await expect(readPages(over.page, { order: "rising", bound: { items: 1000 } })).rejects.toMatchObject({ reason: "bound" });
  });

  it("counts bytes as well", async () => {
    const page = async (from: number | undefined): Promise<Page<Uint8Array, number>> => ({ items: [new Uint8Array(1024)], next: (from ?? 0) + 1 });
    await expect(readPages(page, { order: "rising", bound: { bytes: { max: 4096, of: (head) => head.length } } })).rejects.toMatchObject({ reason: "bound" });
  });

  it("holds the chain to the spec's 1000 heads and 16 MiB", () => {
    expect(CHAIN_BOUND.items).toBe(1000);
    expect(CHAIN_BOUND.bytes?.max).toBe(16 * 1024 * 1024);
  });
});
