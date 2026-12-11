// The recurring check of Mercado Pago's recogniser against Mercado Pago's test credentials (the browser-box spec, rule 102), in a box on a CI
// runner, never a maintainer's machine: a checkout page with Mercado Pago's own Secure Fields under a test public key, the offer naming its
// recogniser at the card field, the held card token holding the test card where the recogniser says with the key in the address, the same
// request sent with one of Mercado Pago's own test cards in its place as a device would, the page showing the card token, and a payment made
// with that token from the merchant's side with the test access token, so the token is one the merchant can charge. It runs only when asked,
// with the credentials in the environment: SYLO_MERCADO_PAGO_CHECK=1, SYLO_BOX_TEST=1 (.github/workflows/mercado-pago-check.yml).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { isPaymentAddress, type Recogniser, readAnswer, recogniserById } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { doneOrPage, node, partAs, readCardField, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

// biome-ignore lint/style/noProcessEnv: the switch and the test credentials, which only the check's workflow sets.
const ENV = process.env;
const ENABLED = ENV.SYLO_MERCADO_PAGO_CHECK === "1" && ENV.SYLO_BOX_TEST === "1";
/** One of Mercado Pago's own test cards (Mexico's Mastercard), standing for the person's; the name APRO has a test payment approved. */
// biome-ignore lint/security/noSecrets: Mercado Pago's public test card number, not a secret
const PERSONS_CARD = { number: "5474925432670366", month: 11, year: 2033, code: "123", name: "APRO" };
const RUN = "run-mercado-pago-check";
const STEP_MS = 180_000;

/** A checkout page with Secure Fields under the test public key, which makes a card token at the button that pays. */
function pagesServer(publicKey: string): string {
  const page = `<!doctype html><title>Checkout</title>
<script src="https://sdk.mercadopago.com/js/v2"></script>
<h1>Your order</h1><p>Total: $24.99 MXN</p>
<div id="number"></div><div id="expiration"></div><div id="code"></div>
<button type="button" id="place">Place order</button><p id="done"></p>
<script>
const mp = new MercadoPago(${JSON.stringify(publicKey)}, { locale: "es-MX" });
mp.fields.create("cardNumber", { placeholder: "Card number" }).mount("number");
mp.fields.create("expirationDate", { placeholder: "MM/YY" }).mount("expiration");
mp.fields.create("securityCode", { placeholder: "Security code" }).mount("code");
document.getElementById("place").addEventListener("click", async () => {
  try {
    const token = await mp.fields.createCardToken({ cardholderName: "A Card Holder", identificationType: "RFC", identificationNumber: "XAXX010101000" });
    document.getElementById("done").textContent = token.id ? "Thank you for your order" : "The payment failed";
  } catch (error) {
    document.getElementById("done").textContent = "The payment failed";
  }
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

type Held = { method: string; url: string; headers: [string, string][]; body: string };

// What a device's core does with the held card token (the crypto objects spec, rules 158 and 196 to 198), for the check alone.
async function payAsTheDevice(recogniser: Recogniser, held: Held): Promise<{ status: number; headers: [string, string][]; body: string }> {
  expect(isPaymentAddress(recogniser, held.url)).toBe(true);
  const card = JSON.parse(Buffer.from(decodeBase64url(held.body) ?? new Uint8Array()).toString("utf8")) as Record<string, unknown>;
  const test = recogniser.test;
  expect(String(card.card_number).replaceAll(" ", "")).toBe(test.number);
  expect({ month: card.expiration_month, year: card.expiration_year, code: card.security_code }).toEqual({
    month: partAs(recogniser, "month", test.month),
    year: partAs(recogniser, "year", test.year),
    code: test.code,
  });
  const cardholder = (card.cardholder ?? {}) as Record<string, unknown>;
  const sent = await fetch(held.url, {
    method: "POST",
    headers: held.headers.filter(([name]) => recogniser.headers.includes(name)),
    body: JSON.stringify({
      ...card,
      cardholder: { ...cardholder, name: PERSONS_CARD.name },
      card_number: PERSONS_CARD.number,
      expiration_month: partAs(recogniser, "month", PERSONS_CARD.month),
      expiration_year: partAs(recogniser, "year", PERSONS_CARD.year),
      security_code: PERSONS_CARD.code,
    }),
    redirect: "manual",
  });
  const body = await sent.text();
  const kept = [...sent.headers].filter(([name]) => recogniser.answer.headers.includes(name));
  return { status: sent.status, headers: kept, body };
}

describe.skipIf(!ENABLED)("Mercado Pago's recogniser against its test credentials", () => {
  let test: TestBox;
  let sylo: Sylo;
  const mercadoPago = recogniserById("mercado-pago") as Recogniser;

  beforeAll(async () => {
    const publicKey = ENV.MERCADO_PAGO_TEST_PUBLIC_KEY ?? "";
    expect(publicKey.startsWith("TEST-") || publicKey.startsWith("APP_USR-")).toBe(true);
    test = await startTestBox({
      name: "sylo-mercado-pago-check",
      slot: 31,
      port: 18_789,
      udpPort: 52_191,
      brokerPort: 18_799,
      pages: pagesServer(publicKey),
      trusted: true,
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
    "names Mercado Pago at Secure Fields' card field, holds the card token, and the token pays a test payment",
    async () => {
      await sylo.done("open", { url: `${SHOP}/checkout` });
      await settle(8000);
      const place = node(await sylo.done("observe"), "button", "Place order");
      const { field, ...total } = await readCardField(sylo, RUN, place);
      expect(total).toEqual({ amount: 2499, currency: "MXN" });
      const offer = readBoxPayOffer(await doneOrPage(sylo, "pay_offer", { run: RUN, ...field }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "mercado-pago", host: "api.mercadopago.com" });
      const pay = offer?.kind === "recognised" ? offer.pay : "";
      expect(readBoxPayHeld(await doneOrPage(sylo, "pay_start", { pay, ...place }))).toBeDefined();
      const held = JSON.parse(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part: 1 })) ?? new Uint8Array()).toString("utf8")) as Held;
      const answered = await payAsTheDevice(mercadoPago, held);
      expect(readAnswer(mercadoPago, answered.status, new TextEncoder().encode(answered.body))).toBe("submitted");
      const bytes = Buffer.from(JSON.stringify({ ...answered, body: encodeBase64url(Buffer.from(answered.body)) }));
      await sylo.done("pay_fulfill", { pay, part: 1, parts: 1, size: bytes.length, data: encodeBase64url(bytes) });
      await settle(5000);
      expect(await sylo.done("observe")).toContain('text "Thank you for your order"');
      await sylo.done("pay_end", { pay });
      // The merchant's side, as its server would: a test payment with the token, which the card the device sent makes chargeable.
      const token = (JSON.parse(answered.body) as { id?: string }).id ?? "";
      const payment = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ENV.MERCADO_PAGO_TEST_ACCESS_TOKEN ?? ""}`,
          "content-type": "application/json",
          "x-idempotency-key": `${RUN}-${Date.now()}`,
        },
        body: JSON.stringify({
          token,
          transaction_amount: 24.99,
          installments: 1,
          payment_method_id: "master",
          payer: { email: "test_user_check@testuser.com" },
        }),
      });
      expect(((await payment.json()) as { status?: string }).status).toBe("approved");
    },
    STEP_MS,
  );
});
