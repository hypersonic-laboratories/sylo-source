// Recognisers as data (the crypto objects spec, rule 156): what the box and your Sylo read of one, and the address a payment's hold names.
import { describe, expect, test } from "vitest";
import { isPaymentAddress, isTokenRecogniser, type Recogniser, readAnswer, readRecogniser, recogniserForFrame, recognisers } from "./recognisers.ts";

const example: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "pay-example",
  frames: ["https://js.pay.example"],
  host: "api.pay.example",
  method: "POST",
  path: "/v1/intents/*/confirm",
  body: "form",
  test: { number: "4242424242424242", month: 7, year: 2034, code: "123" },
  fields: [
    { at: "card[number]", is: "number" },
    { at: "card[exp_month]", is: "month", form: "mm" },
    { at: "card[exp_year]", is: "year", form: "yy" },
    { at: "card[cvc]", is: "code" },
    { at: "billing[postal]", is: "postal" },
  ],
  amount: { from: "request", amount: "amount", currency: "currency", form: "minor" },
  absent: ["save_card"],
  headers: ["content-type", "origin"],
  answer: { headers: ["content-type"], rewrite: [{ at: "/card/last4", to: "4242" }] },
};

describe("recognisers", () => {
  test("one reads back as it was written", () => {
    expect(readRecogniser(example)).toEqual(example);
    const json: Recogniser = {
      ...example,
      body: "json",
      fields: [
        { at: "/card/number", is: "number" },
        { at: "/card/exp_month", is: "month", form: "int" },
        { at: "/card/exp_year", is: "year", form: "int" },
      ],
      amount: { from: "lookup", amount: "/amount", currency: "/currency", form: "decimal-2" },
      lookup: { path: "/v1/intents/{1}", query: [["secret", "/secret"]] },
    };
    expect(readRecogniser(json)).toEqual(json);
  });

  test("one that breaks rule 156 is refused", () => {
    const [number, month, year, code] = example.fields;
    for (const broken of [
      { ...example, method: "PUT" },
      { ...example, host: "api.pay.example." },
      { ...example, frames: ["https://z.pay.example", "https://js.pay.example"] },
      { ...example, path: "/v1/intents/*/confirm?x=1" },
      { ...example, fields: [month, year, code] },
      { ...example, fields: [number, number, month, year] },
      { ...example, fields: [number, { at: "m", is: "month" }, year] },
      { ...example, fields: [number, { at: "m", is: "month", form: "int" }, year] },
      { ...example, fields: [number, month, year, { at: "exp", is: "exp", form: "mmyy" }] },
      { ...example, headers: ["cookie"] },
      { ...example, answer: { headers: ["set-cookie"], rewrite: [] } },
      { ...example, lookup: { path: "/v1/intents/{1}", query: [] } },
      { ...example, cvv: "123" },
      { ...example, ext: { paid: { at: "/status", paid: [], finish: [] } } },
      { ...example, ext: { paid: { at: "/status", paid: ["ok"], finish: ["ok"] } } },
      { ...example, ext: { paid: { at: "status", paid: ["ok"], finish: [] } } },
      { ...example, ext: { paid: { at: "/charges/*/status", paid: ["ok"], finish: [] } } },
      { ...example, ext: { paid: { at: "/status", paid: ["ok"] } } },
    ]) {
      expect(readRecogniser(broken), JSON.stringify(broken).slice(0, 120)).toBeUndefined();
    }
  });

  test("one with a success signal reads back, and its answer reads paid, finish or unknown by it; without one, by the status alone", () => {
    const signalled: Recogniser = { ...example, ext: { paid: { at: "/intent/state~1now", paid: ["done"], finish: ["check"] }, other: true } };
    expect(readRecogniser(signalled)).toEqual(signalled);
    const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    expect(readAnswer(signalled, 200, body({ intent: { "state/now": "done" } }))).toBe("paid");
    expect(readAnswer(signalled, 201, body({ intent: { "state/now": "check" } }))).toBe("finish");
    for (const unknown of [
      body({ intent: { "state/now": "failed" } }),
      body({ intent: { "state/now": 1.5 } }),
      body({}),
      new TextEncoder().encode("ok"),
      undefined,
    ]) {
      expect(readAnswer(signalled, 200, unknown)).toBe("unknown");
    }
    expect(readAnswer(signalled, 402, body({ intent: { "state/now": "done" } }))).toBe("refused");
    expect(readAnswer(signalled, 302, undefined)).toBe("refused");
    expect(readAnswer(example, 200, undefined)).toBe("paid");
    expect(readAnswer(example, 299, body({ status: "requires_action" }))).toBe("paid");
    expect(readAnswer(example, 300, undefined)).toBe("refused");
  });

  test("a frame is recognised by its origin exactly, and only the recogniser's host and path are a payment's address", () => {
    expect(recognisers.every((recogniser) => readRecogniser(recogniser) !== undefined)).toBe(true);
    expect(recogniserForFrame("https://js.pay.example", [example])).toBe(example);
    expect(recogniserForFrame("https://js.pay.example:8443", [example])).toBeUndefined();
    expect(isPaymentAddress(example, "https://api.pay.example/v1/intents/pi_1/confirm")).toBe(true);
    for (const url of [
      "https://api.pay.example/v1/intents/pi_1/capture",
      "https://api.pay.example/v1/intents/pi.1/confirm",
      "https://api.pay.example/v1/intents/pi_1/confirm?x=1",
      "https://api.pay.example.evil.example/v1/intents/pi_1/confirm",
      "https://api.pay.example:8443/v1/intents/pi_1/confirm",
      "http://api.pay.example/v1/intents/pi_1/confirm",
    ]) {
      expect(isPaymentAddress(example, url), url).toBe(false);
    }
  });
});

describe("token recognisers", () => {
  const { amount: _amount, absent: _absent, ...rest } = example;
  const token: Recogniser = {
    ...rest,
    id: "pay-example-token",
    kind: "token",
    token: "/id",
    path: "/v1/card_tokens",
    body: "json",
    query: ["public_key"],
    fields: [
      { at: "/card_number", is: "number", form: "spaced" },
      { at: "/expiration_month", is: "month", form: "int" },
      { at: "/expiration_year", is: "year", form: "int" },
      { at: "/security_code", is: "code" },
    ],
  };

  test("one reads back, with a query and a number written with spaces (rules 196 to 198)", () => {
    expect(readRecogniser(token)).toEqual(token);
    expect(isTokenRecogniser(token)).toBe(true);
    expect(isTokenRecogniser(example)).toBe(false);
    expect(readRecogniser({ ...example, query: ["key"], fields: [{ ...example.fields[0], form: "digits" }, ...example.fields.slice(1)] })).toBeDefined();
  });

  test("one that breaks rule 196, 197 or 198 is refused", () => {
    const { kind: _kind, ...noKind } = token;
    const { token: _token, ...noToken } = token;
    for (const broken of [
      { ...token, kind: "pay" },
      noKind,
      noToken,
      { ...token, token: "/*/id" },
      { ...token, token: "id" },
      { ...token, amount: example.amount },
      { ...token, lookup: { path: "/v1/card_tokens", query: [] } },
      { ...token, ext: { paid: { at: "/status", paid: ["ok"], finish: [] } } },
      { ...example, token: "/id" },
      { ...token, query: [] },
      { ...token, query: ["public_key", "public_key"] },
      { ...token, query: ["public key"] },
      { ...token, fields: [{ at: "/card_number", is: "number", form: "groups" }, ...token.fields.slice(1)] },
    ]) {
      expect(readRecogniser(broken), JSON.stringify(broken).slice(0, 160)).toBeUndefined();
    }
  });

  test("its answer reads submitted with text at its token path, and refused without it or outside 2xx (the client protocol, rule 754)", () => {
    const body = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    expect(readAnswer(token, 200, body({ id: "tok_1" }))).toBe("submitted");
    expect(readAnswer(token, 201, body({ id: "tok_1", status: "succeeded" }))).toBe("submitted");
    for (const none of [body({ id: "" }), body({ id: 1 }), body({ errors: [{ message: "no" }] }), new TextEncoder().encode("ok"), undefined]) {
      expect(readAnswer(token, 200, none)).toBe("refused");
    }
    expect(readAnswer(token, 400, body({ id: "tok_1" }))).toBe("refused");
  });

  test("its address carries exactly the query's names once each, each with a value, in any order (rule 197)", () => {
    const two = { ...token, query: ["public_key", "locale"] };
    expect(isPaymentAddress(token, "https://api.pay.example/v1/card_tokens?public_key=APP_USR-1")).toBe(true);
    expect(isPaymentAddress(two, "https://api.pay.example/v1/card_tokens?locale=es-MX&public_key=APP_USR-1")).toBe(true);
    for (const url of [
      "https://api.pay.example/v1/card_tokens",
      "https://api.pay.example/v1/card_tokens?",
      "https://api.pay.example/v1/card_tokens?key=APP_USR-1",
      "https://api.pay.example/v1/card_tokens?public_key=",
      "https://api.pay.example/v1/card_tokens?public_key=1&public_key=2",
      "https://api.pay.example/v1/card_tokens?public_key=1&x=2",
      "https://api.pay.example/v1/card_tokens??public_key=1",
      "https://api.pay.example/v1/card_tokens?public_key=1#x",
      "https://api.pay.example/v1/other?public_key=1",
    ]) {
      expect(isPaymentAddress(token, url), url).toBe(false);
    }
  });
});
