import { describe, expect, it } from "vitest";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import { drawId } from "./ids.ts";

/** Sixteen bytes whose base64url starts with `-`: 62 is the top six bits of 0xf8. */
const DASHED = new Uint8Array(16).fill(0xf8);

const random = (length: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(length));

describe("a drawn id", () => {
  it("is 22 characters of base64url from sixteen random bytes", () => {
    const asked: number[] = [];
    // Fixed bytes: random ones start the id with - one time in 64 (a first byte of 0xf8 to 0xfb), and that draws again.
    const bytes = Uint8Array.from({ length: 16 }, (_, at) => at * 17);
    const id = drawId((length) => {
      asked.push(length);
      return bytes.slice(0, length);
    });
    expect(asked).toEqual([16]);
    expect(id).toBe(encodeBase64url(bytes));
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(decodeBase64url(id)).toEqual(bytes);
  });

  it("is drawn again while it would start with -, keeping the next draw whole", () => {
    expect(encodeBase64url(DASHED).startsWith("-")).toBe(true);
    const next = random(16);
    next[0] = 0x00;
    const draws = [DASHED, DASHED, next];
    expect(drawId(() => draws.shift() ?? new Uint8Array(16))).toBe(encodeBase64url(next));
    expect(draws).toEqual([]);
  });

  it("never starts with -, over more draws than one in 64 would leave clear", () => {
    // Without the redraw, one id in 64 starts with -: the chance that none of 4096 does is under one in 10^27.
    const ids = Array.from({ length: 4096 }, () => drawId(random));
    expect(ids.filter((id) => id.startsWith("-"))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
    // Every other first character still comes up (each misses 4096 draws with a chance near e^-65): the redraw narrows nothing else.
    expect(new Set(ids.map((id) => id[0])).size).toBe(63);
  });

  it("refuses a source that only draws ids starting with -", () => {
    expect(() => drawId(() => DASHED)).toThrow();
  });
});
