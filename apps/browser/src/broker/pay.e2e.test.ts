// Paying at a recognised processor against Chrome in a real box (the browser-box spec, rules 92 to 102): a checkout whose card fields sit in
// a frame of js.stripe.com, served in the box with the processor's API beside it. The offer names Stripe's recogniser; the start types the
// test card, holds back the one confirm and hands it out; the answer, as the approving device would give it back, reaches the page, which
// shows the order paid. A request to the processor before the purchase goes on unpaused, one to another of its addresses during it carries
// only the test card, a canary card's number reaches nothing, and a frame of a processor no recogniser knows is named by its host. It starts
// one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout, readBoxPayHeld, readBoxPayOffer, readBoxWindowClosed, readBoxWindowOpened } from "@sylo/protocol/box/ops";
import { recogniserById } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-pay-e2e";
const STEP_MS = 90_000;
const RUN = "run-e2e-pay";
const CANARY = "5555555555554444";

// The pages, by the name they were asked for: the shop's checkouts on 8443, Stripe's frame and API on 443, where their origins have no port.
// The card frame's element says role="presentation", as Stripe.js's own does, which Chrome reports as another role than a plain frame's.
// Each request to the API is written to /tmp/api-hits, one line each, so the test sees what reached the processor and what never did.
const PAGES_SERVER = `
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
const checkout = (frame) => \`<!doctype html><title>Checkout</title>
<h1>Your order</h1><p>Total: $24.99</p>
<iframe src="\${frame}" title="Card" role="presentation" width="400" height="160"></iframe>
<button type="button" id="check">Check the card</button>
<button type="button" id="place">Place order</button><p id="done"></p>
<script>
const frame = document.querySelector("iframe");
document.getElementById("check").addEventListener("click", () => frame.contentWindow.postMessage("probe", "*"));
document.getElementById("place").addEventListener("click", () => frame.contentWindow.postMessage("pay", "*"));
addEventListener("message", (event) => { document.getElementById("done").textContent = String(event.data); });
</script>\`;
const elements = \`<!doctype html><title>Card</title>
<input aria-label="Card number" name="cardnumber" autocomplete="cc-number">
<input aria-label="Expiration date" name="exp-date" autocomplete="cc-exp">
<input aria-label="Security code" name="cvc" autocomplete="cc-csc">
<script>
const api = "https://api.stripe.com/v1/payment_intents/pi_e2e/confirm";
const value = (name) => document.querySelector("[name=" + name + "]").value;
const form = (pairs) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(pairs).toString() });
addEventListener("message", async (event) => {
  if (event.data === "probe") {
    await fetch(api, form([["probe", "1"]])).catch(() => undefined);
    return;
  }
  const exp = value("exp-date").replace(/\\D/g, "");
  const card = [
    ["payment_method_data[card][number]", value("cardnumber")],
    ["payment_method_data[card][exp_month]", exp.slice(0, 2)],
    ["payment_method_data[card][exp_year]", exp.slice(2)],
    ["payment_method_data[card][cvc]", value("cvc")],
  ];
  await fetch("https://api.stripe.com/v1/payment_methods", form(card)).catch(() => undefined);
  try {
    const answer = await fetch(api, form([...card, ["key", "pk_test_e2e"], ["client_secret", "pi_e2e_secret_e2e"]]));
    const paid = await answer.json();
    parent.postMessage(paid.status === "succeeded" ? "Thank you for your order" : "The payment failed", "*");
  } catch {
    parent.postMessage("The payment failed", "*");
  }
});
</script>\`;
const tls = { key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") };
const handler = (req, res) => {
  const host = (req.headers.host ?? "").split(":")[0];
  if (host === "api.stripe.com") {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      appendFileSync("/tmp/api-hits", req.method + " " + req.url + " " + body + "\\n");
      res.writeHead(402, { "content-type": "application/json", "access-control-allow-origin": "https://js.stripe.com" }).end('{"error":{"code":"not_here"}}');
    });
    return;
  }
  const path = new URL(req.url, "https://" + host).pathname;
  const pages = {
    "js.stripe.com /v3/elements": elements,
    "pay.example.net /card": elements,
    "shop.example.com /checkout": checkout("https://js.stripe.com/v3/elements"),
    "shop.example.com /other": checkout("https://pay.example.net:8443/card"),
  };
  const body = pages[host + " " + path];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
};
createServer(tls, handler).listen(8443);
createServer(tls, handler).listen(443);
`;

describe.skipIf(!ENABLED)("paying at a recognised processor in a box", () => {
  let test: TestBox;
  let sylo: Sylo;
  const stripe = recogniserById("stripe");

  const hits = async (): Promise<string> => docker([...test.user, "sh", "-c", "cat /tmp/api-hits 2>/dev/null || true"]);

  beforeAll(async () => {
    test = await startTestBox({
      name: NAME,
      slot: 6,
      port: 18_788,
      udpPort: 20_218,
      brokerPort: 18_798,
      pages: PAGES_SERVER,
      trusted: true,
      root: true,
      names: ["js.stripe.com", "api.stripe.com"],
    });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    const hello = await sylo.hello;
    expect(hello.ops).toEqual(expect.arrayContaining(["pay_offer", "pay_start", "pay_part", "pay_fulfill", "pay_end"]));
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "lets a request to the processor's address go on unpaused while no purchase was approved",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/checkout` });
      await settle(1500);
      await sylo.done("click", node(page, "button", "Check the card"));
      await settle(1500);
      expect(await hits()).toContain("POST /v1/payment_intents/pi_e2e/confirm probe=1");
    },
    STEP_MS,
  );

  it(
    "types the test card in Stripe's frame, holds back the one confirm, and gives the page the processor's answer",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/checkout` });
      await settle(1500);
      const observed = await sylo.done("observe");
      const place = node(observed, "button", "Place order");
      const read = readBoxCheckout(await sylo.done("checkout_read", { run: RUN, ...place }));
      expect(read).toMatchObject({ kind: "certain", amount: 2499, currency: "USD", card: { kind: "field", name: "Card number" } });
      const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
      const offer = readBoxPayOffer(await sylo.done("pay_offer", { run: RUN, ref: field?.ref ?? "", role: field?.role ?? "", name: field?.name ?? "" }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "stripe", host: "api.stripe.com", frame: "https://js.stripe.com" });
      const pay = offer?.kind === "recognised" ? offer.pay : "";

      const held = readBoxPayHeld(await sylo.done("pay_start", { pay, ...place }));
      expect(held).toMatchObject({ pay, parts: 1 });
      const request = JSON.parse(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part: 1 })) ?? new Uint8Array()).toString("utf8")) as {
        method: string;
        url: string;
        headers: [string, string][];
        body: string;
      };
      expect(request.method).toBe("POST");
      expect(request.url).toBe("https://api.stripe.com/v1/payment_intents/pi_e2e/confirm");
      expect(request.headers.map(([name]) => name).every((name) => stripe?.headers.includes(name))).toBe(true);
      const body = new URLSearchParams(Buffer.from(decodeBase64url(request.body) ?? new Uint8Array()).toString("utf8"));
      expect(body.get("payment_method_data[card][number]")).toBe("4242424242424242");
      expect(body.get("payment_method_data[card][exp_month]")).toBe("12");
      expect(body.get("payment_method_data[card][exp_year]")).toBe("34");
      expect(body.get("payment_method_data[card][cvc]")).toBe("123");
      // The confirm never reached the processor; the page's request to another of its addresses went, with the test card alone.
      const during = await hits();
      expect(during).not.toContain("pi_e2e_secret_e2e");
      const methods = during.split("\n").find((line) => line.startsWith("POST /v1/payment_methods "));
      expect(new URLSearchParams(methods?.split(" ")[2] ?? "").get("payment_method_data[card][number]")).toBe(stripe?.test.number);

      // The answer as the approving device's core gives it back, the card's traces already the test card's.
      const answer = {
        status: 200,
        headers: [
          ["content-type", "application/json"],
          ["access-control-allow-origin", "https://js.stripe.com"],
        ],
        body: encodeBase64url(Buffer.from(JSON.stringify({ id: "pi_e2e", status: "succeeded", payment_method: { card: { last4: "4242" } } }))),
      };
      const bytes = Buffer.from(JSON.stringify(answer));
      expect(await sylo.done("pay_fulfill", { pay, part: 1, parts: 1, size: bytes.length, data: encodeBase64url(bytes) })).toBe('{"fulfilled":200}');
      await settle(1500);
      const after = await sylo.done("observe");
      expect(after).toContain('text "Thank you for your order"');
      expect(await sylo.done("pay_end", { pay })).toBe(`{"pay":"${pay}","ended":true}`);
      for (const seen of [page, observed, after, await hits()]) {
        expect(seen).not.toContain(CANARY);
      }
      expect(await hits()).not.toContain("pi_e2e_secret_e2e");
    },
    STEP_MS,
  );

  it(
    "names the host of a card frame no recogniser knows",
    async () => {
      await sylo.done("open", { url: `${SHOP}/other` });
      await settle(1500);
      const observed = await sylo.done("observe");
      const read = readBoxCheckout(await sylo.done("checkout_read", { run: RUN, ...node(observed, "button", "Place order") }));
      const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
      expect(field).toBeDefined();
      const offer = readBoxPayOffer(await sylo.done("pay_offer", { run: RUN, ref: field?.ref ?? "", role: field?.role ?? "", name: field?.name ?? "" }));
      expect(offer).toEqual({ kind: "unrecognised", host: "pay.example.net" });
    },
    STEP_MS,
  );

  it(
    "pays in a window of its own: the offer names the window, the start follows the offer's tab with the first window in front",
    async () => {
      const opened = readBoxWindowOpened(await sylo.done("window_new", { url: `${SHOP}/checkout` }));
      const window = opened?.window ?? "";
      expect(window).toMatch(/^w\d+$/);
      await settle(1500);
      // The first window works elsewhere, so the front tab is not the purchase's.
      await sylo.done("open", { url: `${SHOP}/other` });
      const observed = await sylo.done("observe", { window });
      const place = node(observed, "button", "Place order");
      const read = readBoxCheckout(await sylo.done("checkout_read", { run: RUN, window, ...place }));
      const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
      expect(field).toBeDefined();
      const named = { run: RUN, ref: field?.ref ?? "", role: field?.role ?? "", name: field?.name ?? "" };
      // Without its window the offer looks in the first window's page and its ref is another page's.
      expect(await sylo.call("pay_offer", named)).toMatchObject({ outcome: "refused", code: "stale_ref" });
      const offer = readBoxPayOffer(await sylo.done("pay_offer", { ...named, window }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "stripe" });
      const pay = offer?.kind === "recognised" ? offer.pay : "";
      expect(readBoxPayHeld(await sylo.done("pay_start", { pay, ...place }))).toMatchObject({ pay, parts: 1 });
      expect(await sylo.done("pay_end", { pay })).toBe(`{"pay":"${pay}","ended":true}`);
      expect(readBoxWindowClosed(await sylo.done("window_close", { window }))).toBeDefined();
    },
    STEP_MS,
  );
});
