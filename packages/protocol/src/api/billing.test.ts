import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import {
  APPLE_FINAL_REFUSALS,
  APPLE_NOTIFICATION_JWS,
  APPLE_NOTIFICATION_LIMIT,
  APPLE_PRODUCT_SUFFIXES,
  APPLE_TRANSACTION_LIMIT,
  appleBeginBodySchema,
  appleBeginSchema,
  appleTransactionBodySchema,
  BILLING_OFFERS,
  billingCodeSchema,
  billingErrorStatuses,
  billingPaths,
  billingStateSchema,
  billingUrlSchema,
  checkoutBodySchema,
  codeBodySchema,
  portalBodySchema,
  sourceOf,
  sourcesOf,
  testCardBodySchema,
} from "./billing.ts";

// A made-up account token of the backend's shape, a lower-case UUID version 4.
const TOKEN = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PERIOD_END = Date.UTC(2027, 0, 10, 12);

// `GET /billing` as a backend without Apple's path answers it: no `sources`, no `apple`, and a subscription without `source`.
const today = {
  open: true,
  plan: "plus",
  offers: { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } },
  subscription: { status: "active", periodEnd: PERIOD_END, cancelAtPeriodEnd: false },
  code: { code: "JANE", applies: false },
};

// The same with Apple's members: an Apple subscription in its grace period with a downgrade waiting, while Stripe's is live too.
const withApple = {
  ...today,
  plan: "pro",
  subscription: { status: "past_due", periodEnd: PERIOD_END, cancelAtPeriodEnd: true, source: "apple", renewsAs: "plus_month", alsoLive: "stripe" },
  sources: { web: true, apple: true },
  apple: { token: TOKEN },
};

/** The value with a member nobody has named added to every object in it, at every depth. */
function withUnknown(value: unknown): unknown {
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return { ...Object.fromEntries(Object.entries(value).map(([key, member]) => [key, withUnknown(member)])), later: { added: 1 } };
}

const segment = (json: unknown): string => encodeBase64url(new TextEncoder().encode(JSON.stringify(json)));
/** A certificate's base64 for a DER of `bytes` bytes. */
const certificate = (bytes: number): string => "A".repeat(4 * Math.ceil(bytes / 3));
const SIGNATURE = encodeBase64url(new Uint8Array(64));

/** A compact JWS shaped as StoreKit signs a transaction: a header carrying the chain (leaf, intermediate, root) at about the sizes of Apple's. */
function storeKitTransaction(): string {
  const header = { alg: "ES256", x5c: [certificate(1076), certificate(795), certificate(583)] };
  const payload = {
    transactionId: "2000000000000002",
    originalTransactionId: "2000000000000001",
    bundleId: "com.example.app",
    productId: `com.example.app.${APPLE_PRODUCT_SUFFIXES.plus_month}`,
    type: "Auto-Renewable Subscription",
    inAppOwnershipType: "PURCHASED",
    environment: "Sandbox",
    signedDate: PERIOD_END,
    expiresDate: PERIOD_END,
    appAccountToken: TOKEN,
  };
  return `${segment(header)}.${segment(payload)}.${SIGNATURE}`;
}

describe("GET /billing as a client reads it", () => {
  it("reads an answer without Apple's members exactly as it was sent, open or closed", () => {
    expect(billingStateSchema.parse(today)).toStrictEqual(today);
    expect(billingStateSchema.parse({ ...today, subscription: null, code: null })).toStrictEqual({ ...today, subscription: null, code: null });
    expect(billingStateSchema.parse({ open: false })).toStrictEqual({ open: false });
  });

  it("takes an answer without `sources` as the web's way alone, and a subscription without `source` as Stripe's", () => {
    const read = billingStateSchema.parse(today);
    if (!read.open || read.subscription === null) {
      throw new Error("expected an open answer with a subscription");
    }
    expect(sourcesOf(read)).toEqual({ web: true, apple: false });
    expect(sourceOf(read.subscription)).toBe("stripe");
  });

  it("reads Apple's members where a backend sends them", () => {
    const read = billingStateSchema.parse(withApple);
    expect(read).toStrictEqual(withApple);
    if (!read.open || read.subscription === null) {
      throw new Error("expected an open answer with a subscription");
    }
    expect(sourcesOf(read)).toEqual({ web: true, apple: true });
    expect(sourceOf(read.subscription)).toBe("apple");
    const appleOnly = billingStateSchema.parse({
      ...withApple,
      offers: { plus_month: null, pro_month: null },
      code: null,
      sources: { web: false, apple: true },
    });
    expect(appleOnly.open && sourcesOf(appleOnly)).toEqual({ web: false, apple: true });
    expect(billingStateSchema.parse({ ...today, subscription: null, sources: { web: true, apple: false }, apple: null })).toMatchObject({ apple: null });
  });

  it("drops a member it doesn't know, in every object of the answer, and reads the rest as sent", () => {
    for (const answer of [today, withApple, { ...today, subscription: null, code: null }, { open: false }]) {
      expect(billingStateSchema.parse(withUnknown(answer))).toStrictEqual(answer);
    }
  });

  it("still refuses a member it knows that holds something else, and an answer missing one of today's members", () => {
    const subscription = withApple.subscription;
    for (const answer of [
      { ...withApple, sources: { web: "yes", apple: true } },
      { ...withApple, sources: { web: true } },
      { ...withApple, apple: { token: TOKEN.toUpperCase() } },
      { ...withApple, apple: { token: "not-a-token" } },
      { ...withApple, subscription: { ...subscription, source: "elsewhere" } },
      { ...withApple, subscription: { ...subscription, renewsAs: "max_month" } },
      { ...withApple, subscription: { ...subscription, alsoLive: "web" } },
      { ...today, plan: "gold" },
      { ...today, offers: { plus_month: null } },
      { open: true, plan: "free" },
      { open: "false" },
    ]) {
      expect(billingStateSchema.safeParse(answer).success).toBe(false);
    }
  });
});

describe("the other answers a client reads", () => {
  it("drop a member they don't know", () => {
    expect(billingUrlSchema.parse({ url: "https://checkout.stripe.com/c/pay/x", later: 1 })).toStrictEqual({ url: "https://checkout.stripe.com/c/pay/x" });
    expect(billingCodeSchema.parse({ code: "JANE", later: 1 })).toStrictEqual({ code: "JANE" });
    expect(appleBeginSchema.parse({ token: TOKEN, later: 1 })).toStrictEqual({ token: TOKEN });
  });

  it("take Begin's token only as a lower-case UUID", () => {
    for (const token of [TOKEN.toUpperCase(), TOKEN.replaceAll("-", ""), TOKEN.replace("-4ccc-", "-1ccc-"), `${TOKEN}0`, ""]) {
      expect(appleBeginSchema.safeParse({ token }).success).toBe(false);
    }
  });

  it("take Begin's token only as a random UUID: version 4, and RFC 9562's variant, 8, 9, a or b", () => {
    const takes = (version: string, variant: string) => appleBeginSchema.safeParse({ token: `aaaaaaaa-bbbb-${version}ccc-${variant}ddd-eeeeeeeeeeee` }).success;
    const digits = Array.from({ length: 16 }, (_, digit) => digit.toString(16));
    expect(digits.filter((version) => takes(version, "8"))).toEqual(["4"]);
    expect(digits.filter((variant) => takes("4", variant))).toEqual(["8", "9", "a", "b"]);
  });
});

describe("the bodies the backend reads", () => {
  it("refuse a member the route doesn't list", () => {
    const bodies: ReadonlyArray<readonly [{ safeParse(value: unknown): { success: boolean } }, Record<string, unknown>]> = [
      [checkoutBodySchema, { offer: "plus_month", return: "web" }],
      [portalBodySchema, { return: "app", switch: "pro_month" }],
      [codeBodySchema, { code: "jane" }],
      [testCardBodySchema, { kind: "saved" }],
      [appleBeginBodySchema, { offer: "pro_month" }],
      [appleTransactionBodySchema, { signed: storeKitTransaction() }],
    ];
    for (const [schema, body] of bodies) {
      expect(schema.safeParse(body).success).toBe(true);
      expect(schema.safeParse({ ...body, later: 1 }).success).toBe(false);
    }
    expect(appleBeginBodySchema.safeParse({ offer: "max_month" }).success).toBe(false);
  });

  it("take a transaction of the size StoreKit signs, whose header carrying three certificates runs past 4 KiB", () => {
    const signed = storeKitTransaction();
    expect(signed.split(".")[0]?.length).toBeGreaterThan(4096);
    expect(appleTransactionBodySchema.safeParse({ signed }).success).toBe(true);
    expect(APPLE_NOTIFICATION_JWS.test(signed)).toBe(true);
  });

  it("refuse a transaction that is not a compact JWS with a signature of 64 bytes", () => {
    const [header = "", payload = ""] = storeKitTransaction().split(".");
    for (const signed of [
      `${header}.${payload}`,
      `${header}.${payload}.${SIGNATURE}.${SIGNATURE}`,
      `${header}.${payload}.${SIGNATURE.slice(1)}`,
      `${header}.${payload}.${SIGNATURE}A`,
      `${header}.${payload}=.${SIGNATURE}`,
      `${header}.+${payload.slice(1)}.${SIGNATURE}`,
      `.${payload}.${SIGNATURE}`,
      `${header}..${SIGNATURE}`,
    ]) {
      expect(appleTransactionBodySchema.safeParse({ signed }).success).toBe(false);
    }
  });
});

/** A compact JWS whose header and payload are `header` and `payload` characters long. */
const sized = (header: number, payload: number): string => `${"A".repeat(header)}.${"A".repeat(payload)}.${SIGNATURE}`;
const bytesOf = (body: unknown): number => new TextEncoder().encode(JSON.stringify(body)).length;

describe("Apple's signed objects", () => {
  it("bound a transaction's header to 8192 characters and its payload to 6144, which its body's limit holds", () => {
    const takes = (signed: string): boolean => appleTransactionBodySchema.safeParse({ signed }).success;
    expect([takes(sized(4500, 1500)), takes(sized(8192, 1)), takes(sized(8193, 1)), takes(sized(1, 6144)), takes(sized(1, 6145))]).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
    expect([takes(sized(0, 1)), takes(sized(1, 0))]).toEqual([false, false]);
    expect(bytesOf({ signed: sized(8192, 6144) })).toBeLessThanOrEqual(APPLE_TRANSACTION_LIMIT);
  });

  it("bound a notification's header to 8192 characters and its payload to 49152, which its body's limit holds", () => {
    const takes = (signed: string): boolean => APPLE_NOTIFICATION_JWS.test(signed);
    expect([takes(sized(4500, 20000)), takes(sized(8192, 1)), takes(sized(8193, 1)), takes(sized(1, 49152)), takes(sized(1, 49153))]).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
    expect([takes(sized(0, 1)), takes(sized(1, 0)), takes(`${sized(1, 1)}A`), takes(sized(1, 1).replace(".", ""))]).toEqual([false, false, false, false]);
    expect(bytesOf({ signedPayload: sized(8192, 49152) })).toBeLessThanOrEqual(APPLE_NOTIFICATION_LIMIT);
  });
});

describe("Apple's path", () => {
  it("has its three routes under /billing/apple, apart from every other billing route", () => {
    const apple = [billingPaths.appleBegin, billingPaths.appleTransaction, billingPaths.appleNotifications];
    expect(apple).toEqual(["/billing/apple/begin", "/billing/apple/transaction", "/billing/apple/notifications"]);
    expect(new Set(Object.values(billingPaths)).size).toBe(Object.values(billingPaths).length);
  });

  it("builds one product id per offer from the app's bundle id", () => {
    const ids = BILLING_OFFERS.map((offer) => `com.example.app.${APPLE_PRODUCT_SUFFIXES[offer]}`);
    expect(ids).toEqual(["com.example.app.plus.monthly", "com.example.app.pro.monthly"]);
  });

  it("gives its refusals their statuses", () => {
    expect([billingErrorStatuses.apple_other_account, billingErrorStatuses.apple_unverified, billingErrorStatuses.apple_environment]).toEqual([409, 422, 422]);
  });

  it("has the phone finish a transaction only after a refusal that can never pass, and keep it after every other code", () => {
    expect(APPLE_FINAL_REFUSALS).toEqual(["apple_other_account", "apple_unverified", "apple_environment", "malformed", "invalid_request", "too_large"]);
    // Every other code of the billing routes, each named, so a code added later is put on one side or the other on purpose.
    const kept = [
      "unauthenticated",
      "not_found",
      "forbidden",
      "not_open",
      "already_subscribed",
      "account_deleting",
      "no_customer",
      "code_invalid",
      "code_used",
      "rate_limited",
      "unavailable",
      "bad_signature",
    ];
    const final: readonly string[] = APPLE_FINAL_REFUSALS;
    expect(Object.keys(billingErrorStatuses).filter((code) => !final.includes(code))).toEqual(kept);
    for (const code of kept) {
      expect(final).not.toContain(code);
    }
  });
});
