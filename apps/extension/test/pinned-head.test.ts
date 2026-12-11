// The head the pairing pinned, read back and held to the grant it came with.
import type { SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { LinkStore } from "../src/link.ts";
import { readPinnedHead } from "../src/pinned-head.ts";

const ACCOUNT = new Uint8Array(32).fill(1);
const HEAD = new Uint8Array(32).fill(5);
const OTHER = new Uint8Array(32).fill(8);

function core(named: { account: Uint8Array; bundle: Uint8Array }): SyloCrypto {
  const decodeObject = (type: string) => {
    if (type === "bundle") {
      return { ok: true, id: HEAD, object: {} };
    }
    return type === "intent" ? { ok: true, id: new Uint8Array(32), object: named } : { ok: false, code: "invalid_object" };
  };
  return { decodeObject } as unknown as SyloCrypto;
}

function store(items: Record<string, unknown>): LinkStore {
  return { get: async (keys) => Object.fromEntries(keys.map((key) => [key, items[key]])), set: async () => undefined, remove: async () => undefined };
}

const kept = { "pairing.head": encodeBase64url(new Uint8Array([1, 2, 3])), "pairing.account": encodeBase64url(ACCOUNT) };
const grant = encodeBase64url(new Uint8Array([4]));

describe("the pinned head", () => {
  it("is read when it is a head and is the grant's bundle, for the account the pairing kept", async () => {
    expect(await readPinnedHead(store(kept), core({ account: ACCOUNT, bundle: HEAD }), grant)).toMatchObject({
      ok: true,
      head: new Uint8Array([1, 2, 3]),
      id: HEAD,
    });
  });

  it("is refused when it is gone, is not a head, is another head than the grant's, or the grant is another account's", async () => {
    const good = core({ account: ACCOUNT, bundle: HEAD });
    expect(await readPinnedHead(store({ "pairing.account": kept["pairing.account"] }), good, grant)).toEqual({ ok: false, code: "no_pin" });
    expect(await readPinnedHead(store({ "pairing.head": kept["pairing.head"] }), good, grant)).toEqual({ ok: false, code: "no_pin" });
    expect(await readPinnedHead(store(kept), { decodeObject: () => ({ ok: false, code: "invalid_object" }) } as unknown as SyloCrypto, grant)).toEqual({
      ok: false,
      code: "bad_pin",
    });
    expect(await readPinnedHead(store(kept), core({ account: ACCOUNT, bundle: OTHER }), grant)).toEqual({ ok: false, code: "unknown_bundle_head" });
    expect(await readPinnedHead(store(kept), core({ account: OTHER, bundle: HEAD }), grant)).toEqual({ ok: false, code: "wrong_account" });
  });
});
