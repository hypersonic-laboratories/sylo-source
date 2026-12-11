// `read` against Chrome in a real box, on local test pages: a page that draws its text with scripts read whole, in a context of its own that
// never sees the logins of the tabs and keeps nothing, never a tab, and in a target no window shows while a view is open. It starts one box
// in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1 (and `pnpm --filter @sylo/browser box build` first).
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { readObservation } from "@sylo/protocol/box/observation";
import { type BoxRead, readBoxRead } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENABLED, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-read-e2e";
const PAGES = SHOP;
const STEP_MS = 60_000;

async function readPage(sylo: Sylo, url: string): Promise<BoxRead> {
  const text = await sylo.done("read", { url });
  const read = readBoxRead(text);
  if (read === undefined) {
    throw new Error(`not a read's result:\n${text}`);
  }
  return read;
}

// The test pages, served over TLS from inside the box. `/app` is a shell its scripts fill: a timer writes the title, the heading and a
// table, a frame callback and an intersection observer add a line each, and a fetch adds the last a second later.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const app = \`<!doctype html><title>Loading</title><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div>
<script>
setTimeout(() => {
  document.title = "Hedgehog facts";
  document.getElementById("root").innerHTML = "<h1>Hedgehog facts</h1><p>Hedgehogs eat beetles.</p><table><tr><td>Weight</td><td>800 g</td></tr></table><p style='display:none'>Hidden words</p>";
}, 300);
requestAnimationFrame(() => { const p = document.createElement("p"); p.textContent = "Drawn on a frame."; document.body.append(p); });
new IntersectionObserver((seen) => {
  if (seen.some((entry) => entry.isIntersecting)) { const p = document.createElement("p"); p.textContent = "Seen on the screen."; document.body.append(p); }
}).observe(document.getElementById("root"));
fetch("/data").then((r) => r.json()).then((d) => { const p = document.createElement("p"); p.textContent = "Fetched: " + d.fact + " Card 4111 1111 1111 1111"; document.body.append(p); });
</script>\`;
const plain = '<!doctype html><title>Plain</title><p>A page of the tab.</p>';
const setLogin = '<!doctype html><title>Signed in</title><script>localStorage.setItem("kept", "yes")</script><p>Signed in</p>';
function whoami(req) {
  const cookies = req.headers.cookie ?? "";
  const signed = /(^|; )session=ana/.test(cookies) ? "Signed in as ana" : "Not signed in";
  const other = /(^|; )other=1/.test(cookies) ? "Other cookie: yes" : "Other cookie: no";
  return '<!doctype html><title>Who</title><p>' + signed + '</p><p>' + other + '</p><p id="kept"></p><script>document.getElementById("kept").textContent = "Stored: " + (localStorage.getItem("kept") ?? "nothing")</script>';
}
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const path = new URL(req.url, "https://shop.example.com").pathname;
  if (path === "/data") {
    setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end('{"fact":"They roll into a ball."}'), 1000);
    return;
  }
  const headers = { "content-type": "text/html; charset=utf-8" };
  if (path === "/set-login") headers["set-cookie"] = "session=ana; Secure; HttpOnly; Path=/";
  if (path === "/set-other") headers["set-cookie"] = "other=1; Secure; Path=/";
  const body = { "/app": app, "/plain": plain, "/set-login": setLogin, "/set-other": plain, "/whoami": whoami(req) }[path];
  res.writeHead(body === undefined ? 404 : 200, headers).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("a read in a box", () => {
  let test: TestBox;
  let sylo: Sylo;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 2, port: 18_782, udpPort: 20_202, brokerPort: 18_792, pages: PAGES_SERVER });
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
    "says it reads, at the box's minor",
    async () => {
      const hello = await sylo.hello;
      expect(hello.minor).toBe(BOX_MINOR);
      expect(hello.ops).toContain("read");
    },
    STEP_MS,
  );

  it(
    "reads a page its scripts draw, whole and masked, and leaves the tabs as they were",
    async () => {
      await sylo.done("open", { url: `${PAGES}/plain` });
      const page = await readPage(sylo, `${PAGES}/app`);
      expect(page).toMatchObject({ title: "Hedgehog facts", url: `${PAGES}/app`, more: 0 });
      expect(page.text.split("\n")).toEqual([
        "Hedgehog facts",
        "Hedgehogs eat beetles.",
        "Weight | 800 g",
        "Drawn on a frame.",
        "Seen on the screen.",
        "Fetched: They roll into a ball. Card [card number]",
      ]);
      const after = readObservation(await sylo.done("observe"));
      expect(after.ok && after.observation).toMatchObject({ title: "Plain", url: `${PAGES}/plain`, tabs: [{ tab: "t1", current: true }] });
      expect(JSON.parse(await sylo.done("health"))).toMatchObject({ tabs: 1, views: 0 });
    },
    STEP_MS,
  );

  it(
    "never sees the tabs' logins, and keeps nothing a page it read set",
    async () => {
      await sylo.done("open", { url: `${PAGES}/set-login` });
      expect(await sylo.done("open", { url: `${PAGES}/whoami` })).toContain('text "Signed in as ana"');
      const read = await readPage(sylo, `${PAGES}/whoami`);
      expect(read.text).toContain("Not signed in");
      expect(read.text).toContain("Stored: nothing");
      await readPage(sylo, `${PAGES}/set-other`);
      const tab = await sylo.done("open", { url: `${PAGES}/whoami` });
      expect(tab).toContain('text "Signed in as ana"');
      expect(tab).toContain('text "Other cookie: no"');
    },
    STEP_MS,
  );

  it(
    "reads in a target no window shows while a view is open, the person's control included, where nothing waits on a frame",
    async () => {
      // biome-ignore lint/security/noSecrets: a made-up relay credential, the test's own.
      const relay = { urls: ["turn:turn.example.com:3478?transport=udp"], username: "box-user", credential: "box-credential" };
      await sylo.done("relay_set", relay);
      await sylo.done("view_open", { view: "v1" });
      await sylo.done("view_control", { view: "v1", control: "person" });
      const page = await readPage(sylo, `${PAGES}/app`);
      expect(page.text).toContain("Hedgehogs eat beetles.");
      expect(page.text).toContain("Fetched: They roll into a ball.");
      expect(page.text).not.toContain("Drawn on a frame.");
      expect(JSON.parse(await sylo.done("health"))).toMatchObject({ tabs: 1, views: 1, control: "person" });
      await sylo.done("view_close", { view: "v1" });
    },
    STEP_MS,
  );

  it(
    "reports a page it couldn't reach, and refuses an address that isn't https",
    async () => {
      expect(await sylo.call("read", { url: "https://nowhere.example.invalid/" })).toMatchObject({ outcome: "failed", code: "load_failed", detail: "dns" });
      expect(await sylo.call("read", { url: "http://shop.example.com:8443/app" })).toMatchObject({ outcome: "refused", code: "invalid_args" });
    },
    STEP_MS,
  );
});
