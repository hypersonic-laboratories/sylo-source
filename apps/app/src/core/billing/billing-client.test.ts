// The billing client's calls for the iPhone's purchases (backend API spec, rules 177 and 222), against a backend that answers each one as told: what
// is sent, and how each answer is sorted. A transaction's answer has three outcomes, and only two of them finish it.
import { APPLE_FINAL_REFUSALS, type BillingState, billingErrorStatuses, type OpenBillingState, sourceOf, sourcesOf } from "@sylo/protocol/api/billing";
import { describe, expect, it } from "vitest";
import { billingApi } from "./billing-api.ts";
import { BillingClient, type FetchFn } from "./billing-client.ts";

const ORIGIN = "https://api.example.com";
const TOKEN = ["backend", "token", "for", "tests"].join(".");
const ACCOUNT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SIGNED = ["header", "payload", "s".repeat(86)].join(".");
const DEC_10 = Date.UTC(2026, 11, 10, 12);

const today: OpenBillingState = {
  open: true,
  plan: "free",
  offers: { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } },
  subscription: null,
  code: null,
};
const withApple: OpenBillingState = {
  ...today,
  plan: "plus",
  offers: { plus_month: null, pro_month: null },
  subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false, source: "apple", renewsAs: null, alsoLive: null },
  sources: { web: false, apple: true },
  apple: { token: ACCOUNT },
};

type Call = { readonly url: string; readonly method: string; readonly body: unknown; readonly auth: string | null };

/** A backend that answers every call with `status` and `json` (a string is sent as it is), and records what it was asked. */
function backend(status: number, json: unknown): { fetch: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      auth: new Headers(init.headers).get("authorization"),
    });
    return new Response(typeof json === "string" ? json : JSON.stringify(json), { status });
  };
  return { fetch: fetchFn, calls };
}

const unreachable: FetchFn = async () => {
  throw new TypeError("network down");
};

const client = (fetchFn: FetchFn) => new BillingClient(ORIGIN, fetchFn);

describe("the account's token for Apple's sheet", () => {
  it("is asked for with the offer alone, under the session's token, and read from the answer", async () => {
    const { fetch: fetchFn, calls } = backend(200, { token: ACCOUNT });
    expect(await client(fetchFn).appleBegin(TOKEN, "pro_month")).toEqual({ ok: true, value: ACCOUNT });
    expect(calls).toEqual([{ url: `${ORIGIN}/billing/apple/begin`, method: "POST", body: { offer: "pro_month" }, auth: `Bearer ${TOKEN}` }]);
  });

  it("says why the backend wouldn't start, and takes no token that isn't one", async () => {
    expect(await client(backend(409, { error: "already_subscribed" }).fetch).appleBegin(TOKEN, "plus_month")).toEqual({
      ok: false,
      problem: "already_subscribed",
    });
    expect(await client(backend(409, { error: "account_deleting" }).fetch).appleBegin(TOKEN, "plus_month")).toEqual({
      ok: false,
      problem: "account_deleting",
    });
    expect(await client(backend(404, {}).fetch).appleBegin(TOKEN, "plus_month")).toEqual({ ok: false, problem: "not_found" });
    expect(await client(unreachable).appleBegin(TOKEN, "plus_month")).toEqual({ ok: false, problem: "network" });
    expect(await client(backend(200, { token: "not-a-uuid" }).fetch).appleBegin(TOKEN, "plus_month")).toEqual({ ok: false, problem: "unexpected" });
  });
});

describe("a transaction StoreKit signed, posted", () => {
  it("goes as it came, alone in its body, under the session's token", async () => {
    const { fetch: fetchFn, calls } = backend(200, withApple);
    await client(fetchFn).appleTransaction(TOKEN, SIGNED);
    expect(calls).toEqual([{ url: `${ORIGIN}/billing/apple/transaction`, method: "POST", body: { signed: SIGNED }, auth: `Bearer ${TOKEN}` }]);
  });

  it("is accepted on a 200, with the state the backend answered", async () => {
    expect(await client(backend(200, withApple).fetch).appleTransaction(TOKEN, SIGNED)).toEqual({ kind: "accepted", state: withApple });
  });

  it("is accepted on a 200 whose body doesn't read as the state: the backend took it, and the state is read again", async () => {
    expect(await client(backend(200, "<html></html>").fetch).appleTransaction(TOKEN, SIGNED)).toEqual({ kind: "accepted", state: undefined });
    expect(await client(backend(200, { open: true, plan: "free" }).fetch).appleTransaction(TOKEN, SIGNED)).toEqual({
      kind: "accepted",
      state: undefined,
    });
  });

  it("is refused for good on each of the protocol's final codes, at that code's own status", async () => {
    expect(APPLE_FINAL_REFUSALS.length).toBeGreaterThan(0);
    for (const code of APPLE_FINAL_REFUSALS) {
      const answer = await client(backend(billingErrorStatuses[code], { error: code }).fetch).appleTransaction(TOKEN, SIGNED);
      expect(answer, code).toEqual({ kind: "refused", code });
    }
  });

  it("is to be posted again on everything else: no answer, a status of its own, a code that isn't final, or one this build doesn't know", async () => {
    const tries: readonly [number, unknown, string][] = [
      [401, { error: "unauthenticated" }, "unauthenticated"],
      [404, { error: "not_found" }, "not_found"],
      [404, {}, "not_found"],
      [429, { error: "rate_limited" }, "rate_limited"],
      [502, { error: "unavailable" }, "unavailable"],
      [503, { error: "not_open" }, "not_open"],
      [500, "Internal Server Error", "unexpected"],
      [504, {}, "unexpected"],
      // not answered by the transaction route today, and not final if a backend ever does
      [409, { error: "account_deleting" }, "account_deleting"],
      [409, { error: "already_subscribed" }, "already_subscribed"],
      // a code this build's protocol doesn't list
      [409, { error: "apple_family_shared" }, "unexpected"],
      [422, { error: "apple_revoked" }, "unexpected"],
      // a final code at a status that isn't its own is not the backend's verdict
      [500, { error: "apple_unverified" }, "apple_unverified"],
      [409, { error: "too_large" }, "too_large"],
    ];
    for (const [status, json, problem] of tries) {
      const answer = await client(backend(status, json).fetch).appleTransaction(TOKEN, SIGNED);
      expect(answer, `${status} ${JSON.stringify(json)}`).toEqual({ kind: "retry", problem });
    }
    expect(await client(unreachable).appleTransaction(TOKEN, SIGNED)).toEqual({ kind: "retry", problem: "network" });
  });
});

describe("GET /billing for the iPhone", () => {
  it("reads Apple's members where the backend sends them", async () => {
    const result = await client(backend(200, withApple).fetch).state(TOKEN);
    expect(result).toStrictEqual({ ok: true, value: withApple });
    const read = result.ok && result.value.open ? result.value : undefined;
    expect(read && sourcesOf(read)).toEqual({ web: false, apple: true });
    expect(read?.subscription && sourceOf(read.subscription)).toBe("apple");
    expect(read?.apple?.token).toBe(ACCOUNT);
  });

  it("reads an older backend's answer, with none of them, as the web's way alone and a Stripe subscription", async () => {
    const older: BillingState = { ...today, plan: "plus", subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } };
    const result = await client(backend(200, older).fetch).state(TOKEN);
    expect(result).toStrictEqual({ ok: true, value: older });
    const read = result.ok && result.value.open ? result.value : undefined;
    expect(read && sourcesOf(read)).toEqual({ web: true, apple: false });
    expect(read?.subscription && sourceOf(read.subscription)).toBe("stripe");
    expect(read?.apple).toBeUndefined();
  });

  it("asks the backend to ask Apple again with apple=fresh, read as the plain state is", async () => {
    const fresh = backend(200, withApple);
    expect(await client(fresh.fetch).stateFromApple(TOKEN)).toEqual({ ok: true, value: withApple });
    expect(fresh.calls).toEqual([{ url: `${ORIGIN}/billing?apple=fresh`, method: "GET", body: undefined, auth: `Bearer ${TOKEN}` }]);
    const plain = backend(200, withApple);
    await client(plain.fetch).state(TOKEN);
    expect(plain.calls.map((call) => call.url)).toEqual([`${ORIGIN}/billing`]);
    expect(await client(backend(404, { error: "not_found" }).fetch).stateFromApple(TOKEN)).toEqual({ ok: true, value: { open: false } });
  });
});

describe("the calls bound to the session", () => {
  const failing = { backendToken: () => Promise.reject(new Error("signed out")) };

  it("are to be posted again when the session gives no token, and never reach the backend", async () => {
    const { fetch: fetchFn, calls } = backend(200, withApple);
    const api = billingApi(failing, client(fetchFn));
    expect(await api?.appleTransaction(SIGNED)).toEqual({ kind: "retry", problem: "network" });
    expect(await api?.appleBegin("plus_month")).toEqual({ ok: false, problem: "network" });
    expect(await api?.stateFromApple()).toEqual({ ok: false, problem: "network" });
    expect(calls).toEqual([]);
  });

  it("carry the session's token as it is when each call is made", async () => {
    const { fetch: fetchFn, calls } = backend(200, withApple);
    const tokens = [`${TOKEN}.1`, `${TOKEN}.2`];
    const api = billingApi({ backendToken: async () => tokens.shift() ?? TOKEN }, client(fetchFn));
    await api?.appleTransaction(SIGNED);
    await api?.stateFromApple();
    expect(calls.map((call) => call.auth)).toEqual([`Bearer ${TOKEN}.1`, `Bearer ${TOKEN}.2`]);
  });
});
