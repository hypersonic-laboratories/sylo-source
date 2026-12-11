// The box locked down, against Chrome in a real box: no DevTools port and nothing else in the box that answers as DevTools, Chrome's
// sandbox reported on at its start, neko's extra plugins off, private and metadata addresses and names resolving to the loopback refused
// (the model's open, a read, a page's link and its fetches), and the pages a person could type to reach DevTools, files or Chrome's own
// pages refused. It starts one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1 (build first).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, LAN, LOOP, node, observed, Person, SHOP, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-lockdown-e2e";
const STEP_MS = 90_000;
/** What Chrome shows in place of a page its policies refuse, as the observation writes it. */
const BLOCKED = 'heading 1 "This page is blocked"';

const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const shop = '<!doctype html><title>Lockdown shop</title><h1>Lockdown shop</h1><p>A page of a public site.</p>';
const links = '<!doctype html><title>Links</title><a href="${LOOP}/inside">Inside the box</a>';
const inside = '<!doctype html><title>Inside</title><p>Served on the box loopback</p>';
// A request that gets through resolves, even with no CORS headers; one that's refused rejects.
const fetches = \`<!doctype html><title>Fetches</title><p id="out">Fetches: waiting</p><script>
const tries = ["${SHOP}/inside", "${LOOP}/inside", "https://127.0.0.2:8443/inside", "${LAN}/inside"];
Promise.allSettled(tries.map((url) => fetch(url, { mode: "no-cors" }))).then((all) => {
  document.getElementById("out").textContent = "Fetches: " + all.map((each) => each.status).join(" ");
});
</script>\`;
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = { "/": shop, "/links": links, "/inside": inside, "/fetches": fetches }[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

// Looked at from inside the box, as its user: the TCP ports something listens on, which of them answers as DevTools, a connection to
// Chrome's old port, the browser process's DevTools switches, neko's process and whether the box's user can read its environment (it cannot: the
// box's user is where your Sylo's code runs) and whether its metrics page answers.
const INSIDE = `
import { readdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const listening = new Set();
for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
  for (const line of read(file).split("\\n").slice(1)) {
    const columns = line.trim().split(/\\s+/);
    if (columns[3] === "0A") listening.add(parseInt(columns[1].split(":").at(-1), 16));
  }
}
const devtools = [];
for (const port of listening) {
  for (const path of ["/json/version", "/json/list"]) {
    const text = await fetch("http://127.0.0.1:" + port + path, { signal: AbortSignal.timeout(2000) }).then((r) => r.text(), () => "");
    if (/webSocketDebuggerUrl|devtoolsFrontendUrl/.test(text) && !devtools.includes(port)) devtools.push(port);
  }
}
const old = await new Promise((resolve) => {
  const socket = connect(9222, "127.0.0.1");
  socket.once("connect", () => { socket.destroy(); resolve("connected"); });
  socket.once("error", (error) => resolve(error.code));
});
const processes = readdirSync("/proc").filter((pid) => /^\\d+$/.test(pid)).map((pid) => ({ pid, args: read("/proc/" + pid + "/cmdline").split("\\0") }));
const parent = (pid) => read("/proc/" + pid + "/stat").replace(/^.*\\) /, "").split(" ")[1];
const started = processes.filter(({ args }) => args.includes("--user-data-dir=/home/neko/profile") && !args.some((arg) => arg.startsWith("--type=")));
// Chrome starts its helpers by fork and exec: until the exec, the child's command line is the browser's, so a scan can see it as a second browser.
const browser = started.filter(({ pid }) => !started.some((other) => other.pid === parent(pid)));
const neko = processes.find(({ args }) => /(^|\\/)neko$/.test(args[0] ?? "") && args.includes("serve"));
const nekoEnv = neko === undefined ? [] : read("/proc/" + neko.pid + "/environ").split("\\0");
const metrics = await fetch("http://127.0.0.1:8080/metrics").then((r) => r.status, () => 0);
console.log(JSON.stringify({
  listening: [...listening].sort((a, b) => a - b),
  devtools,
  old,
  browser: browser.map(({ args }) => args.filter((arg) => arg.startsWith("--remote-debugging") || arg.startsWith("--remote-allow"))),
  nekoEnv: nekoEnv.filter((entry) => entry !== "").length,
  metrics,
}));
`;

describe.skipIf(!ENABLED)("the box locked down", () => {
  let test: TestBox;
  let sylo: Sylo;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 3, port: 18_784, udpPort: 20_213, brokerPort: 18_794, pages: PAGES_SERVER });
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
    "reports Chrome's sandbox on at its start, in its first health and in the broker's log",
    async () => {
      expect(JSON.parse(await sylo.done("health"))).toMatchObject({ sandbox: true, logins: false, tabs: 1 });
      const lines = (await docker(["exec", NAME, "cat", "/var/log/neko/broker.log"])).split("\n").filter((line) => line.includes('"box.chrome"'));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ event: "box.chrome", sandbox: true, devtools: "pipe" });
    },
    STEP_MS,
  );

  it(
    "opens no DevTools port: 9222 refuses a connection, nothing listening answers as DevTools, and Chrome's DevTools are on its pipe",
    async () => {
      await docker([...test.user, "sh", "-c", "cat > /tmp/inside.mjs"], INSIDE);
      const inside = JSON.parse(await docker([...test.user, "/usr/local/bin/node", "/tmp/inside.mjs"])) as Record<string, unknown>;
      expect(inside.old).toBe("ECONNREFUSED");
      expect(inside.listening, JSON.stringify(inside.listening)).not.toContain(9222);
      expect(inside.devtools).toEqual([]);
      expect(inside.browser).toEqual([["--remote-debugging-pipe"]]);
      // The box's user cannot read neko's environment (nekoEnv's plugin switches are held by neko.test.ts); what the switches give is seen from here:
      // neko's metrics page and profiler answer nothing.
      expect(inside.nekoEnv).toBe(0);
      expect(inside.listening, JSON.stringify(inside.listening)).not.toContain(6060);
      expect(inside.metrics).not.toBe(200);
    },
    STEP_MS,
  );

  it(
    "refuses private and metadata addresses the model opens or reads, and a name resolving to the loopback",
    async () => {
      expect(observed(await sylo.done("open", { url: `${SHOP}/` })).title).toBe("Lockdown shop");
      // The pages' server listens on loopback too, so these are refused, not unreachable.
      for (const url of [`${LOOP}/inside`, "https://10.0.0.1/", "https://192.168.1.1/", "https://169.254.169.254/", `${LAN}/`]) {
        expect(await sylo.call("open", { url }), url).toMatchObject({ outcome: "failed", code: "load_failed", detail: "blocked" });
      }
      expect(await sylo.call("read", { url: `${LOOP}/inside` })).toMatchObject({ outcome: "failed", code: "load_failed", detail: "blocked" });
      expect(await sylo.call("read", { url: "https://169.254.169.254/latest/meta-data/" })).toMatchObject({ code: "load_failed", detail: "blocked" });
    },
    STEP_MS,
  );

  it(
    "refuses a page's link to a name resolving to loopback, and its fetches to loopback and private addresses",
    async () => {
      const links = await sylo.done("open", { url: `${SHOP}/links` });
      const clicked = await sylo.done("click", node(links, "link", "Inside the box"));
      expect(clicked).not.toContain("Served on the box loopback");
      await sylo.done("open", { url: `${SHOP}/fetches` });
      const waited = await sylo.done("wait", { seconds: 15, text: "fetches: fulfilled" });
      expect(waited).toContain('text "Fetches: fulfilled rejected rejected rejected"');
    },
    STEP_MS,
  );

  it(
    "refuses the files, Chrome's own pages, DevTools and page sources a person types in the address bar, and their scripts",
    async () => {
      const person = await Person.join(sylo, test.box);
      const typed = async (address: string): Promise<string> => {
        await person.holding(() => person.go(address));
        await sylo.done("wait", { seconds: 3 });
        return sylo.done("observe");
      };
      const files = await typed("file:///etc/passwd");
      expect(files).toContain(BLOCKED);
      expect(files).not.toContain("root:x:0");
      const version = await typed("chrome://version");
      expect(version).toContain(BLOCKED);
      expect(version).not.toContain("Command Line");
      expect(await typed("chrome://inspect")).toContain(BLOCKED);
      expect(await typed("devtools://devtools/bundled/inspector.html")).toContain(BLOCKED);
      const source = await typed(`view-source:${SHOP}/`);
      expect(source).toContain(BLOCKED);
      expect(source).not.toContain("doctype");
      await sylo.done("open", { url: `${SHOP}/` });
      expect(observed(await typed("javascript:document.title='Changed'")).title).toBe("Lockdown shop");
      await person.leave();
    },
    STEP_MS,
  );
});
