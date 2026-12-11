// Paying at Braintree's and Mercado Pago's card fields, token recognisers (the browser-box spec, rules 92 to 102 and 143 to 145), against
// Chrome in a real box: checkouts of the shapes Hosted Fields and Secure Fields take, each card field a frame of the processor's own host,
// served in the box with the processor's API beside it. The offer names the processor's recogniser; the start types the test card and holds
// back the one tokenisation, Mercado Pago's with its public key in the address; the answer reaches the page, which shows the order placed;
// no second request comes, so `pay_again` ends with none. Nothing reaches the processors' APIs but their preflights. It starts one box in
// local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout, readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { recogniserById } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-tokens-e2e";
const STEP_MS = 120_000;
const BRAINTREE = "https://assets.braintreegateway.com";
const MERCADO_PAGO = "https://secure-fields.mercadopago.com";

// The checkouts on 8443 and the processors' frames and APIs on 443, where their origins have no port. Each API answers a preflight, as the
// processor would; every other request that reaches it is written to /tmp/api-hits, so the test sees that none did.
const PAGES_SERVER = `
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
const checkout = (fields, script) => \`<!doctype html><title>Checkout</title>
<h1>Your order</h1><p>Total: $24.99</p>
<label>Name on the card <input id="holder" value="A Shopper"></label>
\${fields.map(([name, src, label]) => \`<iframe name="\${name}" title="\${label}" src="\${src}" width="400" height="60"></iframe>\`).join("\\n")}
<button type="button" id="pay">Place order</button><p id="done"></p>
<script>
document.getElementById("pay").addEventListener("click", () => frames[\${JSON.stringify(fields[0][0])}].postMessage({ holder: document.getElementById("holder").value }, "*"));
addEventListener("message", (event) => { document.getElementById("done").textContent = String(event.data); });
</script>\`;
const braintreeFields = [
  ["braintree-hosted-field-number", "${BRAINTREE}/web/3.123.1/html/hosted-fields-frame.min.html#number", "Secure Credit Card Frame - Credit Card Number"],
  ["braintree-hosted-field-expirationDate", "${BRAINTREE}/web/3.123.1/html/hosted-fields-frame.min.html#expirationDate", "Secure Credit Card Frame - Expiration Date"],
  ["braintree-hosted-field-cvv", "${BRAINTREE}/web/3.123.1/html/hosted-fields-frame.min.html#cvv", "Secure Credit Card Frame - CVV"],
  ["braintree-hosted-field-cardholderName", "${BRAINTREE}/web/3.123.1/html/hosted-fields-frame.min.html#cardholderName", "Secure Credit Card Frame - Cardholder Name"],
];
const braintreeInputs = {
  number: ["credit-card-number", "Credit Card Number", "cc-number"],
  expirationDate: ["expiration", "Expiration Date", "cc-exp"],
  cvv: ["cvv", "CVV", "cc-csc"],
  cardholderName: ["cardholder-name", "Cardholder Name", "cc-name"],
};
// Hosted Fields: each frame one input; the number frame tokenises the card from all four, as GraphQL's tokenizeCreditCard, the year in four digits.
const braintreeFrame = \`<!doctype html><title>Hosted field</title>
<script>
const [name, label, autocomplete] = (\${JSON.stringify(braintreeInputs)})[location.hash.slice(1)];
document.write('<input id="' + name + '" name="' + name + '" aria-label="' + label + '" autocomplete="' + autocomplete + '">');
const value = (field) => parent.frames["braintree-hosted-field-" + field].document.querySelector("input").value;
addEventListener("message", async () => {
  const expiry = value("expirationDate").replace(/[\\\\/\\\\-\\\\s]/g, "");
  const input = { creditCard: { number: value("number"), expirationMonth: expiry.slice(0, 2), expirationYear: expiry.slice(2).padStart(4, "20"), cvv: value("cvv"), cardholderName: value("cardholderName") }, options: { validate: false } };
  const body = { clientSdkMetadata: { source: "client", integration: "custom", sessionId: "e2e" }, query: "mutation TokenizeCreditCard($input: TokenizeCreditCardInput!) { tokenizeCreditCard(input: $input) { token } }", variables: { input }, operationName: "TokenizeCreditCard" };
  try {
    const answer = await fetch("https://payments.braintree-api.com/graphql", { method: "POST", headers: { authorization: "Bearer sandbox_e2e_key", "braintree-version": "2018-05-10", "content-type": "application/json" }, body: JSON.stringify(body) });
    const read = await answer.json();
    parent.postMessage(read.data?.tokenizeCreditCard?.token ? "Thank you for your order" : "The payment failed", "*");
  } catch {
    parent.postMessage("The payment failed", "*");
  }
});
</script>\`;
const mercadoPagoFields = [
  ["cardNumber", "${MERCADO_PAGO}/?field=cardNumber", "Card number"],
  ["expirationDate", "${MERCADO_PAGO}/?field=expirationDate", "Expiration date"],
  ["securityCode", "${MERCADO_PAGO}/?field=securityCode", "Security code"],
];
// Secure Fields: each frame one input named for its field; the card number's frame sends the card token with the merchant's key in the query.
const mercadoPagoFrame = \`<!doctype html><title>Secure field</title>
<script>
const field = new URLSearchParams(location.search).get("field");
document.write('<input type="text" name="' + field + '" id="' + field + '" maxlength="25" autocomplete="off" inputmode="numeric">');
const value = (name) => parent.frames[name].document.getElementById(name).value;
addEventListener("message", async (event) => {
  const [month, year] = value("expirationDate").replace(/^(\\\\d\\\\d)(\\\\d\\\\d)$/, "$1/$2").split("/");
  const body = { cardholder: { name: event.data.holder, identification: { type: "DNI", number: "12345678" } }, card_number: value("cardNumber"), security_code: value("securityCode"), expiration_month: month, expiration_year: year };
  const query = new URLSearchParams({ public_key: "TEST-e2e", locale: "es-MX", js_version: "2.83.0", referer: "https://shop.example.com:8443" });
  try {
    const answer = await fetch("https://api.mercadopago.com/v1/card_tokens?" + query, { method: "POST", headers: { "content-type": "application/json", "x-product-id": "e2e" }, body: JSON.stringify(body) });
    const read = await answer.json();
    parent.postMessage(read.id ? "Thank you for your order" : "The payment failed", "*");
  } catch {
    parent.postMessage("The payment failed", "*");
  }
});
</script>\`;
const tls = { key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") };
const apis = { "payments.braintree-api.com": "${BRAINTREE}", "api.mercadopago.com": "${MERCADO_PAGO}" };
const handler = (req, res) => {
  const host = (req.headers.host ?? "").split(":")[0];
  if (host in apis) {
    const cors = { "access-control-allow-origin": apis[host], "access-control-allow-headers": "authorization, braintree-version, content-type, x-product-id", "access-control-allow-methods": "POST" };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors).end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      appendFileSync("/tmp/api-hits", req.method + " " + host + req.url + " " + body + "\\n");
      res.writeHead(422, { "content-type": "application/json", ...cors }).end('{"errors":[{"message":"not here"}]}');
    });
    return;
  }
  const path = new URL(req.url, "https://" + host).pathname;
  const pages = {
    "shop.example.com /braintree": checkout(braintreeFields),
    "shop.example.com /mercado-pago": checkout(mercadoPagoFields),
    "assets.braintreegateway.com /web/3.123.1/html/hosted-fields-frame.min.html": braintreeFrame,
    "secure-fields.mercadopago.com /": mercadoPagoFrame,
  };
  const page = pages[host + " " + path];
  res.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(page ?? "not found");
};
createServer(tls, handler).listen(8443);
createServer(tls, handler).listen(443);
`;

type Held = { method: string; url: string; headers: [string, string][]; body: string };

describe.skipIf(!ENABLED)("paying at Braintree's and Mercado Pago's card fields in a box", () => {
  let test: TestBox;
  let sylo: Sylo;

  const hits = async (): Promise<string> => docker([...test.user, "sh", "-c", "cat /tmp/api-hits 2>/dev/null || true"]);

  // A purchase at a checkout: read, offered at the card field, started, the held tokenisation handed out, and the processor's answer given back.
  async function purchase(path: string, recogniser: string, frame: string, token: unknown): Promise<{ held: Held; after: string; again: unknown }> {
    await sylo.done("open", { url: `${SHOP}${path}` });
    await settle(2000);
    const place = node(await sylo.done("observe"), "button", "Place order");
    const read = readBoxCheckout(await sylo.done("checkout_read", { run: `run-${recogniser}`, ...place }));
    expect(read).toMatchObject({ kind: "certain", amount: 2499, currency: "USD", card: { kind: "field" } });
    const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
    const offered = { run: `run-${recogniser}`, ref: field?.ref ?? "", role: field?.role ?? "", ...(field?.name === undefined ? {} : { name: field.name }) };
    const offer = readBoxPayOffer(await sylo.done("pay_offer", offered));
    expect(offer).toMatchObject({ kind: "recognised", recogniser, frame });
    const pay = offer?.kind === "recognised" ? offer.pay : "";
    expect(readBoxPayHeld(await sylo.done("pay_start", { pay, ...place }))).toMatchObject({ pay, parts: 1 });
    const held = JSON.parse(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part: 1 })) ?? new Uint8Array()).toString("utf8")) as Held;
    const answer = {
      status: 200,
      headers: [
        ["content-type", "application/json"],
        ["access-control-allow-origin", frame],
      ],
      body: encodeBase64url(Buffer.from(JSON.stringify(token))),
    };
    const bytes = Buffer.from(JSON.stringify(answer));
    expect(await sylo.done("pay_fulfill", { pay, part: 1, parts: 1, size: bytes.length, data: encodeBase64url(bytes) })).toBe('{"fulfilled":200}');
    const again = await sylo.call("pay_again", { pay });
    await settle(2000);
    const after = await sylo.done("observe");
    await sylo.done("pay_end", { pay });
    return { held, after, again };
  }

  const bodyOf = (held: Held): Record<string, unknown> => JSON.parse(Buffer.from(decodeBase64url(held.body) ?? new Uint8Array()).toString("utf8"));

  beforeAll(async () => {
    test = await startTestBox({
      name: NAME,
      slot: 12,
      port: 20_323,
      udpPort: 20_325,
      brokerPort: 20_324,
      pages: PAGES_SERVER,
      trusted: true,
      root: true,
      names: ["assets.braintreegateway.com", "payments.braintree-api.com", "secure-fields.mercadopago.com", "api.mercadopago.com"],
    });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "holds Braintree's tokenizeCreditCard with the test card and a placeholder name, and the page places the order on its token",
    async () => {
      const { held, after, again } = await purchase("/braintree", "braintree", BRAINTREE, { data: { tokenizeCreditCard: { token: "tokencc_e2e" } } });
      expect(held.url).toBe("https://payments.braintree-api.com/graphql");
      expect(held.headers).toContainEqual(["authorization", "Bearer sandbox_e2e_key"]);
      const input = bodyOf(held).variables as { input: { creditCard: Record<string, unknown> } };
      expect(input.input.creditCard).toEqual({
        number: "4111111111111111",
        expirationMonth: "12",
        expirationYear: "2034",
        cvv: "123",
        cardholderName: "A Card Holder",
      });
      expect(again).toMatchObject({ outcome: "failed", code: "no_request" });
      expect(after).toContain('text "Thank you for your order"');
      expect(await hits()).not.toContain("POST payments.braintree-api.com");
    },
    STEP_MS,
  );

  it(
    "holds Mercado Pago's card token at its address with the merchant's key in the query, and the page places the order on its id",
    async () => {
      const { held, after, again } = await purchase("/mercado-pago", "mercado-pago", MERCADO_PAGO, { id: "card-token-e2e", status: "active" });
      const url = new URL(held.url);
      expect(`${url.origin}${url.pathname}`).toBe("https://api.mercadopago.com/v1/card_tokens");
      expect([...url.searchParams.keys()].sort()).toEqual(["js_version", "locale", "public_key", "referer"]);
      expect(bodyOf(held)).toMatchObject({
        card_number: recogniserById("mercado-pago")?.test.number,
        security_code: "123",
        expiration_month: "12",
        expiration_year: "34",
      });
      expect(again).toMatchObject({ outcome: "failed", code: "no_request" });
      expect(after).toContain('text "Thank you for your order"');
      expect(await hits()).not.toContain("POST api.mercadopago.com");
    },
    STEP_MS,
  );
});
