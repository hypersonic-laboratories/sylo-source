// Recognisers (the crypto objects spec, rules 156 and 196 to 198): the data that names one processor's card fields and its payment request.
// The list below is built into the app, the browser box's image and the edge alike, and changes only with the repository; nothing takes one
// from the network.
import * as z from "zod";
import { decodeUtf8 } from "../json.ts";
import { isHost, isOrigin } from "../origin.ts";

/** The parts of a card a recogniser's field names (rule 156): those the box's test card stands in for, and those the card fills when the body has them. */
export const checkedParts = ["number", "month", "year", "exp", "code"] as const;
export const filledParts = ["name", "line1", "line2", "city", "region", "postal", "country"] as const;
/** How a month, a year or an expiry is written (rule 157), one of which each names; and a number, which may name one (rule 198). */
export const partForms = { month: ["m", "mm", "int"], year: ["yy", "yyyy", "int"], exp: ["mm/yy", "mm / yy", "mmyy", "mm/yyyy"] } as const;
export const numberForms = ["digits", "spaced"] as const;
/** The headers no recogniser passes on or back (rule 156). */
export const unpassedHeaders: ReadonlySet<string> = new Set([
  "cookie",
  "cookie2",
  "set-cookie",
  "set-cookie2",
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-connection",
]);

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const HEADER_NAME = /^[a-z0-9-]{1,64}$/;
const STAR_SEGMENT = /^[A-Za-z0-9_-]{1,255}$/;
const LITERAL_SEGMENT = /^[A-Za-z0-9_.~-]{1,255}$/;
const LOOKUP_SEGMENT = /^\{([1-9][0-9]?)\}$/;
const DIGITS = /^[0-9]{12,19}$/;
const QUERY_NAME = /^[A-Za-z0-9_.~-]{1,64}$/;

const name = z.string().max(32).regex(NAME);
const path = z.string().min(1).max(256);
const headerNames = z
  .array(z.string().regex(HEADER_NAME))
  .max(16)
  .refine((names) => new Set(names).size === names.length && names.every((header) => !unpassedHeaders.has(header)), "header names passed");
const origins = z
  .array(z.string().refine((text) => isOrigin(text)))
  .min(1)
  .max(8)
  .refine((list) => list.every((origin, index) => index === 0 || (list[index - 1] ?? "") < origin), "in increasing order, none repeated");

// A path of 1 to 16 segments, each `*`, `{n}` for a lookup, or literal (rule 156).
const segments = (allowed: RegExp) =>
  z
    .string()
    .max(512)
    .refine((text) => {
      const parts = text.startsWith("/") ? text.slice(1).split("/") : [];
      return parts.length >= 1 && parts.length <= 16 && parts.every((part) => allowed.test(part) || LITERAL_SEGMENT.test(part));
    }, "a path of segments");

const field = z.strictObject({ at: path, is: z.enum([...checkedParts, ...filledParts]), form: z.string().exactOptional() }).refine((entry) => {
  if (entry.is === "number") {
    return entry.form === undefined || (numberForms as readonly string[]).includes(entry.form);
  }
  const forms: readonly string[] | undefined = entry.is in partForms ? partForms[entry.is as keyof typeof partForms] : undefined;
  return forms === undefined ? entry.form === undefined : entry.form !== undefined && forms.includes(entry.form);
}, "a form exactly for a month, a year or an expiry, and optionally for a number");

const outcomeValues = z
  .array(z.string().min(1).max(64))
  .max(8)
  .refine((values) => new Set(values).size === values.length, "none repeated");

/**
 * The extension `paid` (rule 156): the answer's success signal. `at` is an answer path with no `*` (rule 157), and the text there is one of
 * `paid` when the payment was made, or of `finish` when the person must still finish it on the page, such as the bank's check (3-D Secure).
 */
export const paidSignalSchema = z
  .strictObject({
    at: path.refine((text) => text.startsWith("/") && !text.split("/").includes("*"), "an answer path with no *"),
    paid: outcomeValues.min(1),
    finish: outcomeValues,
  })
  .refine((signal) => signal.paid.every((value) => !signal.finish.includes(value)), "a value in one list alone");

export type PaidSignal = z.infer<typeof paidSignalSchema>;

/** A recogniser as rule 156 writes one; `readRecogniser` checks it, and the crypto core checks it again before it sends a card. */
export const recogniserSchema = z
  .strictObject({
    v: z.literal(1),
    type: z.literal("card-recogniser"),
    /** A token recogniser's (rule 196): its request only makes a token of the card and names no amount; `token` is where its answer holds it. */
    kind: z.literal("token").exactOptional(),
    token: path.refine((text) => text.startsWith("/") && !text.split("/").includes("*"), "an answer path with no *").exactOptional(),
    /** The names the payment request's query holds, once each in any order (rule 197); none takes no query. */
    query: z
      .array(z.string().regex(QUERY_NAME))
      .min(1)
      .max(8)
      .refine((names) => new Set(names).size === names.length, "none repeated")
      .exactOptional(),
    id: name,
    frames: origins,
    host: z.string().refine((text) => isHost(text), "a host"),
    method: z.literal("POST"),
    path: segments(/^\*$/),
    body: z.enum(["form", "json"]),
    test: z.strictObject({
      number: z.string().regex(DIGITS),
      month: z.int().min(1).max(12),
      year: z.int().min(2000).max(2099),
      code: z.string().regex(/^[0-9]{3,4}$/),
    }),
    fields: z.array(field).min(1).max(16),
    amount: z.strictObject({ from: z.enum(["request", "lookup"]), amount: path, currency: path, form: z.enum(["minor", "decimal-2"]) }).exactOptional(),
    lookup: z.strictObject({ path: segments(LOOKUP_SEGMENT), query: z.array(z.tuple([z.string().min(1).max(64), path])).max(8) }).exactOptional(),
    absent: z.array(path).min(1).max(16).exactOptional(),
    headers: headerNames,
    answer: z.strictObject({
      headers: headerNames,
      rewrite: z.array(z.strictObject({ at: path, to: z.union([z.string().max(64), z.int().min(0).max(9999)]) })).max(64),
    }),
    ext: z.record(z.string(), z.unknown()).exactOptional(),
  })
  .refine((rec) => (rec.kind === "token") === (rec.token !== undefined) && (rec.kind === "token") === (rec.amount === undefined), "a token or an amount")
  .refine((rec) => rec.kind !== "token" || rec.ext?.paid === undefined, "a token recogniser names no success signal")
  .refine((rec) => (rec.lookup !== undefined) === (rec.amount?.from === "lookup"), "a lookup exactly when the amount is from one")
  .refine((rec) => {
    const kinds = rec.fields.map((entry) => entry.is);
    const count = (kind: string) => kinds.filter((each) => each === kind).length;
    const expiry = (count("exp") === 1 && count("month") + count("year") === 0) || (count("exp") === 0 && count("month") === 1 && count("year") === 1);
    const ats = rec.fields.map((entry) => entry.at);
    return count("number") === 1 && count("code") <= 1 && expiry && filledParts.every((kind) => count(kind) <= 1) && new Set(ats).size === ats.length;
  }, "one number, at most one code, an expiry, and no field twice")
  .refine((rec) => rec.body === "json" || rec.fields.every((entry) => entry.form !== "int"), "an integer form only in a json body")
  .refine((rec) => rec.ext?.paid === undefined || paidSignalSchema.safeParse(rec.ext.paid).success, "a success signal as the extension paid writes one");

export type Recogniser = z.infer<typeof recogniserSchema>;

/** A recogniser as rule 156 takes one, or undefined. */
export function readRecogniser(value: unknown): Recogniser | undefined {
  const parsed = recogniserSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Whether a recogniser is a token one (rule 196): the card goes for a token the merchant charges later, and no device checks the amount. */
export function isTokenRecogniser(recogniser: Recogniser): boolean {
  return recogniser.kind === "token";
}

/**
 * What a processor's answer, as the box handed it to the page, says of the payment (the client protocol, rules 661 and 754): `refused` for a
 * status outside 200 to 299; with one inside, at a token recogniser `submitted` when text stands at its `token` path and `refused` when none
 * does; otherwise `paid` when the recogniser names no success signal or the signal reads paid, `finish` when it reads that the person must
 * finish on the page, and `unknown` for any other value, none, or a body that isn't JSON.
 */
export function readAnswer(recogniser: Recogniser, status: number, body: Uint8Array | undefined): "paid" | "submitted" | "refused" | "finish" | "unknown" {
  if (status < 200 || status > 299) {
    return "refused";
  }
  if (recogniser.token !== undefined) {
    const token = pointerValue(body, recogniser.token);
    return typeof token === "string" && token !== "" ? "submitted" : "refused";
  }
  const signal = recogniser.ext?.paid === undefined ? undefined : paidSignalSchema.safeParse(recogniser.ext.paid).data;
  if (signal === undefined) {
    return recogniser.ext?.paid === undefined ? "paid" : "unknown";
  }
  const value = pointerValue(body, signal.at);
  if (typeof value === "string" && signal.paid.includes(value)) {
    return "paid";
  }
  return typeof value === "string" && signal.finish.includes(value) ? "finish" : "unknown";
}

// The value at a JSON Pointer (RFC 6901) in a JSON body, or undefined where the body isn't JSON or holds nothing there. Read as the page's
// script reads it, by JSON.parse: a processor's number with a fraction, which the wire protocols' strict JSON refuses, still reads.
function pointerValue(body: Uint8Array | undefined, at: string): unknown {
  const text = decodeUtf8(body ?? new Uint8Array(0));
  let node: unknown;
  try {
    node = text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
  for (const segment of at.slice(1).split("/")) {
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, key)) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

// Where a Stripe answer echoes the card: the payment method a confirm returns expanded; the one under a decline's `error` or a payment's
// `last_payment_error` (`*`); the PaymentIntent's under a decline's `error`; and each charge's, as an older API version lists them.
const STRIPE_CARD = "payment_method_data[card]";
const STRIPE_ADDRESS = "payment_method_data[billing_details][address]";
const STRIPE_CARD_ECHOES = [
  "/payment_method/card",
  "/*/payment_method/card",
  "/error/payment_intent/last_payment_error/payment_method/card",
  "/charges/data/*/payment_method_details/card",
];

/**
 * Stripe's: a card typed in Stripe.js's frames and confirmed on a PaymentIntent with the card as `payment_method_data[card]`. The confirm
 * names no amount, so the core looks the PaymentIntent up with the publishable key and client secret the confirm carries.
 */
const stripe: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "stripe",
  frames: ["https://js.stripe.com"],
  host: "api.stripe.com",
  method: "POST",
  path: "/v1/payment_intents/*/confirm",
  body: "form",
  test: { number: "4242424242424242", month: 12, year: 2034, code: "123" },
  fields: [
    { at: `${STRIPE_CARD}[number]`, is: "number" },
    { at: `${STRIPE_CARD}[exp_month]`, is: "month", form: "mm" },
    { at: `${STRIPE_CARD}[exp_year]`, is: "year", form: "yy" },
    { at: `${STRIPE_CARD}[cvc]`, is: "code" },
    { at: "payment_method_data[billing_details][name]", is: "name" },
    { at: `${STRIPE_ADDRESS}[line1]`, is: "line1" },
    { at: `${STRIPE_ADDRESS}[line2]`, is: "line2" },
    { at: `${STRIPE_ADDRESS}[city]`, is: "city" },
    { at: `${STRIPE_ADDRESS}[state]`, is: "region" },
    { at: `${STRIPE_ADDRESS}[postal_code]`, is: "postal" },
    { at: `${STRIPE_ADDRESS}[country]`, is: "country" },
  ],
  amount: { from: "lookup", amount: "/amount", currency: "/currency", form: "minor" },
  lookup: {
    path: "/v1/payment_intents/{1}",
    query: [
      ["key", "key"],
      ["client_secret", "client_secret"],
    ],
  },
  absent: ["setup_future_usage", "save_payment_method"],
  headers: ["accept", "content-type", "origin"],
  answer: {
    headers: [
      "access-control-allow-credentials",
      "access-control-allow-origin",
      "access-control-expose-headers",
      "cache-control",
      "content-type",
      "request-id",
    ],
    rewrite: STRIPE_CARD_ECHOES.flatMap((at) => [
      { at: `${at}/last4`, to: "4242" },
      { at: `${at}/brand`, to: "visa" },
      { at: `${at}/display_brand`, to: "visa" },
      { at: `${at}/exp_month`, to: 12 },
      { at: `${at}/exp_year`, to: 2034 },
      { at: `${at}/country`, to: "US" },
      { at: `${at}/fingerprint`, to: "" },
      // The card's funding and the networks it runs on name its kind as plainly as its brand does.
      { at: `${at}/funding`, to: "credit" },
      // A charge's `payment_method_details.card` names the network as the singular `network`.
      { at: `${at}/network`, to: "visa" },
      { at: `${at}/networks/available/*`, to: "visa" },
      { at: `${at}/networks/preferred`, to: "visa" },
    ]),
  },
  // The confirm's PaymentIntent: made, or authorised for the merchant to capture later; or waiting on the bank's check, or still processing.
  ext: { paid: { at: "/status", paid: ["succeeded", "requires_capture"], finish: ["requires_action", "processing"] } },
};

/**
 * Shopify's checkout, a token recogniser (the crypto objects spec, rule 196): each card field is a frame of its PCI host, and the card goes in
 * one JSON request to `/sessions` there, which answers only a session's `id`; the shop's own server charges that session later, with an
 * amount no device sees. The number as its frame writes it, in groups or not (rule 198). Its answer echoes nothing of the card.
 */
const shopify: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "shopify",
  kind: "token",
  frames: ["https://checkout.pci.shopifyinc.com"],
  host: "checkout.pci.shopifyinc.com",
  method: "POST",
  path: "/sessions",
  body: "json",
  test: { number: "4242424242424242", month: 12, year: 2034, code: "123" },
  fields: [
    { at: "/credit_card/number", is: "number", form: "spaced" },
    { at: "/credit_card/month", is: "month", form: "int" },
    { at: "/credit_card/year", is: "year", form: "int" },
    { at: "/credit_card/verification_value", is: "code" },
    { at: "/credit_card/name", is: "name" },
  ],
  token: "/id",
  headers: ["accept", "content-type", "origin", "shopify-identification-signature"],
  answer: { headers: ["access-control-allow-origin", "cache-control", "content-type"], rewrite: [] },
};

// Where Braintree's answer echoes the card: the tokenised card's own fields, and every member of its BIN data.
const BRAINTREE_CARD = "/data/tokenizeCreditCard/creditCard";
const BRAINTREE_INPUT = "/variables/input/creditCard";

/**
 * Braintree's guest tokenisation, a token recogniser (rule 196): Hosted Fields' frames on its assets host, and the card in the one GraphQL
 * `tokenizeCreditCard` mutation to its payments host, whose answer holds the token; the merchant's server sells against it later. The client
 * API's older path is another host, which nothing here holds: a checkout that sends the card there is handed to the person.
 */
const braintree: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "braintree",
  kind: "token",
  frames: ["https://assets.braintreegateway.com"],
  host: "payments.braintree-api.com",
  method: "POST",
  path: "/graphql",
  body: "json",
  test: { number: "4111111111111111", month: 12, year: 2034, code: "123" },
  fields: [
    { at: `${BRAINTREE_INPUT}/number`, is: "number", form: "spaced" },
    { at: `${BRAINTREE_INPUT}/expirationMonth`, is: "month", form: "mm" },
    // Hosted Fields sends the year in four digits whichever way it was typed, as the recurring check's run against the sandbox showed.
    { at: `${BRAINTREE_INPUT}/expirationYear`, is: "year", form: "yyyy" },
    { at: `${BRAINTREE_INPUT}/cvv`, is: "code" },
    { at: `${BRAINTREE_INPUT}/cardholderName`, is: "name" },
    { at: `${BRAINTREE_INPUT}/billingAddress/postalCode`, is: "postal" },
  ],
  token: "/data/tokenizeCreditCard/token",
  headers: ["authorization", "braintree-version", "content-type"],
  answer: {
    headers: ["access-control-allow-origin", "content-type"],
    rewrite: [
      { at: `${BRAINTREE_CARD}/bin`, to: "411111" },
      { at: `${BRAINTREE_CARD}/last4`, to: "1111" },
      { at: `${BRAINTREE_CARD}/brandCode`, to: "VISA" },
      { at: `${BRAINTREE_CARD}/expirationMonth`, to: "12" },
      { at: `${BRAINTREE_CARD}/expirationYear`, to: "2034" },
      { at: `${BRAINTREE_CARD}/binData/*`, to: "Unknown" },
    ],
  },
};

/**
 * Mercado Pago's Secure Fields, a token recogniser (rule 196): its frames on its secure fields hosts, and the card to `/v1/card_tokens` on its
 * API host with the merchant's public key in the address (rule 197); the answer's `id` is the card token the merchant's server pays with.
 */
const mercadoPago: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "mercado-pago",
  kind: "token",
  frames: ["https://api-static.mercadopago.com", "https://secure-fields.mercadopago.com"],
  host: "api.mercadopago.com",
  method: "POST",
  path: "/v1/card_tokens",
  query: ["public_key", "locale", "js_version", "referer"],
  body: "json",
  // biome-ignore lint/security/noSecrets: Mercado Pago's public test card number, not a secret
  test: { number: "4509953566233704", month: 12, year: 2034, code: "123" },
  fields: [
    { at: "/card_number", is: "number", form: "spaced" },
    { at: "/expiration_month", is: "month", form: "mm" },
    { at: "/expiration_year", is: "year", form: "yy" },
    { at: "/security_code", is: "code" },
    { at: "/cardholder/name", is: "name" },
  ],
  token: "/id",
  headers: ["content-type", "x-product-id"],
  answer: {
    headers: ["access-control-allow-origin", "content-type"],
    rewrite: [
      { at: "/first_six_digits", to: "450995" },
      { at: "/last_four_digits", to: "3704" },
      { at: "/expiration_month", to: 12 },
      { at: "/expiration_year", to: 2034 },
      { at: "/card_number_length", to: 16 },
      { at: "/security_code_length", to: 3 },
    ],
  },
};

/**
 * The recognisers of this build, which the app, the box's image and the edge share. Each is added, with its recurring check against its
 * processor's test mode (the browser-box spec, rule 102), in a change of its own.
 */
export const recognisers: readonly Recogniser[] = [stripe, shopify, braintree, mercadoPago];

/**
 * Twins of this build's recognisers for a processor whose test mode answers on another host than its live one (Braintree's sandbox), for its
 * recurring check alone. A box takes them only when its start says so (the check's), and no device or your Sylo has them, so a card is never
 * sent under one.
 */
export const sandboxRecognisers: readonly Recogniser[] = [{ ...braintree, id: "braintree-sandbox", host: "payments.sandbox.braintree-api.com" }];

/** The recogniser of this build named `id`, which an approval names; undefined for one the build doesn't have. */
export function recogniserById(id: string, list: readonly Recogniser[] = recognisers): Recogniser | undefined {
  return list.find((recogniser) => recogniser.id === id);
}

/** The first recogniser of `list` whose frames hold `frame`, byte for byte (the browser-box spec, rule 94). */
export function recogniserForFrame(frame: string, list: readonly Recogniser[] = recognisers): Recogniser | undefined {
  return list.find((recogniser) => recogniser.frames.includes(frame));
}

/**
 * Whether `url` is `https://`, the recogniser's host exactly and a path its `path` matches, with no fragment, and with no query or, for a
 * recogniser with `query`, a query of exactly its names once each, each with a value (the crypto objects spec, rule 197): the one address the
 * box holds requests to (the browser-box spec, rules 96 and 144), and the check your Sylo makes of a held request before it relays it.
 */
export function isPaymentAddress(recogniser: Recogniser, url: string): boolean {
  const prefix = `https://${recogniser.host}/`;
  if (!url.startsWith(prefix) || url.includes("#")) {
    return false;
  }
  const [address, query] = splitOnce(url.slice(prefix.length), "?");
  if (!queryFits(recogniser.query, query)) {
    return false;
  }
  const want = recogniser.path.slice(1).split("/");
  const have = address.split("/");
  return want.length === have.length && want.every((segment, index) => (segment === "*" ? STAR_SEGMENT.test(have[index] ?? "") : segment === have[index]));
}

function splitOnce(text: string, mark: string): [string, string | undefined] {
  const at = text.indexOf(mark);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)];
}

// Rule 197: no query without `query`; with it, its pairs read as the form parser reads them, exactly its names once each, each with a value.
function queryFits(names: readonly string[] | undefined, query: string | undefined): boolean {
  if (names === undefined) {
    return query === undefined;
  }
  const pairs = formPairs(query ?? "");
  const have = pairs.map(([key]) => key).sort();
  const want = [...names].sort();
  const valued = pairs.every(([, length]) => length >= 1 && length <= 1024);
  return valued && have.length === want.length && have.every((key, index) => key === want[index]);
}

// The WHATWG application/x-www-form-urlencoded parser's pairs, each as its name and its value's length in code points: empty sequences
// skipped, `+` a space, percent escapes decoded to bytes. A name that isn't UTF-8 reads as U+FFFD, which no recogniser's name is.
function formPairs(text: string): [string, number][] {
  return text
    .split("&")
    .filter((sequence) => sequence !== "")
    .map((sequence): [string, number] => {
      const [key, value = ""] = splitOnce(sequence, "=");
      const valueBytes = percentBytes(value);
      return [decodeUtf8(percentBytes(key)) ?? "\u{fffd}", valueBytes.filter((byte) => (byte & 0xc0) !== 0x80).length];
    });
}

function percentBytes(text: string): Uint8Array {
  const raw = utf8Bytes(text.replaceAll("+", " "));
  const out: number[] = [];
  for (let index = 0; index < raw.length; index++) {
    const byte = raw[index] ?? 0;
    const hex = String.fromCharCode(raw[index + 1] ?? 0, raw[index + 2] ?? 0);
    if (byte === 0x25 && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      out.push(Number.parseInt(hex, 16));
      index += 2;
    } else {
      out.push(byte);
    }
  }
  return Uint8Array.from(out);
}

// A string's UTF-8 bytes, a lone surrogate as U+FFFD's, as the WHATWG encoder writes them; this package runs where no TextEncoder is typed.
function utf8Bytes(text: string): number[] {
  const out: number[] = [];
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0xfffd;
    const code = point >= 0xd800 && point <= 0xdfff ? 0xfffd : point;
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return out;
}
