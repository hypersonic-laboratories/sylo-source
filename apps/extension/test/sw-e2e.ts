// A site whose service worker the person's Chrome already holds, in a real Chrome for Testing: the profile keeps the worker from an earlier visit (a first Chrome with
// no extension registers it and is closed), then the same profile starts with the real extension loaded unpacked, which carries a task out in its own tab group. The
// task opens the site's page twice. The worker answers that page itself, with no remote address, which the guard shuts a tab for unless Sylo's tabs skip service
// workers; the page and its frame must come from the network (the site counts the requests it gets), and the tab must stay open. A page of a private name is still
// shut, and the call that was running is told why (`guard_private_answer`), not left with a tab that vanished.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// Run: node --conditions=@sylo/source sw-e2e.ts --chrome <binary> --extension <dist built with --env local> --out <folder> [--ports <first of three>]
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";

const { values } = parseArgs({
  options: { chrome: { type: "string" }, extension: { type: "string" }, out: { type: "string" }, ports: { type: "string" } },
});
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-sw-out-"));
mkdirSync(OUT, { recursive: true });
const FIRST_PORT = Number(values.ports ?? 20560);
const DEBUG_PORT = FIRST_PORT;
const SITE_PORT = FIRST_PORT + 1;
const LINK_PORT = FIRST_PORT + 2;
const SHOP = `https://shop.example.com:${SITE_PORT}`;
const REBIND = `https://rebind.example.org:${SITE_PORT}`;
const report: Record<string, unknown> = {};
const checks: Record<string, boolean> = {};
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[sw-e2e] ${name}: ${typeof value === "string" ? value.slice(0, 400) : JSON.stringify(value)}`);
};
const check = (name: string, ok: boolean): void => {
  checks[name] = ok;
  step(`check ${name}`, ok);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The test site, over HTTPS with a certificate made for this run, which Chrome takes as valid (and no other).
const certDir = mkdtempSync(join(tmpdir(), "sylo-sw-cert-"));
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
const spki = execFileSync("sh", [
  "-c",
  `openssl x509 -pubkey -noout -in '${join(certDir, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
])
  .toString()
  .trim();
const page = (title: string, body: string): string => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;
// What the worker does: it answers the page and its frame itself, as an app that works offline does, and passes everything else on.
const WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(clients.claim()));
self.addEventListener('fetch', (e) => {
  const path = new URL(e.request.url).pathname;
  const html = (title, body) => new Response('<!doctype html><meta charset="utf-8"><title>' + title + '</title><body>' + body + '</body>', { headers: { 'content-type': 'text/html' } });
  if (path === '/app/page') e.respondWith(html('From worker', '<h1>From worker</h1><iframe src="/app/frame"></iframe>'));
  else if (path === '/app/frame') e.respondWith(html('Frame from worker', '<p>Frame from worker</p>'));
});`;
/** What the site got, by `METHOD path`: a page the worker answered reaches it never. */
const hits = new Map<string, number>();
const routes: Record<string, (url: URL) => { type: string; body: string; headers?: Record<string, string> }> = {
  "/app/sw.js": () => ({ type: "application/javascript", headers: { "service-worker-allowed": "/app/" }, body: WORKER }),
  "/app/register": () => ({
    type: "text/html",
    body: page(
      "Register",
      `<h1>Register</h1><script>navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).then(() => navigator.serviceWorker.ready).then(() => { document.title = 'registered'; })</script>`,
    ),
  }),
  "/app/page": () => ({ type: "text/html", body: page("From network", `<h1>From network</h1><iframe src="/app/frame"></iframe>`) }),
  "/app/frame": () => ({ type: "text/html", body: page("Frame from network", `<p>Frame from network</p>`) }),
  "/rebind": () => ({ type: "text/html", body: page("Rebound", `<h1>Rebound</h1>`) }),
};
const site = createServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (req, res) => {
  const url = new URL(req.url ?? "/", "https://shop.example.com");
  const key = `${req.method} ${url.pathname}`;
  hits.set(key, (hits.get(key) ?? 0) + 1);
  const made = routes[url.pathname]?.(url);
  if (made === undefined) {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    return;
  }
  res.writeHead(200, { "content-type": made.type, ...(made.headers ?? {}) }).end(made.body);
});
site.listen(SITE_PORT, "127.0.0.1");

// The stand-in for your Sylo's edge: one WebSocket the extension opens, `box_admit` first, then `box_open`, then the box's frames.
type Result = { outcome: string; code?: string; detail?: string; text?: string };
let socket: ServerWebSocket | undefined;
const admitted = Promise.withResolvers<void>();
const helloed = Promise.withResolvers<number>();
const waiting = new Map<string, (result: Result) => void>();
let nextCall = 1;
const link = createHttpServer((_, res) => res.writeHead(426).end());
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => {
  const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  ws.listen({
    message: (data) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      if ((JSON.parse(text) as { type?: string }).type === "box_admit") {
        admitted.resolve();
        ws.send('{"v":1,"type":"box_open"}');
        return;
      }
      const decoded = decodeFromBox(text);
      if (!decoded.ok) {
        return;
      }
      if (decoded.frame.type === "hello") {
        ws.send(encodeFromSylo({ type: "welcome", minor: decoded.frame.minor }));
        helloed.resolve(decoded.frame.minor);
      } else if (decoded.frame.type === "host_result") {
        waiting.get(decoded.frame.callId)?.(decoded.frame as unknown as Result);
      }
    },
    close: () => undefined,
  });
});
link.listen(LINK_PORT, "127.0.0.1");

function call(op: string, args: Record<string, unknown> = {}): Promise<Result> {
  const callId = `sw-${nextCall++}`;
  return new Promise((resolve) => {
    waiting.set(callId, resolve);
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs: 30_000, origin: "task", work: "sw-e2e" }));
  });
}
const said = (result: Result): string =>
  `${result.outcome}${result.code === undefined ? "" : `:${result.code}`}${result.detail === undefined ? "" : `:${result.detail}`}`;

interface Target {
  readonly id: string;
  readonly type: string;
  readonly url: string;
  readonly title: string;
}
const targets = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()) as Target[];
const pagesOf = async (): Promise<Target[]> => (await targets()).filter((each) => each.type === "page");
async function openTab(url: string): Promise<Target> {
  return (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json()) as Target;
}
async function until<T>(what: string, read: () => Promise<T | undefined>, seconds = 20): Promise<T> {
  for (let at = 0; at < seconds * 4; at += 1) {
    const found = await read().catch(() => undefined);
    if (found !== undefined) {
      return found;
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const profile = mkdtempSync(join(tmpdir(), "sylo-sw-profile-"));
mkdirSync(join(profile, "Default"), { recursive: true });
const chromeArgs = (extension: string | undefined): string[] => [
  "--headless=new",
  "--use-mock-keychain",
  "--password-store=basic",
  ...(process.platform === "linux" ? ["--no-sandbox"] : []),
  `--user-data-dir=${profile}`,
  `--remote-debugging-port=${DEBUG_PORT}`,
  ...(extension === undefined ? [] : [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`]),
  "--host-resolver-rules=MAP *.example.com 127.0.0.1, MAP *.example.org 127.0.0.1",
  `--ignore-certificate-errors-spki-list=${spki}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--window-size=1280,900",
  "about:blank",
];
let chrome: ChildProcess | undefined;
let failure: unknown;
const stop = async (): Promise<void> => {
  const running = chrome;
  if (running === undefined || running.exitCode !== null) {
    return;
  }
  const gone = new Promise<void>((resolve) => running.once("exit", () => resolve()));
  running.kill("SIGTERM");
  await Promise.race([gone, sleep(15_000)]);
};
try {
  // The person's Chrome before Sylo: it visits the site, which installs its service worker, and is closed. The profile keeps the worker.
  chrome = spawn(String(values.chrome), chromeArgs(undefined), { stdio: "ignore" });
  await until("the first Chrome", async () => ((await targets()).length > 0 ? true : undefined));
  await openTab(`${SHOP}/app/register`);
  await until("the worker to register", async () => ((await pagesOf()).some((each) => each.title === "registered") ? true : undefined));
  const warm = await openTab(`${SHOP}/app/page`);
  const answeredByWorker = await until("the worker to answer", async () =>
    (await pagesOf()).find((each) => each.id === warm.id)?.title === "From worker" ? true : undefined,
  );
  step("worker_answers_in_the_persons_own_tabs", answeredByWorker);
  await stop();
  hits.clear();

  // The same profile, now with the extension: a task in Chrome opens the site's page twice.
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-sw-e2e",
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      exp: Date.now() + 3_600_000,
      // The site is served from this computer's loopback, so its host is tolerated there; rebind.example.org is not.
      dev: { loopbackHosts: ["shop.example.com"] },
    }),
  );
  chrome = spawn(String(values.chrome), chromeArgs(String(values.extension)), { stdio: "ignore" });
  await admitted.promise;
  step("hello_minor", await helloed.promise);
  // The profile kept the worker: a tab of the person's own, not Sylo's, is answered by it.
  const own = await openTab(`${SHOP}/app/page`);
  const ownTitle = await until("the worker to answer the person's tab", async () => {
    const title = (await pagesOf()).find((each) => each.id === own.id)?.title;
    return title === "From worker" || title === "From network" ? title : undefined;
  });
  check("the_profile_kept_the_worker_and_it_answers_the_persons_own_tab", ownTitle === "From worker");
  await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/close/${own.id}`);
  hits.clear();

  const first = await call("open", { url: `${SHOP}/app/page` });
  step("first_load", said(first));
  const seenFirst = await call("observe");
  step("first_observe", String(seenFirst.text).slice(0, 200));
  const second = await call("open", { url: `${SHOP}/app/page?second=1` });
  step("second_load", said(second));
  const seenSecond = await call("observe");
  step("second_observe", String(seenSecond.text).slice(0, 200));
  await sleep(1500);
  const open = await pagesOf();
  const sylos = open.filter((each) => each.url.startsWith(`${SHOP}/app/page`));
  step(
    "tabs_in_chrome",
    open.map((each) => each.url),
  );
  step("site_hits", Object.fromEntries(hits));
  check("both_loads_are_done", first.outcome === "done" && second.outcome === "done");
  check("the_pages_come_from_the_network", String(seenFirst.text).includes("From network") && String(seenSecond.text).includes("From network"));
  check("the_task_tab_stays_open", sylos.length === 1 && sylos[0]?.url.endsWith("?second=1") === true);
  check("the_site_got_both_pages_and_their_frames", (hits.get("GET /app/page") ?? 0) >= 2 && (hits.get("GET /app/frame") ?? 0) >= 2);
  check("the_tab_is_in_the_task_list", String((await call("tabs_list")).text).includes("app/page"));

  // A page of a private name is still shut, and the call that was running is told why.
  const rebound = await call("open", { url: `${REBIND}/rebind` });
  step("private_name_load", said(rebound));
  check("a_private_answer_is_a_stated_outcome", rebound.outcome === "failed" && rebound.detail === "guard_private_answer");

  const failedChecks = Object.entries(checks).filter(([, ok]) => !ok);
  if (failedChecks.length > 0) {
    throw new Error(`checks failed: ${failedChecks.map(([name]) => name).join(", ")}`);
  }
} catch (error) {
  failure = error;
  step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
} finally {
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ ...report, checks }, null, 2));
  await stop();
  socket?.close(1000);
  link.close();
  site.close();
  setTimeout(() => {
    rmSync(profile, { recursive: true, force: true });
    rmSync(certDir, { recursive: true, force: true });
    process.exit(failure === undefined ? 0 : 1);
  }, 1000);
}
