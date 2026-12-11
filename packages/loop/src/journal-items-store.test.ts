import { describe, expect, it } from "vitest";
import { type ItemRead, MAX_ITEM_READS, mergeReads } from "./journal-items-store.ts";

// A small seeded generator, so a failure prints the seed that finds it again.
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("merging what items rest on", () => {
  it("never drops a unit, a thread or a message range of its inputs, and says it does not fit past the limit instead of cutting", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = generator(seed);
      const lists: ItemRead[][] = Array.from({ length: 1 + Math.floor(next() * 4) }, () =>
        Array.from({ length: Math.floor(next() * 8) }, () => {
          const unit = `chat:u${Math.floor(next() * 10)}`;
          const lo = Math.floor(next() * 50);
          return { unit, thread: next() < 0.5 ? `t${Math.floor(next() * 3)}` : undefined, lo, hi: lo + Math.floor(next() * 10) } as ItemRead;
        }),
      );
      const merged = mergeReads(...lists);
      for (const read of lists.flat()) {
        const covering = merged.reads.find((each) => each.unit === read.unit && each.thread === read.thread);
        const where = `seed ${seed}: ${JSON.stringify(read)} in ${JSON.stringify(merged.reads)}`;
        expect(covering, where).toBeDefined();
        expect(covering?.lo as number, where).toBeLessThanOrEqual(read.lo as number);
        expect(covering?.hi as number, where).toBeGreaterThanOrEqual(read.hi as number);
      }
      expect(merged.fits, `seed ${seed}`).toBe(merged.reads.length <= MAX_ITEM_READS);
    }
  });

  it("returns a list past the limit whole, with fits false", () => {
    const reads = Array.from({ length: MAX_ITEM_READS + 1 }, (_, k) => ({ unit: `run:r${k}`, lo: 1, hi: 2 }));
    const merged = mergeReads(reads.slice(0, 6), reads.slice(6));
    expect(merged.reads).toHaveLength(MAX_ITEM_READS + 1);
    expect(merged.fits).toBe(false);
    expect(mergeReads(reads.slice(0, MAX_ITEM_READS)).fits).toBe(true);
  });
});
