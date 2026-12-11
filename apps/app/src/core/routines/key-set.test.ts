import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { lockRecipient } from "./key-set.ts";

const b = (byte: number): string => encodeBase64url(new Uint8Array(32).fill(byte));
const local = (lock: boolean): string =>
  JSON.stringify({ env: "local", generations: [{ generation: 1, sign: b(1), recipient: b(2), kem: 32, ...(lock ? { lock: b(3) } : {}) }] });

describe("the lock key a build pins", () => {
  it("is the newest generation's lock key of the build's key set", () => {
    expect(lockRecipient("local", local(true))).toEqual(new Uint8Array(32).fill(3));
  });

  it("is none where the set has no lock key, so Locked offers no password", () => {
    expect(lockRecipient("local", local(false))).toBeUndefined();
    expect(lockRecipient("local", undefined)).toBeUndefined();
  });

  it("is none for a set a build can't start with, and a local set never serves staging", () => {
    expect(lockRecipient("local", "not json")).toBeUndefined();
    expect(lockRecipient("staging", local(true))).toBeUndefined();
  });
});
