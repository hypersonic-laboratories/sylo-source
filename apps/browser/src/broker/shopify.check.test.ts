// The recurring check of Shopify's recogniser against a Shopify development store with test payments on (the browser-box spec, rule 102), in a
// box on a CI runner, never a maintainer's machine: a cart made through the store's Storefront API with the buyer filled in, its checkout
// opened in the box, its billing address typed in when it asks for one, the box's offer naming Shopify's recogniser at the card field, the held
// card session holding the test card where the recogniser says, the same session sent to Shopify's card vault with one of Shopify's own test
// cards in its place as a device would (the number 1 at a development store's Bogus gateway, the only one it approves), a second session the
// same way when the checkout asks for one, and the page showing the order placed. A store whose storefront is password protected,
// as a development store is, is entered first with SHOPIFY_STORE_PASSWORD, filled in by the box as a login sealed as a device seals one. It
// runs only when asked, with the store in the environment: SYLO_SHOPIFY_CHECK=1, SYLO_BOX_TEST=1 (.github/workflows/shopify-check.yml).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxFillOffer, readBoxPayHeld, readBoxPayOffer } from "@sylo/protocol/box/ops";
import { isPaymentAddress, type Recogniser, readAnswer, recogniserById } from "@sylo/protocol/box/recognisers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { doneOrPage, node, observed, readCardField, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";
import { deviceSeals } from "./fill-device.ts";

// biome-ignore lint/style/noProcessEnv: the switch and the development store's names, which only the check's workflow sets.
const ENV = process.env;
const ENABLED = ENV.SYLO_SHOPIFY_CHECK === "1" && ENV.SYLO_BOX_TEST === "1";
/** One of Shopify's own test cards, standing for the person's, written as the card fields write a number. */
const PERSONS_CARD = { number: "5555 5555 5555 4444", month: 11, year: 2033, code: "314", name: "Sylo Check" };
/** What the Bogus gateway, a development store's "Test Payment Gateway", approves in its place: the number 1, named "Bogus Gateway". */
const BOGUS_CARD = { ...PERSONS_CARD, number: "1", name: "Bogus Gateway" };
type DeviceCard = typeof PERSONS_CARD;
/** The billing address a checkout with nothing to ship asks for, which the cart's delivery address doesn't fill: each field by role and name. */
const BILLING: readonly (readonly [string, string, string])[] = [
  ["combobox", "Address", "1 Main St"],
  ["textbox", "First name", "Sylo"],
  ["textbox", "Last name", "Check"],
  ["textbox", "City", "San Francisco"],
  ["textbox", "ZIP code", "94107"],
];
const RUN = "run-shopify-check";
/** The run the storefront password's fill is offered under, apart from the payment's. */
const STORE_RUN = "run-shopify-store";
/** The Storefront API's version, one Shopify serves: the store answers with the one it used in `x-shopify-api-version`. */
const STOREFRONT_VERSION = "2026-10";
const STEP_MS = 180_000;
// A page the box serves for nothing: the check opens the store's own checkout.
const NO_PAGES = `import { createServer } from "node:https";
import { readFileSync } from "node:fs";
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => res.writeHead(404).end()).listen(8443);
`;

type Held = { method: string; url: string; headers: [string, string][]; body: string };

/**
 * A cart of the store's test product, its buyer and delivery address filled in, and its checkout's address (the Storefront API's `cartCreate`).
 * A store that makes none fails with its status, its GraphQL errors and the cart's user errors, never the token.
 */
async function checkoutUrl(store: string, token: string, variant: string): Promise<string> {
  const query = `mutation Cart($input: CartInput!) { cartCreate(input: $input) { cart { checkoutUrl } userErrors { code field message } } }`;
  const address = { address1: "1 Main St", city: "San Francisco", provinceCode: "CA", countryCode: "US", zip: "94107", firstName: "Sylo", lastName: "Check" };
  const input = {
    lines: [{ merchandiseId: variant, quantity: 1 }],
    buyerIdentity: { email: "check@example.com", countryCode: "US" },
    delivery: { addresses: [{ address: { deliveryAddress: address }, selected: true }] },
  };
  const answer = await fetch(`https://${store}/api/${STOREFRONT_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-shopify-storefront-access-token": token },
    body: JSON.stringify({ query, variables: { input } }),
  });
  const text = await answer.text();
  const read = parsed(text) as
    | {
        data?: { cartCreate?: { cart?: { checkoutUrl?: string }; userErrors?: { code?: string; field?: string[]; message?: string }[] } };
        errors?: { message?: string; extensions?: { code?: string } }[] | string;
      }
    | undefined;
  const url = read?.data?.cartCreate?.cart?.checkoutUrl;
  if (typeof url !== "string" || !url.startsWith("https://")) {
    const errors =
      typeof read?.errors === "string" ? [read.errors] : (read?.errors ?? []).map((each) => `${each.extensions?.code ?? ""} ${each.message ?? ""}`);
    const userErrors = (read?.data?.cartCreate?.userErrors ?? []).map((each) => `${each.code ?? ""} ${(each.field ?? []).join(".")} ${each.message ?? ""}`);
    const served = answer.headers.get("x-shopify-api-version") ?? "none";
    throw new Error(
      `the store made no cart: HTTP ${answer.status}, API version ${served}; errors: ${JSON.stringify(errors)}; user errors: ${JSON.stringify(userErrors)}` +
        (read === undefined ? `; the answer is no JSON: ${text.slice(0, 200)}` : ""),
    );
  }
  return url;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Into the store past its storefront password page, when the checkout landed there: the password typed by a fill, as a device seals a login
// for one, since the box takes no text for a password field from a call; then the checkout again. The password never reaches a result.
async function pastThePasswordPage(sylo: Sylo, checkout: string, page: string): Promise<string> {
  if (!/^URL: https:\/\/[^/\s]+\/password\b/m.test(page)) {
    return page;
  }
  const password = ENV.SHOPIFY_STORE_PASSWORD ?? "";
  if (password === "") {
    throw new Error("the store is password protected: set its storefront password as SHOPIFY_STORE_PASSWORD in the shopify-test environment");
  }
  const seal = await deviceSeals(STORE_RUN);
  const offer = readBoxFillOffer(await doneOrPage(sylo, "fill_offer", { run: STORE_RUN, ...node(page, "password", "password") }));
  await doneOrPage(sylo, "fill", { fill: String(offer?.fill), sealed: await seal(offer, { kind: "login", password }) });
  await doneOrPage(sylo, "click", node(await sylo.done("observe"), "button", "Enter"));
  await settle(5000);
  await sylo.done("fill_end", { run: STORE_RUN });
  await sylo.done("open", { url: checkout });
  await settle(8000);
  const again = await sylo.done("observe");
  if (/^URL: https:\/\/[^/\s]+\/password\b/m.test(again)) {
    throw new Error(`the store kept its password page: is SHOPIFY_STORE_PASSWORD the storefront's password?\n${again}`);
  }
  return again;
}

// The billing address's empty fields typed in, and its state chosen, through the box as any field is; the page as observed after.
async function billingFilled(sylo: Sylo, page: string): Promise<string> {
  const nodes = observed(page).nodes;
  const empty = (role: string, name: string) =>
    nodes.find((each) => each.role === role && each.name === name && each.ref !== undefined && (each.value ?? "") === "");
  let changed = false;
  for (const [role, name, text] of BILLING) {
    const field = empty(role, name);
    if (field?.ref !== undefined) {
      await doneOrPage(sylo, "type", { ref: field.ref, role, name, text });
      changed = true;
    }
  }
  const state = empty("combobox", "State");
  if (state?.ref !== undefined) {
    await doneOrPage(sylo, "select", { ref: state.ref, role: "combobox", name: "State", option: "California" });
    changed = true;
  }
  if (!changed) {
    return page;
  }
  await settle(2000);
  return sylo.done("observe");
}

// What a device's core does with a held card session (the crypto objects spec, rules 158, 196 and 198), for the check alone: the request held
// to the recogniser, the test card where the card goes, the card put in its place, and sent to the vault; the answer as the vault gave it.
async function payAsTheDevice(recogniser: Recogniser, held: Held, device: DeviceCard): Promise<{ status: number; headers: [string, string][]; body: string }> {
  expect(isPaymentAddress(recogniser, held.url)).toBe(true);
  const session = JSON.parse(Buffer.from(decodeBase64url(held.body) ?? new Uint8Array()).toString("utf8")) as { credit_card: Record<string, unknown> };
  const card = session.credit_card;
  const test = recogniser.test;
  expect(String(card.number).replaceAll(" ", "")).toBe(test.number);
  expect({ month: card.month, year: card.year, code: card.verification_value }).toEqual({ month: test.month, year: test.year, code: test.code });
  session.credit_card = { ...card, number: device.number, month: device.month, year: device.year, verification_value: device.code };
  session.credit_card.name = device.name;
  const headers = held.headers.filter(([name]) => recogniser.headers.includes(name));
  const sent = await fetch(held.url, { method: "POST", headers, body: JSON.stringify(session), redirect: "manual" });
  const body = await sent.text();
  if (device.number.length >= 12) {
    expect(body).not.toContain(device.number.replaceAll(" ", ""));
  }
  const kept = [...sent.headers].filter(([name]) => recogniser.answer.headers.includes(name));
  return { status: sent.status, headers: kept, body };
}

describe.skipIf(!ENABLED)("Shopify's recogniser against a development store's test payments", () => {
  let test: TestBox;
  let sylo: Sylo;
  const shopify = recogniserById("shopify") as Recogniser;

  const part = async (pay: string): Promise<Held> =>
    JSON.parse(Buffer.from(decodeBase64url(await sylo.done("pay_part", { pay, part: 1 })) ?? new Uint8Array()).toString("utf8")) as Held;
  const fulfil = async (pay: string, answered: { status: number; headers: [string, string][]; body: string }): Promise<void> => {
    const bytes = Buffer.from(JSON.stringify({ ...answered, body: encodeBase64url(Buffer.from(answered.body)) }));
    const parts = Math.ceil(bytes.length / 15_000);
    for (let at = 1; at <= parts; at++) {
      const data = encodeBase64url(bytes.subarray((at - 1) * 15_000, at * 15_000));
      await sylo.done("pay_fulfill", { pay, part: at, parts, size: bytes.length, data });
    }
  };

  beforeAll(async () => {
    test = await startTestBox({ name: "sylo-shopify-check", slot: 30, port: 18_789, udpPort: 52_191, brokerPort: 18_799, pages: NO_PAGES, trusted: true });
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
    "names Shopify at its card field, holds each card session, and the store places the order with the device's card",
    async () => {
      const url = await checkoutUrl(ENV.SHOPIFY_STORE_DOMAIN ?? "", ENV.SHOPIFY_STOREFRONT_TOKEN ?? "", ENV.SHOPIFY_TEST_VARIANT_ID ?? "");
      await sylo.done("open", { url });
      await settle(8000);
      const page = await billingFilled(sylo, await pastThePasswordPage(sylo, url, await sylo.done("observe")));
      // A development store's Bogus gateway approves only its own number; Shopify Payments in test mode, its test cards.
      const device = /button "Test Payment Gateway"|to simulate an approved transaction/.test(page) ? BOGUS_CARD : PERSONS_CARD;
      const place = node(page, "button", "Pay now");
      const { field, currency } = await readCardField(sylo, RUN, place);
      expect(currency).toBe("USD");
      const offer = readBoxPayOffer(await doneOrPage(sylo, "pay_offer", { run: RUN, ...field }));
      expect(offer).toMatchObject({ kind: "recognised", recogniser: "shopify", host: "checkout.pci.shopifyinc.com" });
      const pay = offer?.kind === "recognised" ? offer.pay : "";
      expect(readBoxPayHeld(await doneOrPage(sylo, "pay_start", { pay, ...place }))).toBeDefined();
      const first = await payAsTheDevice(shopify, await part(pay), device);
      // What your Sylo reads of the vault's answer, by the recogniser's token path (the client protocol, rule 754).
      expect(readAnswer(shopify, first.status, new TextEncoder().encode(first.body))).toBe("submitted");
      await fulfil(pay, first);
      // The checkout may ask for the card again (rule 755): its second session is sent the same way.
      const again = await sylo.call("pay_again", { pay });
      if (again.outcome === "done") {
        const second = await payAsTheDevice(shopify, await part(pay), device);
        expect(readAnswer(shopify, second.status, new TextEncoder().encode(second.body))).toBe("submitted");
        await fulfil(pay, second);
      }
      await settle(15_000);
      expect(await sylo.done("observe")).toMatch(/Thank you|Confirmation|Your order is confirmed/);
      await sylo.done("pay_end", { pay });
    },
    STEP_MS,
  );
});
