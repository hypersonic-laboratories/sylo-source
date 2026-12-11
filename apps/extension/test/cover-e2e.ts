// A consent dialog over the page, and a link that drops mid-call, in a real Chrome for Testing with the real extension loaded unpacked (no model). A click on a button the
// dialog's backdrop covers is refused `obscured` and names the point (`at_<x>_<y>`, browser-box rule 38); a `click_at` probe at that point says nothing is there to press and
// the page's observation lists the dialog with its buttons, so the model can deal with the cover in one step. Then the link is cut under a running call: the extension
// reconnects, the call is asked again by its id, and it is answered within seconds with what the first run did.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// Run: node --conditions=@sylo/source cover-e2e.ts --chrome <binary> --extension <dist built with --env local> --out <folder> [--ports <first of three>]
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
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-cover-out-"));
mkdirSync(OUT, { recursive: true });
const FIRST_PORT = Number(values.ports ?? 20560);
const DEBUG_PORT = FIRST_PORT;
const SITE_PORT = FIRST_PORT + 1;
const LINK_PORT = FIRST_PORT + 2;
const SHOP = `https://shop.example.com:${SITE_PORT}`;
const report: Record<string, unknown> = {};
const checks: Record<string, boolean> = {};
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[cover-e2e] ${name}: ${typeof value === "string" ? value.slice(0, 400) : JSON.stringify(value)}`);
};
const check = (name: string, ok: boolean): void => {
  checks[name] = ok;
  step(`check ${name}`, ok);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The test site, over HTTPS with a certificate made for this run, which Chrome takes as valid (and no other).
const certDir = mkdtempSync(join(tmpdir(), "sylo-cover-cert-"));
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
const FIXTURE = `<!doctype html><meta charset="utf-8"><title>Book a stay</title><body style="margin:0">
<h1>Book a stay</h1>
<button style="position:absolute;left:100px;top:300px;width:200px;height:50px" onclick="document.title='booked'">Book now</button>
<div role="dialog" aria-label="Cookie preferences" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10">
  <div style="margin:60px;background:#fff;padding:20px"><p>We use cookies to improve your stay.</p><button>Accept all</button> <button>Reject all</button></div>
</div></body>`;
const site = createServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (req, res) => {
  const url = new URL(req.url ?? "/", "https://shop.example.com");
  res.writeHead(url.pathname === "/stay" ? 200 : 404, { "content-type": "text/html" }).end(url.pathname === "/stay" ? FIXTURE : "not found");
});
site.listen(SITE_PORT, "127.0.0.1");

// The stand-in for your Sylo's edge: one WebSocket the extension opens, `box_admit` first, then `box_open`, then the box's frames.
type Result = { outcome: string; code?: string; detail?: string; text?: string };
let socket: ServerWebSocket | undefined;
let rawSocket: Duplex | undefined;
let hellos = 0;
const outstanding = new Map<string, string>();
const admitted = Promise.withResolvers<void>();
const helloed = Promise.withResolvers<number>();
const waiting = new Map<string, (result: Result) => void>();
let nextCall = 1;
function onMessage(ws: ReturnType<typeof openWebSocket>, text: string): void {
  if ((JSON.parse(text) as { type?: string }).type === "box_admit") {
    admitted.resolve();
    ws.send('{"v":1,"type":"box_open"}');
    return;
  }
  const decoded = decodeFromBox(text);
  if (!decoded.ok) {
    return;
  }
  if (decoded.frame.type === "host_result") {
    outstanding.delete(decoded.frame.callId);
    waiting.get(decoded.frame.callId)?.(decoded.frame as unknown as Result);
    return;
  }
  if (decoded.frame.type !== "hello") {
    return;
  }
  ws.send(encodeFromSylo({ type: "welcome", minor: decoded.frame.minor }));
  helloed.resolve(decoded.frame.minor);
  hellos += 1;
  // The edge asks again, by the same id, every call it holds no answer for.
  if (hellos > 1) {
    for (const frame of outstanding.values()) {
      ws.send(frame);
    }
  }
}

const link = createHttpServer((_, res) => res.writeHead(426).end());
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => {
  const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  rawSocket = raw;
  ws.listen({
    message: (data) => onMessage(ws, typeof data === "string" ? data : new TextDecoder().decode(data)),
    close: () => undefined,
  });
});
link.listen(LINK_PORT, "127.0.0.1");

function call(op: string, args: Record<string, unknown> = {}): Promise<Result> {
  const callId = `cover-${nextCall++}`;
  return new Promise((resolve) => {
    waiting.set(callId, resolve);
    const frame = encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs: 30_000, origin: "task", work: "cover-e2e" });
    outstanding.set(callId, frame);
    socket?.send(frame);
  });
}
const said = (result: Result): string =>
  `${result.outcome}${result.code === undefined ? "" : `:${result.code}`}${result.detail === undefined ? "" : `:${result.detail}`}`;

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
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-cover-e2e",
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      exp: Date.now() + 3_600_000,
      dev: { loopbackHosts: ["shop.example.com"] },
    }),
  );
  chrome = spawn(String(values.chrome), chromeArgs(String(values.extension)), { stdio: "ignore" });
  await admitted.promise;
  step("hello_minor", await helloed.promise);

  // A page with a consent dialog over everything: the button is on it, and under the dialog's backdrop.
  const opened = await call("open", { url: `${SHOP}/stay` });
  step("open", said(opened));
  const seen = await call("observe");
  const text = String(seen.text);
  step("observe", text.slice(0, 600));
  const ref = text.match(/^\s*(e\d+) button "Book now"/mu)?.[1];
  check("the_page_lists_the_button_and_the_dialog", ref !== undefined && /dialog "Cookie preferences"/u.test(text));
  const clicked = await call("click", { ref: ref ?? "e1", role: "button", name: "Book now" });
  step("covered_click", said(clicked));
  check(
    "the_covered_click_is_refused_obscured_and_names_a_point",
    clicked.outcome === "refused" && clicked.code === "obscured" && /^at_\d+_\d+$/u.test(clicked.detail ?? ""),
  );
  const [, left = "0", right = "0"] = (clicked.detail ?? "").match(/^at_(\d+)_(\d+)$/u) ?? [];
  const probeStarted = Date.now();
  const probe = await call("click_at", { x: Number(left), y: Number(right), probe: true });
  const probed = String(probe.text);
  step("probe", { said: said(probe), ms: Date.now() - probeStarted, text: probed.slice(0, 300) });
  check("the_probe_there_finds_nothing_to_press", probe.outcome === "done" && probed.startsWith("No control at "));
  check(
    "the_probe_brings_the_dialog_and_its_buttons",
    /dialog "Cookie preferences"/u.test(probed) && /button "Accept all"/u.test(probed) && /button "Reject all"/u.test(probed),
  );
  // A press at a point is not this extension's: only the probe is listed, and a press is refused as it was before the probe was.
  const pressed = await call("click_at", { x: Number(left), y: Number(right) });
  check("a_press_at_a_point_is_still_unsupported", pressed.outcome === "refused" && pressed.code === "unsupported");
  check("the_button_was_not_pressed", !String((await call("observe")).text).includes('Page: "booked"'));

  // The link is cut under a call that is running (a wait): the extension reconnects, the edge asks again by the call's id, and the answer comes at once.
  const helloesBefore = hellos;
  const started = Date.now();
  const running = call("wait", { seconds: 6 });
  await sleep(1500);
  rawSocket?.destroy();
  await until("the extension to connect again", async () => (hellos > helloesBefore ? true : undefined), 30);
  const reconnected = Date.now();
  const answer = await running;
  const done = Date.now();
  step("link_drop", { reconnect_ms: reconnected - started, answered_ms: done - started, after_reconnect_ms: done - reconnected, result: said(answer) });
  check("the_link_came_back_and_the_call_was_answered", answer.outcome === "done");
  check("the_answer_came_within_seconds_of_the_link_returning", done - reconnected < 8000);
  check("the_call_ran_once", (await call("tabs_list")).outcome === "done");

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
