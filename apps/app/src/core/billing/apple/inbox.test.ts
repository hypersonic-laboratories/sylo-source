// The inbox over a scripted App Store (../purchases/fake.ts) and accounts whose backend answers each post as told: when it posts, under which account,
// how often, and what it finishes. The account rule is the point: one account's transaction is never posted under another.
import type { BillingState, OpenBillingState } from "@sylo/protocol/api/billing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppleOutcome, BillingClient, type BillingResult, type FetchFn } from "../billing-client.ts";
import { FakePurchases, fakeTransaction } from "../purchases/fake.ts";
import { AppleInbox, type InboxApi, RETRY_FIRST_MS, RETRY_LAST_MS } from "./inbox.ts";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PLUS = "im.sylo.app.staging.plus.monthly";

function stateOf(token: string | undefined, plan: OpenBillingState["plan"] = "free"): OpenBillingState {
  return {
    open: true,
    plan,
    offers: { plus_month: null, pro_month: null },
    subscription: null,
    code: null,
    ...(token === undefined ? {} : { sources: { web: false, apple: true }, apple: { token } }),
  };
}

/** One account's backend: its token in `GET /billing` (none: an older backend, or Apple's path closed), and each post answered from `answers`. */
class Account implements InboxApi {
  readonly posted: string[] = [];
  reads = 0;
  reachable: boolean = true;
  /** Posts wait here, unanswered, while `holding` is set: a post in flight. */
  holding: boolean = false;
  readonly inFlight: ((outcome: AppleOutcome) => void)[] = [];
  /** Reads of `GET /billing` wait here, unanswered, while `holdingReads` is set; each answers the account's state once let go. */
  holdingReads: boolean = false;
  readonly readsInFlight: (() => void)[] = [];
  readonly answers: AppleOutcome[] = [];
  readonly token: string | undefined;

  constructor(token: string | undefined) {
    this.token = token;
  }

  state(): Promise<BillingResult<BillingState>> {
    this.reads += 1;
    const answer = (): BillingResult<BillingState> => (this.reachable ? { ok: true, value: stateOf(this.token) } : { ok: false, problem: "network" });
    if (this.holdingReads) {
      return new Promise((resolve) => this.readsInFlight.push(() => resolve(answer())));
    }
    return Promise.resolve(answer());
  }

  appleTransaction(signed: string): Promise<AppleOutcome> {
    this.posted.push(signed);
    if (this.holding) {
      return new Promise((resolve) => this.inFlight.push(resolve));
    }
    return Promise.resolve(this.answers.shift() ?? { kind: "accepted", state: stateOf(this.token, "plus") });
  }
}

/** Lets every promise chain that is ready run to its end. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await Promise.resolve();
  }
}

const RETRY: AppleOutcome = { kind: "retry", problem: "unavailable" };
const OTHER: AppleOutcome = { kind: "refused", code: "apple_other_account" };
const renewalOf = (token: string | undefined, id: string) => fakeTransaction({ id, productId: PLUS, accountToken: token });

function started(store = new FakePurchases()): { store: FakePurchases; inbox: AppleInbox } {
  const inbox = new AppleInbox(store);
  inbox.start();
  return { store, inbox };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("before and after sign-in", () => {
  it("hears the store from the start but posts nothing, and reads no billing, until an account attaches", async () => {
    const store = new FakePurchases();
    store.emit(renewalOf(A, "1"));
    const { inbox } = started(store);
    const a = new Account(A);
    await settle();
    expect(store.listening).toBe(true);
    expect(store.finishCalls).toEqual([]);
    inbox.attach(a);
    await settle();
    expect(a.posted).toEqual([renewalOf(A, "1").signed]);
    expect(store.finishCalls).toEqual(["1"]);
  });

  it("reads no billing on attach while it holds nothing", async () => {
    const { inbox } = started();
    const a = new Account(A);
    inbox.attach(a);
    await settle();
    expect(a.reads).toBe(0);
  });

  it("listens once per process", () => {
    const store = new FakePurchases();
    const inbox = new AppleInbox(store);
    const listen = vi.spyOn(store, "listen");
    inbox.start();
    inbox.start();
    expect(listen).toHaveBeenCalledTimes(1);
  });
});

describe("one entry per transaction", () => {
  it("posts once what the listener, the drain and a purchase's own return all hand over", async () => {
    const store = new FakePurchases();
    const transaction = renewalOf(A, "7");
    // left unfinished: the drain hands it over as the inbox starts listening
    store.emit(transaction);
    const { inbox } = started(store);
    const a = new Account(A);
    a.holding = true;
    inbox.attach(a);
    await settle();
    expect(a.posted).toHaveLength(1);
    // while that post is in flight, the listener and the purchase's own return hand it over again
    store.emit(transaction);
    const fromPurchase = inbox.add(transaction, A);
    await settle();
    expect(a.posted).toHaveLength(1);
    a.inFlight[0]?.({ kind: "accepted", state: stateOf(A, "plus") });
    expect(await fromPurchase).toEqual({ kind: "accepted", state: stateOf(A, "plus") });
    expect(store.finishCalls).toEqual(["7"]);
  });

  it("doesn't post again what the store hands over after the backend answered it for good, but does when the person asks (Restore)", async () => {
    const { store, inbox } = started();
    const a = new Account(A);
    inbox.attach(a);
    const transaction = renewalOf(A, "8");
    store.emit(transaction);
    await settle();
    store.emit(transaction);
    await settle();
    expect(a.posted).toHaveLength(1);
    expect(inbox.answered(A, "8")).toMatchObject({ kind: "accepted" });
    expect(inbox.answered(B, "8")).toBeUndefined();
    expect(await inbox.add(transaction, A)).toMatchObject({ kind: "accepted" });
    expect(a.posted).toHaveLength(2);
  });
});

describe("finishing", () => {
  it("finishes on accepted and on a refusal for good, and never on a try again", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    inbox.attach(a);
    a.answers.push({ kind: "accepted", state: undefined }, OTHER, { kind: "refused", code: "apple_unverified" }, RETRY);
    expect(await inbox.add(renewalOf(A, "1"), A)).toEqual({ kind: "accepted", state: undefined });
    expect(await inbox.add(renewalOf(A, "2"), A)).toEqual(OTHER);
    expect(await inbox.add(renewalOf(A, "3"), A)).toEqual({ kind: "refused", code: "apple_unverified" });
    expect(await inbox.add(renewalOf(A, "4"), A)).toEqual({ kind: "waiting" });
    expect(store.finishCalls).toEqual(["1", "2", "3"]);
  });

  it("tells the answer before it finishes, so a finish that never settles holds no flow, no screen and no other transaction", async () => {
    const { inbox, store } = started();
    store.finish = (id) => {
      store.finishCalls.push(id);
      return new Promise<boolean>(() => undefined);
    };
    const a = new Account(A);
    const heard: BillingState[] = [];
    inbox.onAccepted((state) => heard.push(state));
    inbox.attach(a);
    a.answers.push({ kind: "accepted", state: stateOf(A, "plus") }, OTHER);
    // every answer here is a microtask away: a flow still waiting once a timer has run is held
    const later = () => new Promise<"held">((resolve) => setTimeout(() => resolve("held"), 0));
    expect(await Promise.race([inbox.add(renewalOf(A, "1"), A), later()])).toEqual({ kind: "accepted", state: stateOf(A, "plus") });
    expect(heard).toEqual([stateOf(A, "plus")]);
    expect(await Promise.race([inbox.add(renewalOf(A, "2"), A), later()])).toEqual(OTHER);
    // handed over again after its answer, it is answered from before at once, its finish still hanging
    store.emit(renewalOf(A, "1"));
    expect(await Promise.race([inbox.add(renewalOf(A, "1")), later()])).toEqual({ kind: "accepted", state: stateOf(A, "plus") });
    expect(store.finishCalls).toEqual(["1", "2", "1"]);
    expect(a.posted).toHaveLength(2);
  });

  it("keeps a transaction the backend answered with a code this build doesn't know, unfinished, to post again", async () => {
    vi.useFakeTimers();
    const fetchFn: FetchFn = async (url) =>
      url.endsWith("/billing") ? Response.json(stateOf(A)) : Response.json({ error: "apple_family_shared" }, { status: 409 });
    const client = new BillingClient("https://api.example.com", fetchFn);
    const api: InboxApi = { state: () => client.state("t"), appleTransaction: (signed) => client.appleTransaction("t", signed) };
    const { inbox, store } = started();
    inbox.attach(api);
    expect(await inbox.add(renewalOf(A, "5"), A)).toEqual({ kind: "waiting" });
    expect(store.finishCalls).toEqual([]);
  });
});

describe("a try again", () => {
  it("posts again after a wait that doubles each time, up to the last, and never sooner", async () => {
    vi.useFakeTimers();
    const { inbox, store } = started();
    const a = new Account(A);
    a.answers.push(RETRY, RETRY, RETRY, RETRY, RETRY, RETRY, RETRY, RETRY);
    inbox.attach(a);
    store.emit(renewalOf(A, "1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(a.posted).toHaveLength(1);
    let wait = RETRY_FIRST_MS;
    for (let post = 2; post <= 9; post += 1) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(a.posted, `post ${post} too soon`).toHaveLength(post - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(a.posted, `post ${post}`).toHaveLength(post);
      wait = Math.min(wait * 2, RETRY_LAST_MS);
    }
    expect(wait).toBe(RETRY_LAST_MS);
    // the ninth was accepted: nothing waits, and nothing is posted again
    expect(store.finishCalls).toEqual(["1"]);
    await vi.advanceTimersByTimeAsync(RETRY_LAST_MS * 3);
    expect(a.posted).toHaveLength(9);
  });

  it("starts the wait over once the backend answers for good", async () => {
    vi.useFakeTimers();
    const { inbox, store } = started();
    const a = new Account(A);
    a.answers.push(RETRY, RETRY, { kind: "accepted", state: undefined }, RETRY);
    inbox.attach(a);
    store.emit(renewalOf(A, "1"));
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS + RETRY_FIRST_MS * 2);
    expect(a.posted).toHaveLength(3);
    store.emit(renewalOf(A, "2"));
    await vi.advanceTimersByTimeAsync(0);
    expect(a.posted).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
    expect(a.posted).toHaveLength(5);
  });

  it("posts what waits at once when nudged (the app back in front), and keeps the longer wait after another try again", async () => {
    vi.useFakeTimers();
    const { inbox, store } = started();
    const a = new Account(A);
    a.answers.push(RETRY, RETRY, RETRY);
    inbox.attach(a);
    store.emit(renewalOf(A, "1"));
    await vi.advanceTimersByTimeAsync(0);
    inbox.nudge();
    await vi.advanceTimersByTimeAsync(0);
    expect(a.posted).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS * 2 - 1);
    expect(a.posted).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.posted).toHaveLength(3);
  });

  it("stops waiting to post at sign-out, and posts again only once an account attaches", async () => {
    vi.useFakeTimers();
    const { inbox, store } = started();
    const a = new Account(A);
    a.answers.push(RETRY);
    const detach = inbox.attach(a);
    store.emit(renewalOf(A, "1"));
    await vi.advanceTimersByTimeAsync(0);
    detach();
    await vi.advanceTimersByTimeAsync(RETRY_LAST_MS * 2);
    expect(a.posted).toHaveLength(1);
    inbox.attach(a);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.posted).toHaveLength(2);
  });

  it("reads the account's token again later when the backend can't be reached, and posts then", async () => {
    vi.useFakeTimers();
    const { inbox, store } = started();
    const a = new Account(A);
    a.reachable = false;
    inbox.attach(a);
    store.emit(renewalOf(A, "1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(a.posted).toEqual([]);
    a.reachable = true;
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS);
    expect(a.reads).toBe(2);
    expect(a.posted).toHaveLength(1);
  });
});

describe("a call to the backend that throws", () => {
  it("is no answer: the transaction is kept unfinished, and posted again", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    const post = a.appleTransaction.bind(a);
    a.appleTransaction = () => Promise.reject(new Error("bug"));
    inbox.attach(a);
    expect(await inbox.add(renewalOf(A, "1"), A)).toEqual({ kind: "waiting" });
    expect(store.finishCalls).toEqual([]);
    a.appleTransaction = post;
    inbox.nudge();
    await settle();
    expect(store.finishCalls).toEqual(["1"]);
  });
});

describe("an older backend, or Apple's path closed", () => {
  it("gives the account no token: nothing is posted or finished, and nothing is asked again on a timer", async () => {
    vi.useFakeTimers();
    const { inbox, store } = started();
    const older = new Account(undefined);
    inbox.attach(older);
    expect(await inbox.add(renewalOf(undefined, "1"))).toEqual({ kind: "waiting" });
    await vi.advanceTimersByTimeAsync(RETRY_LAST_MS * 3);
    expect(older.posted).toEqual([]);
    expect(older.reads).toBe(1);
    expect(store.finishCalls).toEqual([]);
  });
});

describe("whose a transaction is", () => {
  it("never posts one account's transaction under another, either way round: each waits for its own account", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    const b = new Account(B);
    const leaveA = inbox.attach(a);
    store.emit(renewalOf(B, "b1"));
    expect(await inbox.add(renewalOf(B, "b2"))).toEqual({ kind: "waiting" });
    await settle();
    expect(a.posted).toEqual([]);
    leaveA();

    inbox.attach(b);
    store.emit(renewalOf(A, "a1"));
    await settle();
    expect(b.posted.sort()).toEqual([renewalOf(B, "b1").signed, renewalOf(B, "b2").signed].sort());
    expect(store.finishCalls).not.toContain("a1");

    inbox.attach(a);
    await settle();
    expect(a.posted).toEqual([renewalOf(A, "a1").signed]);
    expect(store.finishCalls).toContain("a1");
  });

  it("posts one a purchase was made for under that account, whatever account is attached", async () => {
    const { inbox } = started();
    const a = new Account(A);
    const b = new Account(B);
    inbox.attach(b);
    // bought under A's token, while B signed in meanwhile
    expect(await inbox.add(renewalOf(A, "1"), A)).toEqual({ kind: "waiting" });
    expect(b.posted).toEqual([]);
    inbox.attach(a);
    await settle();
    expect(a.posted).toHaveLength(1);
  });

  it("posts one that carries no token under the account attached, or the next to attach", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    store.emit(renewalOf(undefined, "outside"));
    await settle();
    inbox.attach(a);
    await settle();
    expect(a.posted).toEqual([renewalOf(undefined, "outside").signed]);
    expect(store.finishCalls).toEqual(["outside"]);
  });

  it("tells a screen of the attached account the state a transaction was accepted with, and none after its sign-out", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    const heard: BillingState[] = [];
    inbox.onAccepted((state) => heard.push(state));
    const leave = inbox.attach(a);
    store.emit(renewalOf(A, "1"));
    await settle();
    expect(heard).toEqual([stateOf(A, "plus")]);
    a.holding = true;
    store.emit(renewalOf(A, "2"));
    await settle();
    leave();
    a.inFlight[0]?.({ kind: "accepted", state: stateOf(A, "pro") });
    await settle();
    expect(heard).toEqual([stateOf(A, "plus")]);
    expect(store.finishCalls).toEqual(["1", "2"]);
  });
});

describe("sign-out while the account's token is being read", () => {
  it("posts nothing under the account that signed out when its read lands after, even one with no token, and the next account posts it", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    a.holdingReads = true;
    const leaveA = inbox.attach(a);
    store.emit(renewalOf(undefined, "outside"));
    await settle();
    expect(a.readsInFlight).toHaveLength(1);
    leaveA();
    a.readsInFlight[0]?.();
    await settle();
    expect(a.posted).toEqual([]);
    expect(store.finishCalls).toEqual([]);
    const b = new Account(B);
    inbox.attach(b);
    await settle();
    expect(b.posted).toEqual([renewalOf(undefined, "outside").signed]);
    expect(a.posted).toEqual([]);
  });
});

describe("sign-out in the middle of a post", () => {
  it("acts on the answer it gets (finished when accepted), and the next account never posts it, even with no token of its own", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    const b = new Account(B);
    a.holding = true;
    const leaveA = inbox.attach(a);
    store.emit(renewalOf(undefined, "1"));
    await settle();
    expect(a.posted).toHaveLength(1);
    leaveA();
    inbox.attach(b);
    await settle();
    expect(b.posted).toEqual([]);
    a.inFlight[0]?.({ kind: "accepted", state: stateOf(A, "plus") });
    await settle();
    expect(store.finishCalls).toEqual(["1"]);
    expect(b.posted).toEqual([]);
  });

  it("keeps it unfinished on a try again, for the account it was first posted under", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    const b = new Account(B);
    a.holding = true;
    const leaveA = inbox.attach(a);
    store.emit(renewalOf(undefined, "1"));
    await settle();
    leaveA();
    const leaveB = inbox.attach(b);
    a.inFlight[0]?.(RETRY);
    await settle();
    inbox.nudge();
    await settle();
    expect(b.posted).toEqual([]);
    expect(store.finishCalls).toEqual([]);
    leaveB();
    a.holding = false;
    inbox.attach(a);
    await settle();
    expect(a.posted).toHaveLength(2);
    expect(store.finishCalls).toEqual(["1"]);
  });

  it("doesn't hand another account's answer to a Restore asked while that post is in flight", async () => {
    const { inbox, store } = started();
    const a = new Account(A);
    const b = new Account(B);
    a.holding = true;
    const leaveA = inbox.attach(a);
    const transaction = renewalOf(A, "1");
    store.emit(transaction);
    await settle();
    leaveA();
    inbox.attach(b);
    const restored = inbox.add(transaction, B);
    a.inFlight[0]?.({ kind: "accepted", state: stateOf(A, "plus") });
    expect(await restored).toEqual({ kind: "waiting" });
  });
});
