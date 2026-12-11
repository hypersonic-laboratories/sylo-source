import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { drawId } from "./ids.ts";

describe("an id your Sylo draws", () => {
  it("is 22 characters of base64url from the runtime's sixteen random bytes, never starting with -", () => {
    // Without the redraw, one id in 64 starts with -: the chance that none of 4096 does is under one in 10^27.
    const ids = Array.from({ length: 4096 }, () => drawId());
    expect(ids.every((id) => /^[A-Za-z0-9_-]{22}$/.test(id) && decodeBase64url(id)?.length === 16)).toBe(true);
    expect(ids.filter((id) => id.startsWith("-"))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
