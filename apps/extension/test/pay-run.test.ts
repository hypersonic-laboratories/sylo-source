// What the extension lists and refuses of the checkout and payment ops (browser-box spec, rule 156): the checkout is read and submitted in the
// person's own Chrome as in the cloud box, and a payment is listed only by an extension that can check the phone's approval itself. A call for an op it
// does not list is answered `unsupported`, which the edge turns into a refusal the model can act on, never into an unsure total.
import { readFileSync } from "node:fs";
import { type PaymentRequest, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "../../browser/src/broker/browser.ts";
import type { RunningCall } from "../../browser/src/broker/calls.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { PinnedHeads } from "../src/head-refresh.ts";
import { ACCOUNT_KEY, HEAD_KEY } from "../src/link.ts";
import { PayApprovals, SINCE_KEY, USES_KEY } from "../src/pay-approval.ts";
import { EXTENSION_OPS, ExtensionRuntime } from "../src/runtime.ts";
import type { ScreencastViews } from "../src/views.ts";
import { approval, Memory, noSource, type Phone, phone, startArgs } from "./pay-phone.ts";

const PAYING = ["pay_offer", "pay_start", "pay_part", "pay_fulfill", "pay_end", "pay_again"];

let counter = 0;
const call = (op: string, args: Record<string, unknown> = {}): RunningCall =>
  ({ callId: `p${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 21 }) as RunningCall;

function runtime(approvals?: PayApprovals): ExtensionRuntime {
  const cdp = { begin: () => undefined, end: () => undefined, applied: () => undefined, closedBy: () => undefined } as unknown as DebuggerCdp;
  const views = { control: "sylo" } as unknown as ScreencastViews;
  return new ExtensionRuntime({ cdp, views, start: "AAAAAAAAAAAAAAAAAAAAAA", log: () => undefined, ...(approvals === undefined ? {} : { approvals }) });
}

beforeEach(() => {
  const store: Record<string, unknown> = {};
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      session: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, store[key]])),
        set: async (items: Record<string, unknown>) => void Object.assign(store, items),
      },
    },
  };
});
afterEach(() => {
  (globalThis as { chrome?: unknown }).chrome = undefined;
  vi.restoreAllMocks();
});

describe("the ops the extension lists for a checkout and a payment", () => {
  it("lists the checkout's read and submit, and the payment's ops only with the check of the approval", () => {
    expect(EXTENSION_OPS).toEqual(expect.arrayContaining(["checkout_read", "checkout_submit"]));
    expect(EXTENSION_OPS.filter((op) => op.startsWith("pay_"))).toEqual([]);
    const without = runtime().ops;
    expect(without).toEqual(expect.arrayContaining(["checkout_read", "checkout_submit"]));
    expect(without.filter((op) => op.startsWith("pay_"))).toEqual([]);
    const withIt = runtime({} as PayApprovals).ops;
    expect(withIt).toEqual(expect.arrayContaining([...PAYING, "checkout_read", "checkout_submit"]));
  });

  it("refuses a payment op as unsupported when it cannot check the approval, for the edge to name", async () => {
    const bare = runtime();
    for (const op of PAYING) {
      await expect(bare.run(call(op, { run: "run-1", pay: "x" }))).rejects.toMatchObject({ outcome: "refused", code: "unsupported" });
    }
  });
});

// The order of the extension's own checks before it types the test card (browser-box spec, rule 186): the proof is there, the merchant is the page's own
// registrable domain, the checkout read again at the same control still shows the proof's total, and only then the core checks the approval. The browser
// is a stand-in for what Chrome shows; what is counted is the one call that types, `payStart` of the driver.
const MINUTE = 60_000;
const wasm = await WebAssembly.compile(readFileSync(new URL("../../../crypto/wasm/dist/wasm/sylo_crypto.wasm", import.meta.url)));
let me: Phone;
beforeAll(async () => {
  me = await phone(Date.now(), wasm);
});

interface Shown {
  top: string;
  amount: number;
  currency: string;
  /** What the checkout's card is: the field the offer named, or a card the site keeps. */
  card: "field" | "site";
  /** The key of the card field the read finds at the control. */
  key: string;
  /** `charge` when only a charge phrase states the total, not a total label or the control's name. */
  from?: "charge" | undefined;
}

class Scene {
  readonly top: string;
  shown: Shown;
  readonly typed = vi.fn(async (): Promise<never> => {
    throw new Error("typed");
  });
  readonly store = new Memory();
  readonly runtime: ExtensionRuntime;

  constructor(top: string) {
    this.top = top;
    this.shown = { top, amount: 2499, currency: "USD", card: "field", key: "key-1" };
    const heads = new PinnedHeads({ store: this.store, crypto: SyloCrypto.instantiate(wasm, { environment: "staging" }), source: noSource });
    this.store.kept.set(HEAD_KEY, encodeBase64url(me.heads.at(-1) ?? new Uint8Array()));
    this.store.kept.set(ACCOUNT_KEY, encodeBase64url(me.account));
    this.store.kept.set(SINCE_KEY, Date.now() - 10 * MINUTE);
    const driver = {
      watchMoves: () => undefined,
      tabCount: 1,
      payPlace: async () => ({ field: { targetId: "tab-1", key: "key-1" }, frame: { origin: "https://js.stripe.com" }, top: { origin: top } }),
      checkoutPlace: async () => ({
        control: "control-1",
        targetId: "tab-1",
        topLoader: "loader-1",
        read: {
          top: this.shown.top,
          total: { ok: true, amount: this.shown.amount, currency: this.shown.currency, ...(this.shown.from === undefined ? {} : { from: this.shown.from }) },
          card: this.shown.card === "site" ? { kind: "site" } : { kind: "field", key: this.shown.key, ref: "e1", role: "textbox", name: "Card number" },
        },
      }),
      payStart: this.typed,
    };
    vi.spyOn(BrowserDriver, "attach").mockResolvedValue(driver as unknown as BrowserDriver);
    const cdp = {
      begin: () => undefined,
      end: () => undefined,
      applied: () => undefined,
      closedBy: () => undefined,
      on: () => () => undefined,
    } as unknown as DebuggerCdp;
    const views = { control: "sylo", noteWindow: () => undefined } as unknown as ScreencastViews;
    this.runtime = new ExtensionRuntime({
      cdp,
      views,
      start: "AAAAAAAAAAAAAAAAAAAAAA",
      log: () => undefined,
      approvals: new PayApprovals({ heads, store: this.store }),
    });
  }

  /** The checkout read and the card offered at it, as the cloud does before it asks the phone. */
  async offered(): Promise<string> {
    await this.runtime.run(call("checkout_read", { run: "run-1" }));
    const offer = JSON.parse(await this.runtime.run(call("pay_offer", { run: "run-1" }))) as { pay: string };
    return offer.pay;
  }

  request(merchant: string): PaymentRequest {
    return {
      id: "request-1",
      run: "run-1",
      merchant,
      amount: 2499,
      currency: "USD",
      top: this.top,
      recogniser: "stripe",
      host: "api.stripe.com",
      expires: Date.now() + 10 * MINUTE,
    };
  }

  /** What `pay_start` carries when the phone approved `request`, from `args` with changes. */
  async start(pay: string, merchant: string, change: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return { run: "run-1", pay, ...(await startArgs(me, this.request(merchant))), ...change };
  }
}

describe("the checks before the extension types the test card", () => {
  it("types after the proof, the merchant, the page and the approval all hold, and keeps the approval's use", async () => {
    const scene = new Scene("https://shop.example.com");
    const pay = await scene.offered();
    await expect(scene.runtime.run(call("pay_start", await scene.start(pay, "example.com")))).rejects.toThrow("typed");
    expect(scene.typed).toHaveBeenCalledTimes(1);
    expect(scene.store.kept.get(USES_KEY)).toHaveLength(1);
  });

  it("refuses a start with no proof, before anything is typed", async () => {
    for (const gone of ["approval", "action", "heads", "request", "merchant", "amount", "currency", "expires"]) {
      const scene = new Scene("https://shop.example.com");
      const pay = await scene.offered();
      const args = await scene.start(pay, "example.com");
      delete args[gone];
      await expect(scene.runtime.run(call("pay_start", args)), gone).rejects.toMatchObject({ outcome: "refused", code: "bad_seal", detail: "no_proof" });
      expect(scene.typed, gone).not.toHaveBeenCalled();
    }
    const scene = new Scene("https://shop.example.com");
    const pay = await scene.offered();
    await expect(scene.runtime.run(call("pay_start", { run: "run-1", pay }))).rejects.toMatchObject({
      outcome: "refused",
      code: "bad_seal",
      detail: "no_proof",
    });
    expect(scene.typed).not.toHaveBeenCalled();
  });

  it("refuses a merchant that is not the page's own registrable domain, a parent such as a public suffix included", async () => {
    const pages: [string, string][] = [
      ["https://shop.example.com", "evil.net"],
      ["https://shop.example.com", "com"],
      ["https://shop.example.com", "shop.example.com"],
      ["https://shop.example.co.uk", "co.uk"],
      ["https://stripe-payments-demo.appspot.com", "appspot.com"],
      ["https://alice.github.io", "github.io"],
    ];
    for (const [top, merchant] of pages) {
      const scene = new Scene(top);
      const pay = await scene.offered();
      await expect(scene.runtime.run(call("pay_start", await scene.start(pay, merchant))), `${top} ${merchant}`).rejects.toMatchObject({
        outcome: "refused",
        code: "bad_seal",
        detail: "wrong_merchant",
      });
      expect(scene.typed, `${top} ${merchant}`).not.toHaveBeenCalled();
    }
  });

  it("takes the registrable domain the edge names, for a page on a shared host and for one on a country domain", async () => {
    for (const [top, merchant] of [
      ["https://stripe-payments-demo.appspot.com", "stripe-payments-demo.appspot.com"],
      ["https://www.shop.example.co.uk", "example.co.uk"],
    ] as const) {
      const scene = new Scene(top);
      const pay = await scene.offered();
      await expect(scene.runtime.run(call("pay_start", await scene.start(pay, merchant))), top).rejects.toThrow("typed");
    }
  });

  it("refuses a page that changed since it was read, before anything is typed", async () => {
    const changes: [string, Partial<Shown>][] = [
      ["another amount", { amount: 249_900 }],
      ["another currency", { currency: "EUR" }],
      ["another page", { top: "https://shop.example.com.evil.net" }],
      ["a card the site keeps", { card: "site" }],
      ["another card field", { key: "key-2" }],
      ["a total only a charge phrase states, where a total label stated it", { from: "charge" }],
    ];
    for (const [name, change] of changes) {
      const scene = new Scene("https://shop.example.com");
      const pay = await scene.offered();
      Object.assign(scene.shown, change);
      await expect(scene.runtime.run(call("pay_start", await scene.start(pay, "example.com"))), name).rejects.toMatchObject({
        outcome: "refused",
        code: "bad_seal",
        detail: "page_changed",
      });
      expect(scene.typed, name).not.toHaveBeenCalled();
      expect(scene.store.kept.get(USES_KEY), `${name} spends no approval`).toBeUndefined();
    }
  });

  it("refuses a page whose total was only a charge phrase's when a total label states it now, before anything is typed", async () => {
    const scene = new Scene("https://shop.example.com");
    scene.shown.from = "charge";
    const pay = await scene.offered();
    scene.shown.from = undefined;
    await expect(scene.runtime.run(call("pay_start", await scene.start(pay, "example.com")))).rejects.toMatchObject({
      outcome: "refused",
      code: "bad_seal",
      detail: "page_changed",
    });
    expect(scene.typed).not.toHaveBeenCalled();
  });

  it("checks the proof first, then the merchant, then the page: a start wrong in all three is refused as no proof", async () => {
    const scene = new Scene("https://shop.example.com");
    const pay = await scene.offered();
    scene.shown.amount = 1;
    await expect(scene.runtime.run(call("pay_start", { ...(await scene.start(pay, "evil.net")), approval: undefined }))).rejects.toMatchObject({
      detail: "no_proof",
    });
    const later = new Scene("https://shop.example.com");
    const next = await later.offered();
    later.shown.amount = 1;
    await expect(later.runtime.run(call("pay_start", await later.start(next, "evil.net")))).rejects.toMatchObject({ detail: "wrong_merchant" });
    expect(scene.typed).not.toHaveBeenCalled();
    expect(later.typed).not.toHaveBeenCalled();
  });

  it("refuses an approval that ran out and one that was used, with nothing typed", async () => {
    const scene = new Scene("https://shop.example.com");
    const pay = await scene.offered();
    const old = await startArgs(me, scene.request("example.com"));
    const expired = { ...old, ...(await expiredApproval(scene)) };
    await expect(scene.runtime.run(call("pay_start", { run: "run-1", pay, ...expired }))).rejects.toMatchObject({
      outcome: "refused",
      code: "bad_seal",
      detail: "expired",
    });
    expect(scene.typed).not.toHaveBeenCalled();

    const first = new Scene("https://shop.example.com");
    const paid = await first.offered();
    const args = await first.start(paid, "example.com");
    await expect(first.runtime.run(call("pay_start", args))).rejects.toThrow("typed");
    // The same proof presented again, for a new offer of the same checkout in the same run.
    const again = await first.offered();
    await expect(first.runtime.run(call("pay_start", { ...args, pay: again }))).rejects.toMatchObject({ outcome: "refused", code: "bad_seal", detail: "used" });
    expect(first.typed).toHaveBeenCalledTimes(1);
  });
});

/** The approval and action the phone signed twenty minutes ago for five: run out. */
async function expiredApproval(scene: Scene): Promise<Record<string, unknown>> {
  const signed = await approval(me, scene.request("example.com"), "biometric", Date.now() - 20 * MINUTE);
  scene.store.kept.set(SINCE_KEY, Date.now() - 60 * MINUTE);
  return { approval: encodeBase64url(signed.approval), action: encodeBase64url(signed.action) };
}
