// The one module that reaches the crypto core's server operations (./core.ts): the wrappers' answers turned into the app's verdicts, the options
// every instance is made with, and an instance that doesn't name the server it was asked for refused. The core itself is stood in for: what it
// checks is its own tests' and its vectors'.

import type { SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { CryptoUnavailable } from "../device/open-crypto.ts";
import { boundCore, coreSpeaksServer, instanceOptions, namingServer, openServerCore, SERVER_CORE_VERSION } from "./core.ts";

const ID = new Uint8Array(32).fill(9);
const IDENTITY = new Uint8Array(32).fill(4);
const KEY_ID = encodeBase64url(ID);

/** A stand-in for an instance's server operations, answering as the wrapper does, each verdict the test's. */
function instance(verdict: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const dropped = vi.fn();
  const challenge = { drop: dropped };
  const asked: unknown[] = [];
  const crypto = {
    coreVersion: 4,
    server: ID,
    dropAll: vi.fn(),
    normaliseOrigin: (address: string) => (address === address.toLowerCase() ? { ok: true, origin: address } : { ok: false, code: "invalid_object" }),
    serverChallenge: (origin: string) => ({ ok: true, challenge, nonce: new Uint8Array(32).fill(1), origin }),
    verifyServerProof: (input: unknown) => {
      asked.push(input);
      return verdict;
    },
    serverFingerprint: () => ({ ok: true, server: ID, fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" }),
    ...extra,
  };
  return { crypto: crypto as unknown as SyloCrypto, dropped, asked };
}

const PASSED = {
  ok: true,
  server: ID,
  identity: IDENTITY,
  fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN",
  env: "production",
  origin: "https://sylo.example.com",
  connect: "wss://sylo.example.com/connect",
  api: "https://sylo.example.com",
  release: "2026.12.1",
  apiVersion: "1.72",
  code: "email",
  proves: false,
  marked: false,
};

describe("the core's server operations", () => {
  it("are there from the core's version 4 on", () => {
    expect(SERVER_CORE_VERSION).toBe(4);
    expect(coreSpeaksServer(undefined)).toBe(false);
    expect(coreSpeaksServer(3)).toBe(false);
    expect(coreSpeaksServer(4)).toBe(true);
  });

  it("give a passing proof as the pin keeps it: key id and identity in base64url, the members as the core read them", () => {
    const { crypto, asked } = instance(PASSED);
    const core = boundCore(crypto);
    const challenge = core.challenge("https://sylo.example.com");
    expect(challenge).toEqual({ nonce: encodeBase64url(new Uint8Array(32).fill(1)), origin: "https://sylo.example.com" });
    const verdict = core.verify(challenge as NonNullable<typeof challenge>, "cHJvb2Y");
    expect(verdict).toEqual({
      ok: true,
      server: {
        identity: encodeBase64url(IDENTITY),
        keyId: KEY_ID,
        fingerprint: PASSED.fingerprint,
        origin: PASSED.origin,
        connect: PASSED.connect,
        api: PASSED.api,
        release: PASSED.release,
        apiVersion: PASSED.apiVersion,
        code: "email",
      },
      proves: false,
      marked: false,
    });
    expect(asked).toHaveLength(1);
  });

  it("give a changed key's fingerprint and a moved server's origin only as the core reports them, reading nothing from the proof", () => {
    const decoded = vi.fn(() => ({ ok: true, object: { identity: IDENTITY, origin: "https://192.0.2.5" } }));
    const changed = { ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" };
    const moved = { ok: false, code: "wrong_origin", origin: "https://sylo.example.net" };
    expect(verdictOf(instance(changed, { decodeObject: decoded }).crypto)).toEqual(changed);
    expect(verdictOf(instance(moved, { decodeObject: decoded }).crypto)).toEqual(moved);
    expect(verdictOf(instance({ ok: false, code: "server_changed" }, { decodeObject: decoded }).crypto)).toEqual({ ok: false, code: "server_changed" });
    expect(verdictOf(instance({ ok: false, code: "wrong_origin" }, { decodeObject: decoded }).crypto)).toEqual({ ok: false, code: "wrong_origin" });
    expect(decoded).not.toHaveBeenCalled();
  });

  it("pass on nothing beside a code that may carry nothing, nor the other code's report", () => {
    const extra = { fingerprint: "ABCDE-FGHJK-MNPQR-STUVW", origin: "https://sylo.example.net" };
    expect(verdictOf(instance({ ok: false, code: "bad_signature", ...extra }).crypto)).toEqual({ ok: false, code: "bad_signature" });
    expect(verdictOf(instance({ ok: false, code: "wrong_challenge", ...extra }).crypto)).toEqual({ ok: false, code: "wrong_challenge" });
    expect(verdictOf(instance({ ok: false, code: "server_changed", origin: extra.origin }).crypto)).toEqual({ ok: false, code: "server_changed" });
    expect(verdictOf(instance({ ok: false, code: "wrong_origin", fingerprint: extra.fingerprint }).crypto)).toEqual({ ok: false, code: "wrong_origin" });
  });

  it("give any other refusal as its code, and one they don't know as other", () => {
    expect(verdictOf(instance({ ok: false, code: "wrong_env" }).crypto)).toEqual({ ok: false, code: "wrong_env" });
    expect(verdictOf(instance({ ok: false, code: "something_new" }).crypto)).toEqual({ ok: false, code: "other" });
  });

  it("take an address only as the core normalises it, and let go of a challenge no proof came back for", () => {
    const { crypto, dropped } = instance(PASSED);
    const core = boundCore(crypto);
    expect(core.normalise("https://Sylo.example.com")).toBeUndefined();
    expect(core.normalise("https://sylo.example.com")).toBe("https://sylo.example.com");
    const challenge = core.challenge("https://sylo.example.com");
    core.drop(challenge as NonNullable<typeof challenge>);
    expect(dropped).toHaveBeenCalledTimes(1);
  });
});

/** The verdict `crypto`'s core gives a proof for a challenge it drew. */
function verdictOf(crypto: SyloCrypto) {
  const core = boundCore(crypto);
  const challenge = core.challenge("https://sylo.example.com");
  return core.verify(challenge as NonNullable<typeof challenge>, "cHJvb2Y");
}

describe("the options and the instance", () => {
  it("are today's for an install with no pin, and carry the pinned key id as 32 bytes and the connection proofs' wiring for one", () => {
    expect(instanceOptions("production", undefined)).toEqual({ environment: "production" });
    expect(instanceOptions("production", KEY_ID)).toEqual({ environment: "production", server: ID, activations: "proven" });
    expect(() => instanceOptions("production", "short")).toThrow(CryptoUnavailable);
  });

  it("refuse an instance that doesn't name the server it was made for, as an older core or wrapper drops the option", () => {
    const old = instance(PASSED, { server: undefined });
    expect(() => namingServer(old.crypto, KEY_ID)).toThrow(CryptoUnavailable);
    expect(old.crypto.dropAll).toHaveBeenCalled();
    const named = instance(PASSED);
    expect(namingServer(named.crypto, KEY_ID)).toBe(named.crypto);
    expect(namingServer(old.crypto, undefined)).toBe(old.crypto);
  });

  it("open no core's part on a device whose core is older than version 4", async () => {
    const older = instance(PASSED, { coreVersion: 3, server: undefined });
    expect(await openServerCore("production", undefined, async () => older.crypto)).toBeUndefined();
    expect(older.crypto.dropAll).toHaveBeenCalled();
    expect(await openServerCore("production", KEY_ID, async () => instance(PASSED).crypto)).toBeDefined();
  });
});
