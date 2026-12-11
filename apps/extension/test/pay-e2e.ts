// Paying at a Stripe checkout in the person's own Chrome, end to end in a real Chrome for Testing with the extension loaded unpacked into a throwaway
// profile (never anyone's own). A shop's checkout has its card fields in a frame of js.stripe.com (the Stripe recogniser), served with the processor's
// API beside it by this script. The extension connects out to a stand-in for your Sylo's edge, which plays the cloud and the person's phone: it reads
// the checkout, offers the card field, has the phone sign the approval for exactly this purchase (a device whose keys are WebCrypto's, in the core's
// own objects), starts the payment with the proof, reads the held request, sends it to the processor as the phone would, and gives the answer back.
// Checked: the checkout is read and the Stripe frame is recognised in the person's Chrome; an extension that was never paired, a start with no proof,
// an approval for another amount, from another account's phone, an approval used a second time, and a total that changed after the read are each
// refused with a name the edge can act on, before anything was typed; the one start that holds the phone's approval types the test card (4242) in the
// frame, holds back the one confirm, which reaches the processor only from the phone, and the page shows the order paid; no result carries the
// person's own card.
// Run: node --conditions=@sylo/source pay-e2e.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder>
// (`dist` is built for this test's stand-in edge: `node build.mjs --env local --edge ws://127.0.0.1:20560/ --wasm <sylo_crypto.wasm> --out <dist>`.)

import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout, readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { recogniserById } from "@sylo/protocol/box/recognisers";
import { Harness, node, type Result, settle } from "./pay-harness.ts";
import { phone, startArgs } from "./pay-phone.ts";

const { values } = parseArgs({
  options: { chrome: { type: "string" }, extension: { type: "string" }, wasm: { type: "string" }, out: { type: "string" }, env: { type: "string" } },
});
const ENV = (values.env ?? "local") as "local" | "staging";
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-pay-out-"));
const LINK_PORT = 20560;
const SITE_PORT = 20561;
const SHOP = "https://shop.example.com";
const HOSTS = ["shop.example.com", "js.stripe.com", "api.stripe.com", "pay.example.net"];
const PERSONS_CARD = "5555555555554444";
const RUN = "run-pay";
const MINUTE = 60_000;

if (!readFileSync(join(String(values.extension), "background.js"), "utf8").includes(`"ws://127.0.0.1:${LINK_PORT}/"`)) {
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.error(`[pay-e2e] build the extension for this test's edge: node build.mjs --env ${ENV} --edge ws://127.0.0.1:${LINK_PORT}/ --out <dist>`);
  process.exit(2);
}
const harness = new Harness({
  name: "pay-e2e",
  chrome: String(values.chrome),
  extension: String(values.extension),
  out: OUT,
  linkPort: LINK_PORT,
  debugPort: 20562,
  hostId: "chrome-pay-e2e",
  // The shop and the processor are served from this computer's loopback, so their hosts are tolerated there; the names keep their default port.
  loopbackHosts: HOSTS,
  hostRules: HOSTS.map((host) => `MAP ${host} 127.0.0.1:${SITE_PORT}`).join(", "),
  certificate: true,
});
const { step, check, call, done } = {
  step: harness.step.bind(harness),
  check: harness.check.bind(harness),
  call: harness.call.bind(harness),
  done: harness.done.bind(harness),
};

// The shop's checkout, the processor's card frame and the processor's API. Every request to the API is kept, each with where it came from. The card frame
// says to the processor's API how long each field's value is whenever one is typed (never the value), so what was typed in it is known.
const checkout = (frame: string): string => `<!doctype html><meta charset="utf-8"><title>Checkout</title>
<body style="font:18px sans-serif;margin:24px"><h1>Your order</h1><p id=total>Total: $24.99</p>
<form onsubmit="return false">
<iframe src="${frame}" title="Card" width="420" height="190" style="border:0"></iframe><br>
<button type="button" id="raise">Add the gift wrap</button>
<button type="button" id="check">Check the card</button>
<button type="button" id="place">Place order</button>
</form><p id="done"></p>
<script>
const frame = document.querySelector("iframe");
document.getElementById("raise").addEventListener("click", () => { document.getElementById("total").textContent = "Total: $2,499.00"; });
document.getElementById("check").addEventListener("click", () => frame.contentWindow.postMessage("probe", "*"));
document.getElementById("place").addEventListener("click", () => frame.contentWindow.postMessage("pay", "*"));
addEventListener("message", (event) => { document.getElementById("done").textContent = String(event.data); });
</script>`;
const elements = `<!doctype html><meta charset="utf-8"><title>Card</title>
<body style="font:16px sans-serif;margin:0"><label>Card number<br><input aria-label="Card number" name="cardnumber" autocomplete="cc-number" style="width:300px;font-size:18px"></label><br>
<label>Expiration date<br><input aria-label="Expiration date" name="exp-date" autocomplete="cc-exp" style="width:140px;font-size:18px"></label>
<label>Security code<br><input aria-label="Security code" name="cvc" autocomplete="cc-csc" style="width:100px;font-size:18px"></label>
<script>
const api = "https://api.stripe.com/v1/payment_intents/pi_e2e/confirm";
const value = (name) => document.querySelector("[name=" + name + "]").value;
const form = (pairs) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(pairs).toString() });
for (const input of document.querySelectorAll("input")) {
  input.addEventListener("input", () => { fetch("https://api.stripe.com/__typed?field=" + input.name + "&length=" + input.value.length).catch(() => undefined); });
}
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
</script>`;
const hits: { from: "chrome" | "phone"; line: string }[] = [];
const sites = createServer(harness.tls ?? { key: "", cert: "" }, (req, res) => {
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
  if (host === "api.stripe.com") {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const cors = { "access-control-allow-origin": "https://js.stripe.com" };
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...cors, "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST" }).end();
        return;
      }
      const from = req.headers["x-from"] === "phone" ? "phone" : "chrome";
      hits.push({ from, line: `${req.method} ${req.url} ${body}` });
      const succeeded = from === "phone";
      res
        .writeHead(succeeded ? 200 : 402, { "content-type": "application/json", ...cors })
        .end(succeeded ? JSON.stringify({ id: "pi_e2e", status: "succeeded", payment_method: { card: { last4: "4444" } } }) : '{"error":{"code":"not_here"}}');
    });
    return;
  }
  const path = new URL(req.url ?? "/", "https://x").pathname;
  const pages: Record<string, string> = {
    "js.stripe.com /v3/elements": elements,
    "pay.example.net /card": elements,
    "shop.example.com /checkout": checkout("https://js.stripe.com/v3/elements#apiKey=pk_test_e2e"),
    "shop.example.com /other": checkout("https://pay.example.net/card"),
  };
  const page = pages[`${host} ${path}`];
  res.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(page ?? "not found");
});
sites.listen(SITE_PORT, "127.0.0.1");

/** What the phone does with the held request: the person's card in the test card's place, sent to the processor, its answer given back. */
function phoneSends(held: {
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
}): Promise<{ status: number; headers: [string, string][]; body: string }> {
  const body = new URLSearchParams(new TextDecoder().decode(decodeBase64url(held.body ?? "") ?? new Uint8Array()));
  body.set("payment_method_data[card][number]", PERSONS_CARD);
  const url = new URL(held.url);
  const text = body.toString();
  return new Promise((resolve, reject) => {
    const sent = httpsRequest(
      {
        host: "127.0.0.1",
        port: SITE_PORT,
        method: held.method,
        path: url.pathname + url.search,
        servername: url.hostname,
        rejectUnauthorized: false,
        headers: { ...Object.fromEntries(held.headers), host: url.hostname, "x-from": "phone", "content-length": Buffer.byteLength(text) },
      },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          // The card's traces already the test card's: the answer the page gets names the test card's last four.
          const json = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { payment_method?: { card?: { last4?: string } } };
          if (json.payment_method?.card !== undefined) {
            json.payment_method.card.last4 = "4242";
          }
          resolve({
            status: answer.statusCode ?? 0,
            headers: [
              ["content-type", "application/json"],
              ["access-control-allow-origin", "https://js.stripe.com"],
            ],
            body: encodeBase64url(new TextEncoder().encode(JSON.stringify(json))),
          });
        });
      },
    );
    sent.on("error", reject);
    sent.end(text);
  });
}

// The phone: an account with one device that keeps a card, and a second account's phone, whose approvals the first account's extension must refuse.
const module = await WebAssembly.compile(readFileSync(String(values.wasm)));
const me = await phone(Date.now(), module, ENV);
const stranger = await phone(Date.now(), module, ENV);
const pin = { head: encodeBase64url(me.heads.at(-1) ?? new Uint8Array()), account: encodeBase64url(me.account) };

const purchase = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  run: RUN,
  merchant: "example.com",
  amount: 2499,
  currency: "USD",
  top: SHOP,
  recogniser: "stripe",
  host: "api.stripe.com",
  expires: Date.now() + 10 * MINUTE,
  ...over,
});

/** Opens the checkout at `path`, reads it and offers its card field: the observed page, the button that pays and the offer. */
async function offered(path: string, picture?: string): Promise<{ place: { ref: string; role: string; name?: string }; pay: string; recogniser: string }> {
  await done("open", { url: `${SHOP}${path}` });
  await settle(1800);
  const observed = await done("observe");
  if (picture !== undefined) {
    await harness.shot(picture, SHOP);
  }
  const place = node(observed, "button", "Place order");
  const read = readBoxCheckout(await done("checkout_read", { run: RUN, ...place }));
  const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
  if (field === undefined) {
    throw new Error(`the checkout was not read as a card field: ${JSON.stringify(read)}`);
  }
  const offer = readBoxPayOffer(
    await done("pay_offer", { run: RUN, ref: field.ref, role: field.role, ...(field.name === undefined ? {} : { name: field.name }) }),
  );
  if (offer?.kind !== "recognised") {
    throw new Error(`the card frame was not recognised: ${JSON.stringify(offer)}`);
  }
  return { place, pay: offer.pay, recogniser: offer.recogniser };
}
const typedSoFar = (): number => hits.filter((hit) => hit.line.startsWith("GET /__typed")).length;

let failure: unknown;
const timeout = setTimeout(() => harness.stop(), 240_000);
try {
  const hello = await harness.start();
  step("linked", true);
  check(
    "the extension lists the checkout and the payment ops",
    ["checkout_read", "checkout_submit", "pay_offer", "pay_start", "pay_part", "pay_fulfill", "pay_end", "pay_again"].every((op) => hello.ops.includes(op)),
  );

  // The processor is not asked while no purchase is approved: a request to it goes on unpaused.
  await done("open", { url: `${SHOP}/checkout` });
  await settle(1800);
  await done("click", node(await done("observe"), "button", "Check the card"));
  await settle(1200);
  check(
    "a request to the processor with no purchase approved goes on unpaused",
    hits.some((hit) => hit.from === "chrome" && hit.line.includes("probe=1")),
  );

  // 1. An extension that was never paired has nothing to check an approval against: refused, nothing typed.
  {
    const first = await offered("/checkout");
    const request = purchase("request-unpaired");
    const refused = await call("pay_start", { pay: first.pay, ...first.place, ...(await startArgs(me, request)) });
    step("start_unpaired", { outcome: refused.outcome, code: refused.code, detail: refused.detail });
    check(
      "an extension that was never paired refuses the start (bad_seal) before it types",
      refused.outcome === "refused" && refused.code === "bad_seal" && refused.detail === "unpaired",
    );
    await done("pay_end", { pay: first.pay });
  }

  // Pairing's leavings: the head pinned in storage (the account's newest head the phone gave it).
  await harness.pin(pin);
  step("pinned", true);

  // 2. The refusals of a paired extension, each before anything is typed.
  const refusal = async (
    name: string,
    path: string,
    make: (pay: string) => Promise<Record<string, unknown>>,
    expected: (r: Result) => boolean,
  ): Promise<void> => {
    const first = await offered(path);
    const args = await make(first.pay);
    const got = await call("pay_start", { pay: first.pay, ...first.place, ...args });
    step(name, { outcome: got.outcome, code: got.code, detail: got.detail });
    check(name, got.outcome === "refused" && got.code === "bad_seal" && expected(got));
    await done("pay_end", { pay: first.pay });
  };
  await refusal(
    "a start with no proof of the phone's approval is refused (bad_seal, no_proof)",
    "/checkout",
    async () => ({}),
    (r) => r.detail === "no_proof",
  );
  await refusal(
    "an approval for another amount is refused",
    "/checkout",
    async () => startArgs(me, purchase("request-amount", { amount: 249_900 })),
    (r) => r.detail === "page_changed",
  );
  await refusal(
    "an approval of another account's phone is refused",
    "/checkout",
    async () => startArgs(stranger, purchase("request-stranger")),
    (r) => typeof r.detail === "string" && r.detail !== "no_proof",
  );
  await refusal(
    "an approval for a merchant that is not the page's site is refused",
    "/checkout",
    async () => startArgs(me, purchase("request-merchant", { merchant: "evil.example.net" })),
    (r) => r.detail === "wrong_merchant",
  );
  // A total that changed after the read: the approval is for 24.99 and the page now asks 2,499.00.
  {
    const first = await offered("/checkout");
    await done("click", node(await done("observe"), "button", "Add the gift wrap"));
    await settle(500);
    const place = node(await done("observe"), "button", "Place order");
    const got = await call("pay_start", { pay: first.pay, ...place, ...(await startArgs(me, purchase("request-changed"))) });
    step("start_total_changed", { outcome: got.outcome, code: got.code, detail: got.detail });
    check(
      "a total that changed after the read is refused (bad_seal, page_changed)",
      got.outcome === "refused" && got.code === "bad_seal" && got.detail === "page_changed",
    );
    await done("pay_end", { pay: first.pay });
  }
  step("typed_by_the_refused_starts", typedSoFar());
  check("none of the refused starts typed anything into the processor's frame", typedSoFar() === 0);

  // 3. The purchase: the phone's approval for exactly this purchase, checked in the extension, then the test card is typed and the one confirm is held.
  const bought = await offered("/checkout", "checkout");
  step("pay_offer", { pay: bought.pay, recogniser: bought.recogniser });
  const approved = await startArgs(me, purchase("request-e2e"));
  const started = readBoxPayHeld(await done("pay_start", { pay: bought.pay, ...bought.place, ...approved }));
  step("pay_start", started);
  check("the start with the phone's approval holds one request", started?.pay === bought.pay && started.parts >= 1);
  let text = "";
  for (let part = 1; part <= (started?.parts ?? 0); part++) {
    text += new TextDecoder().decode(decodeBase64url(await done("pay_part", { pay: bought.pay, part })));
  }
  const held = JSON.parse(text) as { method: string; url: string; headers: [string, string][]; body?: string };
  const stripe = recogniserById("stripe");
  const body = new URLSearchParams(new TextDecoder().decode(decodeBase64url(held.body ?? "") ?? new Uint8Array()));
  step("held_request", { method: held.method, url: held.url, headerNames: held.headers.map(([name]) => name) });
  check(
    "the held request is the confirm to Stripe's API, with only the headers the recogniser keeps",
    held.url === "https://api.stripe.com/v1/payment_intents/pi_e2e/confirm" && held.headers.every(([name]) => stripe?.headers.includes(name)),
  );
  check(
    "the card typed in Stripe's frame is Stripe's test card",
    body.get("payment_method_data[card][number]") === "4242424242424242" &&
      body.get("payment_method_data[card][exp_month]") === "12" &&
      body.get("payment_method_data[card][exp_year]") === "34",
  );
  await settle(500);
  check("the confirm has not reached the processor while it is held", !hits.some((hit) => hit.line.includes("pi_e2e_secret_e2e")));
  check("the card was typed in the frame (the frame saw three fields typed)", typedSoFar() > 0);

  // The phone pays: the person's card in the test card's place, sent from the phone, and its answer given back.
  const answer = await phoneSends(held);
  const bytes = new TextEncoder().encode(JSON.stringify(answer));
  step("pay_fulfill", await done("pay_fulfill", { pay: bought.pay, part: 1, parts: 1, size: bytes.length, data: encodeBase64url(bytes) }));
  await settle(2000);
  const after = await done("observe");
  check("the page shows the order paid", after.includes('text "Thank you for your order"'));
  step("pay_end", await done("pay_end", { pay: bought.pay }));
  await harness.shot("paid", SHOP);
  check(
    "the held confirm reached the processor only from the phone",
    hits.filter((hit) => hit.line.includes("pi_e2e_secret_e2e")).every((hit) => hit.from === "phone"),
  );
  check(
    "the person's card is in no request Chrome sent and in no result",
    !hits.some((hit) => hit.from === "chrome" && hit.line.includes(PERSONS_CARD)) && !JSON.stringify([harness.results, after]).includes(PERSONS_CARD),
  );

  // 4. The approval is used once: the same bytes presented for another offer are refused (and nothing typed again).
  {
    const typed = typedSoFar();
    const again = await offered("/checkout");
    const reused = await call("pay_start", { pay: again.pay, ...again.place, ...approved });
    step("start_reused", { outcome: reused.outcome, code: reused.code, detail: reused.detail });
    check(
      "an approval used once is refused the second time (bad_seal, used)",
      reused.outcome === "refused" && reused.code === "bad_seal" && reused.detail === "used",
    );
    check("the refused reuse typed nothing", typedSoFar() === typed);
    await done("pay_end", { pay: again.pay });
  }

  // 5. A card frame no recogniser knows is named by its host, and nothing is paid there.
  await done("open", { url: `${SHOP}/other` });
  await settle(1800);
  const other = await done("observe");
  const otherRead = readBoxCheckout(await done("checkout_read", { run: RUN, ...node(other, "button", "Place order") }));
  const otherField = otherRead?.kind === "certain" && otherRead.card.kind === "field" ? otherRead.card : undefined;
  const unknown = readBoxPayOffer(
    await done("pay_offer", {
      run: RUN,
      ref: otherField?.ref ?? "",
      role: otherField?.role ?? "",
      ...(otherField?.name === undefined ? {} : { name: otherField.name }),
    }),
  );
  step("unrecognised_frame", unknown);
  check("a card frame no recogniser knows is named by its host", unknown?.kind === "unrecognised" && unknown.host === "pay.example.net");
  clearTimeout(timeout);
} catch (error) {
  failure = error;
  step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
} finally {
  sites.close();
  await harness.finish(failure);
}
