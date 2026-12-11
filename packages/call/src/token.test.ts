import { createHmac } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { CALL_TOKEN_LIFETIME_SECONDS, mintCallToken, readCallTokenKey, verifyCallToken } from "./token.ts";

const KEY = new Uint8Array(32).map((_, index) => index + 1);
const OTHER = new Uint8Array(32).fill(9);
const CALL = "AAAAAAAAAAAAAAAAAAAAAA";
const SLOT = "acct_123";
const NOW = 1_790_000_000_000;

describe("the per-call token", () => {
  test("is v1, the call, the slot, the expiry and an HMAC-SHA-256 over them with a fixed label", async () => {
    const token = await mintCallToken(KEY, CALL, SLOT, NOW);
    const expires = NOW / 1000 + CALL_TOKEN_LIFETIME_SECONDS;
    const mac = createHmac("sha256", KEY).update(`sylo/call-token/v1\n${CALL}\n${SLOT}\n${expires}`).digest();
    expect(token).toBe(`v1.${CALL}.${SLOT}.${expires}.${encodeBase64url(new Uint8Array(mac))}`);
  });

  test("verifies while the call can last and names the call and its slot", async () => {
    const token = await mintCallToken(KEY, CALL, SLOT, NOW);
    expect(await verifyCallToken(KEY, token, NOW + 60_000)).toEqual({
      ok: true,
      claims: { call: CALL, slot: SLOT, expires: NOW / 1000 + CALL_TOKEN_LIFETIME_SECONDS },
    });
  });

  test("is refused once expired", async () => {
    const token = await mintCallToken(KEY, CALL, SLOT, NOW);
    expect(await verifyCallToken(KEY, token, NOW + CALL_TOKEN_LIFETIME_SECONDS * 1000)).toEqual({ ok: false, error: "expired" });
  });

  test("is refused under another key, or with any part changed", async () => {
    const token = await mintCallToken(KEY, CALL, SLOT, NOW);
    expect(await verifyCallToken(OTHER, token, NOW)).toEqual({ ok: false, error: "mac" });
    const [version, call, slot, expires, mac] = token.split(".");
    const changed = [
      [version, "BAAAAAAAAAAAAAAAAAAAAA", slot, expires, mac],
      [version, call, "acct_124", expires, mac],
      [version, call, slot, String(Number(expires) - 1), mac],
    ];
    for (const parts of changed) {
      expect(await verifyCallToken(KEY, parts.join("."), NOW)).toEqual({ ok: false, error: "mac" });
    }
  });

  test("is refused when it claims to live longer than a token can, even with a good MAC", async () => {
    const token = await mintCallToken(KEY, CALL, SLOT, NOW + 3_600_000);
    expect(await verifyCallToken(KEY, token, NOW)).toEqual({ ok: false, error: "expired" });
  });

  test("is refused when malformed", async () => {
    const token = await mintCallToken(KEY, CALL, SLOT, NOW);
    for (const bad of ["", "v1", token.replace("v1.", "v2."), `${token}.x`, token.replace(/\.[^.]+$/u, ".short"), token.replace(CALL, "short")]) {
      expect(await verifyCallToken(KEY, bad, NOW)).toEqual({ ok: false, error: "malformed" });
    }
  });

  test("won't mint for an id or slot of the wrong shape", async () => {
    await expect(mintCallToken(KEY, "short", SLOT, NOW)).rejects.toThrow();
    await expect(mintCallToken(KEY, CALL, "a.b", NOW)).rejects.toThrow();
  });
});

describe("the token key", () => {
  test("is base64url of at least 32 bytes", () => {
    expect(readCallTokenKey(encodeBase64url(KEY))).toEqual(KEY);
    expect(readCallTokenKey(encodeBase64url(KEY.slice(0, 31)))).toBeUndefined();
    expect(readCallTokenKey("not base64url!")).toBeUndefined();
    expect(readCallTokenKey(undefined)).toBeUndefined();
  });
});
