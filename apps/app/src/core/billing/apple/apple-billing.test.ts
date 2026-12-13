// The Plan screen's flows on the iPhone (Subscribe, Switch to Pro, Restore purchases, Apple's manage sheet and the App Store read as the screen opens),
// over a scripted App Store (../purchases/fake.ts), the real inbox, and a backend that answers as told. Each flow ends in a closed result; the plan
// always comes from the backend.
import type { BillingOffer, BillingState, OpenBillingState } from "@sylo/protocol/api/billing";
import { describe, expect, it } from "vitest";
import type { AppleOutcome, BillingProblem, BillingResult } from "../billing-client.ts";
import { FakePurchases, type FakeScript, fakeProduct, fakeTransaction } from "../purchases/fake.ts";
import type { StoreResult, StoreTransaction } from "../purchases/types.ts";
import { type AppleDeps, type AppleHeld, manage, readStore, restore, type StoreRead, subscribe } from "./apple-billing.ts";
import { AppleInbox } from "./inbox.ts";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PLUS = "im.sylo.app.staging.plus.monthly";
const PRO = "im.sylo.app.staging.pro.monthly";
const DEC_10 = Date.UTC(2026, 11, 10, 12);

function stateOf(token: string, plan: OpenBillingState["plan"] = "free", source?: "apple" | "stripe"): OpenBillingState {
  return {
    open: true,
    plan,
    offers: { plus_month: null, pro_month: null },
    subscription: source === undefined ? null : { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false, source, renewsAs: null, alsoLive: null },
    code: null,
    sources: { web: false, apple: true },
    apple: { token },
  };
}

/** One account's backend: `begin` answers its token (or `refuseBegin`), each post is answered from `answers` (accepted by default). */
class Backend {
  readonly begun: BillingOffer[] = [];
  readonly posted: string[] = [];
  reads = 0;
  freshReads = 0;
  reachable: boolean = true;
  refuseBegin: BillingProblem | undefined = undefined;
  readonly answers: AppleOutcome[] = [];
  /** Posts wait here, unanswered, while `holding` is set. */
  holding: boolean = false;
  readonly inFlight: ((outcome: AppleOutcome) => void)[] = [];
  readonly token: string;

  constructor(token: string) {
    this.token = token;
  }

  state(): Promise<BillingResult<BillingState>> {
    this.reads += 1;
    return Promise.resolve(this.reachable ? { ok: true, value: stateOf(this.token) } : { ok: false, problem: "network" });
  }

  stateFromApple(): Promise<BillingResult<BillingState>> {
    this.freshReads += 1;
    return Promise.resolve(this.reachable ? { ok: true, value: stateOf(this.token, "plus", "apple") } : { ok: false, problem: "network" });
  }

  appleBegin(offer: BillingOffer): Promise<BillingResult<string>> {
    this.begun.push(offer);
    if (!this.reachable) {
      return Promise.resolve({ ok: false, problem: "network" });
    }
    return Promise.resolve(this.refuseBegin === undefined ? { ok: true, value: this.token } : { ok: false, problem: this.refuseBegin });
  }

  appleTransaction(signed: string): Promise<AppleOutcome> {
    this.posted.push(signed);
    if (!this.reachable) {
      return Promise.resolve({ kind: "retry", problem: "network" });
    }
    if (this.holding) {
      return new Promise((resolve) => this.inFlight.push(resolve));
    }
    return Promise.resolve(this.answers.shift() ?? { kind: "accepted", state: stateOf(this.token, "plus", "apple") });
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await Promise.resolve();
  }
}

const SOLD = { ok: true, value: [fakeProduct(PLUS, "plus"), fakeProduct(PRO, "pro")] } as const;

/** A signed-in account on an iPhone whose App Store sells both plans. */
function iphone(script: Partial<FakeScript> = {}, token = A) {
  const store = new FakePurchases({ products: SOLD, ...script });
  const inbox = new AppleInbox(store);
  inbox.start();
  const backend = new Backend(token);
  const leave = inbox.attach(backend);
  const deps: AppleDeps = { api: backend, inbox, purchases: store, ids: [PLUS, PRO] };
  return { store, inbox, backend, deps, leave };
}

const held = (token: string | undefined, id: string, productId = PLUS): StoreTransaction => fakeTransaction({ id, productId, accountToken: token });
const ok = (value: readonly StoreTransaction[]): StoreResult<readonly StoreTransaction[]> => ({ ok: true, value });
const OTHER: AppleOutcome = { kind: "refused", code: "apple_other_account" };

/** A finish that never settles, as a stuck StoreKit call would; each id is still noted. */
function stuckFinish(store: FakePurchases): void {
  store.finish = (id) => {
    store.finishCalls.push(id);
    return new Promise<boolean>(() => undefined);
  };
}

/** Every fake here answers a microtask away: a flow still waiting once a timer has run is held. */
const orHeld = <T>(flow: Promise<T>): Promise<T | "held"> => Promise.race([flow, new Promise<"held">((resolve) => setTimeout(() => resolve("held"), 0))]);

describe("Subscribe", () => {
  it("asks the backend for the account's token, opens Apple's sheet with it, and draws the state the backend answered the purchase with", async () => {
    const { store, backend, deps } = iphone();
    const result = await subscribe(deps, "plus_month");
    expect(result).toEqual({ kind: "bought", state: stateOf(A, "plus", "apple") });
    expect(backend.begun).toEqual(["plus_month"]);
    expect(store.purchased).toEqual([{ id: PLUS, accountToken: A }]);
    expect(backend.posted).toHaveLength(1);
    expect(store.finishCalls).toHaveLength(1);
  });

  it("buys Pro's product for Switch to Pro, the same way", async () => {
    const { store, deps } = iphone();
    expect(await subscribe(deps, "pro_month")).toMatchObject({ kind: "bought" });
    expect(store.purchased).toEqual([{ id: PRO, accountToken: A }]);
  });

  it("opens no sheet when the backend won't start, and says why", async () => {
    for (const problem of ["already_subscribed", "account_deleting", "rate_limited", "not_found"] as const) {
      const { store, backend, deps } = iphone();
      backend.refuseBegin = problem;
      expect(await subscribe(deps, "plus_month"), problem).toEqual({ kind: "not-begun", problem });
      expect(store.purchased).toEqual([]);
    }
    const { store, backend, deps } = iphone();
    backend.reachable = false;
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "not-begun", problem: "network" });
    expect(store.purchased).toEqual([]);
  });

  it("buys nothing in a build with no products of its own", async () => {
    const { store, backend, deps } = iphone();
    expect(await subscribe({ ...deps, ids: [] }, "plus_month")).toEqual({ kind: "failed", error: "product_unavailable" });
    expect(backend.begun).toEqual([]);
    expect(store.purchased).toEqual([]);
  });

  it("says nothing was bought when the person closes the sheet, and the store's own error when it fails", async () => {
    const { backend, deps } = iphone({ purchases: [{ kind: "cancelled" }, { kind: "failed", error: "not_allowed" }] });
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "cancelled" });
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "failed", error: "not_allowed" });
    expect(backend.posted).toEqual([]);
  });

  it("waits on Ask to Buy, then posts the approved transaction when the store hands it over, and the open screen hears the plan", async () => {
    const { store, inbox, backend, deps } = iphone({ purchases: [{ kind: "pending" }] });
    const heard: BillingState[] = [];
    inbox.onAccepted((state) => heard.push(state));
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "pending" });
    expect(backend.posted).toEqual([]);
    store.emit(held(A, "approved"));
    await settle();
    expect(backend.posted).toEqual([held(A, "approved").signed]);
    expect(store.finishCalls).toEqual(["approved"]);
    expect(heard).toEqual([stateOf(A, "plus", "apple")]);
  });

  it("finishes a purchase the backend refused for good, and says which refusal", async () => {
    const { store, backend, deps } = iphone();
    backend.answers.push({ kind: "refused", code: "apple_environment" });
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "refused", code: "apple_environment" });
    expect(store.finishCalls).toHaveLength(1);
  });

  it("keeps a purchase the backend didn't answer (offline), says it's saved, and posts it at the next chance", async () => {
    const { store, inbox, backend, deps } = iphone();
    backend.answers.push({ kind: "retry", problem: "network" });
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "later" });
    expect(store.finishCalls).toEqual([]);
    inbox.nudge();
    await settle();
    expect(backend.posted).toHaveLength(2);
    expect(store.finishCalls).toHaveLength(1);
  });

  it("keeps a purchase for the account it was bought for when another signs in before it returns, even one StoreKit gave no token", async () => {
    // the returned transaction carries no token, so only the purchase's own owner says whose it is
    const { store, inbox, deps, leave } = iphone({ purchases: [{ kind: "bought", transaction: held(undefined, "bought") }] });
    const other = new Backend(B);
    const purchase = store.purchase.bind(store);
    store.purchase = async (id, token) => {
      leave();
      inbox.attach(other);
      return purchase(id, token);
    };
    expect(await subscribe(deps, "plus_month")).toEqual({ kind: "later" });
    await settle();
    expect(other.posted).toEqual([]);
    expect(store.finishCalls).toEqual([]);
  });
});

describe("Restore purchases", () => {
  it("posts each subscription found under this account and says it is restored", async () => {
    const { store, backend, deps } = iphone({ entitlements: { ok: true, value: [held(A, "1")] } });
    expect(await restore(deps)).toEqual({ kind: "restored", state: stateOf(A, "plus", "apple") });
    expect(store.opened.restore).toBe(1);
    expect(backend.posted).toEqual([held(A, "1").signed]);
    expect(store.finishCalls).toEqual(["1"]);
  });

  it("says when there is nothing to restore, and nothing when the person closes Apple's sign-in", async () => {
    expect(await restore(iphone().deps)).toEqual({ kind: "nothing" });
    expect(await restore(iphone({ sync: { ok: false, error: "cancelled" } }).deps)).toEqual({ kind: "cancelled" });
    expect(await restore(iphone({ sync: { ok: false, error: "network" } }).deps)).toEqual({ kind: "failed", error: "network" });
  });

  it("asks Apple for nothing when the account's token can't be read", async () => {
    const { store, backend, deps } = iphone({ entitlements: { ok: true, value: [held(A, "1")] } });
    backend.reachable = false;
    expect(await restore(deps)).toEqual({ kind: "later" });
    expect(store.opened.restore).toBe(0);
  });

  it("posts, on a second account, a subscription another account bought, under this one: the backend refuses it for good and it is finished", async () => {
    const { store, backend, deps } = iphone({ entitlements: { ok: true, value: [held(A, "1")] } }, B);
    backend.answers.push({ kind: "refused", code: "apple_other_account" });
    expect(await restore(deps)).toEqual({ kind: "refused", code: "apple_other_account" });
    expect(backend.posted).toEqual([held(A, "1").signed]);
    expect(store.finishCalls).toEqual(["1"]);
  });

  it("says try later when none was accepted and one is kept", async () => {
    const { backend, deps } = iphone({ entitlements: { ok: true, value: [held(A, "1"), held(A, "2", PRO)] } });
    backend.answers.push({ kind: "refused", code: "apple_unverified" }, { kind: "retry", problem: "unavailable" });
    expect(await restore(deps)).toEqual({ kind: "later" });
  });
});

describe("Apple's manage sheet", () => {
  it("posts what changed while it was open, then reads the state once with apple=fresh", async () => {
    const changed = [held(A, "up", PRO), held(undefined, "offer-code")];
    const { store, backend, deps } = iphone({ manage: { ok: true, value: changed } });
    expect(await manage(deps)).toEqual({ kind: "read", state: stateOf(A, "plus", "apple") });
    expect(store.opened.manage).toBe(1);
    expect(backend.posted.sort()).toEqual(changed.map((transaction) => transaction.signed).sort());
    expect(backend.freshReads).toBe(1);
    expect(backend.reads).toBe(1);
  });

  it("reads once with apple=fresh when nothing changed, and keeps what the screen shows when that read fails", async () => {
    const { backend, deps } = iphone();
    expect(await manage(deps)).toMatchObject({ kind: "read" });
    expect(backend.freshReads).toBe(1);
    backend.reachable = false;
    expect(await manage(deps)).toEqual({ kind: "unread", problem: "network" });
    expect(backend.freshReads).toBe(2);
  });

  it("reads nothing when the sheet didn't open", async () => {
    const { backend, deps } = iphone({ manage: { ok: false, error: "unavailable" } });
    expect(await manage(deps)).toEqual({ kind: "failed", error: "unavailable" });
    expect(backend.freshReads).toBe(0);
  });

  it("posts a changed transaction of another account's under no one here", async () => {
    const { backend, deps } = iphone({ manage: { ok: true, value: [held(B, "theirs")] } });
    await manage(deps);
    expect(backend.posted).toEqual([]);
  });
});

describe("the App Store as the Plan screen opens", () => {
  it("reads the storefront and the products, both or one, none, or the store's error", async () => {
    const state = stateOf(A);
    expect(await readStore(iphone().deps, state)).toEqual({
      storefront: "USA",
      products: { kind: "loaded", products: SOLD.value },
      held: "nothing",
    });
    const one = { ok: true, value: [fakeProduct(PRO, "pro")] } as const;
    expect((await readStore(iphone({ products: one }).deps, state)).products).toEqual({ kind: "loaded", products: one.value });
    expect((await readStore(iphone({ products: { ok: true, value: [] } }).deps, state)).products).toEqual({ kind: "none" });
    expect((await readStore(iphone({ products: { ok: false, error: "network" } }).deps, state)).products).toEqual({ kind: "failed", error: "network" });
    expect((await readStore(iphone({ storefront: undefined }).deps, state)).storefront).toBeUndefined();
  });

  it("posts again an entitlement of this account's, or of no account's, that the backend doesn't show as this account's Apple plan", async () => {
    const { backend, deps } = iphone({ entitlements: ok([held(A, "lost"), held(undefined, "outside", PRO)]) });
    expect((await readStore(deps, stateOf(A))).held).toBe("own");
    expect(backend.posted.sort()).toEqual([held(A, "lost").signed, held(undefined, "outside", PRO).signed].sort());
    // answered for good once, it isn't posted again at the next opening
    expect((await readStore(deps, stateOf(A))).held).toBe("own");
    await settle();
    expect(backend.posted).toHaveLength(2);
  });

  it("posts nothing when the backend already shows this account's Apple plan", async () => {
    const { backend, deps } = iphone({ entitlements: ok([held(A, "1")]) });
    await readStore(deps, stateOf(A, "plus", "apple"));
    const alsoLive: OpenBillingState = {
      ...stateOf(A, "plus", "stripe"),
      subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false, source: "stripe", renewsAs: null, alsoLive: "apple" },
    };
    await readStore(deps, alsoLive);
    await settle();
    expect(backend.posted).toEqual([]);
  });

  it("waits for the backend's answer to what it posts, so the screen still asks the App Store until it knows", async () => {
    const { backend, deps } = iphone({ entitlements: ok([held(undefined, "outside")]) });
    backend.holding = true;
    let read: StoreRead | undefined;
    void readStore(deps, stateOf(A)).then((answer) => {
      read = answer;
    });
    await settle();
    expect(backend.posted).toEqual([held(undefined, "outside").signed]);
    expect(read).toBeUndefined();
    backend.inFlight[0]?.(OTHER);
    await settle();
    expect(read?.held).toBe("taken");
  });

  it("reads an answer from before at the next opening, without posting again", async () => {
    const { store, backend, deps } = iphone({ entitlements: ok([held(undefined, "outside")]) });
    backend.answers.push(OTHER);
    expect((await readStore(deps, stateOf(A))).held).toBe("taken");
    expect((await readStore(deps, stateOf(A))).held).toBe("taken");
    expect(backend.posted).toHaveLength(1);
    expect(store.finishCalls).toEqual(["outside"]);
  });

  it("ends on the backend's answer though the store's finish never settles", async () => {
    const { store, deps } = iphone({ entitlements: ok([held(undefined, "outside")]) });
    stuckFinish(store);
    expect(await orHeld(readStore(deps, stateOf(A)))).toMatchObject({ held: "own" });
    expect(store.finishCalls).toEqual(["outside"]);
  });
});

describe("whose subscription this Apple account pays for", () => {
  const ApplePlus = stateOf(A, "plus", "apple");
  const cases: readonly {
    readonly name: string;
    readonly entitlements: StoreResult<readonly StoreTransaction[]>;
    readonly answers?: readonly AppleOutcome[];
    readonly reachable?: boolean;
    readonly state?: OpenBillingState;
    readonly held: AppleHeld;
    readonly posted: number;
  }[] = [
    { name: "none", entitlements: ok([]), held: "nothing", posted: 0 },
    { name: "this account's, accepted", entitlements: ok([held(A, "1")]), held: "own", posted: 1 },
    { name: "one with no token, accepted here", entitlements: ok([held(undefined, "1")]), held: "own", posted: 1 },
    { name: "one with no token, bound to another account", entitlements: ok([held(undefined, "1")]), answers: [OTHER], held: "taken", posted: 1 },
    { name: "this account's token, bound to another account", entitlements: ok([held(A, "1")]), answers: [OTHER], held: "taken", posted: 1 },
    { name: "another account's token", entitlements: ok([held(B, "1")]), held: "taken", posted: 0 },
    {
      name: "a post the backend asks to try again",
      entitlements: ok([held(undefined, "1")]),
      answers: [{ kind: "retry", problem: "unavailable" }],
      held: "taken",
      posted: 1,
    },
    { name: "a backend that isn't reached", entitlements: ok([held(undefined, "1")]), reachable: false, held: "taken", posted: 0 },
    {
      name: "one the backend refused as not verified",
      entitlements: ok([held(A, "1")]),
      answers: [{ kind: "refused", code: "apple_unverified" }],
      held: "nothing",
      posted: 1,
    },
    { name: "another account's beside this one's", entitlements: ok([held(A, "1"), held(B, "2")]), held: "taken", posted: 1 },
    { name: "entitlements StoreKit couldn't verify", entitlements: { ok: false, error: "unverified" }, held: "unknown", posted: 0 },
    { name: "entitlements StoreKit couldn't read", entitlements: { ok: false, error: "network" }, held: "unknown", posted: 0 },
    { name: "an Apple plan, paid for here", state: ApplePlus, entitlements: ok([held(A, "1")]), held: "own", posted: 0 },
    { name: "an Apple plan, another account's paid for here", state: ApplePlus, entitlements: ok([held(B, "1")]), held: "taken", posted: 0 },
    { name: "an Apple plan, one with no token paid for here", state: ApplePlus, entitlements: ok([held(undefined, "1")]), held: "unknown", posted: 0 },
    { name: "an Apple plan, nothing paid for here", state: ApplePlus, entitlements: ok([]), held: "nothing", posted: 0 },
    { name: "an Apple plan, entitlements unread", state: ApplePlus, entitlements: { ok: false, error: "unknown" }, held: "unknown", posted: 0 },
  ];

  it.each(cases)("$name: $held", async (c) => {
    const { backend, deps } = iphone({ entitlements: c.entitlements });
    backend.answers.push(...(c.answers ?? []));
    backend.reachable = c.reachable ?? true;
    expect((await readStore(deps, c.state ?? stateOf(A))).held).toBe(c.held);
    expect(backend.posted).toHaveLength(c.posted);
  });

  it("counts one with no token as this account's Apple plan once the backend accepted it here", async () => {
    const { store, backend, deps } = iphone();
    store.emit(held(undefined, "outside"));
    await settle();
    expect(backend.posted).toHaveLength(1);
    store.script.entitlements = ok([held(undefined, "outside")]);
    expect((await readStore(deps, stateOf(A, "plus", "apple"))).held).toBe("own");
    expect(backend.posted).toHaveLength(1);
  });
});

describe("a finish that never settles", () => {
  it("holds no flow: Subscribe, Restore and the way back from Apple's manage sheet each end on the backend's answer", async () => {
    const buying = iphone();
    stuckFinish(buying.store);
    expect(await orHeld(subscribe(buying.deps, "plus_month"))).toMatchObject({ kind: "bought" });
    const restoring = iphone({ entitlements: ok([held(A, "1")]) });
    stuckFinish(restoring.store);
    expect(await orHeld(restore(restoring.deps))).toMatchObject({ kind: "restored" });
    const managing = iphone({ manage: ok([held(A, "up", PRO)]) });
    stuckFinish(managing.store);
    expect(await orHeld(manage(managing.deps))).toMatchObject({ kind: "read" });
    expect([buying, restoring, managing].map((each) => each.store.finishCalls.length)).toEqual([1, 1, 1]);
  });
});

describe("a purchase made outside the app", () => {
  it("is posted under the account signed in, and finished with nobody told when another account already holds it", async () => {
    const { store, inbox, backend } = iphone();
    const heard: BillingState[] = [];
    inbox.onAccepted((state) => heard.push(state));
    backend.answers.push({ kind: "refused", code: "apple_other_account" });
    store.emit(held(undefined, "app-store-page"));
    await settle();
    expect(backend.posted).toEqual([held(undefined, "app-store-page").signed]);
    expect(store.finishCalls).toEqual(["app-store-page"]);
    expect(heard).toEqual([]);
  });
});
