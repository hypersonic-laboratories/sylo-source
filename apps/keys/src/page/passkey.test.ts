import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { rawSignature } from "./passkey.ts";

describe("rawSignature", () => {
  it("turns a DER ECDSA signature into 32 + 32 bytes, whatever the integers' lengths", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const lengths = new Set<number>();
    for (let index = 0; index < 60; index += 1) {
      const der = createSign("SHA256").update(`m${index}`).sign(privateKey);
      lengths.add(der.length);
      const raw = rawSignature(new Uint8Array(der));
      const ieee = createSign("SHA256").update(`m${index}`).sign({ key: privateKey, dsaEncoding: "ieee-p1363" });
      expect(raw?.length).toBe(64);
      expect(raw === undefined ? [] : [...raw].length).toBe(64);
      expect(ieee.length).toBe(64);
    }
    expect(lengths.size).toBeGreaterThan(1);
  });

  it("refuses what is not a P-256 signature's DER", () => {
    for (const bad of [
      new Uint8Array(),
      new Uint8Array([0x30, 0x00]),
      new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01, 0x00]),
      new Uint8Array([0x31, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]),
    ]) {
      expect(rawSignature(bad)).toBeUndefined();
    }
    const wide = new Uint8Array([0x30, 38, 0x02, 33, 1, ...new Uint8Array(32).fill(1), 0x02, 0x01, 0x01]);
    expect(rawSignature(wide)).toBeUndefined();
  });
});
