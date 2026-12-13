// biome-ignore-all lint/style/useNamingConvention: the library's own names, many of which end in IOS.
// biome-ignore-all lint/security/noSecrets: the library's names and the stand-in signed transactions, which only look random to the check.
// The iPhone's purchase interface over a stand-in for its library that behaves as the library does: a bought purchase comes back as the return
// value and through the updates listener, the account token comes back upper-cased, cancel and Ask to Buy reject the purchase and fire the error
// event, StoreKit leaves out an id it does not sell, the entitlements read throws as a whole when one entry fails verification, and finishing
// needs the library's own object back.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Purchases, StoreError, StoreTransaction } from "./types.ts";

type Listener = (event: unknown) => void;
type Outcome = { readonly bought: unknown; readonly asList?: boolean; readonly later?: boolean } | { readonly reject: unknown };

const iap = vi.hoisted(() => {
  const library = {
    calls: [] as string[],
    updates: new Set<Listener>(),
    errors: new Set<Listener>(),
    open: true as boolean | Error,
    unfinished: [] as unknown[],
    sold: [] as unknown[],
    products: undefined as unknown,
    entitlements: [] as unknown,
    changed: [] as unknown,
    storefront: "USA" as unknown,
    failure: new Map<string, unknown>(),
    outcome: undefined as Outcome | undefined,
    requests: [] as unknown[],
    finished: [] as unknown[],
  };
  const fail = (name: string) => {
    if (library.failure.has(name)) {
      throw library.failure.get(name);
    }
  };
  // As the library's listener wrapper does: each listener gets a transaction id once.
  const emit = (event: unknown) => {
    for (const listener of library.updates) {
      listener(event);
    }
  };
  const rejection = (code: unknown) => Object.assign(new Error("store error"), { code });
  return {
    state: library,
    emit,
    rejection,
    purchaseUpdatedListener: (listener: Listener) => {
      library.calls.push("purchaseUpdatedListener");
      const seen = new Set<unknown>();
      const wrapped: Listener = (event) => {
        const id = (event as { id?: unknown } | null)?.id;
        if (id === undefined || !seen.has(id)) {
          seen.add(id);
          listener(event);
        }
      };
      library.updates.add(wrapped);
      return { remove: () => library.updates.delete(wrapped) };
    },
    purchaseErrorListener: (listener: Listener) => {
      library.calls.push("purchaseErrorListener");
      library.errors.add(listener);
      return { remove: () => library.errors.delete(listener) };
    },
    initConnection: async () => {
      library.calls.push("initConnection");
      if (library.open instanceof Error) {
        throw library.open;
      }
      return library.open;
    },
    getPendingTransactionsIOS: async () => {
      library.calls.push("getPendingTransactionsIOS");
      return library.unfinished;
    },
    fetchProducts: async (request: { skus: string[]; type: string }) => {
      library.calls.push(`fetchProducts ${request.type}`);
      fail("fetchProducts");
      if (request.skus.length === 0) {
        throw rejection("empty-sku-list");
      }
      return library.products !== undefined ? library.products : library.sold.filter((entry) => request.skus.includes((entry as { id: string }).id));
    },
    requestPurchase: async (request: unknown) => {
      library.calls.push("requestPurchase");
      library.requests.push(request);
      const outcome = library.outcome;
      if (outcome === undefined) {
        throw rejection("sku-not-found");
      }
      if ("reject" in outcome) {
        for (const listener of library.errors) {
          listener({ code: (outcome.reject as { code?: unknown }).code });
        }
        throw outcome.reject;
      }
      if (outcome.later) {
        setTimeout(() => emit(outcome.bought), 0);
      } else {
        emit(outcome.bought);
      }
      return outcome.asList ? [outcome.bought] : outcome.bought;
    },
    getAvailablePurchases: async (options: unknown) => {
      library.calls.push(`getAvailablePurchases ${JSON.stringify(options)}`);
      fail("getAvailablePurchases");
      return library.entitlements;
    },
    restorePurchases: async () => {
      library.calls.push("restorePurchases");
      fail("restorePurchases");
    },
    finishTransaction: async (args: { purchase: unknown; isConsumable?: boolean }) => {
      library.calls.push(`finishTransaction ${String(args.isConsumable)}`);
      fail("finishTransaction");
      library.finished.push(args.purchase);
    },
    showManageSubscriptionsIOS: async () => {
      library.calls.push("showManageSubscriptionsIOS");
      fail("showManageSubscriptionsIOS");
      return library.changed;
    },
    getStorefront: async () => {
      library.calls.push("getStorefront");
      fail("getStorefront");
      return library.storefront;
    },
  };
});

vi.mock("expo-iap", () => ({
  purchaseUpdatedListener: iap.purchaseUpdatedListener,
  purchaseErrorListener: iap.purchaseErrorListener,
  initConnection: iap.initConnection,
  getPendingTransactionsIOS: iap.getPendingTransactionsIOS,
  fetchProducts: iap.fetchProducts,
  requestPurchase: iap.requestPurchase,
  getAvailablePurchases: iap.getAvailablePurchases,
  restorePurchases: iap.restorePurchases,
  finishTransaction: iap.finishTransaction,
  showManageSubscriptionsIOS: iap.showManageSubscriptionsIOS,
  getStorefront: iap.getStorefront,
}));

const APP = "im.sylo.app.example";
const PLUS = `${APP}.plus.monthly`;
const PRO = `${APP}.pro.monthly`;
const ACCOUNT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const state = iap.state;

/** A purchase as the library hands it over on the iPhone. */
function bought(id: string, productId = PLUS, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    transactionId: id,
    productId,
    originalTransactionIdentifierIOS: "900",
    purchaseToken: `header.payload-${id}.signature`,
    appAccountToken: ACCOUNT.toUpperCase(),
    purchaseState: "purchased",
    platform: "ios",
    store: "apple",
    storeId: "apple",
    quantity: 1,
    isAutoRenewing: true,
    transactionDate: 1_765_584_000_000,
    ...extra,
  };
}

function ours(id: string, productId = PLUS): StoreTransaction {
  return { id, originalId: "900", productId, signed: `header.payload-${id}.signature`, accountToken: ACCOUNT };
}

function product(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    platform: "ios",
    type: "subs",
    displayNameIOS: id === PRO ? "Pro" : "Plus",
    displayName: "ignored",
    title: "ignored",
    displayPrice: id === PRO ? "$114.99" : "$22.99",
    subscriptionPeriodUnitIOS: "month",
    subscriptionPeriodNumberIOS: "1",
    ...extra,
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const store = vi.fn<() => Promise<Purchases>>();

beforeEach(() => {
  Object.assign(state, {
    calls: [],
    open: true,
    unfinished: [],
    sold: [product(PLUS), product(PRO)],
    products: undefined,
    entitlements: [],
    changed: [],
    storefront: "USA",
    outcome: undefined,
    requests: [],
    finished: [],
  });
  state.updates.clear();
  state.errors.clear();
  state.failure.clear();
  vi.resetModules();
  store.mockImplementation(async () => (await import("./purchases.ios.ts")).purchases);
});

describe("listening", () => {
  it("registers the updates listener, then opens the connection, then drains the unfinished transactions, finishing none", async () => {
    state.unfinished = [bought("101")];
    const purchases = await store();
    const handed: StoreTransaction[] = [];
    purchases.listen((transaction) => handed.push(transaction));
    await settle();
    expect(state.calls).toEqual(["purchaseUpdatedListener", "initConnection", "getPendingTransactionsIOS"]);
    expect(handed).toEqual([ours("101")]);
  });

  it("hands on a transaction once when the listener and the drain both bring it", async () => {
    state.unfinished = [bought("101")];
    const purchases = await store();
    const handed: StoreTransaction[] = [];
    purchases.listen((transaction) => handed.push(transaction));
    await settle();
    iap.emit(bought("101"));
    iap.emit(bought("102"));
    expect(handed.map((transaction) => transaction.id)).toEqual(["101", "102"]);
  });

  it("passes over what it cannot read, without throwing", async () => {
    const purchases = await store();
    const handed: StoreTransaction[] = [];
    purchases.listen((transaction) => handed.push(transaction));
    for (const event of [null, "101", {}, bought("103", PLUS, { transactionId: undefined }), bought("104", PLUS, { appAccountToken: "not-a-uuid" })]) {
      expect(() => iap.emit(event)).not.toThrow();
    }
    // The library puts the transaction id where StoreKit gave no JWS: that is never handed on as the signed transaction.
    iap.emit(bought("105", PLUS, { purchaseToken: "105" }));
    expect(handed).toEqual([]);
  });

  it("drains on the next call whose connection opens when the first didn't, once per connection", async () => {
    state.open = iap.rejection("init-connection");
    state.unfinished = [bought("101")];
    const purchases = await store();
    const handed: StoreTransaction[] = [];
    purchases.listen((transaction) => handed.push(transaction));
    await settle();
    expect(state.calls).toEqual(["purchaseUpdatedListener", "initConnection"]);
    expect(handed).toEqual([]);
    // still closed: the call answers as the App Store not being there, and asks it nothing else
    await expect(purchases.products([PLUS])).resolves.toEqual({ ok: false, error: "unavailable" });
    expect(state.calls).toEqual(["purchaseUpdatedListener", "initConnection", "initConnection"]);
    state.open = true;
    await expect(purchases.storefront()).resolves.toBe("USA");
    await settle();
    expect(handed).toEqual([ours("101")]);
    await purchases.products([PLUS]);
    await purchases.entitlements([PLUS]);
    await settle();
    expect(state.calls.filter((call) => call === "initConnection" || call === "getPendingTransactionsIOS")).toEqual([
      "initConnection",
      "initConnection",
      "initConnection",
      "getPendingTransactionsIOS",
    ]);
  });

  it("drains to a listener that comes after the connection opened", async () => {
    state.unfinished = [bought("101")];
    const purchases = await store();
    await purchases.available();
    await settle();
    expect(state.calls).toEqual(["initConnection"]);
    const handed: StoreTransaction[] = [];
    purchases.listen((transaction) => handed.push(transaction));
    await settle();
    expect(state.calls).toEqual(["initConnection", "purchaseUpdatedListener", "getPendingTransactionsIOS"]);
    expect(handed).toEqual([ours("101")]);
  });

  it("stops on its stop, drains nothing after it, and takes one listener at a time", async () => {
    state.unfinished = [bought("101")];
    const purchases = await store();
    const first: StoreTransaction[] = [];
    const stop = purchases.listen((transaction) => first.push(transaction));
    const second: StoreTransaction[] = [];
    purchases.listen((transaction) => second.push(transaction));
    stop();
    await settle();
    iap.emit(bought("102"));
    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(state.updates.size).toBe(0);
    purchases.listen((transaction) => second.push(transaction));
    iap.emit(bought("103"));
    expect(second.map((transaction) => transaction.id)).toEqual(["103"]);
  });
});

describe("a purchase", () => {
  it("asks for the subscription with the account token and nothing else, and returns the transaction as signed, its token lower-cased", async () => {
    state.outcome = { bought: bought("201") };
    const purchases = await store();
    await expect(purchases.purchase(PLUS, ACCOUNT)).resolves.toEqual({ kind: "bought", transaction: ours("201") });
    expect(state.requests).toEqual([{ type: "subs", request: { apple: { sku: PLUS, appAccountToken: ACCOUNT } } }]);
    expect(state.calls.filter((call) => call.startsWith("finishTransaction"))).toEqual([]);
  });

  it("reads the purchase out of a list, and reads no original id as the transaction's own", async () => {
    state.outcome = { bought: bought("202", PRO, { originalTransactionIdentifierIOS: null }), asList: true };
    const purchases = await store();
    await expect(purchases.purchase(PRO, ACCOUNT)).resolves.toEqual({ kind: "bought", transaction: { ...ours("202", PRO), originalId: "202" } });
  });

  it("hands a bought transaction on at most once: the library's copy goes on when it comes before the return value, never after", async () => {
    const purchases = await store();
    const handed: string[] = [];
    purchases.listen((transaction) => handed.push(transaction.id));
    await settle();
    state.outcome = { bought: bought("203") };
    await purchases.purchase(PLUS, ACCOUNT);
    state.outcome = { bought: bought("204"), later: true };
    await purchases.purchase(PLUS, ACCOUNT);
    await settle();
    expect(handed).toEqual(["203"]);
  });

  it("gives one answer for a cancel or an Ask to Buy, though the library also fires its error event, and hands nothing on", async () => {
    const purchases = await store();
    const handed: string[] = [];
    purchases.listen((transaction) => handed.push(transaction.id));
    state.outcome = { reject: iap.rejection("user-cancelled") };
    await expect(purchases.purchase(PLUS, ACCOUNT)).resolves.toEqual({ kind: "cancelled" });
    state.outcome = { reject: iap.rejection("deferred-payment") };
    await expect(purchases.purchase(PLUS, ACCOUNT)).resolves.toEqual({ kind: "pending" });
    expect(handed).toEqual([]);
    iap.emit(bought("205"));
    expect(handed).toEqual(["205"]);
  });

  it("never sends a token that is not a UUID", async () => {
    const purchases = await store();
    await expect(purchases.purchase(PLUS, "account-7")).resolves.toEqual({ kind: "failed", error: "unknown" });
    expect(state.calls).not.toContain("requestPurchase");
  });

  it("reads an id the store does not sell as not available", async () => {
    const purchases = await store();
    await expect(purchases.purchase(`${APP}.max.monthly`, ACCOUNT)).resolves.toEqual({ kind: "failed", error: "product_unavailable" });
  });

  it("fails closed on an answer it cannot read", async () => {
    const purchases = await store();
    for (const answer of [null, [], { transactionId: "206" }, bought("206", PLUS, { purchaseToken: "206" }), bought("207", PRO)]) {
      state.outcome = { bought: answer };
      await expect(purchases.purchase(PLUS, ACCOUNT)).resolves.toEqual({ kind: "failed", error: "unknown" });
    }
    await expect(purchases.finish("206")).resolves.toBe(false);
  });

  it.each([
    ["pending", { kind: "pending" }],
    ["network-error", { kind: "failed", error: "network" }],
    ["iap-not-available", { kind: "failed", error: "not_allowed" }],
    ["item-unavailable", { kind: "failed", error: "product_unavailable" }],
    ["transaction-validation-failed", { kind: "failed", error: "unverified" }],
    ["not-prepared", { kind: "failed", error: "unavailable" }],
    ["developer-error", { kind: "failed", error: "unknown" }],
    ["purchase-error", { kind: "failed", error: "unknown" }],
  ])("reads the library's %s as %j", async (code, result) => {
    state.outcome = { reject: iap.rejection(code) };
    const purchases = await store();
    await expect(purchases.purchase(PLUS, ACCOUNT)).resolves.toEqual(result);
  });
});

describe("errors", () => {
  it.each<[unknown, StoreError]>([
    [iap.rejection("user-cancelled"), "cancelled"],
    [iap.rejection("network-error"), "network"],
    [iap.rejection("service-timeout"), "network"],
    [iap.rejection("iap-not-available"), "not_allowed"],
    [iap.rejection("item-unavailable"), "product_unavailable"],
    [iap.rejection("sku-not-found"), "product_unavailable"],
    [iap.rejection("transaction-validation-failed"), "unverified"],
    [iap.rejection("purchase-verification-failed"), "unverified"],
    [iap.rejection("init-connection"), "unavailable"],
    [iap.rejection("not-prepared"), "unavailable"],
    [iap.rejection("connection-closed"), "unavailable"],
    [iap.rejection("service-disconnected"), "unavailable"],
    [iap.rejection("billing-unavailable"), "unavailable"],
    [iap.rejection("feature-not-supported"), "unavailable"],
    [iap.rejection("query-product"), "unknown"],
    [iap.rejection("service-error"), "unknown"],
    [iap.rejection("E_USER_CANCELLED"), "unknown"],
    [iap.rejection(7), "unknown"],
    [new Error("no code"), "unknown"],
    ["a thrown string", "unknown"],
  ])("reads the rejection %s as %s", async (error, expected) => {
    state.failure.set("fetchProducts", error);
    const purchases = await store();
    await expect(purchases.products([PLUS])).resolves.toEqual({ ok: false, error: expected });
  });
});

describe("products", () => {
  it("maps the subscriptions the storefront sells, with the tier from our own ids, and leaves out an id it does not sell", async () => {
    const purchases = await store();
    await expect(purchases.products([PLUS, PRO, `${APP}.max.monthly`])).resolves.toEqual({
      ok: true,
      value: [
        { id: PLUS, tier: "plus", name: "Plus", price: "$22.99", period: { unit: "month", count: 1 } },
        { id: PRO, tier: "pro", name: "Pro", price: "$114.99", period: { unit: "month", count: 1 } },
      ],
    });
    expect(state.calls).toEqual(["initConnection", "fetchProducts subs"]);
  });

  it("leaves out an entry it cannot read, and takes the plain name where the iPhone's is missing", async () => {
    state.products = [
      product(PLUS, { displayNameIOS: undefined, displayName: "Plus monthly" }),
      product(PRO, { subscriptionPeriodUnitIOS: "empty" }),
      product(PRO, { displayPrice: "" }),
      product(PRO, { platform: "android" }),
      product(PRO, { type: "in-app" }),
      product(`${APP}.max.monthly`),
      null,
    ];
    const purchases = await store();
    const answer = await purchases.products([PLUS, PRO]);
    expect(answer).toEqual({ ok: true, value: [expect.objectContaining({ id: PLUS, name: "Plus monthly" })] });
  });

  it("asks nothing for no ids, and reads no answer as none sold", async () => {
    const purchases = await store();
    await expect(purchases.products([])).resolves.toEqual({ ok: true, value: [] });
    expect(state.calls).toEqual([]);
    state.products = null;
    await expect(purchases.products([PLUS])).resolves.toEqual({ ok: true, value: [] });
    state.products = { not: "a list" };
    await expect(purchases.products([PLUS])).resolves.toEqual({ ok: false, error: "unknown" });
  });
});

describe("entitlements and Restore", () => {
  it("reads only the active ones, keeps our ids, and reads a list that failed verification as unverified", async () => {
    state.entitlements = [bought("301"), bought("302", "com.example.other")];
    const purchases = await store();
    await expect(purchases.entitlements([PLUS, PRO])).resolves.toEqual({ ok: true, value: [ours("301")] });
    expect(state.calls).toEqual(["initConnection", 'getAvailablePurchases {"onlyIncludeActiveItemsIOS":true}']);
    state.failure.set("getAvailablePurchases", iap.rejection("transaction-validation-failed"));
    await expect(purchases.entitlements([PLUS])).resolves.toEqual({ ok: false, error: "unverified" });
  });

  it("fails closed on a list with an entry it cannot read", async () => {
    state.entitlements = [bought("303"), bought("304", PLUS, { purchaseToken: undefined })];
    const purchases = await store();
    await expect(purchases.entitlements([PLUS])).resolves.toEqual({ ok: false, error: "unknown" });
    state.entitlements = "not a list";
    await expect(purchases.entitlements([PLUS])).resolves.toEqual({ ok: false, error: "unknown" });
  });

  it("syncs with the App Store only when Restore asks, then reads the entitlements itself", async () => {
    state.entitlements = [bought("305")];
    const purchases = await store();
    purchases.listen(() => undefined);
    await purchases.available();
    await purchases.products([PLUS]);
    await purchases.entitlements([PLUS]);
    await purchases.manage();
    await purchases.storefront();
    state.outcome = { bought: bought("306") };
    await purchases.purchase(PLUS, ACCOUNT);
    await settle();
    expect(state.calls).not.toContain("restorePurchases");
    state.calls = [];
    await expect(purchases.restore([PLUS])).resolves.toEqual({ ok: true, value: [ours("305")] });
    expect(state.calls).toEqual(["restorePurchases", 'getAvailablePurchases {"onlyIncludeActiveItemsIOS":true}']);
  });

  it("answers a cancelled sign-in as cancelled, and reads nothing after it", async () => {
    state.failure.set("restorePurchases", iap.rejection("user-cancelled"));
    const purchases = await store();
    await expect(purchases.restore([PLUS])).resolves.toEqual({ ok: false, error: "cancelled" });
    expect(state.calls).toEqual(["initConnection", "restorePurchases"]);
  });
});

describe("finishing", () => {
  it("hands back the library's own object for a transaction it was given, by any path, and nothing else", async () => {
    const fromPurchase = bought("401");
    const fromListener = bought("402");
    const fromEntitlements = bought("403");
    const fromManage = bought("404");
    state.outcome = { bought: fromPurchase };
    state.entitlements = [fromEntitlements];
    state.changed = [fromManage];
    const purchases = await store();
    purchases.listen(() => undefined);
    await settle();
    iap.emit(fromListener);
    await purchases.purchase(PLUS, ACCOUNT);
    await purchases.entitlements([PLUS]);
    await purchases.manage();
    for (const id of ["401", "402", "403", "404"]) {
      await expect(purchases.finish(id)).resolves.toBe(true);
    }
    expect(state.finished).toHaveLength(4);
    for (const [index, object] of [fromPurchase, fromListener, fromEntitlements, fromManage].entries()) {
      expect(state.finished[index]).toBe(object);
    }
    expect(state.calls.filter((call) => call.startsWith("finishTransaction"))).toEqual(Array(4).fill("finishTransaction false"));
    await expect(purchases.finish("401")).resolves.toBe(false);
    await expect(purchases.finish("999")).resolves.toBe(false);
    expect(state.finished).toHaveLength(4);
  });

  it("answers false when the library refuses, and keeps the transaction to finish later", async () => {
    state.outcome = { bought: bought("405") };
    const purchases = await store();
    await purchases.purchase(PLUS, ACCOUNT);
    state.failure.set("finishTransaction", iap.rejection("service-error"));
    await expect(purchases.finish("405")).resolves.toBe(false);
    state.failure.clear();
    await expect(purchases.finish("405")).resolves.toBe(true);
  });
});

describe("the manage sheet, the storefront and the connection", () => {
  it("returns the transactions the sheet changed, or its error", async () => {
    state.changed = [bought("501", PRO)];
    const purchases = await store();
    await expect(purchases.manage()).resolves.toEqual({ ok: true, value: [ours("501", PRO)] });
    state.failure.set("showManageSubscriptionsIOS", iap.rejection("network-error"));
    await expect(purchases.manage()).resolves.toEqual({ ok: false, error: "network" });
  });

  it("gives the storefront's three letters, or nothing", async () => {
    const purchases = await store();
    await expect(purchases.storefront()).resolves.toBe("USA");
    for (const answer of ["", "US", "usa", 840, null]) {
      state.storefront = answer;
      await expect(purchases.storefront()).resolves.toBeUndefined();
    }
    state.failure.set("getStorefront", iap.rejection("unknown"));
    await expect(purchases.storefront()).resolves.toBeUndefined();
  });

  it("opens the connection once, and tries again after one that did not open", async () => {
    const purchases = await store();
    await expect(purchases.available()).resolves.toBe(true);
    await expect(purchases.available()).resolves.toBe(true);
    expect(state.calls).toEqual(["initConnection"]);
    vi.resetModules();
    const fresh = await store();
    state.calls = [];
    state.open = iap.rejection("init-connection");
    await expect(fresh.available()).resolves.toBe(false);
    state.open = false;
    await expect(fresh.available()).resolves.toBe(false);
    state.open = true;
    await expect(fresh.available()).resolves.toBe(true);
    expect(state.calls).toEqual(["initConnection", "initConnection", "initConnection"]);
  });
});
