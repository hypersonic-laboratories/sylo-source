// A real browser task's payment on its row: one card in place of the hand-over it came with, written from the request alone. The person decides on
// the pay sheet (cards/requests/PaySheet.tsx), so the row has no picker step for one card, and no security code card of its own for any; it ends as
// its receipt as the payment does, naming the card that paid.
import { afterEach, describe, expect, it } from "vitest";

import { forgetLastFrames, keepFrameFrom, keepLastFrame, lastFrameOf } from "@/core/browser/last-frames";
import type { BrowserTask } from "@/core/browser/tasks";
import type { PayCard } from "@/core/vault/pay-core";

import { isPayRun, resetPayRuns } from "../../../sylo/pay-runs";
import { browserTaskRows, payAnswer } from "./items";
import { payPlacer } from "./pays";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);

const task: BrowserTask = {
  runId: "run-1",
  title: "Buying a backpack",
  startedAt: AT,
  state: "running",
  visits: [],
  labels: [],
  asks: [{ id: "ask-1", since: AT + 5, site: "shop.example.com" }],
};

const visa: PayCard["cards"][number] = { id: "card-1", brand: "visa", last4: "4242", month: 8, year: 2031, name: "Ana Lopez", title: "Travel", at: AT };

const card = (change: Partial<PayCard> = {}): PayCard => ({
  requestId: "pay-1",
  runId: "run-1",
  phase: "open",
  site: "shop.example.com",
  merchant: "example.com",
  amount: 4599,
  amountFrom: "processor",
  asked: 1,
  link: "up",
  currency: "USD",
  expires: AT + 600_000,
  cards: [visa],
  ...change,
});

const second: PayCard["cards"][number] = { id: "card-2", brand: "mastercard", last4: "5100", month: 3, year: 2030, name: "Ana Lopez", title: "Work", at: AT };

const requestsOf = (placed: ReturnType<ReturnType<typeof payPlacer>["place"]>) => browserTaskRows([task], null, undefined, placed).at(-1)?.requests ?? [];

describe("a payment on a browser task's row", () => {
  it("is one card from the request alone, in place of the hand-over it came with", () => {
    const placer = payPlacer(() => AT + 6);
    expect(requestsOf(placer.place([card()], [task], {}))).toEqual([
      {
        request: {
          kind: "card",
          id: "pay-1",
          site: { domain: "shop.example.com" },
          purpose: "pay for your order",
          amount: { display: "$45.99" },
          cards: [{ id: "card-1", kind: "card", brand: "Visa", last4: "4242", expires: "08/31", nickname: "Travel", savedAt: AT }],
          live: true,
        },
        at: AT + 6,
      },
    ]);
  });

  it("has no picker step for the only card and no security code card for any: the sheet holds both", () => {
    const placer = payPlacer(() => AT + 6);
    // the card chosen on the sheet, as it was once chosen on the picker: still one row
    for (const picks of [{}, { "pay-1": "card-1" }] as Record<string, string>[]) {
      const rows = requestsOf(placer.place([card()], [task], picks));
      expect(rows.map((each) => [each.request.kind, each.request.id])).toEqual([["card", "pay-1"]]);
    }
  });

  it("offers two cards to the sheet's picker, still as one row", () => {
    const placer = payPlacer(() => AT + 6);
    const rows = requestsOf(placer.place([card({ cards: [visa, second] })], [task], { "pay-1": "card-2" }));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.request).toMatchObject({ kind: "card", id: "pay-1", live: true, cards: [{ last4: "4242" }, { last4: "5100" }] });
  });

  it("ends as its receipt as the payment does, naming the card that paid", () => {
    const placer = payPlacer(() => AT + 6);
    placer.place([card()], [task], {});
    // past open the core offers no card: the row still names the one that paid
    const paid = requestsOf(placer.place([card({ phase: "paid", cards: [], picked: "card-1" })], [task], {}));
    expect(paid.map((each) => [each.request.id, each.answer])).toEqual([["pay-1", { outcome: "done", at: AT + 6, picked: ["card-1"] }]]);
    expect(paid[0]?.request).toMatchObject({ cards: [{ last4: "4242" }] });
  });

  it("words each way a payment ends for the receipts", () => {
    expect(payAnswer(card({ phase: "checking" }), AT)).toBeUndefined();
    expect(payAnswer(card({ phase: "paying" }), AT)).toBeUndefined();
    expect(payAnswer(card({ phase: "paid" }), AT)).toEqual({ outcome: "done", at: AT });
    expect(payAnswer(card({ phase: "failed", reason: "outcome_unknown" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["failed"] });
    expect(payAnswer(card({ phase: "taken" }), AT)).toEqual({ outcome: "yourself", at: AT });
    expect(payAnswer(card({ phase: "gone" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["ended"] });
    expect(payAnswer(card({ phase: "submitted", amountFrom: "page" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["submitted"] });
  });

  it("puts a follow-up for the same order on the same row, after the first payment's submitted receipt", () => {
    const placer = payPlacer(() => AT + 6);
    placer.place([card({ amountFrom: "page" })], [task], { "pay-1": "card-1" });
    const first = card({ phase: "submitted", amountFrom: "page", cards: [], picked: "card-1" });
    const again = card({ requestId: "pay-2", follows: "pay-1", amountFrom: "page" });
    const rows = requestsOf(placer.place([first, again], [task], {}));
    expect(rows.map((each) => [each.request.kind, each.request.id, each.answer])).toEqual([
      ["card", "pay-1", { outcome: "done", at: AT + 6, picked: ["submitted"] }],
      ["card", "pay-2", undefined],
    ]);
  });
});

describe("a pay run's kept frame", () => {
  afterEach(() => {
    forgetLastFrames();
    resetPayRuns();
  });

  it("goes the moment the run is known to be a pay run, and no later frame is kept", () => {
    const run = "run-kept";
    keepLastFrame(run, "data:image/jpeg;base64,AAAA", AT);
    expect(lastFrameOf(run, AT)).toBeDefined();
    payPlacer(() => AT + 6).place([card({ runId: run })], [task], {});
    expect(isPayRun(run)).toBe(true);
    expect(lastFrameOf(run, AT)).toBeUndefined();
    // every later keep is skipped as the run is a pay run
    const marks: string[] = [];
    keepFrameFrom(
      async () => null,
      () => AT,
      isPayRun,
      (name, id) => marks.push(`${name} ${id}`),
      () => "data:image/jpeg;base64,BBBB",
    )(run, { jpeg: new Uint8Array([1]) });
    expect(marks).toEqual([`kept:skip ${run}`]);
    expect(lastFrameOf(run, AT)).toBeUndefined();
  });
});
