// The extension's own check of the phone's approval before a payment's press (browser-box spec, rule 156): the heads the cloud sends make a chain of the
// account the extension paired with that holds the head it pinned, the approval is the phone's biometric key's for exactly this payment request, and an
// approval is used once.

import { readFileSync } from "node:fs";
import { type PaymentRequest, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, it } from "vitest";
import { PinnedHeads } from "../src/head-refresh.ts";
import { ACCOUNT_KEY, HEAD_KEY, NEWEST_KEY } from "../src/link.ts";
import { PayApprovals, SINCE_KEY, USES_KEY } from "../src/pay-approval.ts";
import { approval, extend, Memory, noSource, type Phone, phone } from "./pay-phone.ts";

const MINUTE = 60_000;
const NOW = Date.now();
const wasm = await WebAssembly.compile(readFileSync(new URL("../../../crypto/wasm/dist/wasm/sylo_crypto.wasm", import.meta.url)));

const request: PaymentRequest = {
  id: "request-1",
  run: "run-1",
  merchant: "shop.example.com",
  amount: 2499,
  currency: "USD",
  top: "https://shop.example.com",
  recogniser: "stripe",
  host: "api.stripe.com",
  expires: NOW + 10 * MINUTE,
};

let me: Phone;

beforeAll(async () => {
  me = await phone(NOW, wasm);
});

/** The extension's side: paired with `pinned` (its head pinned), its record of approvals begun ten minutes before the phone signed. */
function paired(store = new Memory(), pinned: Phone = me): { store: Memory; checks: PayApprovals } {
  store.kept.set(HEAD_KEY, encodeBase64url(pinned.heads.at(-1) ?? new Uint8Array()));
  store.kept.set(ACCOUNT_KEY, encodeBase64url(pinned.account));
  store.kept.set(SINCE_KEY, NOW - 10 * MINUTE);
  const heads = new PinnedHeads({ store, crypto: SyloCrypto.instantiate(wasm, { environment: "staging" }), source: noSource });
  return { store, checks: new PayApprovals({ heads, store, now: () => NOW + MINUTE }) };
}

describe("the phone's approval, checked by the extension", () => {
  it("takes the biometric approval of the paired account's phone for this payment request, and keeps its use", async () => {
    const { store, checks } = paired();
    const signed = await approval(me, request);
    const result = await checks.verify({ ...signed, heads: me.heads, request });
    expect(result).toMatchObject({ ok: true });
    expect(store.kept.get(USES_KEY)).toEqual([{ id: (result as { id: string }).id, at: NOW + MINUTE }]);
  });

  it("refuses the same approval a second time", async () => {
    const { checks } = paired();
    const signed = await approval(me, request);
    expect(await checks.verify({ ...signed, heads: me.heads, request })).toMatchObject({ ok: true });
    expect(await checks.verify({ ...signed, heads: me.heads, request })).toEqual({ ok: false, code: "used" });
  });

  it("refuses an approval for another amount, merchant, page, processor or run than the request the extension builds", async () => {
    const { checks } = paired();
    const signed = await approval(me, request);
    for (const other of [
      { ...request, amount: 249_900 },
      { ...request, merchant: "evil.example.net" },
      { ...request, top: "https://evil.example.net" },
      { ...request, host: "api.evil.example.net" },
      { ...request, recogniser: "other" },
      { ...request, run: "run-2" },
      { ...request, id: "request-2" },
    ]) {
      expect((await checks.verify({ ...signed, heads: me.heads, request: other })).ok, JSON.stringify(other)).toBe(false);
    }
  });

  it("takes a passcode key's approval as a biometric one's, and refuses one signed before the record began", async () => {
    const { checks } = paired();
    expect(await checks.verify({ ...(await approval(me, request, "passcode")), heads: me.heads, request })).toMatchObject({ ok: true });
    const store = new Memory();
    const late = paired(store);
    store.kept.set(SINCE_KEY, NOW + 5 * MINUTE);
    expect(await late.checks.verify({ ...(await approval(me, request)), heads: me.heads, request })).toEqual({ ok: false, code: "approval_used_up" });
  });

  it("refuses an approval that has run out, and takes the same one while it has not", async () => {
    // The phone signed it twenty minutes ago for five: its signed `exp` is fifteen minutes behind this extension's clock.
    const store = new Memory();
    const { checks } = paired(store);
    store.kept.set(SINCE_KEY, NOW - 60 * MINUTE);
    const old = await approval(me, request, "biometric", NOW - 20 * MINUTE);
    const refused = await checks.verify({ ...old, heads: me.heads, request });
    expect(refused.ok).toBe(false);
    expect(store.kept.get(USES_KEY), "an approval that ran out is not kept as used").toBeUndefined();
    // Signed three minutes ago for five, it is still good: only the signed `exp` decides.
    const recent = await approval(me, request, "biometric", NOW - 3 * MINUTE);
    expect(await checks.verify({ ...recent, heads: me.heads, request })).toMatchObject({ ok: true });
  });

  it("refuses a chain of another account, even one whose phone signed the approval", async () => {
    const theirs = await phone(NOW, wasm);
    const { checks } = paired();
    const signed = await approval(theirs, request);
    expect((await checks.verify({ ...signed, heads: theirs.heads, request })).ok).toBe(false);
  });

  it("moves the newest head forward with each approval, and refuses a chain cut short of it (a head that removed a device stays hidden no longer)", async () => {
    const mine = await phone(NOW, wasm);
    const { store, checks } = paired(new Memory(), mine);
    const first = mine.heads[0] ?? new Uint8Array();
    const newest = extend(mine, NOW + 1000);
    expect(store.kept.get(NEWEST_KEY)).toBeUndefined();
    const signed = await approval(mine, request);
    expect(await checks.verify({ ...signed, heads: mine.heads, request })).toMatchObject({ ok: true });
    expect(store.kept.get(NEWEST_KEY)).toBe(encodeBase64url(newest));
    // The pairing's head stays as it was: the grant is held to it on every connection.
    expect(store.kept.get(HEAD_KEY)).toBe(encodeBase64url(first));
    // The chain the cloud sends next stops short of the newest head the extension verified: refused, with the older head hidden no longer.
    const next = { ...request, id: "request-2" };
    const again = await approval(mine, next);
    expect((await checks.verify({ ...again, heads: [first], request: next })).ok).toBe(false);
    expect(await checks.verify({ ...again, heads: mine.heads, request: next })).toMatchObject({ ok: true });
  });

  it("refuses an extension that was never paired, or whose record of approvals never began", async () => {
    const signed = await approval(me, request);
    const store = new Memory();
    const heads = new PinnedHeads({ store, crypto: SyloCrypto.instantiate(wasm, { environment: "staging" }), source: noSource });
    const unpaired = new PayApprovals({ heads, store, now: () => NOW });
    store.kept.set(SINCE_KEY, NOW - MINUTE);
    expect((await unpaired.verify({ ...signed, heads: me.heads, request })).ok).toBe(false);
    const other = new Memory();
    const { checks } = paired(other);
    other.kept.delete(SINCE_KEY);
    expect(await checks.verify({ ...signed, heads: me.heads, request })).toEqual({ ok: false, code: "no_storage" });
  });

  it("begins the record of approvals once, at the first offer", async () => {
    const store = new Memory();
    let now = NOW;
    const heads = new PinnedHeads({ store, crypto: SyloCrypto.instantiate(wasm, { environment: "staging" }), source: noSource });
    const checks = new PayApprovals({ heads, store, now: () => now });
    await checks.began();
    now += 5 * MINUTE;
    await checks.began();
    expect(store.kept.get(SINCE_KEY)).toBe(NOW - 2 * MINUTE);
  });
});
