// Each purchase kept sealed for 120 days (the client protocol, rule 664): its action object, approval, outcome and the page after, sealed in
// the object's storage with nothing of it in the clear, read back whole, and gone once its 120 days are past.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { PURCHASE_KEPT_MS, PURCHASE_TABLES, PurchaseRecords, siteCardState } from "./purchases.ts";
import type { RecordContext } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";

const PAGE = 'Page: "Thank you for your order"\nURL: https://shop.example.com/done';

// A stand-in for the core's seal: the bytes turned around under the record's own id, so a record opens only with its context.
const keys = {
  seal: (ctx: RecordContext, plaintext: Uint8Array): Uint8Array => Uint8Array.from([...new TextEncoder().encode(ctx.id), 0, ...plaintext].reverse()),
  open: (ctx: RecordContext, envelope: Uint8Array): Uint8Array => {
    const bytes = [...envelope].reverse();
    const id = new TextEncoder().encode(ctx.id);
    if (!id.every((byte, index) => bytes[index] === byte)) {
      throw new Error("another record's envelope");
    }
    return Uint8Array.from(bytes.slice(id.length + 1));
  },
};

describe("a purchase's record", () => {
  it("is sealed with nothing of it in the clear, reads back whole, and goes after 120 days", async () => {
    await runInDurableObject(syloStub(env, "purchases-test.main"), (_instance, state) => {
      const clock = { now: 1_790_000_000_000 };
      const records = new PurchaseRecords({ sql: state.storage.sql, keys, log: () => undefined, now: () => clock.now });
      const action = Uint8Array.from([1, 2, 3]);
      const approval = Uint8Array.from([4, 5, 6]);
      records.keep({ runId: "run-7", action, approval, payment: "vault-card", state: "paid", page: PAGE });
      const rows = state.storage.sql.exec(`SELECT * FROM ${PURCHASE_TABLES[0]}`).toArray();
      const clear = rows.flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value))));
      expect(clear.join("\n")).not.toContain("Thank you for your order");
      expect(clear.join("\n")).not.toContain("vault-card");
      expect(records.opened("run-7")).toEqual([
        { runId: "run-7", action: "AQID", approval: "BAUG", payment: "vault-card", state: "paid", page: PAGE, at: clock.now },
      ]);
      clock.now += PURCHASE_KEPT_MS - 1;
      records.sweep();
      expect(records.opened("run-7")).toHaveLength(1);
      clock.now += 1;
      records.sweep();
      expect(records.opened("run-7")).toEqual([]);
    });
  });

  it("keeps one that went with no card with no approval, and claims none", async () => {
    await runInDurableObject(syloStub(env, "purchases-test.direct"), (_instance, state) => {
      const clock = { now: 1_790_000_000_000 };
      const records = new PurchaseRecords({ sql: state.storage.sql, keys, log: () => undefined, now: () => clock.now });
      records.keep({
        runId: "turn-3",
        action: Uint8Array.from([1, 2, 3]),
        payment: "site-card",
        state: "submitted",
        merchant: "example.com",
        amount: 500,
        currency: "USD",
      });
      const [kept] = records.opened("turn-3");
      expect(kept).toEqual({
        runId: "turn-3",
        action: "AQID",
        payment: "site-card",
        state: "submitted",
        merchant: "example.com",
        amount: 500,
        currency: "USD",
        at: clock.now,
      });
      expect(kept).not.toHaveProperty("approval");
      expect(records.since(clock.now - 1).records.map((each) => each.runId)).toEqual(["turn-3"]);
    });
  });

  it("keeps what the shop, total and currency were sealed too, and gives back those kept since a time, across a new instance over the same storage", async () => {
    await runInDurableObject(syloStub(env, "purchases-test.since"), (_instance, state) => {
      const clock = { now: 1_790_000_000_000 };
      const open = (): PurchaseRecords => new PurchaseRecords({ sql: state.storage.sql, keys, log: () => undefined, now: () => clock.now });
      const records = open();
      const kept = { action: Uint8Array.from([1]), approval: Uint8Array.from([2]), payment: "vault-card", state: "paid" } as const;
      records.keep({ ...kept, runId: "run-1", merchant: "example.com", amount: 2499, currency: "USD", afterSeq: 12, routine: "oat-milk" });
      clock.now += 30 * 60_000;
      records.keep({ ...kept, runId: "run-2", state: "failed.outcome_unknown", merchant: "example.org", amount: 999, currency: "EUR" });
      const rows = state.storage.sql.exec(`SELECT * FROM ${PURCHASE_TABLES[0]}`).toArray();
      const clear = rows.flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value))));
      expect(clear.join("\n")).not.toContain("example.com");
      // a restart: the records are read back by what they were, not by the run that made them
      const after = open();
      const day = clock.now - 24 * 60 * 60_000;
      expect(after.since(day).records.map((each) => [each.runId, each.merchant, each.amount, each.currency, each.state, each.afterSeq, each.routine])).toEqual([
        ["run-1", "example.com", 2499, "USD", "paid", 12, "oat-milk"],
        ["run-2", "example.org", 999, "EUR", "failed.outcome_unknown", undefined, undefined],
      ]);
      // only those kept at that time or later
      expect(after.since(clock.now - 10 * 60_000).records.map((each) => each.runId)).toEqual(["run-2"]);
      expect(after.since(clock.now + 1)).toEqual({ records: [], unreadable: 0 });
      // a record that does not open is counted, and the rest are still read
      state.storage.sql.exec(`UPDATE ${PURCHASE_TABLES[0]} SET sealed = ? WHERE run = 'run-1'`, new Uint8Array([1, 2, 3]).buffer);
      const damaged = after.since(day);
      expect(damaged.unreadable).toBe(1);
      expect(damaged.records.map((each) => each.runId)).toEqual(["run-2"]);
    });
  });
});

describe("how a purchase with the site's own card stands", () => {
  it("is told as the card store's purchases are: pressed may have gone through, cut off is unknown, held pressed nothing", () => {
    expect(siteCardState("done")).toBe("submitted");
    expect(siteCardState("interrupted")).toBe("failed.outcome_unknown");
    expect(siteCardState("failed")).toBe("failed");
  });
});
