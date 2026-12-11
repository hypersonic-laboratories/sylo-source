// The extension end to end in a real Chrome for Testing: loaded unpacked into a throwaway profile, it connects out to a stand-in for your
// Sylo's edge, which speaks the box's frames, and carries out a task in its own tab group: two sites, observe, click and type, a login
// sealed as a phone seals one and filled, an upload, a download, and a view that streams and is taken over and handed back.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// Run: node --conditions=@sylo/source e2e.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder> [--ports <first of three>]
// (`dist` is `node build.mjs --env local --out <dist>`; `--ports` moves Chrome's debugging port, the sites and the stand-in edge off 20530-20532.)
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { readBoxFillOffer } from "@sylo/protocol/box/ops";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";

const { values } = parseArgs({
  options: { chrome: { type: "string" }, extension: { type: "string" }, wasm: { type: "string" }, out: { type: "string" }, ports: { type: "string" } },
});
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-ext-out-"));
mkdirSync(OUT, { recursive: true });
// Three ports in a row, from 20530 unless `--ports` names another first one (a Chrome left running elsewhere may hold these).
const FIRST_PORT = Number(values.ports ?? 20530);
const SITE_PORT = FIRST_PORT + 1;
const LINK_PORT = FIRST_PORT + 2;
const DEBUG_PORT = FIRST_PORT;
const SHOP = `https://shop.example.com:${SITE_PORT}`;
const OTHER = `https://news.example.net:${SITE_PORT}`;
const REBIND = `https://rebind.example.org:${SITE_PORT}`;
const POPUP = `https://popup.example.org:${SITE_PORT}`;
const ELSEWHERE = `https://elsewhere.example.net:${SITE_PORT}`;
const NEAR = `https://other.example.com:${SITE_PORT}`;
const ACCOUNTS = `https://accounts.example.com:${SITE_PORT}`;
const PASSWORD = "planted-Pa55word-xyz";
const UPLOADED = "hello from your Sylo\n";
const BIG = Uint8Array.from({ length: 300_000 }, (_, at) => (at * 31 + 7) % 251);
const report: Record<string, unknown> = {};
/** What the extension's worker wrote to its console (content-free events), for a failing check to be read against. */
const workerLog: string[] = [];
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[e2e] ${name}: ${typeof value === "string" ? value.slice(0, 400) : JSON.stringify(value)}`);
};

// The test sites, over HTTPS with a certificate made for this run.
const certDir = mkdtempSync(join(tmpdir(), "sylo-ext-cert-"));
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=shop.example.com",
    "-keyout",
    join(certDir, "key.pem"),
    "-out",
    join(certDir, "cert.pem"),
  ],
  {
    stdio: "ignore",
  },
);
// Chrome takes this one certificate as valid (so a page's security state is secure, which a fill requires), and no other.
const spki = execFileSync("sh", [
  "-c",
  `openssl x509 -pubkey -noout -in '${join(certDir, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
])
  .toString()
  .trim();
const page = (title: string, body: string): string => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;
const pages: Record<string, (req: IncomingMessage) => { type: string; body: string; headers?: Record<string, string>; status?: number; delay?: number }> = {
  "shop.example.com /": () => ({
    type: "text/html",
    body: page(
      "Shop",
      `<h1>Shop</h1><label>Search <input id=q></label><button onclick="document.getElementById('out').textContent='Searched for '+document.getElementById('q').value">Search</button><p id=out></p><a href="/signin">Sign in</a>`,
    ),
  }),
  // Sign-in pages that go on while the person answers on their phone (the browser-box spec, rule 80): one draws its form again, one goes on to
  // another page of the same origin with the same form. `goOn` is what the page does then.
  "shop.example.com /signin-redraws": () => ({
    type: "text/html",
    body: page(
      "Sign in",
      `<div id=app><form onsubmit="event.preventDefault();document.body.innerHTML='<h1>Signed in as '+document.getElementById('u').value+' with a password of '+document.getElementById('p').value.length+' characters</h1>'"><label>Email <input id=u name=username autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password></label><button>Sign in</button></form></div><script>window.goOn = () => { const app = document.getElementById('app'); const u = document.getElementById('u').value; app.innerHTML = app.innerHTML; document.getElementById('u').value = u; };</script>`,
    ),
  }),
  "shop.example.com /signin-goes": () => ({
    type: "text/html",
    body: page(
      "Sign in",
      `<form action="/signin" onsubmit="event.preventDefault()"><label>Email <input id=u name=username autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password></label></form><script>window.goOn = () => location.replace('/signin?next=1');</script>`,
    ),
  }),
  "shop.example.com /signin": () => ({
    type: "text/html",
    body: page(
      "Sign in",
      `<form onsubmit="event.preventDefault();document.body.innerHTML='<h1>Signed in as '+document.getElementById('u').value+' with a password of '+document.getElementById('p').value.length+' characters</h1>'"><label>Email <input id=u name=username autocomplete=username></label><label>Password <input id=p name=password type=password autocomplete=current-password></label><button>Sign in</button></form>`,
    ),
  }),
  "shop.example.com /upload": () => ({
    type: "text/html",
    body: page(
      "Upload",
      `<label>Receipt <input id=f type=file onchange="const f=this.files[0];f.text().then(t=>document.getElementById('got').textContent='Got '+f.name+', '+f.size+' bytes: '+t.trim())"></label><p id=got></p>`,
    ),
  }),
  "shop.example.com /bigupload": () => ({
    type: "text/html",
    body: page(
      "Big upload",
      `<label>Receipt <input id=f type=file onchange="const f=this.files[0];f.arrayBuffer().then(b=>crypto.subtle.digest('SHA-256',b)).then(d=>document.getElementById('got').textContent='Got '+f.name+', '+f.size+' bytes, '+Array.from(new Uint8Array(d)).map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,16))"></label><p id=got></p>`,
    ),
  }),
  "shop.example.com /form": () => ({
    type: "text/html",
    body: page(
      "Form",
      `<form onsubmit="event.preventDefault();document.getElementById('out').textContent='Submitted '+document.getElementById('note').value"><label>Note <input id=note></label><button type=submit>Save note</button></form><button onclick="document.getElementById('out').textContent='Message sent'">Send message</button><p id=out></p><form id=prefs><label>Colour <select id=colour onchange="document.getElementById('out').textContent='Colour saved '+this.value"><option>red</option><option>blue</option></select></label></form>`,
    ),
  }),
  "shop.example.com /prefilled": () => ({
    type: "text/html",
    body: page(
      "Prefilled",
      `<form onsubmit="event.preventDefault();document.getElementById('out').textContent='went'"><label>User <input id=u name=user value=ana></label><label>Secret <input id=s name=secret type=password value=x1y2z3></label><button>Go</button></form><p id=out></p>`,
    ),
  }),
  "shop.example.com /dl": () => ({ type: "text/html", body: page("Files", `<a id=get href="/file.bin" download>Get file</a>`) }),
  "shop.example.com /file.bin": () => ({
    type: "application/octet-stream",
    body: "not for your disk",
    headers: { "content-disposition": 'attachment; filename="file.bin"' },
  }),
  "shop.example.com /framed": () => ({ type: "text/html", body: page("Framed", `<h1>Framed</h1><iframe src="${REBIND}/" title=inner></iframe>`) }),
  // A frame the page adds later, by when the debugger has let go of the idle tab: from the person's own network under a public name.
  "shop.example.com /late-frame": () => ({
    type: "text/html",
    body: page(
      "Late frame",
      `<h1>Late frame</h1><script>setTimeout(() => { const f = document.createElement("iframe"); f.src = "${REBIND}/"; document.body.append(f); }, 8000)</script>`,
    ),
  }),
  "shop.example.com /popup-listed": () => ({
    type: "text/html",
    body: page("Popup listed", `<button onclick="window.open('${ACCOUNTS}/slow')">Open listed window</button>`),
  }),
  "shop.example.com /popup": () => ({
    type: "text/html",
    body: page("Popup", `<button onclick="window.open('${POPUP}/hit')">Open window</button>`),
  }),
  "elsewhere.example.net /page": () => ({ type: "text/html", body: page("Elsewhere page", `<h1>Elsewhere page</h1>`) }),
  "shop.example.com /dl2": () => ({
    type: "text/html",
    body: page(
      "More files",
      `<a id=plain href="/plain.txt" download="plain.txt">Plain file</a> <a id=data href="data:text/plain,not-for-your-disk" download="data.txt">Data file</a> <button id=blob onclick="const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob(['not for your disk'])); link.download = 'blob.txt'; link.click()">Blob file</button>`,
    ),
  }),
  "shop.example.com /plain.txt": () => ({ type: "text/plain", body: "not for your disk" }),
  // Embedded pages of sites nobody listed: one of another site (a process of its own) and one of the same site (the page's own process).
  "shop.example.com /frames": () => ({
    type: "text/html",
    body: page(
      "Frames",
      `<h1>Frames</h1><button id=far onclick="document.querySelector('iframe[title=far]').focus()">Focus far frame</button><button id=near onclick="document.querySelector('iframe[title=near]').focus()">Focus near frame</button><iframe title=far src="${ELSEWHERE}/frame"></iframe><iframe title=near src="${NEAR}/frame"></iframe>`,
    ),
  }),
  "elsewhere.example.net /frame": () => ({
    type: "text/html",
    body: page(
      "Far frame",
      `<h2>Far frame secret 11111</h2><input id=inside><script>document.getElementById('inside').addEventListener('keydown', () => parent.postMessage('typed-far', '*'))</script>`,
    ),
  }),
  "other.example.com /frame": () => ({
    type: "text/html",
    body: page("Near frame", `<h2>Near frame secret 22222</h2><input id=inside>`),
  }),
  // A pop-up that a form sends with a POST, to a page that takes its time: the guard may not send it again.
  "shop.example.com /popup-post": () => ({
    type: "text/html",
    body: page("Popup post", `<form method=post action="${ACCOUNTS}/post" target=_blank><button type=submit>Open posted window</button></form>`),
  }),
  "accounts.example.com /post": () => ({ type: "text/html", delay: 800, body: page("Posted", `<h1>Posted</h1>`) }),
  // A service worker that answers a page itself, as an app that works offline does: its answer carries no address.
  "shop.example.com /swapp/sw.js": () => ({
    type: "application/javascript",
    headers: { "service-worker-allowed": "/swapp/" },
    body: "self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(clients.claim())); self.addEventListener('fetch', (e) => { if (new URL(e.request.url).pathname === '/swapp/page') e.respondWith(new Response('<!doctype html><title>From worker</title><h1>From worker</h1>', { headers: { 'content-type': 'text/html' } })); });",
  }),
  "shop.example.com /swapp/register": () => ({
    type: "text/html",
    body: page(
      "Register",
      `<h1>Register</h1><script>navigator.serviceWorker.register('/swapp/sw.js', { scope: '/swapp/' }).then(() => navigator.serviceWorker.ready).then(() => { document.title = 'registered'; document.body.append('ready'); })</script>`,
    ),
  }),
  // The same page from the network: Sylo's tabs skip service workers, so a page the worker would answer comes from here, with the address it was fetched from.
  "shop.example.com /swapp/page": () => ({ type: "text/html", body: page("From network", `<h1>From network</h1>`) }),
  "popup.example.org /hit": () => ({ type: "text/html", body: page("Hit", `<h1>A pop-up page</h1>`) }),
  "shop.example.com /nocontent": () => ({ type: "text/html", body: "", status: 204 }),
  "shop.example.com /gone": () => ({
    type: "text/html",
    body: page(
      "Links",
      `<a id=nc href="/nocontent">Nowhere</a> <a id=offsite href="${OTHER}/">News site</a> <a id=evil href="https://evil.example.org:${SITE_PORT}/path?q=1">Elsewhere</a>`,
    ),
  }),
  "news.example.net /": () => ({ type: "text/html", body: page("News", `<h1>Today's news</h1><p>Nothing happened.</p>`) }),
  "rebind.example.org /": () => ({ type: "text/html", body: page("Rebind", `<h1>Inside your network</h1>`) }),
  // A page that takes its time, as most do: a pop-up to it is Sylo's before its answer comes.
  "accounts.example.com /slow": () => ({ type: "text/html", delay: 800, body: page("Accounts slow", `<h1>Accounts slow</h1>`) }),
  "accounts.example.com /": () => ({
    type: "text/html",
    body: page("Accounts", `<h1>Accounts</h1><button onclick="document.title='clicked'">Continue</button>`),
  }),
};
/** How many requests each page of the test sites had, by host and path. */
const hits = new Map<string, number>();
const sites = createServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (req, res) => {
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
  const path = new URL(req.url ?? "/", "https://x").pathname;
  hits.set(`${host} ${path}`, (hits.get(`${host} ${path}`) ?? 0) + 1);
  if (req.method === "POST") {
    hits.set(`POST ${host} ${path}`, (hits.get(`POST ${host} ${path}`) ?? 0) + 1);
  }
  const made = pages[`${host} ${path}`]?.(req);
  if (made === undefined) {
    res.writeHead(404).end();
    return;
  }
  const answer = (): void => void res.writeHead(made.status ?? 200, { "content-type": made.type, ...made.headers }).end(made.body);
  if (made.delay === undefined) {
    answer();
  } else {
    setTimeout(answer, made.delay);
  }
});
sites.listen(SITE_PORT, "127.0.0.1");

// The stand-in for your Sylo's edge: one WebSocket the extension opens, `box_admit` first, then `box_open`, then the box's frames.
type Result = { outcome: string; code?: string; text?: string; detail?: string };
let socket: ServerWebSocket | undefined;
const admitted = Promise.withResolvers<Record<string, unknown>>();
const helloed = Promise.withResolvers<{ minor: number; ops: string[] }>();
const waiting = new Map<string, (result: Result) => void>();
/** What the stand-in edge saw of the extension's connections: sockets opened and closed, hellos, bearers offered, and results nobody waited for. */
const seen = { upgrades: 0, closes: 0, hellos: 0, strays: 0, bearers: [] as string[] };
let nextCall = 1;
const link = createHttpServer((_, res) => res.writeHead(426).end());
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => {
  const offered = String(req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((each) => each.trim());
  seen.upgrades += 1;
  seen.bearers.push(offered.find((each) => each.startsWith("sylo.bearer."))?.slice(-6) ?? "");
  step(
    "upgrade_offers",
    offered.map((each) => (each.startsWith("sylo.bearer.") ? "sylo.bearer.<token>" : each)),
  );
  const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  ws.listen({
    message: (data) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed.type === "box_admit") {
        admitted.resolve(parsed);
        ws.send('{"v":1,"type":"box_open"}');
        return;
      }
      const decoded = decodeFromBox(text);
      if (!decoded.ok) {
        step("refused_frame", decoded.code);
        return;
      }
      const { frame } = decoded;
      if (frame.type === "hello") {
        seen.hellos += 1;
        ws.send(encodeFromSylo({ type: "welcome", minor: frame.minor }));
        helloed.resolve({ minor: frame.minor, ops: [...frame.ops] });
      } else if (frame.type === "host_result") {
        const waiter = waiting.get(frame.callId);
        if (waiter === undefined) {
          seen.strays += 1;
        }
        waiter?.(frame as unknown as Result);
      }
    },
    close: () => {
      seen.closes += 1;
    },
  });
});
link.listen(LINK_PORT, "127.0.0.1");

function call(op: string, args: Record<string, unknown> = {}, budgetMs = 30_000): Promise<Result> {
  const callId = `e2e-${nextCall++}`;
  return new Promise((resolve) => {
    waiting.set(callId, resolve);
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs, origin: "task", work: "e2e" }));
  });
}
async function done(op: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await call(op, args);
  if (result.outcome !== "done") {
    throw new Error(`${op} ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""}`);
  }
  return String(result.text);
}
/** The ref of the first line of an observation holding `role` and `name`. */
function refOf(observation: string, role: string, name: string): string {
  const line = observation.split("\n").find((each) => each.includes(`${role} "${name}`) || (each.includes(role) && each.includes(name)));
  const ref = line?.match(/\[(e\d+)\]/)?.[1] ?? line?.match(/\b(e\d+)\b/)?.[1];
  if (ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${observation}`);
  }
  return ref;
}

const checks: Record<string, boolean> = {};
const check = (name: string, ok: boolean): void => {
  checks[name] = ok;
  step(`check ${name}`, ok);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** What a refused call carries, for a check. */
const refusal = (result: Result): string => `${result.outcome}:${result.code ?? ""}:${result.detail ?? ""}`;

// Chrome's own DevTools, for what the test must do to the browser as a person would: open a tab by hand. The extension never sees any of this.
class Browser {
  readonly #socket: WebSocket;
  readonly #waiting = new Map<number, (value: Record<string, unknown>) => void>();
  #next = 1;

  private constructor(devtools: WebSocket) {
    this.#socket = devtools;
    devtools.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: { args?: { value?: unknown }[] };
        result?: Record<string, unknown>;
        error?: { message: string };
      };
      if (message.method === "Runtime.consoleAPICalled") {
        workerLog.push(String(message.params?.args?.[0]?.value ?? "").slice(0, 200));
      }
      if (message.id !== undefined) {
        this.#waiting.get(message.id)?.(message.error === undefined ? (message.result ?? {}) : { error: message.error.message });
      }
    });
  }

  static async connect(): Promise<Browser> {
    for (let tries = 0; tries < 40; tries++) {
      try {
        const version = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
        const devtools = new WebSocket(version.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          devtools.addEventListener("open", resolve, { once: true });
          devtools.addEventListener("error", reject, { once: true });
        });
        return new Browser(devtools);
      } catch {
        await sleep(250);
      }
    }
    throw new Error("no DevTools");
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }

  async targets(): Promise<{ targetId: string; url: string; type: string; openerId?: string }[]> {
    return ((await this.send("Target.getTargets")).targetInfos ?? []) as { targetId: string; url: string; type: string; openerId?: string }[];
  }

  async eval(session: string, expression: string): Promise<unknown> {
    const answer = (await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session)) as { result?: { value?: unknown } };
    return answer.result?.value;
  }
}

// A throwaway profile for Chrome for Testing: never the person's Chrome, never their profile.
const profile = mkdtempSync(join(tmpdir(), "sylo-ext-profile-"));
const downloads = join(profile, "downloads");
mkdirSync(join(profile, "Default"), { recursive: true });
mkdirSync(downloads);
writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }));
let chrome: ChildProcess | undefined;
let failure: unknown;
try {
  const dev = join(String(values.extension), "dev-link.json");
  writeFileSync(
    dev,
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-e2e",
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      exp: Date.now() + 3_600_000,
      // The test sites are served from this computer's loopback, so those hosts are tolerated there; rebind.example.org is not.
      dev: {
        loopbackHosts: ["shop.example.com", "popup.example.org", "news.example.net", "accounts.example.com", "elsewhere.example.net", "other.example.com"],
      },
    }),
  );
  chrome = spawn(
    String(values.chrome),
    [
      "--headless=new",
      // A macOS keychain prompt must never appear on the person's screen; Linux ignores both.
      "--use-mock-keychain",
      "--password-store=basic",
      // A Linux test worker without user namespaces runs Chrome without its sandbox; the throwaway profile and test sites are all it holds.
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--load-extension=${values.extension}`,
      `--disable-extensions-except=${values.extension}`,
      `--host-resolver-rules=MAP *.example.com 127.0.0.1, MAP *.example.net 127.0.0.1, MAP *.example.org 127.0.0.1`,
      `--ignore-certificate-errors-spki-list=${spki}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,900",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let chromeLog = "";
  chrome.stderr?.on("data", (chunk: Buffer) => {
    chromeLog = (chromeLog + chunk.toString()).slice(-20_000);
  });
  chrome.once("exit", (code) => {
    writeFileSync(join(OUT, "chrome-stderr.log"), chromeLog);
    console.log(`[e2e] chrome exited ${code}`);
  });
  const timeout = setTimeout(() => {
    writeFileSync(join(OUT, "chrome-stderr.log"), chromeLog);
    console.log("[e2e] timed out");
    process.exit(2);
  }, 330_000);

  const admit = await admitted.promise;
  step("admit", {
    type: admit.type,
    hostId: admit.hostId,
    start: typeof admit.start === "string" && /^[A-Za-z0-9_-]{22}$/.test(admit.start),
    secret: typeof admit.secret === "string",
  });
  const hello = await helloed.promise;
  step("hello", hello);

  const browser = await Browser.connect();
  check("hello_has_no_downloads", !hello.ops.some((op) => op.startsWith("download")));
  const offers = report.upgrade_offers as string[];
  check("subprotocol_is_chrome", offers.includes("sylo.host.chrome") && !offers.includes("sylo.host.box"));

  // Any site opens at once, the first time and with no list: nothing asks for a host, and nothing in the extension keeps a list of them.
  step("open_shop", await done("open", { url: `${SHOP}/` }));
  const first = await call("open", { url: `${OTHER}/`, new: true });
  check("any_site_opens_with_no_ask", first.outcome === "done" && /News|news/.test(String(first.text)));
  check("no_ask_page_for_a_site", !(await browser.targets()).some((each) => each.url.includes("/ask.html")));
  step("tabs", await done("tabs_list"));
  await done("tabs_switch", { tab: "t1" });
  step("open_again", await done("open", { url: `${OTHER}/` }));
  await done("open", { url: `${SHOP}/` });
  check("no_options_page_in_the_build", !(await browser.targets()).some((each) => each.url.includes("/sites.html")));

  // Addresses on the person's own network are refused, and so is a name that answers from one.
  check("ip_literal_refused", refusal(await call("open", { url: `https://127.0.0.1:${SITE_PORT}/` })) === "refused:person_active:private_address");
  check("single_label_refused", refusal(await call("open", { url: `https://localhost:${SITE_PORT}/` })) === "refused:person_active:private_address");
  const rebind = await call("open", { url: `${REBIND}/`, new: true });
  step("rebind_open", `${rebind.outcome} ${rebind.code ?? ""}`);
  await sleep(500);
  check("private_answer_closes_the_tab", !(await done("tabs_list")).includes("rebind.example.org"));
  await done("tabs_switch", { tab: "t1" }).catch(() => undefined);

  // A click that leaves for another site goes there with no ask.
  await done("open", { url: `${SHOP}/gone` });
  const gone = await done("observe");
  const leave = await call("click", { ref: refOf(gone, "link", "Elsewhere"), role: "link", name: "Elsewhere" });
  check("click_to_another_site_needs_no_ask", leave.outcome === "done" && !(await browser.targets()).some((each) => each.url.includes("/ask.html")));
  step("after_leave", await done("observe"));

  // Observe, type and click.
  await done("open", { url: `${SHOP}/` });
  const shop = await done("observe");
  step("observe_shop", shop);
  await done("type", { ref: refOf(shop, "textbox", "Search"), role: "textbox", name: "Search", text: "blue kettle" });
  await done("click", { ref: refOf(shop, "button", "Search"), role: "button", name: "Search" });
  step("after_click", await done("observe", { find: "Searched" }));

  // Enter, a control with a sensitive word, and a choice that saves at once go straight through: the extension asks the person nothing.
  await done("open", { url: `${SHOP}/form` });
  const form = await done("observe");
  await done("type", { ref: refOf(form, "textbox", "Note"), role: "textbox", name: "Note", text: "hello" });
  const note = { ref: refOf(form, "textbox", "Note"), role: "textbox", name: "Note", keys: "enter" };
  const enterDone = await call("press", note);
  check("enter_goes_through_with_no_ask", enterDone.outcome === "done" && String(enterDone.text).includes("Submitted hello"));
  const send = { ref: refOf(form, "button", "Send message"), role: "button", name: "Send message" };
  const sendDone = await call("click", send);
  check("send_button_goes_through_with_no_ask", sendDone.outcome === "done" && String(sendDone.text).includes("Message sent"));
  const pick = { ref: refOf(form, "combobox", "Colour"), role: "combobox", name: "Colour", option: "blue" };
  const selectDone = await call("select", pick);
  check("select_that_saves_goes_through_with_no_ask", selectDone.outcome === "done" && String(selectDone.text).includes("Colour saved blue"));
  check("no_ask_page_for_a_press_a_key_or_a_choice", !(await browser.targets()).some((each) => each.url.includes("/ask.html")));

  // The identity page is the edge's to judge: the extension no longer refuses it as observe_only.
  await done("open", { url: `${ACCOUNTS}/` });
  const accounts = await done("observe");
  check(
    "identity_page_click_not_refused_observe_only",
    refusal(await call("click", { ref: refOf(accounts, "button", "Continue"), role: "button", name: "Continue" })) !== "refused:person_active:observe_only",
  );

  // A tab nobody of Sylo's opened (a new tab the person makes, with no opener) is not Sylo's, even in Sylo's own window: it is never listed.
  await done("open", { url: `${SHOP}/` });
  const listedBefore = (await done("tabs_list")).split("\n").filter((line) => /^\s+t\d+ /.test(line));
  // A newer Chrome for Testing carries component extensions with a worker of the same name: Sylo's is the one whose manifest names it.
  let workerSession = "";
  const workers = (await browser.targets()).filter(
    (each) => each.type === "service_worker" && each.url.startsWith("chrome-extension://") && each.url.endsWith("/background.js"),
  );
  for (const each of workers) {
    const { sessionId } = (await browser.send("Target.attachToTarget", { targetId: each.targetId, flatten: true })) as { sessionId: string };
    await browser.send("Runtime.enable", {}, sessionId);
    if ((await browser.eval(sessionId, "chrome.runtime.getManifest().name")) === "Sylo") {
      workerSession = sessionId;
      break;
    }
    // Not Sylo's: nothing of it is kept open.
    await browser.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
  }
  if (workerSession === "") {
    throw new Error("no extension worker");
  }
  const made = (await browser.eval(
    workerSession,
    `(async () => {
      try {
        const home = (await chrome.tabs.query({})).find((each) => each.groupId !== -1);
        const tab = await chrome.tabs.create({ windowId: home.windowId, url: ${JSON.stringify(`${REBIND}/`)}, active: false });
        return { id: tab.id, opener: tab.openerTabId ?? null, same: tab.windowId === home.windowId };
      } catch (error) {
        return { error: String(error) };
      }
    })()`,
  )) as { id?: number; opener?: number | null; same?: boolean; error?: string } | undefined;
  await sleep(1500);
  const listedAfter = (await done("tabs_list")).split("\n").filter((line) => /^\s+t\d+ /.test(line));
  const stillThere = (await browser.targets()).some((each) => each.url.startsWith(REBIND));
  step("opener_less_tab", { made, listedBefore, listedAfter });
  check("opener_less_tab_is_in_sylos_window", made?.same === true && made.opener === null);
  check("opener_less_tab_not_listed", listedAfter.length === listedBefore.length && !listedAfter.some((line) => line.includes("rebind")));
  check("opener_less_tab_left_alone", stillThere);

  // A login from the vault: sealed by the "phone" to the extension's one-time fill key, typed by the extension, never in a result.
  await done("open", { url: `${SHOP}/signin` });
  // A navigation that never commits (no content) leaves the page as it was, and a fill on it still works.
  const signin = await done("observe");
  const device = SyloCrypto.instantiate(await WebAssembly.compile(readFileSync(String(values.wasm))), { environment: "production" });
  await done("open", { url: `${SHOP}/nocontent` }).catch(() => undefined);
  const offerText = await done("fill_offer", { run: "run1", ref: refOf(signin, "password", "Password"), role: "password", name: "Password" });
  const offer = readBoxFillOffer(offerText);
  step("fill_offer", { origin: offer?.origin, top: offer?.top, field: offer?.field, username: offer?.username });
  const key = decodeBase64url(offer?.key ?? "") as Uint8Array;
  const fillId = decodeBase64url(offer?.fill ?? "") as Uint8Array;
  const now = Date.now();
  const sealed = device.sealFill({
    key,
    run: "run1",
    fill: fillId,
    contents: { kind: "login", username: "ana@example.com", password: PASSWORD, origins: [String(offer?.origin)], top: String(offer?.top), exp: now + 300_000 },
    now,
  });
  if (!sealed.ok) {
    throw new Error(`seal ${sealed.code}`);
  }
  step("fill", await done("fill", { fill: String(offer?.fill), sealed: encodeBase64url(sealed.sealed) }));
  const filled = await done("observe");
  // "Sign in" holds what used to be a sensitive word (sign): the click goes through with no ask.
  const signClick = await call("click", { ref: refOf(filled, "button", "Sign in"), role: "button", name: "Sign in" });
  check("sign_in_button_goes_through_with_no_ask", signClick.outcome === "done" && !(await browser.targets()).some((each) => each.url.includes("/ask.html")));
  const signedIn = await done("observe");
  step("signed_in", signedIn);
  step("password_never_in_results", !JSON.stringify(report).includes(PASSWORD) && !signedIn.includes(PASSWORD));
  check("fill_worked_after_a_page_that_never_committed", signedIn.includes("Signed in as ana@example.com with a password of 20 characters"));
  // Sign-in pages that go on while the person answers on their phone: the fill finds its field again on the page as it is now, at the same
  // origin, and signs in, the email the task had typed first emptied before the login goes in.
  for (const path of ["/signin-redraws", "/signin-goes"]) {
    await done("open", { url: `${SHOP}${path}` });
    const before = await done("observe");
    await done("type", { ref: refOf(before, "textbox", "Email"), role: "textbox", name: "Email", text: "typed-first@example.com" });
    const typed = await done("observe");
    const moving = readBoxFillOffer(await done("fill_offer", { run: "run1", ref: refOf(typed, "password", "Password"), role: "password", name: "Password" }));
    const tab = (await browser.targets()).find((each) => each.type === "page" && each.url.startsWith(`${SHOP}${path}`));
    const attached = (await browser.send("Target.attachToTarget", { targetId: tab?.targetId, flatten: true })) as { sessionId?: string };
    await browser.eval(String(attached.sessionId), "window.goOn()");
    await sleep(1500);
    const at = Date.now();
    const movingSeal = device.sealFill({
      key: decodeBase64url(moving?.key ?? "") as Uint8Array,
      run: "run1",
      fill: decodeBase64url(moving?.fill ?? "") as Uint8Array,
      contents: {
        kind: "login",
        username: "ana@example.com",
        password: PASSWORD,
        origins: [String(moving?.origin)],
        top: String(moving?.top),
        exp: at + 300_000,
      },
      now: at,
    });
    if (!movingSeal.ok) {
      throw new Error(`seal ${movingSeal.code}`);
    }
    const movedFill = await call("fill", { fill: String(moving?.fill), sealed: encodeBase64url(movingSeal.sealed) });
    step(`fill${path}`, refusal(movedFill));
    const movedPage = await done("observe");
    const go = movedPage.split("\n").find((line) => line.includes('button "Sign in"')) === undefined ? undefined : refOf(movedPage, "button", "Sign in");
    if (go !== undefined) {
      await call("click", { ref: go, role: "button", name: "Sign in" });
    } else {
      await call("press", { keys: "enter" });
    }
    const movedSigned = await done("observe");
    step(`signed_in${path}`, movedSigned.split("\n").find((line) => line.includes("Signed in as")) ?? "not signed in");
    check(
      `fill_signs_in_on_a_page_that_went_on${path.replace(/[/-]/g, "_")}`,
      movedFill.outcome === "done" && movedSigned.includes("Signed in as ana@example.com with a password of 20 characters"),
    );
  }
  await done("fill_end", { run: "run1" });

  // Uploads: a small one, and one of 300 kilobytes, built in the page from bytes in memory; nothing is written to the person's disk.
  const uploadTo = async (url: string, bytes: Uint8Array, file: string): Promise<string> => {
    await done("open", { url });
    const upload = await done("observe");
    const line = upload.split("\n").find((each) => /Receipt|Choose|file/i.test(each) && /\be\d+\b/.test(each)) ?? "";
    const ref = line.match(/\b(e\d+)\b/)?.[1] ?? "";
    const role = line.match(/\b(button|textbox|link)\b/)?.[1] ?? "button";
    const name = line.match(/"([^"]*)"/)?.[1];
    const Part = 15_000;
    const parts = Math.ceil(bytes.length / Part);
    let last = "";
    for (let part = 1; part <= parts; part++) {
      const args = {
        ref,
        role,
        ...(name ? { name } : {}),
        file,
        part,
        parts,
        size: bytes.length,
        data: encodeBase64url(bytes.subarray((part - 1) * Part, part * Part)),
      };
      if (part < parts) {
        last = await done("upload", args);
        continue;
      }
      // The last part gives the file to the page, with no ask.
      const given = await call("upload", args);
      last = String(given.text);
    }
    return last;
  };
  step("upload", await uploadTo(`${SHOP}/upload`, new TextEncoder().encode(UPLOADED), "receipt.txt"));
  check(
    "small_upload_reached_the_page",
    (await done("wait", { text: "Got receipt.txt", seconds: 5 }).catch((error: unknown) => String(error))).includes("Got receipt.txt"),
  );
  step("big_upload", await uploadTo(`${SHOP}/bigupload`, BIG, "big.bin"));
  const digest = createHash("sha256").update(BIG).digest("hex").slice(0, 16);
  check(
    "big_upload_reached_the_page",
    (await done("wait", { text: `Got big.bin, 300000 bytes, ${digest}`, seconds: 10 }).catch((error: unknown) => String(error))).includes(digest),
  );
  check("upload_wrote_no_file", readdirSync(downloads).length === 0);
  check("upload_needs_no_ask", !(await browser.targets()).some((each) => each.url.includes("/ask.html")));

  // Delete outside a text field goes through with no ask.
  await done("open", { url: `${SHOP}/form` });
  const deleteForm = await done("observe");
  const deleted = await call("press", { ref: refOf(deleteForm, "button", "Send message"), role: "button", name: "Send message", keys: "delete" });
  step("delete_press", deleted.outcome);
  check("delete_outside_text_needs_no_ask", deleted.outcome === "done" && !(await browser.targets()).some((each) => each.url.includes("/ask.html")));

  // A form that already holds a password (typed, not the browser's saved login) takes a click with no ask.
  await done("open", { url: `${SHOP}/prefilled` });
  const prefilled = await done("observe");
  const go = await call("click", { ref: refOf(prefilled, "button", "Go"), role: "button", name: "Go" });
  check("filled_form_click_needs_no_ask", go.outcome === "done" && !(await browser.targets()).some((each) => each.url.includes("/ask.html")));

  // A download a page starts is denied: nothing lands in the person's downloads folder.
  await done("open", { url: `${SHOP}/dl` });
  const files = await done("observe");
  await call("click", { ref: refOf(files, "link", "Get file"), role: "link", name: "Get file" });
  await sleep(2500);
  step("download_dir", readdirSync(downloads));
  check("download_denied", readdirSync(downloads).length === 0);
  // A save that is not a document the gate sees (<a download>, a data: link, a blob: made by the page) is a known limit: it can land in the person's
  // downloads folder, and nothing of it reaches the cloud. The run records what lands.
  await done("open", { url: `${SHOP}/dl2` });
  const more = await done("observe");
  for (const name of ["Plain file", "Data file", "Blob file"]) {
    await call("click", { ref: refOf(more, name === "Blob file" ? "button" : "link", name), role: name === "Blob file" ? "button" : "link", name });
    await sleep(1500);
  }
  step("download_dir_after_more", readdirSync(downloads));

  // A step back goes through the same gate as any navigation: a page of any public site, with no ask.
  await done("open", { url: `${SHOP}/` });
  const there = await call("open", { url: `${ELSEWHERE}/page` });
  step("history_target_open", `${refusal(there)} ${String(there.text ?? "").slice(0, 120)}`);
  check("another_site_opens_with_no_ask", there.outcome === "done");
  // Sylo acts on it in the next call as on any page: there is no list, and no Yes that ended with its call.
  const afterOpen = await call("press", { keys: "a" });
  step("press_after_open", refusal(afterOpen));
  check("acting_on_any_public_site_is_not_refused_for_its_host", refusal(afterOpen) !== "refused:person_active:host_not_allowed");
  await done("open", { url: `${SHOP}/form` });
  const back = await call("back");
  step("back", refusal(back));
  check("back_to_another_site_needs_no_ask", back.outcome === "done" && !(await browser.targets()).some((each) => each.url.includes("/ask.html")));

  // The extension's network rule covers a tab only until the gate is on it: with every tab gated, there is none.
  const rules = (await browser.eval(
    workerSession,
    "(async () => { try { return await chrome.declarativeNetRequest.getSessionRules(); } catch (error) { return { error: String(error) }; } })()",
  )) as unknown[] | undefined;
  step("network_rules", rules);
  step(
    "download_behavior_probe",
    await browser.eval(
      workerSession,
      `(async () => { try { const tab = (await chrome.tabs.query({})).find((each) => each.groupId !== -1); return String(await chrome.debugger.sendCommand({ tabId: tab.id }, "Page.setDownloadBehavior", { behavior: "deny" })); } catch (error) { return "error: " + String(error); } })()`,
    ),
  );
  step(
    "worker_api",
    await browser.eval(
      workerSession,
      "JSON.stringify({ keys: Object.keys(chrome), permissions: chrome.runtime.getManifest().permissions, version: navigator.userAgent })",
    ),
  );
  check("network_rule_leaves_gated_tabs_to_the_gate", Array.isArray(rules) && rules.length === 0);
  // The rules name no site: the same three whatever Sylo has been to, and the manifest keeps the one permission they need.
  check("no_rule_names_a_site", JSON.stringify(rules).includes("example") === false);
  const manifest = JSON.parse(readFileSync(join(String(values.extension), "manifest.json"), "utf8")) as { permissions: string[]; host_permissions?: string[] };
  // A local build names this computer's loopback so the worker can reach the stand-in edge, and nothing else; the store's build names no host at all.
  check(
    "manifest_asks_for_no_history",
    !manifest.permissions.includes("tabs") && (manifest.host_permissions ?? []).every((host) => /^http:\/\/(127\.0\.0\.1|localhost)\/\*$/.test(host)),
  );

  // A frame that answers from the person's own network under a public name closes the tab, though the page around it is listed.
  const framed = await call("open", { url: `${SHOP}/framed`, new: true });
  step("framed_open", `${framed.outcome} ${framed.code ?? ""}`);
  await sleep(1000);
  check("frame_private_answer_closes_the_tab", !(await done("tabs_list").catch(() => "Framed")).includes("Framed"));
  await done("tabs_switch", { tab: "t1" }).catch(() => undefined);

  // A pop-up to a public site is Sylo's too, in the group, and stays: the gate lets any public https site through.
  await done("open", { url: `${SHOP}/popup` });
  const opener = await done("observe");
  const popupBefore = (await done("tabs_list")).split("popup.example.org").length - 1;
  await call("click", { ref: refOf(opener, "button", "Open window"), role: "button", name: "Open window" });
  await sleep(2500);
  step("popup_server_hits", hits.get("popup.example.org /hit") ?? 0);
  check("popup_to_any_site_stays_sylos", (await done("tabs_list")).split("popup.example.org").length - 1 === popupBefore + 1);

  // A second pop-up, to a site the sign-in page is on, stays as well: the guard shuts only what the gate did not approve.
  await done("open", { url: `${SHOP}/popup-listed` });
  const listedOpener = await done("observe");
  const accountsTabs = async (): Promise<number> => (await done("tabs_list")).split("accounts.example.com").length - 1;
  const accountsBefore = await accountsTabs();
  await call("click", { ref: refOf(listedOpener, "button", "Open listed window"), role: "button", name: "Open listed window" });
  await sleep(2500);
  check("popup_to_second_site_stays_sylos", (await accountsTabs()) === accountsBefore + 1);
  step("after_listed_popup", {
    list: await done("tabs_list"),
    targets: await browser.eval(
      workerSession,
      `chrome.debugger.getTargets().then((all) => all.filter((each) => each.type === "page").map((each) => ({ tab: each.tabId, url: each.url, attached: each.attached })))`,
    ),
    log: workerLog.slice(-12),
  });

  // What Chrome does when the person duplicates one of Sylo's tabs: whether the copy is given Sylo's tab as its opener, and so becomes Sylo's.
  step(
    "duplicate_probe",
    await browser.eval(
      workerSession,
      `(async () => { try { const [tab] = (await chrome.tabs.query({})).filter((each) => each.groupId !== -1); if (!tab) return "no tab of Sylo's"; const copy = await chrome.tabs.duplicate(tab.id); const opener = copy.openerTabId ?? null; await new Promise((resolve) => setTimeout(resolve, 1500)); const still = await chrome.tabs.get(copy.id).then(() => true, () => false); await chrome.tabs.remove(copy.id).catch(() => undefined); return JSON.stringify({ opener, stillThere: still }); } catch (error) { return "error: " + String(error); } })()`,
    ),
  );

  // Embedded pages of other public sites are the page's own to use like the page: read, and typed into.
  await done("open", { url: `${SHOP}/frames` });
  await sleep(1000);
  const framesSeen = await done("observe");
  step("frames_observed", framesSeen);
  check("frames_of_other_public_sites_are_read_like_the_page", framesSeen.includes("secret 11111") && framesSeen.includes("secret 22222"));
  for (const [which, button] of [
    ["far", "Focus far frame"],
    ["near", "Focus near frame"],
  ] as const) {
    await done("click", { ref: refOf(framesSeen, "button", button), role: "button", name: button });
    const typed = await call("press", { keys: "x" });
    step(`press_into_${which}_frame`, refusal(typed));
    check(`keys_into_${which}_frame_not_refused_for_its_site`, refusal(typed) !== "refused:person_active:frame_not_allowed");
  }
  await done("open", { url: `${SHOP}/form` });

  // A pop-up that a form sent with a POST is never sent again by the guard, which loads a page again only as a GET.
  await done("open", { url: `${SHOP}/popup-post` });
  const postOpener = await done("observe");
  await call("click", { ref: refOf(postOpener, "button", "Open posted window"), role: "button", name: "Open posted window" });
  await sleep(2500);
  step("post_hits", hits.get("POST accounts.example.com /post") ?? 0);
  check("popup_post_is_not_sent_again", (hits.get("POST accounts.example.com /post") ?? 0) === 1);
  step("after_post_popup", { log: workerLog.slice(-8) });

  // Sylo's tabs skip service workers: a page a worker would answer (with no address to check) comes from the network instead, and the tab stays open
  // (sw-e2e.ts is the case with a profile that kept the worker).
  await done("open", { url: `${SHOP}/swapp/register` });
  await done("wait", { text: "ready", seconds: 10 }).catch(() => undefined);
  const workerOpen = await call("open", { url: `${SHOP}/swapp/page`, new: true });
  step("service_worker_open", `${workerOpen.outcome} ${workerOpen.code ?? ""} ${String(workerOpen.text ?? "").slice(0, 80)}`);
  await sleep(1000);
  const afterWorker = await done("tabs_list").catch(() => "none");
  step("service_worker_after", { tabs: afterWorker, log: workerLog.slice(-6) });
  check("page_a_worker_would_answer_comes_from_the_network_and_the_tab_stays", afterWorker.includes("From network") && !afterWorker.includes("From worker"));
  await done("tabs_switch", { tab: "t1" }).catch(() => undefined);

  // The edge opening the box again on a socket that is up (a Durable Object that woke) keeps the socket: the connection of the calls is replaced, not the link.
  const closesBefore = seen.closes;
  const hellosBefore = seen.hellos;
  socket?.send('{"v":1,"type":"box_open"}');
  await sleep(1500);
  check("repeated_box_open_keeps_the_socket", seen.closes === closesBefore && seen.hellos === hellosBefore + 1);
  check("calls_work_after_a_repeated_box_open", (await call("tabs_list")).outcome === "done");

  // The debugger bar: Chrome shows "started debugging this browser" for as long as the debugger is on any tab, so it is on a tab only while Sylo acts in it.
  const attachedPages = async (): Promise<number> =>
    (await browser.eval(
      workerSession,
      `chrome.debugger.getTargets().then((all) => all.filter((each) => each.type === "page" && each.attached).length)`,
    )) as number;
  await sleep(9500);
  check("bar_down_when_nothing_acts", (await attachedPages()) === 0);
  const barSeen: Record<string, number> = {};
  const bar = async (name: string, run: () => Promise<unknown>): Promise<void> => {
    await run();
    barSeen[name] = await attachedPages();
    await sleep(9500);
  };
  await bar("tabs_list", () => call("tabs_list"));
  await bar("open", () => done("open", { url: `${SHOP}/` }));
  const barObserved = await done("observe");
  barSeen.observe = await attachedPages();
  await sleep(9500);
  check("bar_down_again_after_idle", (await attachedPages()) === 0);
  const barClick = await call("click", { ref: refOf(barObserved, "button", "Search"), role: "button", name: "Search" });
  barSeen.click_after_idle = await attachedPages();
  step("bar_click_after_idle", `${barClick.outcome} ${barClick.code ?? ""} ${String(barClick.detail ?? barClick.text ?? "").slice(0, 160)}`);
  check("click_after_the_debugger_was_let_go_still_works", barClick.outcome === "done");
  await sleep(9500);
  check("bar_down_after_the_click", (await attachedPages()) === 0);
  step("bar_attached_pages_right_after_each_op", barSeen);
  check("bar_is_up_for_an_op_that_reads_or_acts", barSeen.observe > 0 && barSeen.click_after_idle > 0);
  check("bar_not_raised_by_listing_tabs", barSeen.tabs_list === 0);

  // The debugger being let go of and put back changes nothing for an identity page: the extension still does not refuse it as observe_only, a key with no target included.
  await done("open", { url: `${ACCOUNTS}/`, new: true });
  const idleAccounts = await done("observe");
  await sleep(9500);
  check("idle_identity_page_let_go", (await attachedPages()) === 0);
  check(
    "identity_page_click_after_idle_not_refused_observe_only",
    refusal(await call("click", { ref: refOf(idleAccounts, "button", "Continue"), role: "button", name: "Continue" })) !== "refused:person_active:observe_only",
  );
  await sleep(9500);
  check("identity_page_key_after_idle_not_refused_observe_only", refusal(await call("press", { keys: "enter" })) !== "refused:person_active:observe_only");
  await done("tabs_switch", { tab: "t1" }).catch(() => undefined);
  // A frame a page adds while the debugger is away, from the person's own network under a public name, is fetched again through the gate when the
  // debugger is back, and its answer closes the tab before anything is read from it.
  await done("open", { url: `${SHOP}/late-frame`, new: true });
  await sleep(12_000);
  check("late_frame_page_let_go", (await attachedPages()) === 0);
  const lateObserved = await call("observe");
  step("late_frame_observe", `${lateObserved.outcome} ${lateObserved.code ?? ""}`);
  await sleep(1000);
  check("late_private_frame_closes_the_tab", !(await done("tabs_list").catch(() => "Late frame")).includes("Late frame"));
  check("late_private_frame_never_read", !JSON.stringify(lateObserved).includes("Inside your network"));
  await done("tabs_switch", { tab: "t1" }).catch(() => undefined);

  // Downloads are not carried out yet.
  check("downloads_unsupported", refusal(await call("downloads")) === "refused:unsupported:");

  // The view (opened only once paired, sealed to the phone, taken over and handed back) is view-e2e.ts's: this stand-in pairs nothing.
  const health = await done("health");
  step("health", health);
  check("health_is_honest", health.includes('"sandbox":false') && health.includes('"logins":false'));

  // Linking again while connected closes the old connection and the work done under it, and connects with the new link; nothing the old one kept is sent.
  // The new link is another pairing (its own secret): a renewed token of the same pairing is the runner's own write and connects nothing anew.
  const upgradesBefore = seen.upgrades;
  const closesBeforeRelink = seen.closes;
  // A renewed token of the same pairing (the secret is the pairing's) changes nothing: no new connection, and the work in the tab stays.
  await browser.eval(
    workerSession,
    `(async () => { const dev = await (await fetch(chrome.runtime.getURL("dev-link.json"))).json(); await chrome.storage.local.set({ link: { ...dev, token: "renewed-token-" + "y".repeat(20), exp: Date.now() + 3600000 } }); return "set"; })()`,
  );
  await sleep(3000);
  check("a_renewed_token_of_the_same_pairing_connects_nothing_anew", seen.closes === closesBeforeRelink && seen.upgrades === upgradesBefore);
  check("a_renewed_token_of_the_same_pairing_keeps_the_work", (await call("tabs_list")).text?.includes("Shop") === true);
  const strayBefore = seen.strays;
  const bearersBefore = seen.bearers.length;
  await browser.eval(
    workerSession,
    `(async () => { const dev = await (await fetch(chrome.runtime.getURL("dev-link.json"))).json(); await chrome.storage.local.set({ link: { ...dev, secret: "relinked-secret-" + "x".repeat(27), token: "relinked-token-" + "x".repeat(20), exp: Date.now() + 3600000 } }); return "set"; })()`,
  );
  await sleep(3000);
  check("relink_closes_the_old_connection_and_connects_again", seen.closes === closesBeforeRelink + 1 && seen.upgrades === upgradesBefore + 1);
  check("relink_connects_with_the_new_bearer", seen.bearers.length > bearersBefore && seen.bearers.at(-1) !== seen.bearers[0]);
  check("relink_closed_the_old_work", !(await call("tabs_list")).text?.includes("Shop"));
  check("relink_sends_nothing_the_old_link_kept", seen.strays === strayBefore);
  const afterRelink = await call("open", { url: `${SHOP}/` });
  step("open_after_relink", { outcome: afterRelink.outcome, code: afterRelink.code, detail: afterRelink.detail, log: workerLog.slice(-6) });
  check("calls_work_on_the_new_link", afterRelink.outcome === "done");

  const inGroups = `chrome.tabs.query({}).then((all) => all.filter((each) => each.groupId !== -1).length)`;
  // A link whose end is further out than the longest a grant lasts (3650 days) is not worked with, whatever the cloud wrote: the tabs are closed at once.
  const heldFar = Number(await browser.eval(workerSession, inGroups));
  await browser.eval(
    workerSession,
    `(async () => { const dev = await (await fetch(chrome.runtime.getURL("dev-link.json"))).json(); await chrome.storage.local.set({ link: { ...dev, exp: Date.now() + 3651 * 86400000 } }); return "set"; })()`,
  );
  await sleep(2000);
  check("link_beyond_the_longest_grant_is_refused", heldFar > 0 && Number(await browser.eval(workerSession, inGroups)) === 0);
  // Linked again with an end within the longest a grant lasts, it works again.
  await browser.eval(
    workerSession,
    `(async () => { const dev = await (await fetch(chrome.runtime.getURL("dev-link.json"))).json(); await chrome.storage.local.set({ link: { ...dev, token: "again-token-" + "y".repeat(20), exp: Date.now() + 3600000 } }); return "set"; })()`,
  );
  await sleep(3000);
  await done("open", { url: `${SHOP}/` });

  // A link that has reached its end closes Sylo's tabs and lets go of the debugger.
  const heldBefore = Number(await browser.eval(workerSession, inGroups));
  await browser.eval(
    workerSession,
    `(async () => { const dev = await (await fetch(chrome.runtime.getURL("dev-link.json"))).json(); await chrome.storage.local.set({ link: { ...dev, exp: Date.now() - 1000 } }); return "set"; })()`,
  );
  await sleep(2000);
  const heldAfter = Number(await browser.eval(workerSession, inGroups));
  step("tabs_held_before_and_after_the_link_ended", [heldBefore, heldAfter]);
  check("link_past_its_end_closes_the_tabs", heldBefore > 0 && heldAfter === 0);
  clearTimeout(timeout);
  const failedChecks = Object.entries(checks).filter(([, ok]) => !ok);
  if (failedChecks.length > 0) {
    throw new Error(`checks failed: ${failedChecks.map(([name]) => name).join(", ")}`);
  }
} catch (error) {
  failure = error;
  step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
} finally {
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ ...report, checks }, null, 2));
  // The worker's own lines (content-free events), for a failed check to be read against.
  writeFileSync(join(OUT, "worker.log"), workerLog.join("\n"));
  if (chrome?.pid !== undefined) {
    chrome.kill("SIGTERM");
  }
  socket?.close(1000);
  sites.close();
  link.close();
  setTimeout(() => {
    rmSync(profile, { recursive: true, force: true });
    rmSync(certDir, { recursive: true, force: true });
    process.exit(failure === undefined ? 0 : 1);
  }, 1500);
}
