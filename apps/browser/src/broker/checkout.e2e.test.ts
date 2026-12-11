// A checkout's read and press against Chrome in a real box (the browser-box spec, rules 111 to 119): the merchant from the top-level page and
// the total from its own words; the press made once when the page is still what was read and approved; a checkout that changes its total
// after the read held, nothing pressed; and a total the page hasn't worked out yet read as no total. It starts one box in local Docker from
// the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { readBoxCheckout, readBoxPressed } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENABLED, node, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-checkout-e2e";
const STEP_MS = 90_000;
const RUN = "run-e2e-1";

// The test pages, served over TLS from inside the box: a checkout whose button that pays says so on the page once pressed; one whose
// shipping choice changes its total; and one whose total waits for a later step.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const checkout = \`<!doctype html><title>Checkout</title>
<h1>Your order</h1><p>Subtotal $20.00</p><p id="total">Total: $24.99</p>
<button type="button" id="place">Place order</button><p id="done"></p>
<script>document.getElementById("place").addEventListener("click", () => {
  document.getElementById("done").textContent = "Thank you for your order";
});</script>\`;
const shipping = \`<!doctype html><title>Checkout</title>
<p id="total">Total: $24.99</p>
<button type="button" id="express">Express shipping</button>
<button type="button" id="place">Place order</button><p id="done"></p>
<script>document.getElementById("express").addEventListener("click", () => {
  document.getElementById("total").textContent = "Total: $31.49";
});
document.getElementById("place").addEventListener("click", () => {
  document.getElementById("done").textContent = "Thank you for your order";
});</script>\`;
const later = \`<!doctype html><title>Checkout</title>
<p>Total: calculated at the next step</p><button type="button">Place order</button>\`;
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = { "/checkout": checkout, "/shipping": shipping, "/later": later }[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("a checkout in a box", () => {
  let test: TestBox;
  let sylo: Sylo;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 5, port: 18_787, udpPort: 20_217, brokerPort: 18_797, pages: PAGES_SERVER, trusted: true });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    const hello = await sylo.hello;
    expect(hello.minor).toBe(BOX_MINOR);
    expect(hello.ops).toEqual(expect.arrayContaining(["checkout_read", "checkout_submit"]));
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "reads the merchant and the total at the button that pays, and presses it once when the page is still what was read",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/checkout` });
      const place = node(page, "button", "Place order");
      const read = readBoxCheckout(await sylo.done("checkout_read", { run: RUN, ...place }));
      expect(read).toEqual({ kind: "certain", checkout: expect.any(String), top: SHOP, amount: 2499, currency: "USD", card: { kind: "site" } });
      const checkout = read?.kind === "certain" ? read.checkout : "";
      expect(readBoxPressed(await sylo.done("checkout_submit", { checkout, ...place, amount: 2499, currency: "USD" }))).toBe(checkout);
      expect(await sylo.done("observe")).toContain('text "Thank you for your order"');
      // One read presses once.
      expect(await sylo.call("checkout_submit", { checkout, ...place, amount: 2499, currency: "USD" })).toMatchObject({
        outcome: "refused",
        code: "not_found",
      });
    },
    STEP_MS,
  );

  it(
    "holds the press, pressing nothing, when the total changed after the read",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/shipping` });
      const place = node(page, "button", "Place order");
      const read = readBoxCheckout(await sylo.done("checkout_read", { run: RUN, ...place }));
      expect(read).toMatchObject({ kind: "certain", amount: 2499, currency: "USD" });
      await sylo.done("click", node(page, "button", "Express shipping"));
      const checkout = read?.kind === "certain" ? read.checkout : "";
      expect(await sylo.call("checkout_submit", { checkout, ...place, amount: 2499, currency: "USD" })).toMatchObject({
        outcome: "refused",
        code: "changed",
      });
      const after = await sylo.done("observe");
      expect(after).toContain('text "Total: $31.49"');
      expect(after).not.toContain("Thank you for your order");
    },
    STEP_MS,
  );

  it(
    "reads a total the page hasn't worked out yet as no total, and keeps nothing to press",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/later` });
      const place = node(page, "button", "Place order");
      expect(readBoxCheckout(await sylo.done("checkout_read", { run: RUN, ...place }))).toEqual({ kind: "uncertain", top: SHOP, why: "no_total" });
    },
    STEP_MS,
  );
});
