// A whole payment at Stripe's own public demo shop (stripe-payments-demo.appspot.com: Stripe.js's Card Element, a real PaymentIntent made by the demo's server,
// Stripe's test mode), in Chrome for Testing with the extension loaded, over the real network. The extension types the test card into Stripe's frame and holds back
// Stripe.js's confirm; the stand-in phone puts one of Stripe's own test cards in the test card's place, looks the PaymentIntent up as the core would, sends the
// request to Stripe, rewrites the answer as the recogniser says, and gives it back; the page then shows the payment made. Nothing of ours is Stripe's: the demo's
// account is Stripe's, its keys public test keys. Stripe's test cards only; no secret of anyone's is used.
// Run: node --conditions=@sylo/source pay-live.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder> [--shop <address>]
// (`dist` is built for this script's stand-in edge: `node build.mjs --env local --edge ws://127.0.0.1:20570/ --wasm <sylo_crypto.wasm> --out <dist>`.)
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout, readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { isPaymentAddress, recogniserById } from "@sylo/protocol/box/recognisers";
import { Harness, node, settle } from "./pay-harness.ts";
import { phone, startArgs } from "./pay-phone.ts";

const { values } = parseArgs({
  options: { chrome: { type: "string" }, extension: { type: "string" }, wasm: { type: "string" }, out: { type: "string" }, shop: { type: "string" } },
});
const SHOP = values.shop ?? "https://stripe-payments-demo.appspot.com/";
const RUN = "run-live";
/** One of Stripe's own test cards (a Visa debit card that needs no authentication), standing for the person's. */
const PERSONS_CARD = { number: "4000056655665556", month: "11", year: "33", code: "314" };
const module = await WebAssembly.compile(readFileSync(String(values.wasm)));
const me = await phone(Date.now(), module, "local");
const pin = { head: encodeBase64url(me.heads.at(-1) ?? new Uint8Array()), account: encodeBase64url(me.account) };
const harness = new Harness({
  name: "pay-live",
  chrome: String(values.chrome),
  extension: String(values.extension),
  out: String(values.out),
  linkPort: 20570,
  debugPort: 20572,
  hostId: "chrome-pay-live",
});
const { step, check, done } = { step: harness.step.bind(harness), check: harness.check.bind(harness), done: harness.done.bind(harness) };
const stripe = recogniserById("stripe");
if (stripe === undefined) {
  throw new Error("the build knows Stripe's recogniser");
}

/** The answer rewritten as the recogniser says (the crypto objects spec, rule 160), so the page sees the test card's traces. */
function rewrite(at: unknown, path: readonly string[], to: unknown): void {
  if (typeof at !== "object" || at === null || path.length === 0) {
    return;
  }
  const [head = "", ...rest] = path;
  const record = at as Record<string, unknown>;
  const present = Object.hasOwn(record, head) ? [head] : [];
  for (const key of head === "*" ? Object.keys(record) : present) {
    if (rest.length === 0) {
      record[key] = to;
    } else {
      rewrite(record[key], rest, to);
    }
  }
}

let failure: unknown;
const timeout = setTimeout(() => harness.stop(), 240_000);
try {
  await harness.start();
  await harness.pin(pin);
  await done("open", { url: SHOP });
  await settle(10_000);
  // Billing and shipping details: made-up, on example.com.
  const filled = [
    ["Name", "Ana Example"],
    ["Email", "ana@example.com"],
    ["Address", "1 Example Street"],
    ["City", "Springfield"],
    ["State", "CA"],
    ["ZIP", "94110"],
  ] as const;
  for (const [name, text] of filled) {
    await done("type", { ...node(await done("observe"), "textbox", name), text });
  }
  const observed = await done("observe");
  step(
    "observe",
    observed
      .split("\n")
      .filter((line) => !line.includes(" option "))
      .join("\n"),
  );
  const place = node(observed, "button", "Pay €");
  const read = readBoxCheckout(await done("checkout_read", { run: RUN, ...place }));
  step("checkout_read", read);
  const field = read?.kind === "certain" && read.card.kind === "field" ? read.card : undefined;
  if (read?.kind !== "certain" || field === undefined) {
    throw new Error("the demo's checkout was not read as a total and a card field");
  }
  const offer = readBoxPayOffer(
    await done("pay_offer", { run: RUN, ref: field.ref, role: field.role, ...(field.name === undefined ? {} : { name: field.name }) }),
  );
  step("pay_offer", offer);
  if (offer?.kind !== "recognised") {
    throw new Error("Stripe's frame was not recognised");
  }
  const approved = await startArgs(me, {
    id: "request-live",
    run: RUN,
    merchant: "stripe-payments-demo.appspot.com",
    amount: read.amount,
    currency: read.currency,
    top: new URL(SHOP).origin,
    recogniser: "stripe",
    host: "api.stripe.com",
    expires: Date.now() + 10 * 60_000,
  });
  const info = readBoxPayHeld(await done("pay_start", { pay: offer.pay, ...place, ...approved }));
  step("pay_start", info);
  let text = "";
  for (let part = 1; part <= (info?.parts ?? 0); part++) {
    text += new TextDecoder().decode(decodeBase64url(await done("pay_part", { pay: offer.pay, part })));
  }
  const held = JSON.parse(text) as { method: string; url: string; headers: [string, string][]; body?: string };
  const body = new URLSearchParams(new TextDecoder().decode(decodeBase64url(held.body ?? "") ?? new Uint8Array()));
  const path = new URL(held.url).pathname.replace(/pi_[A-Za-z0-9]+/, "pi_<id>");
  step("held_request", {
    method: held.method,
    host: new URL(held.url).host,
    path,
    headerNames: held.headers.map(([name]) => name),
    bodyFields: [...new Set([...body.keys()])],
  });
  check("the held request is at the recogniser's payment address", isPaymentAddress(stripe, held.url));
  step("held_has_test_card", [
    body.get("payment_method_data[card][number]"),
    body.get("payment_method_data[card][exp_month]"),
    body.get("payment_method_data[card][exp_year]"),
    body.get("payment_method_data[card][cvc]"),
  ]);
  check(
    "the held request has the fields the recogniser needs",
    stripe.fields.filter((each) => ["number", "month", "year", "code"].includes(each.is)).every((each) => body.has(each.at)),
  );
  check(
    "the held request has none the recogniser says are absent",
    (stripe.absent ?? []).every((each) => !body.has(each)),
  );

  // The phone's side, as the core does it: look the PaymentIntent up, put the person's card in, send, rewrite the answer.
  const intentId = new URL(held.url).pathname.split("/")[3] ?? "";
  const lookup = await fetch(
    `https://api.stripe.com/v1/payment_intents/${intentId}?${new URLSearchParams({ key: body.get("key") ?? "", client_secret: body.get("client_secret") ?? "" })}`,
  );
  const intent = (await lookup.json()) as { amount?: number; currency?: string; status?: string };
  step("lookup", { status: lookup.status, amount: intent.amount, currency: intent.currency, intentStatus: intent.status });
  check(
    "the payment intent Stripe made is for the amount the checkout read",
    intent.amount === read.amount && String(intent.currency).toUpperCase() === read.currency,
  );
  body.set("payment_method_data[card][number]", PERSONS_CARD.number);
  body.set("payment_method_data[card][exp_month]", PERSONS_CARD.month);
  body.set("payment_method_data[card][exp_year]", PERSONS_CARD.year);
  body.set("payment_method_data[card][cvc]", PERSONS_CARD.code);
  const kept = new Headers(held.headers.filter(([name]) => name !== "origin"));
  const sent = await fetch(held.url, { method: held.method, headers: kept, body: body.toString(), redirect: "manual" });
  const answered = (await sent.json()) as Record<string, unknown>;
  step("stripe_answer", {
    status: sent.status,
    paymentIntentStatus: answered.status,
    errorCode: (answered.error as { code?: string } | undefined)?.code ?? null,
  });
  for (const { at, to } of stripe.answer.rewrite) {
    rewrite(answered, at.slice(1).split("/"), to);
  }
  const answerText = JSON.stringify(answered);
  check(
    "the answer given back names none of the person's card",
    !answerText.includes(PERSONS_CARD.number) && !answerText.includes(`"last4":"${PERSONS_CARD.number.slice(-4)}"`),
  );
  const answer = new TextEncoder().encode(
    JSON.stringify({
      status: sent.status,
      headers: [
        ["content-type", "application/json"],
        ["access-control-allow-origin", "https://js.stripe.com"],
      ],
      body: encodeBase64url(new TextEncoder().encode(answerText)),
    }),
  );
  step("pay_fulfill", await done("pay_fulfill", { pay: offer.pay, part: 1, parts: 1, size: answer.length, data: encodeBase64url(answer) }));
  await settle(4000);
  const after = await done("observe");
  step(
    "page_after",
    after.split("\n").filter((line) => /thank|receipt|success|fail|error|declin|processing|order/i.test(line)),
  );
  check("the page shows the payment made", /We just sent your receipt|Thank you|Payment (?:successful|complete)/i.test(after));
  step("pay_end", await done("pay_end", { pay: offer.pay }));
  check("the person's card is in no result", !JSON.stringify([harness.results, observed, after]).includes(PERSONS_CARD.number));
  clearTimeout(timeout);
} catch (error) {
  failure = error;
  step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
  await done("observe").then(
    (page) =>
      step(
        "page_at_failure",
        page
          .split("\n")
          .filter((line) => !line.includes(" option "))
          .join("\n"),
      ),
    () => undefined,
  );
} finally {
  await harness.finish(failure);
}
