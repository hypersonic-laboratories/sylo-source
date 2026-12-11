import { describe, expect, it } from "vitest";

import { createPacer, pictureBytes, pictureFileBytes, pictureSizeOf, pictureUri } from "./pictures.ts";

// "RIFF" + a length + "WEBP": the first twelve bytes of any WebP, padded to a whole group
const WEBP_HEAD = [0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
const base64 = (bytes: readonly number[]) => btoa(String.fromCharCode(...bytes));

describe("a picture's body", () => {
  it("is drawn from a data address of its own base64", () => {
    expect(pictureUri("UklGRg==")).toBe("data:image/webp;base64,UklGRg==");
  });

  it("is never put in a data address when it is not base64, so a body can't close the address and add to it", () => {
    for (const text of ["", "UklG Rg==", "UklGRg==\n", "x;charset=utf-8,<script>", "UklGRg==)", "UklG-Rg_"]) {
      expect(pictureUri(text)).toBeUndefined();
    }
  });

  it("decodes to the WebP's bytes, padded or not", () => {
    expect([...(pictureBytes(base64(WEBP_HEAD)) ?? [])]).toEqual(WEBP_HEAD);
    expect([...(pictureBytes("UklGRg") ?? [])]).toEqual([0x52, 0x49, 0x46, 0x46]);
    expect([...(pictureBytes("+/+/") ?? [])]).toEqual([0xfb, 0xff, 0xbf]);
  });

  it("does not decode text that is not base64", () => {
    expect(pictureBytes("not base64!")).toBeUndefined();
    expect(pictureBytes("")).toBeUndefined();
  });

  it("is a file three quarters of the body's size", () => {
    expect(pictureFileBytes(4000)).toBe(3000);
  });
});

describe("a picture's size", () => {
  it("is what its excerpt says, so a card holds its proportions before the picture arrives", () => {
    expect(pictureSizeOf("1024x768")).toEqual({ width: 1024, height: 768 });
  });

  it("is a square for an excerpt that says none", () => {
    expect(pictureSizeOf("A report on laptops")).toEqual({ width: 1, height: 1 });
  });
});

describe("the pacer", () => {
  it("lets the limit through in a window and holds the next until the first has aged out", async () => {
    let now = 0;
    const slept: number[] = [];
    const pace = createPacer({
      limit: 2,
      windowMs: 1000,
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
        now += ms;
      },
    });
    await pace();
    now = 100;
    await pace();
    expect(slept).toEqual([]);
    await pace();
    // the third waits for the first (at 0) to leave its window
    expect(slept).toEqual([901]);
    expect(now).toBe(1001);
  });

  it("serves callers in the order they asked", async () => {
    let now = 0;
    const order: number[] = [];
    const pace = createPacer({
      limit: 1,
      windowMs: 10,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });
    await Promise.all([1, 2, 3].map((n) => pace().then(() => order.push(n))));
    expect(order).toEqual([1, 2, 3]);
  });
});
