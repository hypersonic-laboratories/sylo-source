/**
 * Dev only (the sample-data build, `EXPO_PUBLIC_SYLO_MOCK=1`): the pay sheet over any chat page with `?paysheet=` in its address, as a real payment
 * would stand, to look at it and drive it without a card store or a browser task. Nothing here pays: Pay and Not now do nothing but what the sheet
 * does itself (empty the code, put the sheet away).
 *
 *   /chat?paysheet=one       one card in the Vault: it pays, no step to choose it
 *   /chat?paysheet=two       two cards: a choice, none chosen at first
 *   /chat?paysheet=busy      Pay pressed, the fingerprint up or the approval on its way
 *   /chat?paysheet=repeat    the same purchase already paid: this is a second payment
 *   /chat?paysheet=problem   a tap that did not go through
 *   /chat?paysheet=stopped   payments stopped: why, and Close
 *   /chat?paysheet=paid      the sheet turned into how it ended, paid
 *   /chat?paysheet=ended     the same, a payment that ended with nothing paid
 */
import type { PayCard } from "@/core/vault/pay-core";
import { vaultCardOf } from "@/features/vault/card-view";
import { usePayPicks } from "../../browser/live/pays";
import { repeatLine } from "./pay-sheet";
import type { PaySource } from "./pay-source";

const AT = Date.UTC(2026, 10, 1, 12, 0, 0);
const VISA = { id: "card-1", brand: "visa", last4: "4242", month: 8, year: 2031, name: "Ana Lopez", title: "Travel", at: AT } as const;
const MASTERCARD = { id: "card-2", brand: "mastercard", last4: "5100", month: 3, year: 2030, name: "Ana Lopez", title: "Work", at: AT } as const;

const pay = (change: Partial<PayCard> = {}): PayCard => ({
  requestId: "sample-pay",
  runId: "sample-run",
  phase: "open",
  site: "shop.example.com",
  merchant: "example.com",
  amount: 4599,
  amountFrom: "processor",
  asked: 1,
  link: "up",
  currency: "USD",
  expires: Date.now() + 600_000,
  cards: [VISA],
  ...change,
});

const variants = (): Readonly<Record<string, Partial<PayCard>>> => ({
  two: { cards: [VISA, MASTERCARD] },
  busy: { phase: "checking" },
  stopped: { cards: [], withheld: "stopped" },
  away: { link: "away" },
  repeat: { repeat: Date.now() - 20 * 60_000 },
  paid: { phase: "paid", cards: [], picked: "card-1" },
  ended: { phase: "expired", cards: [] },
});

export function paySample(variant: string): { readonly pay: PayCard; readonly source: PaySource } {
  const request = pay(variants()[variant]);
  const repeat = repeatLine(request);
  const source: PaySource = {
    cards: request.cards.flatMap((each) => {
      const view = vaultCardOf(each);
      return view ? [view] : [];
    }),
    ...(request.withheld === undefined ? {} : { withheld: request.withheld }),
    ...(request.link === "away" ? { away: true as const } : {}),
    ...(repeat === undefined ? {} : { repeat }),
    phase: request.phase === "checking" ? "busy" : "waiting",
    ...(variant === "problem" ? { problem: "That didn’t go through. Type the code again to pay." } : {}),
    pick: (cardId) => usePayPicks.setState({ [request.requestId]: cardId }),
    approve: () => undefined,
    decline: () => undefined,
  };
  return { pay: request, source };
}
