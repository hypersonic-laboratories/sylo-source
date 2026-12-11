import { afterEach, describe, expect, it, vi } from "vitest";
import { newId, randomBytes } from "./random.ts";
import { asOnPhone } from "./test-hermes.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("randomBytes", () => {
  it("takes Web Crypto's bytes where there is Web Crypto", () => {
    const fill = vi.spyOn(globalThis.crypto, "getRandomValues");
    try {
      expect(randomBytes(9)).toHaveLength(9);
      expect(fill).toHaveBeenCalledOnce();
    } finally {
      fill.mockRestore();
    }
  });

  it("on a phone, takes 14 bytes from each of the platform's v4 UUIDs, leaving out the version and variant bytes", () => {
    const uuids = ["00112233-4455-4677-8899-aabbccddeeff", "f0e1d2c3-b4a5-4697-a887-796a5b4c3d2e"];
    vi.stubGlobal("crypto", undefined);
    vi.stubGlobal("expo", { uuidv4: () => uuids.shift() ?? "" });
    const bytes = randomBytes(16);
    // Bytes 6 (0x46) and 8 (0x88) of each UUID hold its version and variant.
    expect([...bytes]).toEqual([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x77, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0xf0, 0xe1]);
    expect(uuids).toEqual([]);
  });

  it("fills any length on a phone, and refuses a UUID that isn't v4 or no source at all", () => {
    asOnPhone();
    expect(randomBytes(64)).toHaveLength(64);
    expect(new Set(Array.from({ length: 8 }, () => randomBytes(16).join())).size).toBe(8);
    vi.stubGlobal("expo", { uuidv4: () => "00112233-4455-1677-8899-aabbccddeeff" });
    expect(() => randomBytes(4)).toThrow("isn't a v4 UUID");
    vi.stubGlobal("expo", undefined);
    expect(() => randomBytes(4)).toThrow("No secure random source");
  });
});

describe("newId", () => {
  it("is a v4 UUID with Web Crypto and on a phone", () => {
    const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newId()).toMatch(v4);
    asOnPhone();
    expect(newId()).toMatch(v4);
  });
});
