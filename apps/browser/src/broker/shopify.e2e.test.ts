// Paying at Shopify's checkout, a token recogniser (the browser-box spec, rules 92 to 102 and 143 to 145), against Chrome in a real box: a
// checkout of the shape Shopify's takes, each card field a frame of checkout.pci.shopifyinc.com with a hidden decoy input ahead of the real one,
// served in the box with the card vault's host beside it. The offer names Shopify's recogniser; the start types the test card and a placeholder
// name, leaves every decoy empty, and holds back the card session; the answer reaches the page, which asks for the card a second time; the box
// holds that one too and hands it out with `pay_again`, and the page shows the order placed. Nothing reaches the vault's host. It starts one
// box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout, readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { recogniserById } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-shopify-e2e";
const STEP_MS = 120_000;
const RUN = "run-e2e-shopify";
const VAULT = "https://checkout.pci.shopifyinc.com";

// The checkout on 8443 and the card fields' frames and the vault on 443, where their origin has no port. Each frame holds a decoy ahead of
// its field, as Shopify's do; once the first session answers, the number frame asks for a second, and the order is placed on its answer. Each
// request that reaches the vault is written to /tmp/api-hits, so the test sees that none did.
const PAGES_SERVER = `
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
const VAULT = ${JSON.stringify(VAULT)};
const fields = [["number", "Card number", "cc-number"], ["expiry", "Expiration date (MM / YY)", "cc-exp"], ["verification_value", "Security code", "cc-csc"], ["name", "Name on card", "cc-name"]];
const checkout = \`<!doctype html><title>Checkout</title>
<h1>Your order</h1><p>Total: $24.99</p>
\${fields.map(([kind, label]) => \`<iframe name="card-fields-\${kind}-e2e7f3" title="Field container for: \${label}" src="\${VAULT}/build/e2e/\${kind}.html" width="400" height="60"></iframe>\`).join("\\n")}
<button type="button" id="pay">Pay now</button><p id="done"></p>
<script>
document.getElementById("pay").addEventListener("click", () => frames["card-fields-number-e2e7f3"].postMessage("pay", "*"));
addEventListener("message", (event) => { document.getElementById("done").textContent = String(event.data); });
</script>\`;
const frame = (kind, label, autocomplete) => \`<!doctype html><title>\${label}</title>
<input data-honeypot-field name="\${kind}-decoy" aria-hidden="true" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px">
<input id="\${kind}" name="\${kind}" aria-label="\${label}" placeholder="\${label}" autocomplete="\${autocomplete}">
<script>
const real = (name) => parent.frames["card-fields-" + name + "-e2e7f3"].document.querySelector("input:not([data-honeypot-field])").value;
const decoys = () => ${JSON.stringify(["number", "expiry", "verification_value", "name"])}.every((name) => parent.frames["card-fields-" + name + "-e2e7f3"].document.querySelector("[data-honeypot-field]").value === "");
const session = async () => {
  const digits = real("expiry").replace(/\\\\D/g, "");
  const card = {
    number: real("number").replace(/(\\\\d{4})(?=\\\\d)/g, "$1 "),
    month: Number(digits.slice(0, 2)),
    year: 2000 + Number(digits.slice(2, 4)),
    verification_value: real("verification_value"),
    name: real("name"),
  };
  const answer = await fetch("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json", "shopify-identification-signature": "sig-e2e" },
    body: JSON.stringify({ credit_card: card, payment_session_scope: "shop.example.com" }),
  });
  return (await answer.json()).id;
};
addEventListener("message", async (event) => {
  if (event.data !== "pay") return;
  try {
    const first = await session();
    const second = await session();
    parent.postMessage(first && second && decoys() ? "Thank you for your order" : "The payment failed", "*");
  } catch {
    parent.postMessage("The payment failed", "*");
  }
});
</script>\`;
const tls = { key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") };
const handler = (req, res) => {
  const host = (req.headers.host ?? "").split(":")[0];
  const path = new URL(req.url, "https://" + host).pathname;
  if (host === "checkout.pci.shopifyinc.com" && path === "/sessions") {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      appendFileSync("/tmp/api-hits", req.method + " " + req.url + " " + body + "\\n");
      res.writeHead(422, { "content-type": "application/json" }).end('{"errors":{"number":["is not here"]}}');
    });
    return;
  }
  const found = fields.find(([kind]) => path === "/build/e2e/" + kind + ".html");
  const body = host === "shop.example.com" && path === "/checkout" ? checkout : host === "checkout.pci.shopifyinc.com" && found ? frame(...found) : undefined;
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
};
createServer(tls, handler).listen(8443);
createServer(tls, handler).listen(443);
`;

type Held = { method: string; url: string; headers: [string, string][]; body: string };

describe.skipIf(!ENABLED)("paying at Shopify's checkout in a box", () => {
  let test: TestBox;
  let sylo: Sylo;
  const shopify = recogniserById("shopify");

  const hits = async (): Promise<string> => docker([...test.user, "sh", "-c", "cat /tmp/api-hits 2>/dev/null || true"]);
  const part = async (pay: string): Promise<Held> =>
    JSON.parse(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part: 1 })) ?? new Uint8Array()).toString("utf8")) as Held;
  const fulfil = async (pay: string, id: string): Promise<string> => {
    const answer = { status: 200, headers: [["content-type", "application/json"]], body: encodeBase64url(Buffer.from(JSON.stringify({ id }))) };
    const bytes = Buffer.from(JSON.stringify(answer));
    return sylo.done("pay_fulfill", { pay, part: 1, parts: 1, size: bytes.length, data: encodeBase64url(bytes) });
  };

  beforeAll(async () => {
    test = await startTestBox({
      name: NAME,
      slot: 11,
      port: 20_303,
      udpPort: 20_305,
      brokerPort: 20_304,
      pages: PAGES_SERVER,
      trusted: true,
      root: true,
      names: ["checkout.pci.shopifyinc.com"],
    });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    const hello = await sylo.hello;
    expect(hello.ops).toEqual(expect.arrayContaining(["pay_offer", "pay_start", "pay_again"]));
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "types the test card and a placeholder name past the decoys, holds both card sessions, and the page places the order",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/checkout` });
      await settle(2000);
      const observed = await sylo.done("observe");
      expect(observed).not.toContain("decoy");
      const place = node(observed, "button", "Pay now");
      const read = readBoxCheckout(await sylo.done("checkout_read", { run: RUN, ...place }));
      expect(read).toMatchObject({ kind: "certain", amount: 2499, currency: "USD", card: { kind: "field", name: "Card number" } });
      const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
      const offer = readBoxPayOffer(await sylo.done("pay_offer", { run: RUN, ref: field?.ref ?? "", role: field?.role ?? "", name: field?.name ?? "" }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "shopify", host: "checkout.pci.shopifyinc.com", frame: VAULT });
      const pay = offer?.kind === "recognised" ? offer.pay : "";

      expect(readBoxPayHeld(await sylo.done("pay_start", { pay, ...place }))).toMatchObject({ pay, parts: 1 });
      const first = await part(pay);
      expect(first.method).toBe("POST");
      expect(first.url).toBe(`${VAULT}/sessions`);
      expect(first.headers.map(([name]) => name).every((name) => shopify?.headers.includes(name))).toBe(true);
      expect(first.headers).toContainEqual(["shopify-identification-signature", "sig-e2e"]);
      const session = JSON.parse(Buffer.from(decodeBase64url(first.body) ?? new Uint8Array()).toString("utf8")) as Record<string, unknown>;
      expect(session).toEqual({
        credit_card: { number: "4242 4242 4242 4242", month: 12, year: 2034, verification_value: "123", name: "A Card Holder" },
        payment_session_scope: "shop.example.com",
      });

      expect(await fulfil(pay, "east-e2e-1")).toBe('{"fulfilled":200}');
      expect(readBoxPayHeld(await sylo.done("pay_again", { pay }))).toMatchObject({ pay, parts: 1 });
      const second = await part(pay);
      expect(second.url).toBe(`${VAULT}/sessions`);
      expect(await fulfil(pay, "east-e2e-2")).toBe('{"fulfilled":200}');
      await settle(2000);
      const after = await sylo.done("observe");
      expect(after).toContain('text "Thank you for your order"');
      expect(await sylo.done("pay_end", { pay })).toBe(`{"pay":"${pay}","ended":true}`);
      // Neither session reached the vault's host: both went to the device, which alone sends the card.
      expect(await hits()).toBe("");
      expect(page).not.toContain("4242");
    },
    STEP_MS,
  );
});
