// Shopify's recogniser against the shapes its checkout uses: the card fields' frames on its PCI host, the one JSON request to `/sessions` that
// holds the test card where the recogniser says and no amount, and an answer of a session's id alone, read as submitted, never paid (the
// crypto objects spec, rules 156 and 196 to 198; the client protocol, rule 754). The shapes are recorded ones, with made-up values.
import { describe, expect, test } from "vitest";
import { isPaymentAddress, isTokenRecogniser, type Recogniser, readAnswer, readRecogniser, recogniserById, recogniserForFrame } from "./recognisers.ts";

const shopify = recogniserById("shopify") as Recogniser;

/** The card session the number frame sends once the test card is typed: the card, the name the box typed, and the shop it is scoped to. */
const SESSION = {
  credit_card: { number: "4242 4242 4242 4242", month: 12, year: 2034, verification_value: "123", name: "A Card Holder", start_month: null },
  payment_session_scope: "shop.example.com",
};

// The value a JSON Pointer names in a document, as the core reads one (RFC 6901).
function at(document: unknown, pointer: string): unknown {
  return pointer
    .slice(1)
    .split("/")
    .reduce<unknown>((node, key) => (typeof node === "object" && node !== null ? (node as Record<string, unknown>)[key] : undefined), document);
}

describe("Shopify's recogniser", () => {
  test("is a token recogniser of this build, its frames those of its PCI host", () => {
    expect(readRecogniser(shopify)).toEqual(shopify);
    expect(isTokenRecogniser(shopify)).toBe(true);
    expect(shopify.amount).toBeUndefined();
    expect(recogniserForFrame("https://checkout.pci.shopifyinc.com")).toBe(shopify);
    expect(recogniserForFrame("https://checkout.shopify.com")).toBeUndefined();
  });

  test("names the one sessions request on its PCI host, with no query", () => {
    expect(isPaymentAddress(shopify, "https://checkout.pci.shopifyinc.com/sessions")).toBe(true);
    for (const other of [
      "https://checkout.pci.shopifyinc.com/sessions?x=1",
      "https://checkout.pci.shopifyinc.com/sessions/1",
      "https://deposit.us.shopifycs.com/sessions",
      "https://checkout.pci.shopifyinc.com.evil.example/sessions",
    ]) {
      expect(isPaymentAddress(shopify, other), other).toBe(false);
    }
  });

  test("finds the test card where its fields say in a recorded session, and no amount anywhere in it", () => {
    const card = shopify.test;
    const want: Record<string, unknown> = { number: card.number, month: card.month, year: card.year, code: card.code };
    for (const field of shopify.fields.filter((each) => each.is in want)) {
      const value = at(SESSION, field.at);
      expect(field.form === "spaced" ? String(value).replaceAll(" ", "") : value, field.at).toBe(want[field.is]);
    }
    expect(at(SESSION, shopify.fields.find((each) => each.is === "name")?.at ?? "")).toBe("A Card Holder");
    expect(JSON.stringify(SESSION)).not.toMatch(/amount|total|price/);
    expect(shopify.headers).not.toContain("cookie");
  });

  test("reads a session's id as submitted, and an error or a refusal as refused", () => {
    const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    expect(readAnswer(shopify, 200, body({ id: "east-session-1" }))).toBe("submitted");
    expect(readAnswer(shopify, 200, body({ errors: { number: ["is invalid"] } }))).toBe("refused");
    expect(readAnswer(shopify, 422, body({ id: "east-session-1" }))).toBe("refused");
  });
});
