// The broker against Chrome in a real box, on a local test page: every op, the observation, the logins' round trip, the views, and a dropped
// connection that gets its result again by callId with nothing run twice. It starts one box in local Docker from the built image, so it runs
// only when asked: SYLO_BOX_TEST=1 (and `pnpm --filter @sylo/browser box build` first).

import { boxOps } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StartedBox } from "../box.ts";
import { ENABLED, node, observed, PAY, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-broker-e2e";
const PAGES = SHOP;
const STEP_MS = 60_000;

// The test pages, served over TLS from inside the box with a certificate made there; Chrome takes it as a test box's flag lets it.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const shop = \`<!doctype html><title>Test shop</title>
<h1>Test shop</h1>
<p>Card 4111 1111 1111 1111 on file</p>
<a href="/form">Search form</a>
<a href="/form" target="_blank">Search in a new tab</a>
<label>Full name <input id="name"></label>
<label>Password <input type="password" id="pw"></label>
<label>Colour <select id="colour"><option>Red</option><option value="b">Blue</option></select></label>
<label><input type="checkbox" id="terms"> Terms</label>
<button id="toggle" onclick="this.textContent = 'Now off'">Now on</button>
<button id="gone" onclick="this.remove()">Remove me</button>
<div style="position:relative"><button id="under">Under cover</button><div style="position:absolute;inset:0;background:#fff"></div></div>
<style>
#own, #inner { position: relative; display: block; width: 200px; height: 40px; }
#own::after { content: ""; position: absolute; inset: 0; }
#inner i::before { content: ""; display: block; width: 200px; height: 40px; }
#shade::after { content: ""; position: absolute; inset: 0; background: #fff; }
</style>
<button id="own" onclick="this.textContent = 'Own pseudo pressed'">Own pseudo</button>
<button id="inner" onclick="this.lastChild.textContent = 'Icon pseudo pressed'"><i></i><span>Icon pseudo</span></button>
<div id="shade" style="position:relative"><button id="behind">Behind a pseudo</button></div>
<iframe src="/frame" title="Inner"></iframe>
<p id="late"></p>
<div style="height:3000px"></div>
<button id="far">Far below</button>
<script>setTimeout(() => { document.getElementById("late").textContent = "Ready now"; }, 1500);</script>\`;
const form = '<!doctype html><title>Search</title><form action="/found"><label>Search <input type="search" name="q"></label></form>';
const found = '<!doctype html><title>Found</title><p>Found it</p>';
const frame = '<!doctype html><title>Inner</title><button>Inside the frame</button>';
// A payment form on another site, which Chrome runs in a process of its own.
const cross = '<!doctype html><title>Checkout</title><h1>Checkout</h1><div style="height:180px"></div><iframe src="${PAY}/payment" title="Payment" style="width:420px;height:220px;border:0"></iframe>';
const payment = '<!doctype html><title>Payment</title><div style="height:40px"></div><label>Card holder <input id="holder"></label> <button data-done="Code applied" onclick="this.textContent = this.dataset.done">Apply code</button>';
const setLogin = '<!doctype html><title>Signed in</title><script>localStorage.setItem("kept", "yes")</script><p>Signed in</p>';
function whoami(req) {
  const signed = /(^|; )session=ana/.test(req.headers.cookie ?? "") ? "Signed in as ana" : "Not signed in";
  return '<!doctype html><title>Who</title><p>' + signed + '</p><p id="kept"></p><script>document.getElementById("kept").textContent = "Stored: " + (localStorage.getItem("kept") ?? "nothing")</script>';
}
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const path = new URL(req.url, "https://localhost").pathname;
  const headers = { "content-type": "text/html; charset=utf-8" };
  if (path === "/set-login") headers["set-cookie"] = "session=ana; Secure; HttpOnly; Path=/";
  const body = { "/": shop, "/form": form, "/found": found, "/frame": frame, "/cross": cross, "/payment": payment, "/set-login": setLogin, "/whoami": whoami(req) }[path];
  res.writeHead(body === undefined ? 404 : 200, headers).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("the broker in a box", () => {
  let test: TestBox;
  let box: StartedBox;
  let sylo: Sylo;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 0, port: 18_781, udpPort: 20_201, brokerPort: 18_791, pages: PAGES_SERVER });
    box = test.box;
    sylo = new Sylo(box.brokerUrl, box.secret, 0);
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
    "says hello for its start and reports its health, its sandbox on",
    async () => {
      expect((await sylo.hello).start).toBe(box.start);
      // Every op of the box's minor, the fills' included: the image carries the crypto core for its filler.
      expect((await sylo.hello).ops).toEqual([...boxOps]);
      expect(JSON.parse(await sylo.done("health"))).toMatchObject({ sandbox: true, logins: false, tabs: 1, views: 0, control: "sylo" });
      expect(observed(await sylo.done("observe"))).toMatchObject({ title: "", url: "about:blank", tabs: [{ tab: "t1", current: true }] });
    },
    STEP_MS,
  );

  it(
    "opens a page and acts on its nodes by ref, role and name, with what the page shows masked",
    async () => {
      const opened = await sylo.done("open", { url: `${PAGES}/` });
      expect(opened.split("\n")[0]).toBe(`Opened ${PAGES}/. The site answered HTTP 200.`);
      expect(observed(opened)).toMatchObject({ title: "Test shop", url: `${PAGES}/` });
      expect(opened).toContain('text "Card [card number] on file"');
      expect(opened).toContain('button "Inside the frame"');

      const name = node(opened, "textbox", "Full name");
      expect(await sylo.done("type", { ...name, text: "Ana" })).toMatch(new RegExp(`^Typed 3 characters into ${name.ref}\\.`));
      const cleared = await sylo.done("type", { ...name, text: "Ana López", clear: true });
      expect(cleared.split("\n")[0]).toBe(`Cleared ${name.ref} and typed 9 characters.`);
      expect(cleared).toContain(`${name.ref} textbox "Full name" = "Ana López"`);

      // A password field is the person's to fill: the box takes no text into it (secret.e2e.test.ts has the rest).
      const pw = node(opened, "password", "Password");
      expect(await sylo.call("type", { ...pw, text: "hunter2" })).toMatchObject({ outcome: "refused", code: "secret_field" });

      const colour = node(opened, "combobox", "Colour");
      const selected = await sylo.done("select", { ...colour, option: "Blue" });
      expect(selected.split("\n")[0]).toBe(`Selected "Blue" in ${colour.ref}.`);
      expect(selected).toContain(`${colour.ref} combobox "Colour" = "Blue"`);
      expect(await sylo.call("select", { ...colour, option: "Green" })).toMatchObject({ outcome: "refused", code: "not_found" });

      const terms = node(opened, "checkbox", "Terms");
      expect(await sylo.done("click", terms)).toContain(`${terms.ref} checkbox "Terms" [focused, checked]`);
    },
    STEP_MS,
  );

  it(
    "refuses a changed node, a ref no longer on the page, a node of the wrong kind and one under cover, before anything happens",
    async () => {
      const page = await sylo.done("observe");
      const toggle = node(page, "button", "Now on");
      await sylo.done("click", toggle);
      expect(await sylo.call("click", toggle)).toMatchObject({ outcome: "refused", code: "changed" });
      const gone = node(page, "button", "Remove me");
      await sylo.done("click", gone);
      expect(await sylo.call("click", gone)).toMatchObject({ outcome: "refused", code: "stale_ref" });
      expect(await sylo.call("type", { ...node(page, "button", "Now"), name: "Now off", text: "x" })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
      expect(await sylo.call("click", node(page, "button", "Under cover"))).toMatchObject({ outcome: "refused", code: "obscured" });
      // another element's pseudo-element on top is cover too, as any other element on top is
      expect(await sylo.call("click", node(page, "button", "Behind a pseudo"))).toMatchObject({ outcome: "refused", code: "obscured" });
      expect(await sylo.call("open", { url: "http://shop.example.com:8443/" })).toMatchObject({ outcome: "refused", code: "invalid_args" });
    },
    STEP_MS,
  );

  it(
    "presses a control whose middle is its own pseudo-element, or its icon's, as a link stretched over a card is",
    async () => {
      const page = await sylo.done("observe");
      expect(await sylo.done("click", node(page, "button", "Own pseudo"))).toContain('"Own pseudo pressed"');
      expect(await sylo.done("click", node(page, "button", "Icon pseudo"))).toContain("Icon pseudo pressed");
    },
    STEP_MS,
  );

  it(
    "scrolls, finds, waits for text, and reports a page that couldn't be reached",
    async () => {
      expect((await sylo.done("scroll", { direction: "down", amount: 2 })).split("\n")[0]).toBe("Scrolled down 2 screens.");
      const page = await sylo.done("observe", { find: "far" });
      const far = node(page, "button", "Far below");
      expect((await sylo.done("scroll", far)).split("\n")[0]).toBe(`Scrolled ${far.ref} into view.`);
      expect((await sylo.done("observe", { find: "zzz" })).split("\n").at(-1)).toBe("  (nothing on the page holds that)");
      const waited = await sylo.done("wait", { seconds: 5, text: "ready now" });
      expect(waited.split("\n")[0]).toMatch(/^Waited \d s: the page holds "ready now"\.$/);
      expect(await sylo.call("open", { url: "https://nowhere.example.invalid/" })).toMatchObject({ outcome: "failed", code: "load_failed", detail: "dns" });
    },
    STEP_MS,
  );

  it(
    "presses keys, goes back, and keeps tabs numbered, a tab a link opens becoming the current one",
    async () => {
      await sylo.done("open", { url: `${PAGES}/form` });
      const search = node(await sylo.done("observe"), "searchbox", "Search");
      await sylo.done("type", { ...search, text: "shoes" });
      const pressed = await sylo.done("press", { keys: "enter", ...search });
      expect(pressed.split("\n")[0]).toBe(`Pressed enter on ${search.ref}.`);
      expect(observed(pressed).url).toBe(`${PAGES}/found?q=shoes`);
      expect((await sylo.done("back")).split("\n")[0]).toBe("Went back. The site answered HTTP 200.");
      expect(observed(await sylo.done("press", { keys: "tab", times: 2 })).action).toBe("Pressed tab 2 times.");

      const shop = await sylo.done("open", { url: `${PAGES}/` });
      const clicked = await sylo.done("click", node(shop, "link", "new tab"));
      expect(clicked.split("\n")[0]).toMatch(/^Clicked e\d+\. It opened t2\.$/);
      expect(observed(clicked)).toMatchObject({
        url: `${PAGES}/form`,
        tabs: [
          { tab: "t1", current: false },
          { tab: "t2", current: true },
        ],
      });
      expect((await sylo.done("tabs_new", { url: `${PAGES}/found` })).split("\n")[0]).toBe(`Opened ${PAGES}/found in new tab t3. The site answered HTTP 200.`);
      expect(await sylo.done("tabs_list")).toBe(`Tabs:\n  t1 "Test shop" ${PAGES}/\n  t2 "Search" ${PAGES}/form\n  t3 (this one) "Found" ${PAGES}/found`);
      expect(observed(await sylo.done("tabs_switch", { tab: "t1" })).title).toBe("Test shop");
      expect((await sylo.done("tabs_close", { tab: "t3" })).split("\n")[0]).toBe("Closed t3.");
      expect(await sylo.call("tabs_switch", { tab: "t3" })).toMatchObject({ outcome: "refused", code: "not_found" });
      await sylo.done("tabs_close", { tab: "t2" });
    },
    STEP_MS,
  );

  it(
    "reads a cross-site frame's nodes in place of its frame, and acts on them through the frame's own process",
    async () => {
      const page = await sylo.done("open", { url: `${PAGES}/cross` });
      expect(page).toContain('heading 1 "Checkout"');
      expect(page).toContain('button "Apply code"');
      const holder = node(page, "textbox", "Card holder");
      expect(await sylo.done("type", { ...holder, text: "Ana" })).toContain(`${holder.ref} textbox "Card holder" = "Ana"`);
      const apply = node(page, "button", "Apply code");
      const clicked = await sylo.done("click", apply);
      expect(clicked.split("\n")[0]).toBe(`Clicked ${apply.ref}.`);
      expect(clicked).toContain('button "Code applied"');
      expect(await sylo.call("click", apply)).toMatchObject({ outcome: "refused", code: "changed" });
    },
    STEP_MS,
  );

  it(
    "sends a result again after a dropped connection, by callId, with nothing run twice",
    async () => {
      const page = await sylo.done("open", { url: `${PAGES}/form` });
      const search = node(page, "searchbox", "Search");
      sylo.send("again-1", "type", { ...search, text: "x" });
      sylo.close();
      sylo = new Sylo(box.brokerUrl, box.secret, 0);
      await sylo.hello;
      const resent = await sylo.result("again-1");
      expect(resent).toMatchObject({ outcome: "done" });
      sylo.send("again-1", "type", { ...search, text: "x" });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(sylo.results("again-1")).toHaveLength(2);
      expect(await sylo.done("observe", { find: "search" })).toContain(`${search.ref} searchbox "Search" = "x"`);
    },
    STEP_MS,
  );

  it(
    "saves the logins, takes them in parts, and loads them into a fresh profile, which numbers tabs and refs from the start",
    async () => {
      await sylo.done("open", { url: `${PAGES}/set-login` });
      const saved = JSON.parse(await sylo.done("logins_save")) as { snapshot: string; size: number; parts: number; format: string };
      expect(saved.format).toBe("chrome-logins-1");
      const parts: string[] = [];
      for (let part = 1; part <= saved.parts; part++) {
        parts.push(await sylo.done("logins_part", { snapshot: saved.snapshot, part }));
      }
      expect(await sylo.call("logins_part", { snapshot: saved.snapshot, part: saved.parts + 1 })).toMatchObject({ outcome: "refused", code: "not_found" });
      const load = (part: number, data: string) => ({ part, parts: saved.parts, size: saved.size, format: saved.format, data });
      for (let part = 1; part < saved.parts; part++) {
        expect(JSON.parse(await sylo.done("logins_load", load(part, parts[part - 1] ?? "")))).toEqual({ part, parts: saved.parts });
      }
      expect(JSON.parse(await sylo.done("logins_load", load(saved.parts, parts.at(-1) ?? "")))).toEqual({ loaded: saved.size });
      expect(JSON.parse(await sylo.done("health"))).toMatchObject({ logins: true, tabs: 1 });
      const who = await sylo.done("open", { url: `${PAGES}/whoami` });
      expect(observed(who).tabs).toEqual([{ tab: "t1", current: true }]);
      expect(who).toContain('text "Signed in as ana"');
      expect(who).toContain('text "Stored: yes"');
      expect(who).not.toContain("session=");
      const bad = Buffer.from("not an archive").toString("base64url");
      expect(await sylo.call("logins_load", { part: 1, parts: 1, size: 14, format: "chrome-logins-1", data: bad })).toMatchObject({
        outcome: "refused",
        code: "bad_archive",
      });
      expect(await sylo.call("logins_load", { part: 1, parts: 1, size: 14, format: "other-1", data: bad })).toMatchObject({
        code: "bad_archive",
        detail: "format",
      });
    },
    STEP_MS,
  );

  it(
    "opens a view on neko through the relay, gives the person control, and refuses page ops while they hold it",
    async () => {
      expect(await sylo.call("view_open", { view: "v1" })).toMatchObject({ outcome: "refused", code: "no_relay" });
      // biome-ignore lint/security/noSecrets: a made-up relay credential, the test's own.
      const relay = { urls: ["turn:turn.example.com:3478?transport=udp"], username: "box-user", credential: "box-credential" };
      // turn.example.com has no relay behind it: the box's reach of it is measured and answers nothing
      expect(JSON.parse(await sylo.done("relay_set", relay))).toEqual({ relay: true, reach: { udp: null, tls: null } });
      // the answer names the window the view is on (the home window; its number depends on how often Chrome started)
      expect(JSON.parse(await sylo.done("view_open", { view: "v1" }))).toEqual({ view: "v1", window: expect.stringMatching(/^w\d+$/) });
      expect(await sylo.call("view_open", { view: "v1" })).toMatchObject({ code: "exists" });
      expect(await sylo.call("relay_set", relay)).toMatchObject({ code: "busy" });

      const view = new WebSocket(box.brokerUrl.replace("/sylo", "/sylo/view/v1"), {
        protocols: ["sylo.box"],
        headers: { authorization: `Bearer ${box.secret}` },
      });
      const first = await new Promise<string>((resolve, reject) => {
        view.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
        view.addEventListener("close", () => reject(new Error("the view's connection closed")), { once: true });
      });
      expect(JSON.parse(first)).toHaveProperty("event");
      expect(first).not.toContain("box-credential");

      expect(JSON.parse(await sylo.done("view_control", { view: "v1", control: "person" }))).toEqual({ view: "v1", control: "person", holder: "v1" });
      expect(await sylo.call("back")).toMatchObject({ outcome: "refused", code: "person_active" });
      expect(observed(await sylo.done("observe")).url).toBe(`${PAGES}/whoami`);
      expect(JSON.parse(await sylo.done("health"))).toMatchObject({ views: 1, control: "person" });
      expect(JSON.parse(await sylo.done("view_control", { view: "v1", control: "sylo" }))).toEqual({ view: "v1", control: "sylo", holder: null });
      expect(JSON.parse(await sylo.done("view_close", { view: "v1" }))).toEqual({ view: "v1", closed: true, holder: null });
      expect(await sylo.call("view_close", { view: "v1" })).toMatchObject({ code: "not_found" });
      view.close();
    },
    STEP_MS,
  );
});
