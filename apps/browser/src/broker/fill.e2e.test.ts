// A fill against Chrome in a real box (the browser-box spec, rules 74 to 83): a login sealed as a phone seals one, to the fill key the box's
// filler made, typed into a sign-in page whose certificate Chrome takes with no error; then every way a call reads the page, the observe a
// hand-back makes included, holds neither the password nor the username, and the page's echo of the password is wiped. A code too, in one
// field or in a group of one-character fields, on a page that moves the focus on as each fills too, and frames the box never fills in. It
// starts one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { readBoxFillOffer } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENABLED, node, Person, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";
import { deviceSeals, type FillContents } from "./fill-device.ts";

const NAME = "sylo-fill-e2e";
const STEP_MS = 90_000;
const RUN = "run-e2e-1";
/** The login the person's phone seals, none of which may come back in a result. */
const PLANTED = { username: "ana@example.com", password: "Tr0ub4dor&3-Planted", code: "482913" };

// The test pages, served over TLS from inside the box: a sign-in form whose page echoes what its password field holds into its words, as some
// pages do; a code's forms, one moving the focus on to the next field as each fills and back on a delete in an empty one; and frames the box
// never fills in: a sandboxed one, and one of srcdoc.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const login = \`<!doctype html><title>Sign in</title>
<form><label>Email <input id="email" type="email" autocomplete="username"></label>
<label>Password <input type="password" id="pw" name="password" autocomplete="current-password"></label>
<button type="button">Sign in</button></form>
<p id="echo"></p>
<script>document.getElementById("pw").addEventListener("input", (event) => {
  document.getElementById("echo").textContent = "You typed " + event.target.value;
  document.title = "Sign in as " + event.target.value;
});</script>\`;
const code = \`<!doctype html><title>Your code</title>
<label>One-time code <input id="otp" autocomplete="one-time-code" inputmode="numeric"></label>
<p id="echo"></p>
<script>document.getElementById("otp").addEventListener("input", (event) => {
  document.getElementById("echo").textContent = "Checking " + event.target.value.split("").join("-");
});</script>\`;
const group = \`<!doctype html><title>Your code</title>
<form><label>Verification code <input id="d1" autocomplete="one-time-code" inputmode="numeric" maxlength="1"></label>
<input id="d2" maxlength="1" aria-label="Digit 2"><input id="d3" maxlength="1" aria-label="Digit 3"><input id="d4" maxlength="1" aria-label="Digit 4">
<input id="d5" maxlength="1" aria-label="Digit 5"><input id="d6" maxlength="1" aria-label="Digit 6">
<button type="button">Verify</button></form>
<p id="echo"></p>
<script>for (const field of document.querySelectorAll("input")) field.addEventListener("input", () => {
  document.getElementById("echo").textContent = "Checking " + Array.from(document.querySelectorAll("input"), (each) => each.value).join("");
});</script>\`;
const advancing = \`<!doctype html><title>Your code</title>
<form><label>Verification code <input id="d1" autocomplete="one-time-code" inputmode="numeric" maxlength="1"></label>
<input id="d2" maxlength="1" aria-label="Digit 2"><input id="d3" maxlength="1" aria-label="Digit 3"><input id="d4" maxlength="1" aria-label="Digit 4">
<input id="d5" maxlength="1" aria-label="Digit 5"><input id="d6" maxlength="1" aria-label="Digit 6">
<button type="button" id="verify">Verify</button></form>
<p id="echo"></p>
<script>const fields = Array.from(document.querySelectorAll("input"));
fields.forEach((field, at) => {
  field.addEventListener("input", () => {
    document.getElementById("echo").textContent = "Checking " + fields.map((each) => each.value).join("");
    if (field.value !== "") (fields[at + 1] ?? document.getElementById("verify")).focus();
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Backspace" && field.value === "" && at > 0) {
      event.preventDefault();
      fields[at - 1].focus();
    }
  });
});</script>\`;
const decoy = \`<!doctype html><title>Sign in</title>
<form><label>Email <input id="email" type="email" autocomplete="username"></label>
<input id="trap" type="text" autocomplete="username" aria-label="Website" style="position:absolute;width:2px;height:2px;clip:rect(0,0,0,0)">
<label>Password <input type="password" id="pw" name="password" autocomplete="current-password"></label>
<button type="button">Sign in</button></form>
<p id="echo"></p>
<script>document.getElementById("trap").addEventListener("input", (event) => {
  document.getElementById("echo").textContent = "Trap typed " + event.target.value;
});</script>\`;
const framed = \`<!doctype html><title>Framed</title>
<iframe src="/login" sandbox="allow-forms allow-same-origin allow-scripts" title="Sandboxed sign in" style="width:500px;height:300px"></iframe>
<iframe srcdoc="<label>Password <input type=password></label>" title="Inline sign in" style="width:500px;height:120px"></iframe>\`;
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = { "/login": login, "/decoy": decoy, "/code": code, "/group": group, "/advancing": advancing, "/framed": framed }[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

function holdsNothingPlanted(text: string): void {
  for (const [what, planted] of Object.entries(PLANTED)) {
    expect(text, what).not.toContain(planted);
  }
  expect(text).not.toMatch(/4\D?8\D?2\D?9\D?1\D?3/);
}

describe.skipIf(!ENABLED)("a fill in a box", () => {
  let test: TestBox;
  let sylo: Sylo;
  let seal: (offer: ReturnType<typeof readBoxFillOffer>, contents: FillContents) => Promise<string>;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 4, port: 18_786, udpPort: 20_215, brokerPort: 18_796, pages: PAGES_SERVER, trusted: true });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    const hello = await sylo.hello;
    expect(hello.minor).toBe(BOX_MINOR);
    expect(hello.ops).toEqual(expect.arrayContaining(["fill_offer", "fill", "fill_end"]));
    seal = await deviceSeals(RUN);
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it("types the username into the visible field before the password, never into a clipped one a page hides between them", async () => {
    const page = await sylo.done("open", { url: `${SHOP}/decoy` });
    const password = node(page, "password", "Password");
    const offer = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...password }));
    expect(offer).toMatchObject({ origin: SHOP, field: "password", username: true });
    const sealed = await seal(offer, { kind: "login", username: PLANTED.username, password: PLANTED.password });
    expect(JSON.parse(await sylo.done("fill", { fill: String(offer?.fill), sealed }))).toEqual({ filled: 2 });
    const seen = await sylo.done("observe");
    holdsNothingPlanted(seen);
    expect(seen).toMatch(/e\d+ textbox "Email" \[(focused, )?filled(, fills-[a-z]+)?\]/);
    // the clipped field never took the username, so the page's echo of it never ran
    expect(seen).not.toContain("Trap typed");
  }, 60_000);

  it(
    "types a login sealed to the box's fill key, and no observation, --find, wait --text or hand-back's observe holds it",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/login` });
      const password = node(page, "password", "Password");
      expect(await sylo.call("type", { ...password, text: "guess" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      const offer = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...password }));
      expect(offer).toMatchObject({ origin: SHOP, top: SHOP, field: "password", username: true });
      const sealed = await seal(offer, { kind: "login", username: PLANTED.username, password: PLANTED.password });
      expect(JSON.parse(await sylo.done("fill", { fill: String(offer?.fill), sealed }))).toEqual({ filled: 2 });

      const seen = await sylo.done("observe");
      holdsNothingPlanted(seen);
      expect(seen).toMatch(/e\d+ textbox "Email" \[(focused, )?filled(, fills-[a-z]+)?\]/);
      expect(seen).toMatch(/e\d+ password "Password" \[(focused, )?filled(, fills-password)?\]/);
      // The page echoed the password into its words and its title: the box wiped it before the result left.
      expect(seen).toContain('Page: "Sign in as [secret]"');
      expect(seen).toContain('text "You typed [secret]"');
      for (const find of [PLANTED.password.slice(0, 9), PLANTED.username]) {
        expect((await sylo.done("observe", { find })).split("\n").at(-1), find).toBe("  (nothing on the page holds that)");
      }
      expect((await sylo.done("wait", { seconds: 2, text: PLANTED.password.slice(0, 9) })).split("\n")[0]).toMatch(/the page doesn't hold/);
      // No call types into what a fill typed into, the username's field included.
      expect(await sylo.call("type", { ...node(seen, "textbox", "Email"), text: "x" })).toMatchObject({ code: "secret_field" });

      const person = await Person.join(sylo, test.box);
      try {
        await person.holding(async () => undefined);
        holdsNothingPlanted(await sylo.done("observe"));
      } finally {
        await person.leave();
      }
      // The pending fill was used: the same seal again finds none.
      expect(await sylo.call("fill", { fill: String(offer?.fill), sealed })).toMatchObject({ outcome: "refused", code: "not_found" });
    },
    STEP_MS,
  );

  it(
    "types a code into a code's field and wipes it from the page's words in any grouping",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/code` });
      await sylo.done("click", node(page, "textbox", "One-time code"));
      const offer = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN }));
      expect(offer).toMatchObject({ field: "code", username: false });
      const sealed = await seal(offer, { kind: "code", code: PLANTED.code });
      expect(JSON.parse(await sylo.done("fill", { fill: String(offer?.fill), sealed }))).toEqual({ filled: 1 });
      const seen = await sylo.done("observe");
      holdsNothingPlanted(seen);
      expect(seen).toContain('text "Checking [secret]"');
    },
    STEP_MS,
  );

  it(
    "shuts a group of one-character fields, types a code into it one character a field, and refuses a code of another length",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/group` });
      expect(await sylo.call("type", { ...node(page, "textbox", "Digit 3"), text: "4" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      const field = node(page, "textbox", "Verification code");
      const first = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...field }));
      expect(first).toMatchObject({ field: "code", username: false, parts: 6 });
      const short = await seal(first, { kind: "code", code: "48291" });
      expect(await sylo.call("fill", { fill: String(first?.fill), sealed: short })).toMatchObject({ outcome: "refused", code: "code_parts" });
      const offer = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...field }));
      const sealed = await seal(offer, { kind: "code", code: "482 913" });
      expect(JSON.parse(await sylo.done("fill", { fill: String(offer?.fill), sealed }))).toEqual({ filled: 6 });
      const seen = await sylo.done("observe");
      holdsNothingPlanted(seen);
      expect(seen).toContain('text "Checking [secret]"');
      expect(seen).toMatch(/e\d+ textbox "Digit 6" \[(focused, )?filled(, fills-[a-z]+)?\]/);
    },
    STEP_MS,
  );

  it(
    "offers a whole group for the field of no kind the model typed into, and types it on a page that moves the focus on as each fills",
    async () => {
      const page = await sylo.done("open", { url: `${SHOP}/advancing` });
      const third = node(page, "textbox", "Digit 3");
      expect(await sylo.call("type", { ...third, text: "4" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      const offer = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...third }));
      expect(offer).toMatchObject({ field: "code", username: false, parts: 6 });
      const sealed = await seal(offer, { kind: "code", code: PLANTED.code });
      expect(JSON.parse(await sylo.done("fill", { fill: String(offer?.fill), sealed }))).toEqual({ filled: 6 });
      const seen = await sylo.done("observe");
      holdsNothingPlanted(seen);
      expect(seen).toContain('text "Checking [secret]"');
      expect(seen).toMatch(/e\d+ textbox "Digit 6" \[(focused, )?filled(, fills-[a-z]+)?\]/);
      // The page moved the focus off the last field, as such pages do.
      expect(seen).toMatch(/e\d+ button "Verify" \[focused/);
    },
    STEP_MS,
  );

  it(
    "offers no field in a sandboxed frame or a frame of srcdoc, and refuses a seal made for another fill",
    async () => {
      const framed = await sylo.done("open", { url: `${SHOP}/framed` });
      const passwords = framed.split("\n").filter((line) => / password "Password"/.test(line));
      expect(passwords).toHaveLength(2);
      for (const line of passwords) {
        const [, ref] = line.match(/(e\d+) password/) ?? [];
        expect(await sylo.call("fill_offer", { run: RUN, ref: String(ref), role: "password", name: "Password" }), line).toMatchObject({
          outcome: "refused",
          code: "unsafe_frame",
        });
      }
      const login = await sylo.done("open", { url: `${SHOP}/login` });
      const first = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...node(login, "password", "Password") }));
      const second = readBoxFillOffer(await sylo.done("fill_offer", { run: RUN, ...node(login, "password", "Password") }));
      const forFirst = await seal(first, { kind: "login", password: PLANTED.password });
      expect(await sylo.call("fill", { fill: String(second?.fill), sealed: forFirst })).toMatchObject({ outcome: "refused", code: "bad_seal" });
      expect(JSON.parse(await sylo.done("fill_end", { run: RUN }))).toEqual({ run: RUN, ended: true });
    },
    STEP_MS,
  );
});
