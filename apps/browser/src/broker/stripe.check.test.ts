// The recurring check of Stripe's recogniser against Stripe's test mode (the browser-box spec, rule 102), in a box on a CI runner, never a
// maintainer's machine: a PaymentIntent made with the test account's key, a checkout page with Stripe.js's own card element, the box's offer
// naming Stripe's recogniser, the held confirm holding the test card where the recogniser says, the same request sent to Stripe with one of
// Stripe's own test cards in its place as a device would, the answer rewritten as the recogniser says, and the page showing the payment
// made. It runs only when asked, with the keys in the environment: SYLO_STRIPE_CHECK=1, SYLO_BOX_TEST=1 (.github/workflows/stripe-check.yml).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { isPaymentAddress, type Recogniser, readAnswer, recogniserById } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { doneOrPage, netLogSummary, node, partAs, readCardField, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

// biome-ignore lint/style/noProcessEnv: the switch and the test account's keys, which only the check's workflow sets.
const ENV = process.env;
const ENABLED = ENV.SYLO_STRIPE_CHECK === "1" && ENV.SYLO_BOX_TEST === "1";
const STRIPE_API = "https://api.stripe.com";
/** One of Stripe's own test cards (a Visa debit card that needs no authentication), standing for the person's. */
const PERSONS_CARD = { number: "4000056655665556", month: 11, year: 2033, code: "314" };
const RUN = "run-stripe-check";
const STEP_MS = 120_000;

/**
 * A checkout page with Stripe.js's card element, which confirms the PaymentIntent with the publishable key and its client secret. It says
 * how the confirm goes: started, still pending after 15 seconds with the frames Stripe.js added since the press (host and path), or done.
 */
function pagesServer(publishable: string, secret: string): string {
  const page = `<!doctype html><title>Checkout</title><script src="https://js.stripe.com/v3/"></script>
<h1>Your order</h1><p>Total: $24.99</p><div id="card"></div>
<button type="button" id="place">Place order</button><p id="done"></p><p id="status"></p>
<script>
const stripe = Stripe(${JSON.stringify(publishable)});
const card = stripe.elements().create("card", { hidePostalCode: true });
card.mount("#card");
const frames = () => [...document.querySelectorAll("iframe")].map((each) => { try { const at = new URL(each.src); return at.host + at.pathname; } catch { return "?"; } });
document.getElementById("place").addEventListener("click", async () => {
  const pressed = Date.now();
  const before = new Set(frames());
  const status = document.getElementById("status");
  status.textContent = "Confirming";
  const late = setTimeout(() => {
    status.textContent = "Still confirming after 15 s; frames since the press: " + (frames().filter((each) => !before.has(each)).join(", ") || "none");
  }, 15000);
  let result;
  try {
    result = await stripe.confirmCardPayment(${JSON.stringify(secret)}, { payment_method: { card } });
  } catch (thrown) {
    clearTimeout(late);
    status.textContent = "The confirm threw " + thrown.name + ": " + String(thrown.message).split("You specified")[0].slice(0, 160);
    return;
  }
  const { paymentIntent, error } = result;
  clearTimeout(late);
  status.textContent = "Confirmed in " + Math.round((Date.now() - pressed) / 1000) + " s";
  document.getElementById("done").textContent = paymentIntent?.status === "succeeded" ? "Thank you for your order" : "The payment failed: " + (error?.code ?? "unknown");
});
</script>`;
  return `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const page = ${JSON.stringify(page)};
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  res.writeHead(req.url === "/checkout" ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(req.url === "/checkout" ? page : "not found");
}).listen(8443);
`;
}

async function stripeApi(path: string, init: RequestInit): Promise<Record<string, unknown>> {
  const answer = await fetch(`${STRIPE_API}${path}`, init);
  return (await answer.json()) as Record<string, unknown>;
}

// What a device's core does with the held request (the crypto objects spec, rules 158 and 159), for the check alone: the request held to the
// recogniser, the amount looked up, the card put in place of the test card, sent; then the answer rewritten as rule 160 says.
async function payAsTheDevice(
  recogniser: Recogniser,
  held: { url: string; headers: [string, string][]; body: string },
): Promise<{ status: number; body: string }> {
  expect(isPaymentAddress(recogniser, held.url)).toBe(true);
  const body = new URLSearchParams(Buffer.from(decodeBase64url(held.body) ?? new Uint8Array()).toString("utf8"));
  const test = recogniser.test;
  const as = (is: "month" | "year", value: number) => String(partAs(recogniser, is, value));
  const wanted: Record<string, string> = { number: test.number, month: as("month", test.month), year: as("year", test.year), code: test.code };
  const card: Record<string, string> = {
    number: PERSONS_CARD.number,
    month: as("month", PERSONS_CARD.month),
    year: as("year", PERSONS_CARD.year),
    code: PERSONS_CARD.code,
  };
  for (const field of recogniser.fields.filter((each) => each.is in wanted)) {
    expect(body.getAll(field.at), field.at).toEqual([wanted[field.is]]);
    body.set(field.at, card[field.is] ?? "");
  }
  for (const absent of recogniser.absent ?? []) {
    expect(body.has(absent), absent).toBe(false);
  }
  const headers = held.headers.filter(([name]) => recogniser.headers.includes(name));
  const segments = new URL(held.url).pathname.split("/");
  const lookup = (recogniser.lookup?.path ?? "").replace("{1}", segments[3] ?? "");
  const query = new URLSearchParams((recogniser.lookup?.query ?? []).map(([name, at]) => [name, body.get(at) ?? ""]));
  const intent = await stripeApi(`${lookup}?${query.toString()}`, { headers });
  expect({ amount: intent.amount, currency: intent.currency }).toEqual({ amount: 2499, currency: "usd" });
  const sent = await fetch(held.url, { method: "POST", headers, body: body.toString(), redirect: "manual" });
  const answer = (await sent.json()) as Record<string, unknown>;
  for (const { at, to } of recogniser.answer.rewrite) {
    rewrite(answer, at.slice(1).split("/"), to);
  }
  const text = JSON.stringify(answer);
  expect(text).not.toContain(PERSONS_CARD.number);
  expect(text).not.toContain(`"last4":"${PERSONS_CARD.number.slice(-4)}"`);
  return { status: sent.status, body: text };
}

function rewrite(at: unknown, path: readonly string[], to: unknown): void {
  if (typeof at !== "object" || at === null || path.length === 0) {
    return;
  }
  const [head = "", ...rest] = path;
  const record = at as Record<string, unknown>;
  const named = Object.hasOwn(record, head) ? [head] : [];
  for (const key of head === "*" ? Object.keys(record) : named) {
    if (rest.length === 0) {
      record[key] = to;
    } else {
      rewrite(record[key], rest, to);
    }
  }
}

describe.skipIf(!ENABLED)("Stripe's recogniser against Stripe's test mode", () => {
  let test: TestBox;
  let sylo: Sylo;
  let intentId = "";
  let keys = "";
  let secretKey = "";
  const stripe = recogniserById("stripe") as Recogniser;

  // What Stripe says of the PaymentIntent: its status, its last error's codes, and the brand and last four of the test card it was paid
  // with, if any, which tells a confirm that reached Stripe from one that never left.
  const intentNow = async (): Promise<string> => {
    const auth = { headers: { authorization: `Bearer ${secretKey}` } };
    const intent = await stripeApi(`/v1/payment_intents/${intentId}`, auth);
    const refused = (intent.error ?? {}) as Record<string, unknown>;
    const failure = (intent.last_payment_error ?? {}) as Record<string, unknown>;
    const method = typeof intent.payment_method === "string" ? await stripeApi(`/v1/payment_methods/${intent.payment_method}`, auth) : undefined;
    const card = (method?.card ?? {}) as Record<string, unknown>;
    return JSON.stringify({
      read: intent.error === undefined ? null : [refused.type, refused.code],
      status: intent.status ?? null,
      error: [failure.type, failure.code, failure.decline_code],
      card: method === undefined ? null : [card.brand, card.last4],
    });
  };

  beforeAll(async () => {
    secretKey = ENV.STRIPE_TEST_SECRET_KEY ?? "";
    const publishable = ENV.STRIPE_TEST_PUBLISHABLE_KEY ?? "";
    expect(secretKey.startsWith("sk_test_") && publishable.startsWith("pk_test_")).toBe(true);
    // Which account each key is of, which a failure says: the secret key's as Stripe answers, the publishable key's as it seems to carry it.
    const account = String((await stripeApi("/v1/account", { headers: { authorization: `Bearer ${secretKey}` } })).id);
    keys = `STRIPE_TEST_SECRET_KEY is of ${account}; STRIPE_TEST_PUBLISHABLE_KEY seems of acct_${publishable.slice(9, 25)}`;
    const intent = await stripeApi("/v1/payment_intents", {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams([
        ["amount", "2499"],
        ["currency", "usd"],
        // The current API takes no payment_method_types: the Dashboard's methods, of which the card element's confirm uses the card.
        ["automatic_payment_methods[enabled]", "true"],
        ["automatic_payment_methods[allow_redirects]", "never"],
      ]).toString(),
    });
    // Without a PaymentIntent the page's client secret would be "undefined", and Stripe.js would refuse the confirm without a request.
    if (typeof intent.id !== "string" || typeof intent.client_secret !== "string") {
      const refused = (intent.error ?? {}) as Record<string, unknown>;
      const said = String(refused.message ?? "").replace(/(sk|rk|pk)_(test|live)_[A-Za-z0-9*]+/g, "[key]");
      throw new Error(`Stripe made no PaymentIntent: ${JSON.stringify([refused.type, refused.code, refused.param])} ${said} (${keys})`);
    }
    intentId = intent.id;
    test = await startTestBox({
      name: "sylo-stripe-check",
      slot: 29,
      port: 18_789,
      udpPort: 52_191,
      brokerPort: 18_799,
      pages: pagesServer(publishable, String(intent.client_secret)),
      trusted: true,
      netLog: true,
    });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
  }, 240_000);

  // A start that failed may have left no box or connection: its own error is the one the run reports.
  afterAll(async () => {
    try {
      (sylo as Sylo | undefined)?.close();
    } finally {
      await (test as TestBox | undefined)?.stop();
    }
  }, 60_000);

  it(
    "names Stripe at its card element, holds the confirm, and the page shows the payment made with the device's card",
    async () => {
      await sylo.done("open", { url: `${SHOP}/checkout` });
      await settle(5000);
      const page = await sylo.done("observe");
      const place = node(page, "button", "Place order");
      const { field, ...total } = await readCardField(sylo, RUN, place);
      expect(total).toEqual({ amount: 2499, currency: "USD" });
      const offer = readBoxPayOffer(await doneOrPage(sylo, "pay_offer", { run: RUN, ...field }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "stripe", host: "api.stripe.com" });
      const pay = offer?.kind === "recognised" ? offer.pay : "";
      // A start that held nothing says, 20 seconds on, what the page, Stripe and Chrome's network log saw of the confirm.
      const started = await doneOrPage(sylo, "pay_start", { pay, ...place }).catch(async (error: unknown) => {
        await settle(20_000);
        const later = await sylo.done("observe").catch((failure: unknown) => String(failure));
        throw new Error(
          `${String(error)}\n20 s later the page as the box observed it:\n${later}\nStripe's PaymentIntent: ${await intentNow()} (${keys})\nChrome's requests in the last 60 s, from every frame and worker:\n${await netLogSummary(test, 60)}`,
        );
      });
      const held = readBoxPayHeld(started);
      expect(held).toBeDefined();
      const parts: Buffer[] = [];
      for (let part = 1; part <= (held?.parts ?? 0); part++) {
        parts.push(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part })) ?? new Uint8Array()));
      }
      const request = JSON.parse(Buffer.concat(parts).toString("utf8")) as { url: string; headers: [string, string][]; body: string };
      const answered = await payAsTheDevice(stripe, request);
      expect(answered.status).toBe(200);
      // What your Sylo reads of Stripe's own answer, by the recogniser's success signal (the client protocol, rule 661).
      expect(readAnswer(stripe, answered.status, new TextEncoder().encode(answered.body))).toBe("paid");
      const kept = stripe.answer.headers;
      const answer = Buffer.from(
        JSON.stringify({
          status: answered.status,
          headers: [
            ["content-type", "application/json"],
            ["access-control-allow-origin", "https://js.stripe.com"],
          ].filter(([name]) => kept.includes(name ?? "")),
          body: encodeBase64url(Buffer.from(answered.body)),
        }),
      );
      const parted = Math.ceil(answer.length / 15_000);
      for (let part = 1; part <= parted; part++) {
        const data = encodeBase64url(answer.subarray((part - 1) * 15_000, part * 15_000));
        await sylo.done("pay_fulfill", { pay, part, parts: parted, size: answer.length, data });
      }
      await settle(5000);
      expect(await sylo.done("observe")).toContain('text "Thank you for your order"');
      await sylo.done("pay_end", { pay });
    },
    STEP_MS,
  );
});
