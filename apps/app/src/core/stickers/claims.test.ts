import { describe, expect, it } from "vitest";

import { claimSettled, claimSticker, pendingClaims, watchClaims } from "./claims.ts";

describe("sticker claims", () => {
  it("keeps a claim until it is settled, once however often it is made, and never one no device may claim", () => {
    let told = 0;
    const stop = watchClaims(() => told++);
    claimSticker("hello-named");
    expect(pendingClaims()).toEqual([]);
    claimSticker("hello-kept-words");
    claimSticker("hello-kept-words");
    expect(pendingClaims()).toEqual(["hello-kept-words"]);
    expect(told).toBe(1);
    claimSettled("hello-kept-words");
    expect(pendingClaims()).toEqual([]);
    stop();
    claimSticker("hello-kept-words");
    expect(told).toBe(1);
    claimSettled("hello-kept-words");
  });
});
