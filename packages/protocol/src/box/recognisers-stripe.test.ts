// Stripe's recogniser against the shapes Stripe.js and Stripe's API use: the confirm request the box holds back, as a captured body with
// made-up keys, holds the test card where the recogniser says and nothing it must not; its lookup's query is in that body; and every echo of
// a card in a captured answer, a confirm's and a decline's, is rewritten to the test card's (the crypto objects spec, rules 156 to 160).
import { describe, expect, test } from "vitest";
import { isPaymentAddress, type Recogniser, readAnswer, readRecogniser, recogniserById, recogniserForFrame, recognisers } from "./recognisers.ts";

const stripe = recogniserById("stripe") as Recogniser;

const DATA = "payment_method_data";
const ADDRESS = `${DATA}[billing_details][address]`;
/** A confirm as Stripe.js sends it from its frame once the test card is typed: the card, the billing fields, the key and the secret. */
const CONFIRM = new URLSearchParams([
  ["return_url", "https://shop.example.com/done"],
  [`${DATA}[type]`, "card"],
  [`${DATA}[card][number]`, "4242424242424242"],
  [`${DATA}[card][cvc]`, "123"],
  [`${DATA}[card][exp_year]`, "34"],
  [`${DATA}[card][exp_month]`, "12"],
  [`${ADDRESS}[postal_code]`, "94107"],
  [`${ADDRESS}[country]`, "US"],
  [`${DATA}[payment_user_agent]`, "stripe.js/example; payment-element"],
  [`${DATA}[time_on_page]`, "48213"],
  ["expected_payment_method_type", "card"],
  ["use_stripe_sdk", "true"],
  ["key", "pk_test_example"],
  ["client_secret", "pi_example_secret_example"],
]).toString();

const CANARY = { number: "5555555555554444", last4: "4444", month: 8, year: 2031, fingerprint: "canaryprint" };

/** A card's echo as Stripe's API writes one, for the canary card. */
const echo = () => ({
  brand: "mastercard",
  display_brand: "mastercard",
  country: "GB",
  exp_month: CANARY.month,
  exp_year: CANARY.year,
  fingerprint: CANARY.fingerprint,
  funding: "debit",
  last4: CANARY.last4,
  network: "mastercard",
  networks: { available: ["cartes_bancaires", "mastercard"], preferred: "cartes_bancaires" },
});

/** A confirm's answer with its payment method expanded, and a charge as an older API version lists it. */
const PAID = {
  id: "pi_example",
  object: "payment_intent",
  amount: 2499,
  currency: "usd",
  status: "succeeded",
  client_secret: "pi_example_secret_example",
  payment_method: { id: "pm_example", object: "payment_method", type: "card", card: echo() },
  charges: { object: "list", data: [{ id: "ch_example", payment_method_details: { type: "card", card: echo() } }] },
};

/** A decline: the error names the payment method and the PaymentIntent, whose last error names it again. */
const DECLINED = {
  error: {
    code: "card_declined",
    decline_code: "insufficient_funds",
    type: "card_error",
    payment_method: { id: "pm_example", card: echo() },
    payment_intent: { id: "pi_example", status: "requires_payment_method", last_payment_error: { payment_method: { id: "pm_example", card: echo() } } },
  },
};

// Rule 160's step 3 as the core runs it: each `rewrite` path the answer holds set to its `to`, `*` standing for every member at its place.
function rewritten(answer: unknown, recogniser: Recogniser): unknown {
  const copy = structuredClone(answer);
  for (const { at, to } of recogniser.answer.rewrite) {
    set(copy, at.slice(1).split("/"), to);
  }
  return copy;
}

function set(node: unknown, path: readonly string[], to: unknown): void {
  if (typeof node !== "object" || node === null || path.length === 0) {
    return;
  }
  const [head = "", ...rest] = path;
  const record = node as Record<string, unknown>;
  const named = Object.hasOwn(record, head) ? [head] : [];
  const keys = head === "*" ? Object.keys(record) : named;
  for (const key of keys) {
    if (rest.length === 0) {
      record[key] = to;
    } else {
      set(record[key], rest, to);
    }
  }
}

describe("Stripe's recogniser", () => {
  test("keeps within rule 156's 64 rewrites", () => {
    expect(stripe.answer.rewrite.length).toBeLessThanOrEqual(64);
  });

  test("is rule 156's, the build's first, and names js.stripe.com's frames and the confirm's address", () => {
    expect(readRecogniser(stripe)).toEqual(stripe);
    expect(recognisers.map((each) => each.id)).toEqual(["stripe", "shopify", "braintree", "mercado-pago"]);
    expect(recogniserForFrame("https://js.stripe.com")).toBe(stripe);
    expect(recogniserForFrame("https://m.stripe.network")).toBeUndefined();
    expect(isPaymentAddress(stripe, "https://api.stripe.com/v1/payment_intents/pi_3Example123/confirm")).toBe(true);
    for (const other of [
      "https://api.stripe.com/v1/payment_methods",
      "https://api.stripe.com/v1/tokens",
      "https://api.stripe.com/v1/setup_intents/seti_1/confirm",
      "https://api.stripe.com/v1/payment_intents/pi_1",
      "https://r.stripe.com/b",
    ]) {
      expect(isPaymentAddress(stripe, other), other).toBe(false);
    }
  });

  test("finds the test card in a captured confirm where its fields say, each once in its form, and nothing that keeps the card", () => {
    const pairs = [...new URLSearchParams(CONFIRM)];
    const value = (at: string) => pairs.filter(([name]) => name === at).map(([, held]) => held);
    const { test: card } = stripe;
    const wanted: Record<string, string> = {
      number: card.number,
      code: card.code,
      month: String(card.month).padStart(2, "0"),
      year: String(card.year).slice(-2),
    };
    for (const field of stripe.fields.filter((each) => each.is in wanted)) {
      expect(value(field.at), field.at).toEqual([wanted[field.is]]);
    }
    for (const absent of stripe.absent ?? []) {
      expect(value(absent), absent).toEqual([]);
    }
    for (const [, from] of stripe.lookup?.query ?? []) {
      expect(value(from), from).toHaveLength(1);
    }
    expect(CONFIRM).not.toContain(CANARY.number);
  });

  test("rewrites every echo of the card in a confirm's answer and a decline's to the test card's", () => {
    for (const answer of [PAID, DECLINED]) {
      const text = JSON.stringify(rewritten(answer, stripe));
      expect(text).not.toContain(CANARY.last4);
      expect(text).not.toContain(CANARY.fingerprint);
      expect(text).not.toContain("mastercard");
      expect(text).not.toContain("cartes_bancaires");
      expect(text).not.toContain("debit");
      expect(text).not.toContain(String(CANARY.year));
      expect(text).toContain('"last4":"4242"');
      expect(text).toContain('"networks":{"available":["visa","visa"],"preferred":"visa"}');
      expect(text).toContain('"network":"visa"');
    }
    // What the page reads of the outcome stays: the status, the amount, a decline's code.
    expect(rewritten(PAID, stripe)).toMatchObject({ status: "succeeded", amount: 2499, currency: "usd" });
    expect(rewritten(DECLINED, stripe)).toMatchObject({ error: { code: "card_declined", decline_code: "insufficient_funds" } });
  });

  test("reads a confirm's answer as paid only when the PaymentIntent succeeded or awaits the merchant's capture", () => {
    const answer = (status: string) => new TextEncoder().encode(JSON.stringify(rewritten({ ...PAID, status }, stripe)));
    expect(readAnswer(stripe, 200, answer("succeeded"))).toBe("paid");
    expect(readAnswer(stripe, 200, answer("requires_capture"))).toBe("paid");
    // 3-D Secure: the confirm answers 200 with the bank's check for Stripe.js to show; the person finishes it on the page.
    const challenge = { ...PAID, status: "requires_action", next_action: { type: "use_stripe_sdk", use_stripe_sdk: { type: "three_d_secure_redirect" } } };
    expect(readAnswer(stripe, 200, new TextEncoder().encode(JSON.stringify(rewritten(challenge, stripe))))).toBe("finish");
    expect(readAnswer(stripe, 200, answer("processing"))).toBe("finish");
    for (const status of ["requires_payment_method", "requires_confirmation", "canceled"]) {
      expect(readAnswer(stripe, 200, answer(status)), status).toBe("unknown");
    }
    expect(readAnswer(stripe, 402, new TextEncoder().encode(JSON.stringify(rewritten(DECLINED, stripe))))).toBe("refused");
  });

  test("passes the request's and the answer's headers a page's script needs, and never a cookie", () => {
    expect(stripe.headers).toEqual(["accept", "content-type", "origin"]);
    expect(stripe.answer.headers).toContain("access-control-allow-origin");
    expect(stripe.answer.headers).toContain("content-type");
  });
});
