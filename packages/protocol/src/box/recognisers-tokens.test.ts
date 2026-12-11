// Braintree's and Mercado Pago's recognisers against the shapes their browser libraries send: Hosted Fields' GraphQL `tokenizeCreditCard` and
// Secure Fields' card token, each holding the test card where the recogniser says and no amount, an answer with the token read as submitted,
// never paid, and every echo of the card in a recorded answer rewritten to the test card's (the crypto objects spec, rules 156, 160 and 196 to
// 198). The shapes are recorded ones, with made-up keys and ids.
import { describe, expect, test } from "vitest";
import {
  isPaymentAddress,
  isTokenRecogniser,
  type Recogniser,
  readAnswer,
  readRecogniser,
  recogniserById,
  recogniserForFrame,
  recognisers,
  sandboxRecognisers,
} from "./recognisers.ts";

const braintree = recogniserById("braintree") as Recogniser;
const mercadoPago = recogniserById("mercado-pago") as Recogniser;

// The value a JSON Pointer names (RFC 6901), and every place it names set as the core's rewrite sets it, `*` for each member.
function at(document: unknown, pointer: string): unknown {
  return pointer
    .slice(1)
    .split("/")
    .reduce<unknown>((node, key) => (typeof node === "object" && node !== null ? (node as Record<string, unknown>)[key] : undefined), document);
}
function rewrite(node: unknown, path: readonly string[], to: unknown): void {
  const [head = "", ...rest] = path;
  if (typeof node !== "object" || node === null) {
    return;
  }
  const record = node as Record<string, unknown>;
  const named = Object.hasOwn(record, head) ? [head] : [];
  for (const key of head === "*" ? Object.keys(record) : named) {
    if (rest.length === 0) {
      record[key] = to;
    } else {
      rewrite(record[key], rest, to);
    }
  }
}
const rewritten = (recogniser: Recogniser, answer: unknown): string => {
  const copy = structuredClone(answer);
  for (const entry of recogniser.answer.rewrite) {
    rewrite(copy, entry.at.slice(1).split("/"), entry.to);
  }
  return JSON.stringify(copy);
};
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

// The test card's part as each form writes it (rule 157); a spaced number is compared with its spaces taken out.
function written(card: Recogniser["test"], is: string, form: string | undefined): unknown {
  const forms: Record<string, unknown> = {
    "number:": card.number,
    "number:spaced": card.number,
    "code:": card.code,
    "month:int": card.month,
    "month:m": String(card.month),
    "month:mm": String(card.month).padStart(2, "0"),
    "year:int": card.year,
    "year:yy": String(card.year).slice(-2),
    "year:yyyy": String(card.year),
  };
  return forms[`${is}:${form ?? ""}`];
}

// The test card where each recogniser's checked fields stand, and no amount anywhere in the request.
function holdsTheTestCard(recogniser: Recogniser, body: unknown): void {
  for (const field of recogniser.fields.filter((each) => ["number", "code", "month", "year"].includes(each.is))) {
    const value = at(body, field.at);
    expect(field.is === "number" ? String(value).replaceAll(" ", "") : value, field.at).toBe(written(recogniser.test, field.is, field.form));
  }
  expect(JSON.stringify(body)).not.toMatch(/"amount"|"total"|"price"/);
}

describe("Braintree's recogniser", () => {
  /** The tokenisation Hosted Fields sends from its frame once the test card is typed: the expiry typed `12 / 34`, its year sent as `2034`. */
  const Tokenize = {
    clientSdkMetadata: { source: "client", integration: "custom", sessionId: "session-example" },
    query: "mutation TokenizeCreditCard($input: TokenizeCreditCardInput!) { tokenizeCreditCard(input: $input) { token creditCard { bin last4 } } }",
    variables: {
      input: {
        creditCard: { number: "4111111111111111", expirationMonth: "12", expirationYear: "2034", cvv: "123", cardholderName: "A Card Holder" },
        options: { validate: false },
      },
    },
    operationName: "TokenizeCreditCard",
  };
  /** Its answer for a canary card: the card's BIN, last four, brand and expiry, and its BIN data. */
  const Tokenized = {
    data: {
      tokenizeCreditCard: {
        token: "tokencc_example",
        creditCard: {
          bin: "555555",
          brandCode: "MASTERCARD",
          last4: "4444",
          cardholderName: "Ana Lopez",
          expirationMonth: "08",
          expirationYear: "2031",
          binData: { prepaid: "No", debit: "Yes", issuingBank: "Canary Bank", countryOfIssuance: "GBR", productId: "MDS" },
        },
      },
    },
    extensions: { requestId: "request-example" },
  };

  test("is a token recogniser of this build at Hosted Fields' frames, naming the one GraphQL address", () => {
    expect(readRecogniser(braintree)).toEqual(braintree);
    expect(isTokenRecogniser(braintree)).toBe(true);
    expect(recogniserForFrame("https://assets.braintreegateway.com")).toBe(braintree);
    expect(isPaymentAddress(braintree, "https://payments.braintree-api.com/graphql")).toBe(true);
    for (const other of [
      "https://payments.sandbox.braintree-api.com/graphql",
      "https://api.braintreegateway.com/merchants/example/client_api/v1/payment_methods/credit_cards",
      "https://payments.braintree-api.com/graphql?x=1",
    ]) {
      expect(isPaymentAddress(braintree, other), other).toBe(false);
    }
  });

  test("finds the test card in a recorded tokenisation, and reads its token as submitted and its errors as refused", () => {
    holdsTheTestCard(braintree, Tokenize);
    expect(readAnswer(braintree, 200, bytes(Tokenized))).toBe("submitted");
    expect(readAnswer(braintree, 200, bytes({ errors: [{ message: "Credit card number is invalid" }], data: { tokenizeCreditCard: null } }))).toBe("refused");
  });

  test("rewrites every echo of the card in a recorded answer to the test card's", () => {
    const text = rewritten(braintree, Tokenized);
    for (const echo of ["555555", "4444", "MASTERCARD", "2031", "Canary Bank", "GBR"]) {
      expect(text).not.toContain(echo);
    }
    expect(text).toContain("tokencc_example");
  });

  test("has a sandbox twin for its recurring check alone, which no device or your Sylo has", () => {
    expect(sandboxRecognisers.map((each) => [each.id, each.host])).toEqual([["braintree-sandbox", "payments.sandbox.braintree-api.com"]]);
    expect(sandboxRecognisers.every((each) => readRecogniser(each) !== undefined)).toBe(true);
    expect(recognisers.map((each) => each.id)).not.toContain("braintree-sandbox");
    expect(recogniserById("braintree-sandbox")).toBeUndefined();
  });
});

describe("Mercado Pago's recogniser", () => {
  /** The card token Secure Fields sends from its frame: the page's cardholder, then the card's parts from the frames (the expiry split `12/34`). */
  const CardToken = {
    cardholder: { name: "A Card Holder", identification: { type: "DNI", number: "12345678" } },
    device: { meli: { session_id: "armor.example" } },
    // biome-ignore lint/security/noSecrets: Mercado Pago's public test card number, not a secret
    card_number: "4509953566233704",
    security_code: "123",
    expiration_month: "12",
    expiration_year: "34",
  };
  // biome-ignore lint/security/noSecrets: a made-up test key and the SDK's query names, not a secret
  const Address = "https://api.mercadopago.com/v1/card_tokens?public_key=TEST-example&locale=es-MX&js_version=2.83.0&referer=https%3A%2F%2Fshop.example.com";
  /** Its answer for a canary card. */
  const Token = {
    id: "card-token-example",
    public_key: "TEST-example",
    first_six_digits: "555555",
    last_four_digits: "4444",
    expiration_month: 8,
    expiration_year: 2031,
    card_number_length: 16,
    security_code_length: 3,
    status: "active",
    luhn_validation: true,
    live_mode: false,
  };

  test("is a token recogniser of this build at Secure Fields' frames, naming the card token address with its query", () => {
    expect(readRecogniser(mercadoPago)).toEqual(mercadoPago);
    expect(isTokenRecogniser(mercadoPago)).toBe(true);
    expect(recogniserForFrame("https://secure-fields.mercadopago.com")).toBe(mercadoPago);
    expect(recogniserForFrame("https://api-static.mercadopago.com")).toBe(mercadoPago);
    expect(isPaymentAddress(mercadoPago, Address)).toBe(true);
    for (const other of [
      "https://api.mercadopago.com/v1/card_tokens",
      "https://api.mercadopago.com/v1/card_tokens?public_key=TEST-example",
      `${Address}&extra=1`,
      "https://api.mercadopago.com/v1/payments?public_key=TEST-example&locale=es-MX&js_version=2.83.0&referer=x",
    ]) {
      expect(isPaymentAddress(mercadoPago, other), other).toBe(false);
    }
  });

  test("finds the test card in a recorded card token, reads its id as submitted, and rewrites every echo of the card", () => {
    holdsTheTestCard(mercadoPago, CardToken);
    expect(readAnswer(mercadoPago, 201, bytes(Token))).toBe("submitted");
    expect(readAnswer(mercadoPago, 400, bytes({ message: "invalid parameters", error: "bad_request", status: 400 }))).toBe("refused");
    const text = rewritten(mercadoPago, Token);
    for (const echo of ["555555", "4444", "2031"]) {
      expect(text).not.toContain(echo);
    }
  });
});
