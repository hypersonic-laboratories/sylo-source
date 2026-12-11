import { describe, expect, test } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { cancelBodySchema, decodeBindingRequest, depositRecipient, keySetSchema, redeemBodySchema, stampBodySchema } from "./binding.ts";

const key = (fill: number) => encodeBase64url(new Uint8Array(32).fill(fill));
const generation = (number: number, fill: number) => ({ generation: number, sign: key(fill), recipient: key(fill + 1), kem: 32 });

describe("the key set a build carries", () => {
  test("takes up to four generations, oldest first, and seals deposits to the newest", () => {
    const set = keySetSchema.parse({ env: "staging", generations: [generation(1, 1), generation(2, 3)] });
    expect(depositRecipient(set).generation).toBe(2);
    expect(depositRecipient(set).recipient).toEqual(new Uint8Array(32).fill(4));
  });

  test("refuses generations out of order, too many, none, another KEM, a short key or an unknown environment", () => {
    const refused = [
      { env: "staging", generations: [generation(2, 1), generation(1, 3)] },
      { env: "staging", generations: [generation(1, 1), generation(1, 3)] },
      { env: "staging", generations: [1, 2, 3, 4, 5].map((number) => generation(number, number)) },
      { env: "staging", generations: [] },
      { env: "staging", generations: [{ ...generation(1, 1), kem: 25722 }] },
      { env: "staging", generations: [{ ...generation(1, 1), sign: encodeBase64url(new Uint8Array(31)) }] },
      { env: "preview", generations: [generation(1, 1)] },
      { env: "staging", generations: [{ ...generation(1, 1), extra: true }] },
    ];
    for (const set of refused) {
      expect(keySetSchema.safeParse(set).success).toBe(false);
    }
  });
});

describe("the binding's requests", () => {
  test("redeem takes an intent, an activation key and, for a routine, an occurrence; nothing else", () => {
    const intent = encodeBase64url(new Uint8Array(200));
    const activation = encodeBase64url(new Uint8Array(120));
    expect(redeemBodySchema.safeParse({ intent, activation, occurrence: 1_790_000_000_000 }).success).toBe(true);
    expect(redeemBodySchema.safeParse({ intent, parent: intent, activation }).success).toBe(true);
    expect(redeemBodySchema.safeParse({ intent, activation, deposit: intent }).success).toBe(false);
    expect(redeemBodySchema.safeParse({ intent: encodeBase64url(new Uint8Array(4097)), activation }).success).toBe(false);
    expect(redeemBodySchema.safeParse({ intent, activation: encodeBase64url(new Uint8Array(2049)) }).success).toBe(false);
    expect(redeemBodySchema.safeParse({ intent, activation, occurrence: -1 }).success).toBe(false);
  });

  test("stamp takes one intent, and cancel a head, a statement or both", () => {
    const bytes = encodeBase64url(new Uint8Array(64));
    expect(stampBodySchema.safeParse({ intent: bytes }).success).toBe(true);
    expect(stampBodySchema.safeParse({ intent: bytes, heads: [] }).success).toBe(false);
    expect(cancelBodySchema.safeParse({ head: bytes }).success).toBe(true);
    expect(cancelBodySchema.safeParse({ cancel: bytes }).success).toBe(true);
    expect(cancelBodySchema.safeParse({}).success).toBe(false);
  });
});

describe("a request over the binding", () => {
  const account = encodeBase64url(new Uint8Array(32).fill(3));
  const intent = encodeBase64url(new Uint8Array(40).fill(1));
  const decode = (method: string, target: string, body = "") => decodeBindingRequest({ method, target, body });

  test("names its route and account, and decodes its body or query", () => {
    expect(decode("GET", `/v1/state/${account}`)).toEqual({ ok: true, route: "state", account: new Uint8Array(32).fill(3) });
    expect(decode("GET", `/v1/heads/${account}?from=2&limit=5`)).toMatchObject({ ok: true, route: "heads", query: { from: 2, limit: 5 } });
    expect(decode("POST", `/v1/stamp/${account}`, JSON.stringify({ intent }))).toMatchObject({
      ok: true,
      route: "stamp",
      body: { intent: new Uint8Array(40).fill(1) },
    });
  });

  test("is refused in the backend's order: target, route, size, account and query, then the body's JSON, then its members", () => {
    expect(decode("GET", `/v1/state/${account}#x`)).toEqual({ ok: false, code: "invalid_request" });
    expect(decode("GET", `/v1/state/${account}/more`)).toEqual({ ok: false, code: "not_found" });
    expect(decode("POST", `/v1/state/${account}`)).toEqual({ ok: false, code: "not_found" });
    expect(decode("GET", `/v1/state/${account}`, "{}")).toEqual({ ok: false, code: "too_large" });
    expect(decode("GET", `/v1/state/${account.slice(0, 42)}B`)).toEqual({ ok: false, code: "invalid_request" });
    expect(decode("GET", `/v1/state/${account}?from=1`)).toEqual({ ok: false, code: "invalid_request" });
    expect(decode("POST", `/v1/purge/${account}`)).toEqual({ ok: true, route: "purge", account: new Uint8Array(32).fill(3) });
    expect(decode("POST", `/v1/purge/${account}`, "{}")).toEqual({ ok: false, code: "too_large" });
    expect(decode("GET", `/v1/purge/${account}`)).toEqual({ ok: false, code: "not_found" });
    expect(decode("GET", `/v1/heads/${account}?from=1&from=2`)).toEqual({ ok: false, code: "invalid_request" });
    expect(decode("GET", `/v1/heads/${account}?limit=101`)).toEqual({ ok: false, code: "invalid_request" });
    expect(decode("POST", `/v1/stamp/${account}`, "[]")).toEqual({ ok: false, code: "malformed" });
    expect(decode("POST", `/v1/stamp/${account}`, '{"intent":"a","intent":"b"}')).toEqual({ ok: false, code: "malformed" });
    expect(decode("POST", `/v1/stamp/${account}`, JSON.stringify({ intent, extra: 1 }))).toEqual({ ok: false, code: "invalid_request" });
    expect(decode("POST", `/v1/cancel/${account}`, "{}")).toEqual({ ok: false, code: "invalid_request" });
  });
});
