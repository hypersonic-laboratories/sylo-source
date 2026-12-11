// The canary for secret-class fields (the browser-box spec, rules 67 to 72) against Chrome in a real box: a sign-in form and a card form
// whose card fields are in a cross-site frame, filled by the person's own hands (keys through a view, as neko takes them from the live
// view, never a call), then every way a call reads the page: observe, --find, wait --text, the observe the hand-back makes after a
// take-over, and a read. No planted value comes back. It starts one box in local Docker from the built image, so it runs only when asked:
// SYLO_BOX_TEST=1 (build first).
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { readObservation } from "@sylo/protocol/box/observation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENABLED, KEY, node, PAY, Person, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-secret-e2e";
const PAGES = SHOP;
const STEP_MS = 90_000;
/** What the person types, none of which may come back in a result. */
const PLANTED = { phrase: "hunter2-Planted", code: "482913", part: "4242", card: "4111 1111 1111 1111", expiry: "08 / 28", cvc: "731" };

function holdsNothingPlanted(text: string): void {
  expect(readObservation(text).ok).toBe(true);
  for (const [what, planted] of Object.entries(PLANTED)) {
    expect(text, what).not.toContain(planted);
  }
  expect(text).not.toContain("•");
}

// The test pages, served over TLS from inside the box; the card's fields come from another site, which Chrome runs in a process of its own.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const login = \`<!doctype html><title>Sign in</title>
<label>Email <input id="email" autocomplete="username"></label>
<label>Password <input type="password" id="pw" name="password"></label>
<button onclick="const f = document.getElementById('pw'); f.type = f.type === 'password' ? 'text' : 'password'">Show password</button>
<label>One-time code <input id="otp" autocomplete="one-time-code" inputmode="numeric"></label>
<label>Promo code <input id="promo"></label>
<button>Sign in</button>\`;
const card = \`<!doctype html><title>Pay</title><h1>Pay</h1>
<label>Card holder <input id="holder"></label>
<fieldset><legend>Card number</legend><input name="cardnumber1" maxlength="4" aria-label="Card number, digits 1 to 4"><input name="cardnumber2" maxlength="4"><input name="cardnumber3" maxlength="4"><input name="cardnumber4" maxlength="4"></fieldset>
<iframe src="${PAY}/stripe" title="Secure card payment" style="width:520px;height:220px;border:0"></iframe>\`;
const stripe = \`<!doctype html><title>Card</title>
<input name="cardnumber" autocomplete="cc-number" aria-label="Credit or debit card number" placeholder="Card number">
<input name="exp-date" autocomplete="cc-exp" aria-label="Credit or debit card expiration date" placeholder="MM / YY">
<input name="cvc" autocomplete="cc-csc" aria-label="Credit or debit card CVC/CVV" placeholder="CVC">
<input id="zip" name="postal" autocomplete="postal-code" aria-label="ZIP" placeholder="ZIP">\`;
const values = \`<!doctype html><title>Values</title><p>Your details</p>
<input id="a" value="${PLANTED.phrase}"><input id="b"><textarea id="c"></textarea>
<script>document.getElementById("b").value = "${PLANTED.code}"; document.getElementById("c").value = "${PLANTED.cvc}";</script>\`;
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = { "/login": login, "/card": card, "/stripe": stripe, "/values": values }[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("secret-class fields in a box", () => {
  let test: TestBox;
  let sylo: Sylo;
  let person: Person;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 1, port: 18_783, udpPort: 20_212, brokerPort: 18_793, pages: PAGES_SERVER });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    expect((await sylo.hello).minor).toBe(BOX_MINOR);
    person = await Person.join(sylo, test.box);
  }, 180_000);

  afterAll(async () => {
    try {
      await person.leave();
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "never writes what the person typed into a sign-in form, a show-password toggle included, nor matches it, nor takes the model's text",
    async () => {
      const opened = await sylo.done("open", { url: `${PAGES}/login` });
      // The person taps the page, your Sylo puts the focus in the form as a hand-over does, and the person types and tabs from field to field.
      await person.tapThePage();
      await sylo.done("click", node(opened, "textbox", "Email"));
      await person.holding(async () => {
        await person.type("ana@example.com");
        await person.press(KEY.tab);
        await person.type(PLANTED.phrase);
        await person.press(KEY.tab);
        await person.press(KEY.tab);
        await person.type(PLANTED.code);
      });
      const seen = await sylo.done("observe");
      holdsNothingPlanted(seen);
      expect(seen).toContain('textbox "Email" = "ana@example.com"');
      expect(seen).toMatch(/e\d+ password "Password" \[filled(, fills-password)?\]/);
      expect(seen).toMatch(/e\d+ textbox "One-time code" \[(focused, )?filled(, fills-code)?\]/);

      const toggled = await sylo.done("click", node(opened, "button", "Show password"));
      holdsNothingPlanted(toggled);
      expect(toggled).toMatch(/e\d+ textbox "Password" \[filled(, fills-[a-z]+)?\]/);
      for (const find of [PLANTED.phrase.slice(0, 7), PLANTED.code]) {
        expect((await sylo.done("observe", { find })).split("\n").at(-1), find).toBe("  (nothing on the page holds that)");
      }
      expect((await sylo.done("wait", { seconds: 2, text: PLANTED.code })).split("\n")[0]).toMatch(/the page doesn't hold/);

      const password = node(toggled, "textbox", "Password");
      expect(await sylo.call("type", { ...password, text: "guess" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      expect(await sylo.call("press", { keys: "a", ...password })).toMatchObject({ outcome: "refused", code: "secret_field" });
      await sylo.done("click", node(toggled, "textbox", "One-time code"));
      expect(await sylo.call("press", { keys: "1" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      expect(await sylo.call("press", { keys: "ctrl+v" })).toMatchObject({ outcome: "refused", code: "clipboard" });
      expect((await sylo.done("press", { keys: "tab" })).split("\n")[0]).toBe("Pressed tab. Outcome: no change.");
      holdsNothingPlanted(await sylo.done("observe"));
    },
    STEP_MS,
  );

  it(
    "never writes a card the person typed, split over four fields or in a cross-site frame, and refuses keys with the focus there",
    async () => {
      const card = await sylo.done("open", { url: `${PAGES}/card` });
      await person.tapThePage();
      await sylo.done("click", node(card, "textbox", "Card holder"));
      await person.holding(async () => {
        await person.type("Ana Lopez");
        for (let part = 1; part <= 4; part++) {
          await person.press(KEY.tab);
          await person.type(PLANTED.part);
        }
        for (const typed of [PLANTED.card, PLANTED.expiry, PLANTED.cvc, "94107"]) {
          await person.press(KEY.tab);
          await person.type(typed);
        }
      });
      const seen = await sylo.done("observe");
      holdsNothingPlanted(seen);
      expect(seen).toContain('textbox "Card holder" = "Ana Lopez"');
      expect(seen).toMatch(/e\d+ textbox "Credit or debit card CVC\/CVV" \[filled(, fills-[a-z]+)?\]/);
      expect(seen).toContain('textbox "ZIP" = "94107"');
      await sylo.done("click", node(seen, "textbox", "CVC"));
      expect(await sylo.call("press", { keys: "9" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      await sylo.done("click", node(seen, "textbox", "ZIP"));
      expect((await sylo.done("press", { keys: "backspace" })).split("\n")[0]).toBe("Pressed backspace. Outcome: no change.");
    },
    STEP_MS,
  );

  it(
    "never writes what the person typed while they held the browser in the observe the hand-back makes",
    async () => {
      const login = await sylo.done("open", { url: `${PAGES}/login` });
      await person.tapThePage();
      await sylo.done("click", node(login, "password", "Password"));
      await person.holding(async () => {
        await person.type(PLANTED.phrase);
        await person.press(KEY.tab);
        await person.press(KEY.tab);
        await person.type(PLANTED.code);
      });
      holdsNothingPlanted(await sylo.done("observe"));
    },
    STEP_MS,
  );

  it(
    "reads a page's text without what its fields hold",
    async () => {
      const read = JSON.parse(await sylo.done("read", { url: `${PAGES}/values` })) as { text: string };
      expect(read.text).toContain("Your details");
      for (const planted of [PLANTED.phrase, PLANTED.code, PLANTED.cvc]) {
        expect(read.text).not.toContain(planted);
      }
    },
    STEP_MS,
  );
});
