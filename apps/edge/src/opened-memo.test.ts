// The memo of opened records: what it refuses to keep, what it lets go of, and that the keys' pin moving empties it.
import { describe, expect, it } from "vitest";
import { MEMO_ENTRY_BYTES, MEMO_TOTAL_BYTES, OpenedMemo } from "./opened-memo.ts";

const filled = (length: number, byte: number): Uint8Array => new Uint8Array(length).fill(byte);

describe("OpenedMemo", () => {
  it("skips a record past the entry limit, and drops what its address held before", () => {
    const memo = new OpenedMemo();
    const small = filled(10, 1);
    memo.put("a", small, small);
    expect(memo.get("a", small)).toBeDefined();
    const big = filled(MEMO_ENTRY_BYTES, 2);
    memo.put("a", big, big);
    expect(memo.size).toBe(0);
    expect(memo.get("a", small)).toBeUndefined();
    expect(memo.get("a", big)).toBeUndefined();
  });

  it("lets go of the least recently used first past the total limit", () => {
    const memo = new OpenedMemo();
    const piece = filled(MEMO_ENTRY_BYTES / 2 - 1, 3);
    const each = piece.byteLength * 2;
    const fits = Math.floor(MEMO_TOTAL_BYTES / each);
    for (let index = 0; index < fits; index += 1) {
      memo.put(`r${index}`, piece, piece);
    }
    expect(memo.size).toBe(fits);
    // Reading r0 makes r1 the oldest.
    expect(memo.get("r0", piece)).toBeDefined();
    memo.put("extra", piece, piece);
    expect(memo.get("r1", piece)).toBeUndefined();
    expect(memo.get("r0", piece)).toBeDefined();
    expect(memo.get("extra", piece)).toBeDefined();
    expect(memo.size).toBe(fits);
  });
});
