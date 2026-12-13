// The scripted App Store keeps the interface's promises, so a flow's test that passes over it would pass over the iPhone's.
import { describe, expect, it } from "vitest";
import { FakePurchases, fakeProduct, fakeTransaction } from "./fake.ts";
import type { StoreTransaction } from "./types.ts";

const PLUS = "im.sylo.app.example.plus.monthly";
const PRO = "im.sylo.app.example.pro.monthly";
const ACCOUNT = "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE";

describe("the scripted App Store", () => {
  it("answers the products asked for and leaves the rest out", async () => {
    const store = new FakePurchases({ products: { ok: true, value: [fakeProduct(PLUS, "plus"), fakeProduct(PRO, "pro")] } });
    await expect(store.products([PRO, "im.sylo.app.example.max.monthly"])).resolves.toEqual({ ok: true, value: [fakeProduct(PRO, "pro")] });
    store.script.products = { ok: false, error: "network" };
    await expect(store.products([PRO])).resolves.toEqual({ ok: false, error: "network" });
  });

  it("buys by default, hands the bought transaction to the listener before it returns, and runs its script's answers in turn", async () => {
    const store = new FakePurchases({ purchases: [{ kind: "pending" }, { kind: "cancelled" }] });
    const handed: StoreTransaction[] = [];
    store.listen((transaction) => handed.push(transaction));
    await expect(store.purchase(PLUS, ACCOUNT)).resolves.toEqual({ kind: "pending" });
    await expect(store.purchase(PLUS, ACCOUNT)).resolves.toEqual({ kind: "cancelled" });
    const bought = await store.purchase(PRO, ACCOUNT);
    expect(bought).toEqual({ kind: "bought", transaction: expect.objectContaining({ productId: PRO, accountToken: ACCOUNT.toLowerCase() }) });
    expect(handed).toEqual([bought.kind === "bought" ? bought.transaction : undefined]);
    expect(store.purchased.map((asked) => asked.id)).toEqual([PLUS, PLUS, PRO]);
    store.script.echo = false;
    await store.purchase(PRO, ACCOUNT);
    expect(handed).toHaveLength(1);
  });

  it("delivers an update now, or at the next listen as the drain would, and keeps one listener at a time", () => {
    const store = new FakePurchases();
    const later = fakeTransaction({ id: "7", productId: PLUS });
    store.emit(later);
    const first: StoreTransaction[] = [];
    const stop = store.listen((transaction) => first.push(transaction));
    const second: StoreTransaction[] = [];
    store.listen((transaction) => second.push(transaction));
    store.emit(fakeTransaction({ id: "8", productId: PLUS }));
    expect(first.map((transaction) => transaction.id)).toEqual(["7", "8"]);
    expect(second).toEqual([]);
    stop();
    expect(store.listening).toBe(false);
  });

  it("finishes only what it handed out, once, and records every call", async () => {
    const held = fakeTransaction({ id: "9", productId: PRO });
    const changed = fakeTransaction({ id: "10", productId: PRO });
    const store = new FakePurchases({ entitlements: { ok: true, value: [held] }, manage: { ok: true, value: [changed] } });
    await expect(store.finish("9")).resolves.toBe(false);
    await expect(store.entitlements([PRO])).resolves.toEqual({ ok: true, value: [held] });
    await expect(store.manage()).resolves.toEqual({ ok: true, value: [changed] });
    await expect(store.finish("9")).resolves.toBe(true);
    await expect(store.finish("10")).resolves.toBe(true);
    await expect(store.finish("9")).resolves.toBe(false);
    expect(store.finishCalls).toEqual(["9", "9", "10", "9"]);
    expect(store.opened).toEqual({ restore: 0, manage: 1 });
  });

  it("restores through its sync, which a cancelled sign-in ends", async () => {
    const held = fakeTransaction({ id: "11", productId: PLUS });
    const store = new FakePurchases({ entitlements: { ok: true, value: [held] } });
    await expect(store.restore([PLUS])).resolves.toEqual({ ok: true, value: [held] });
    store.script.sync = { ok: false, error: "cancelled" };
    await expect(store.restore([PLUS])).resolves.toEqual({ ok: false, error: "cancelled" });
    expect(store.opened.restore).toBe(2);
  });
});
