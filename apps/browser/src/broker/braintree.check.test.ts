// The recurring check of Braintree's recogniser against a Braintree sandbox (the browser-box spec, rule 102), in a box on a CI runner, never a
// maintainer's machine: a checkout page with Braintree's own Hosted Fields under the sandbox's tokenization key, the box started with the
// recognisers' sandbox twins (the sandbox answers on another host than the live one), the offer naming Braintree's at its card field, the held
// tokenisation holding the test card where the recogniser says, the same request sent to the sandbox with one of Braintree's own test cards
// in its place as a device would, and the page showing the card tokenised. It runs only when asked, with the key in the environment:
// SYLO_BRAINTREE_CHECK=1, SYLO_BOX_TEST=1 (.github/workflows/braintree-check.yml).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { isPaymentAddress, type Recogniser, readAnswer, sandboxRecognisers } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { doneOrPage, node, partAs, readCardField, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

// biome-ignore lint/style/noProcessEnv: the switch and the sandbox's key, which only the check's workflow sets.
const ENV = process.env;
const ENABLED = ENV.SYLO_BRAINTREE_CHECK === "1" && ENV.SYLO_BOX_TEST === "1";
/** One of Braintree's own sandbox test cards, standing for the person's. */
const PERSONS_CARD = { number: "5555555555554444", month: 11, year: 2033, code: "314" };
const RUN = "run-braintree-check";
const STEP_MS = 180_000;
const VERSION = "3.123.1";

/** A checkout page with Hosted Fields under the sandbox's tokenization key, which tokenises the card at the button that pays. */
function pagesServer(key: string): string {
  const page = `<!doctype html><title>Checkout</title>
<script src="https://js.braintreegateway.com/web/${VERSION}/js/client.min.js"></script>
<script src="https://js.braintreegateway.com/web/${VERSION}/js/hosted-fields.min.js"></script>
<h1>Your order</h1><p>Total: $24.99</p>
<div id="number"></div><div id="expiration"></div><div id="cvv"></div><div id="holder"></div>
<button type="button" id="place">Place order</button><p id="done"></p>
<script>
braintree.client.create({ authorization: ${JSON.stringify(key)} }).then((client) => braintree.hostedFields.create({
  client,
  fields: { number: { container: "#number" }, expirationDate: { container: "#expiration" }, cvv: { container: "#cvv" }, cardholderName: { container: "#holder" } },
})).then((fields) => document.getElementById("place").addEventListener("click", async () => {
  try {
    const { nonce } = await fields.tokenize();
    document.getElementById("done").textContent = nonce ? "Thank you for your order" : "The payment failed";
  } catch (error) {
    document.getElementById("done").textContent = "The payment failed: " + (error.code ?? "unknown");
  }
}));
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

type Held = { method: string; url: string; headers: [string, string][]; body: string };

// What a device's core does with the held tokenisation (the crypto objects spec, rules 158, 196 and 198), for the check alone: the request
// held to the recogniser, the test card where the card goes, the card put in its place, and sent to the sandbox.
async function payAsTheDevice(recogniser: Recogniser, held: Held): Promise<{ status: number; headers: [string, string][]; body: string }> {
  expect(isPaymentAddress(recogniser, held.url)).toBe(true);
  const request = JSON.parse(Buffer.from(decodeBase64url(held.body) ?? new Uint8Array()).toString("utf8")) as {
    variables: { input: { creditCard: Record<string, unknown> } };
  };
  const card = request.variables.input.creditCard;
  const test = recogniser.test;
  expect(String(card.number).replaceAll(" ", "")).toBe(test.number);
  expect({ month: card.expirationMonth, year: card.expirationYear, code: card.cvv }).toEqual({
    month: partAs(recogniser, "month", test.month),
    year: partAs(recogniser, "year", test.year),
    code: test.code,
  });
  request.variables.input.creditCard = {
    ...card,
    number: PERSONS_CARD.number,
    expirationMonth: partAs(recogniser, "month", PERSONS_CARD.month),
    expirationYear: partAs(recogniser, "year", PERSONS_CARD.year),
    cvv: PERSONS_CARD.code,
  };
  const headers = held.headers.filter(([name]) => recogniser.headers.includes(name));
  const sent = await fetch(held.url, { method: "POST", headers, body: JSON.stringify(request), redirect: "manual" });
  const body = await sent.text();
  const kept = [...sent.headers].filter(([name]) => recogniser.answer.headers.includes(name));
  return { status: sent.status, headers: kept, body };
}

describe.skipIf(!ENABLED)("Braintree's recogniser against a Braintree sandbox", () => {
  let test: TestBox;
  let sylo: Sylo;
  const sandbox = sandboxRecognisers.find((each) => each.id === "braintree-sandbox") as Recogniser;

  beforeAll(async () => {
    const key = ENV.BRAINTREE_SANDBOX_TOKENIZATION_KEY ?? "";
    expect(key.startsWith("sandbox_")).toBe(true);
    test = await startTestBox({
      name: "sylo-braintree-check",
      slot: 28,
      port: 18_789,
      udpPort: 52_191,
      brokerPort: 18_799,
      pages: pagesServer(key),
      trusted: true,
      sandboxRecognisers: true,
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
    "names Braintree at Hosted Fields' card field, holds the tokenisation, and the sandbox tokenises the device's card",
    async () => {
      await sylo.done("open", { url: `${SHOP}/checkout` });
      await settle(8000);
      const place = node(await sylo.done("observe"), "button", "Place order");
      const { field, ...total } = await readCardField(sylo, RUN, place);
      expect(total).toEqual({ amount: 2499, currency: "USD" });
      const offer = readBoxPayOffer(await doneOrPage(sylo, "pay_offer", { run: RUN, ...field }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "braintree-sandbox", host: "payments.sandbox.braintree-api.com" });
      const pay = offer?.kind === "recognised" ? offer.pay : "";
      expect(readBoxPayHeld(await doneOrPage(sylo, "pay_start", { pay, ...place }))).toBeDefined();
      const held = JSON.parse(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part: 1 })) ?? new Uint8Array()).toString("utf8")) as Held;
      const answered = await payAsTheDevice(sandbox, held);
      expect(readAnswer(sandbox, answered.status, new TextEncoder().encode(answered.body))).toBe("submitted");
      const bytes = Buffer.from(JSON.stringify({ ...answered, body: encodeBase64url(Buffer.from(answered.body)) }));
      const parts = Math.ceil(bytes.length / 15_000);
      for (let part = 1; part <= parts; part++) {
        await sylo.done("pay_fulfill", { pay, part, parts, size: bytes.length, data: encodeBase64url(bytes.subarray((part - 1) * 15_000, part * 15_000)) });
      }
      await settle(5000);
      expect(await sylo.done("observe")).toContain('text "Thank you for your order"');
      await sylo.done("pay_end", { pay });
    },
    STEP_MS,
  );
});
