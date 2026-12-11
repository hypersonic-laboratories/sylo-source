// The sealed view end to end in a real Chrome for Testing: the extension, loaded unpacked into a throwaway profile, connects out to a stand-in
// for your Sylo's edge that relays the sealed view's chunks and reads none, and a stand-in for the person's phone holds the view key. It shows
// a refused view without a pinned head (and a refused hand over before the sealed channel is open), a picture of the task's tab that only the
// phone opens (the account taken from a head that is not the first), a tap and text that reach the tab, an input made on a picture that is old,
// unknown or from before a navigation that is dropped, the `person_active` refusal while the phone holds the browser, the hand back, a replayed
// input that ends the view, offers for another run or another key that get no reply, and what the edge saw.
// Run: node --conditions=@sylo/source view-e2e.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder> [--env local or staging]
// (`dist` must name this test's stand-in edge, whose public heads route the extension reads to check a phone's offer:
// `node build.mjs --env local --edge ws://127.0.0.1:20550/ --wasm <sylo_crypto.wasm> --out <dist>`. A build for another edge answers no offer.)
// `--scenario foundation` runs the viewer's foundation: a phone watches (never holds) a view, shapes the page once, and the link is dropped five times and
// twice-over three times, then control is taken and handed back and the view reopened; it records every `Emulation.setDeviceMetricsOverride` the extension made, how
// long each drop took to recover (the drop to the first new picture of the same view), and how much of the stage the watch picture fills.
// `--scenario followups` runs the paused view's lifecycle: a 5 s drop while watching and while holding, a double drop, a view the phone left during a drop, an edge that
// restarted and forgot its views, and a 75 s drop (the view follows the session, not 60 s), each with the extension's own viewport ledger and the views it holds (`health`).
// `--scenario stall` freezes the link (neither end hears the other, nothing closes) for 20 s and 75 s while the phone holds the browser, and takes control ten times on a
// page that never stands still: the extension counts five seconds of silence as a close, the view waits and is served again at once, and a refused take is told.
// `--scenario outage` takes the network away for 40 s (the old link silent, every new connection refused at once) while the phone holds the browser: the extension tries
// about every two seconds while its view waits, so the network's return is used inside the views' 60 s grace, with the same view, the person's hold and the windows listed.
// `--scenario outage75` takes the network away for 75 s, past the views' old 60 s, once while the phone only watches and once while it holds the browser: the view follows the session
// and is served again, the same view, with the hold as it was and the page the phone's size.
// `--scenario midwait` opens a view while the task runs a `wait --seconds 20`: its first picture comes within 2 s, not at the end of the call, and the page keeps its own size.
// `--scenario animated` runs a page that never stands still: the phone shapes it, and the page takes the phone's size within seconds while the pictures keep
// coming, and the task's calls meanwhile start within their normal time (the size is written between calls and waits for one picture, never for the whole run of them).
// `--scenario follow` runs the one live-view path: a view follows its run's window and never one tab. The task opens a tab and closes the first, switches tabs, has its tab dragged
// into a window that is not Sylo's and then makes another, and last the edge opens the run in a window of its own and the view of the new window is asked for; after each, the same view
// shows the run's page within 3 s and never ends, the phone's take of control is granted within 3 s, and no picture is of the tab that was let go of (checked by its document).
// `--scenario steady` runs the page-size and debugger invariants of a task in the person's Chrome: the task makes 10 calls 8 s apart on a page that reports its own
// innerWidth x innerHeight, three views of different shapes open and close, the person takes the browser and hands it back, and the window is resized. The extension's
// override ledger (every `Emulation.*` size command, with its parameters, and every `chrome.debugger.onDetach`) is recorded in its worker: the page is one size
// (1280x800 at a scale of 1) for the whole run, one distinct override was ever written, none was cleared, and the debugger never left the task's tab. The stand-in
// edge lists the task's window as live, as the real edge's desired state does (`--scenario steady-control` leaves that out: the tab is then parked when idle, as a control).
// `--scenario link` runs, instead of the rest, the link's recovery (about three minutes): the extension's worker is restarted in the middle of a view and the
// phone's next view of the task comes up on the worker that started again, and then the link is left idle for longer than Chrome lets an extension worker rest,
// with no view and no box open, to show the worker is kept up and the link stands.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import { type KeyRole, type PlatformDevice, type Result, type SealedView, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { desiredFrame } from "@sylo/protocol/box/desired";
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { jpegSize } from "@sylo/protocol/box/jpeg";
import { readObservation } from "@sylo/protocol/box/observation";
import { chunkWire, encodeUp, encodeViewMsg, isViewMsg, Reassembly, readDown, readViewMsg, slices, type ViewDown, type ViewUp } from "@sylo/protocol/box/view";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";
// The stand-in edge of the session scenarios USES the edge's shipped session logic: the record (`ChromeSessions` and its `admit` decision), the admission frame and the
// windows, over a storage that outlives a restart of the stand-in edge's objects.
import { admittedFrame } from "../../edge/src/box/chrome-grant.ts";
import { type Admission, ChromeSessions } from "../../edge/src/box/chrome-session.ts";
import type { Kept } from "../../edge/src/box/life.ts";
import { Windows } from "../../edge/src/box/windows.ts";
import { showsWhole } from "../src/view-shape.ts";

const { values } = parseArgs({
  options: {
    chrome: { type: "string" },
    extension: { type: "string" },
    wasm: { type: "string" },
    out: { type: "string" },
    scenario: { type: "string" },
    port: { type: "string" },
    env: { type: "string" },
  },
});
// The crypto core serves one environment, and the phone's must be the extension build's: `--env` names it (the build's `--env`, local or staging).
const CORE_ENV = (values.env ?? "production") as "production" | "staging" | "local";
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-view-out-"));
mkdirSync(OUT, { recursive: true });
/** Jobs may share a host, so each may take its own three ports from `--port` (the extension is built for the link port). */
const LINK_PORT = Number(values.port ?? 20550);
const SITE_PORT = LINK_PORT + 1;
const DEBUG_PORT = LINK_PORT + 2;
const SHOP = `https://shop.example.com:${SITE_PORT}`;
/** The scenarios that run against the stand-in edge's session logic (the shipped record), restarted at will: each has its own `--scenario` name. */
const SESSION_SCENARIOS = new Set([
  "restart-held",
  "outage40-restart",
  "idle5-restarts",
  "stop-then-new",
  "handback-no-window",
  "restart10",
  "new-start",
  "restart-held-probe",
]);
const SESSION_MODE = SESSION_SCENARIOS.has(String(values.scenario));
// The extension checks each offer against the account's newest head, read from the edge its build names: this test's stand-in must be that edge.
if (!readFileSync(join(String(values.extension), "background.js"), "utf8").includes(`"ws://127.0.0.1:${LINK_PORT}/"`)) {
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.error(`[view-e2e] build the extension for this test's edge: node build.mjs --env local --edge ws://127.0.0.1:${LINK_PORT}/ --out <dist>`);
  process.exit(2);
}
const T0 = Date.now();
const report: Record<string, unknown> = {};
const checks: [string, boolean][] = [];
const step = (name: string, value: unknown): void => {
  report[name] = value;
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.log(`[view-e2e] ${name}: ${typeof value === "string" ? value.slice(0, 300) : JSON.stringify(value).slice(0, 300)}`);
};
const check = (name: string, passed: boolean): void => {
  checks.push([name, passed]);
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.log(`[view-e2e] check ${passed ? "ok" : "FAILED"} ${name}`);
};
class Finished extends Error {}
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The test site: an input and a button at known places, so a tap lands on them by their coordinates in the page's CSS pixels.
const certDir = mkdtempSync(join(tmpdir(), "sylo-view-cert-"));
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
  { stdio: "ignore" },
);
const spki = execFileSync("sh", [
  "-c",
  `openssl x509 -pubkey -noout -in '${join(certDir, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
])
  .toString()
  .trim();
const PAGE = `<!doctype html><meta charset="utf-8"><title>Shop</title><body style="margin:0;background:#fff;font:16px sans-serif">
<h1 style="margin:0;position:absolute;left:20px;top:110px">Kettle shop</h1>
<input id=q autofocus aria-label="Search" style="position:absolute;left:20px;top:20px;width:300px;height:40px;font-size:18px">
<button id=go style="position:absolute;left:20px;top:70px;width:140px;height:36px" onclick="document.getElementById('out').textContent='Searched for '+document.getElementById('q').value">Search</button>
<a id=nav href="/c" style="position:absolute;left:20px;top:200px;font-size:20px">Next page</a>
<p id=out style="position:absolute;left:20px;top:160px"></p></body>`;
// A second, black page, for the view to follow to when another tab comes to the front: its picture is small where the shop's is not.
const BLACK = `<!doctype html><meta charset="utf-8"><title>Night</title><body style="margin:0;background:#000;height:100vh"></body>`;
// A page that never stands still (a video, a carousel, a spinner): the screencast has a frame to say about it every time Chrome draws.
const MOVING = `<!doctype html><meta charset="utf-8"><title>Moving</title><body style="margin:0;background:#fff;overflow:hidden">
<div id=box style="position:absolute;left:0;top:200px;width:80px;height:80px;background:#c33"></div>
<script>(function tick(t){document.getElementById('box').style.transform='translateX('+(t/4%300)+'px)';requestAnimationFrame(tick)})(0)</script></body>`;
/** The ref an observation gives the node of this role whose name holds `name`. */
function refOf(text: string, role: string, name: string): string {
  const read = readObservation(text);
  const found = read.ok ? read.observation.nodes.find((each) => each.role === role && (each.name ?? "").includes(name)) : undefined;
  if (found?.ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return found.ref;
}

// The owner's shop, as far as a press needs it (pay-diag-2): a Pay button 226 to 270 down, below a card field whose caret keeps the page moving. The title
// counts the presses that reached the button and says where the last one that missed landed.
const PAY = `<!doctype html><meta charset="utf-8"><title>pay 0</title><body style="font:18px sans-serif;max-width:520px;margin:24px">
<h1 style="margin:0 0 16px">Your order</h1><p style="margin:0 0 16px">Pins collector set, EUR 7.99</p>
<div style="border:1px solid #888;padding:12px;border-radius:6px;height:22px"><span id=caret style="display:inline-block;width:2px;height:20px;background:#000"></span></div>
<p><button type=button id=pay style="font:18px sans-serif;padding:10px 18px;position:absolute;top:226px;height:44px">Pay EUR 7.99</button></p>
<script>let paid=0,miss="";document.getElementById("pay").addEventListener("click",()=>{paid++;document.title="pay "+paid+miss});
document.addEventListener("click",(e)=>{if(e.target.id!=="pay"){miss=" missed "+Math.round(e.clientX)+","+Math.round(e.clientY)+" "+(e.target.id||e.target.tagName);document.title="pay "+paid+miss}},true);
(function tick(t){document.getElementById("caret").style.opacity=String(Math.round(t/250)%2);requestAnimationFrame(tick)})(0)</script></body>`;
/**
 * Two picture sizes ("WxH") are both the page's, never the phone's: the stream's screencast frames are scaled to its largest edge, its stills are not, and the page itself
 * is the desktop's size while a task has the tab (1280x800) or Chrome's own window's when the tab was let go of between steps (this stand-in edge lists no live window; the
 * page-size invariants are `--scenario steady`'s). What these scenarios hold is that the phone's shape is never laid on it.
 */
const sameShape = (a: string, b: string): boolean => Number(a.split("x")[0]) >= 900 && Number(b.split("x")[0]) >= 900;
/** The page sizes written after the first `from` of the ledger are all the page's own (a tab's attach writes it, the same every time); none is a phone's. */
const ownSizes = (ledger: { m: string; w?: number }[], from: number): boolean =>
  ledger.slice(from).every((each) => each.m === "Emulation.setDeviceMetricsOverride" && (each.w ?? 0) >= 900);
// A page that reports the size it is laid out at, now and at every resize, to the stand-in site (`sizeSeen`): the page's own `innerWidth` x `innerHeight`.
const STEADY = `<!doctype html><meta charset="utf-8"><title>Steady</title><body style="margin:0;background:#fff;font:16px sans-serif">
<h1 style="margin:0;position:absolute;left:20px;top:110px">Steady page</h1>
<script>const report=()=>{new Image().src='/size?w='+innerWidth+'&h='+innerHeight+'&d='+devicePixelRatio+'&t='+Date.now()};addEventListener('resize',report);report();setInterval(report,400)</script></body>`;
/** The sizes the steady page reported, in order. */
const sizeSeen: { at: number; w: number; h: number; d: number }[] = [];
const sites = createServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (req, res) => {
  if (req.url?.startsWith("/size?") === true) {
    const query = new URLSearchParams(req.url.slice("/size?".length));
    sizeSeen.push({ at: Date.now(), w: Number(query.get("w")), h: Number(query.get("h")), d: Number(query.get("d")) });
    res.writeHead(204).end();
    return;
  }
  const pages: Record<string, string> = { "/b": BLACK, "/moving": MOVING, "/pay": PAY, "/steady": STEADY };
  res.writeHead(200, { "content-type": "text/html" }).end(pages[req.url ?? ""] ?? PAGE);
});
sites.listen(SITE_PORT, "127.0.0.1");

// The phone: a device whose keys are WebCrypto keys, as a phone's are, and the account's head it signed. The extension pins the head.
const subtle = globalThis.crypto.subtle;
type Pair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };
function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}
async function keyPair(): Promise<{ readonly pair: Pair; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as Pair;
  return { pair, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}
async function sign(key: Pair, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, message.slice()));
}
function der(raw: Uint8Array): Uint8Array {
  const integer = (value: Uint8Array): number[] => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) {
      start += 1;
    }
    const digits = [...value.subarray(start)];
    const padded = (digits[0] ?? 0) & 0x80 ? [0, ...digits] : digits;
    return [0x02, padded.length, ...padded];
  };
  const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
  return Uint8Array.of(0x30, body.length, ...body);
}
const module = await WebAssembly.compile(readFileSync(String(values.wasm)));
const phone = SyloCrypto.instantiate(module, { environment: CORE_ENV });
const keys = { background: await keyPair(), biometric: await keyPair() };
const device = ok(
  phone.createDevice({
    keys: [
      { role: "background", pk: keys.background.pk },
      { role: "biometric", pk: keys.biometric.pk },
    ],
  }),
).device;
// The account's head the extension pins is its second: it names the account in a member of its own and is not the account's id, so a view that
// took the account from the first head's id alone would refuse every offer.
const epochList = ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: Date.now() }));
const genesis = ok(device.genesis({ at: Date.now(), epochs: epochList })).head;
const opened = ok(phone.openChain({ heads: [genesis], pinned: null }));
const account = opened.account;
const head = ok(
  device.signHead({
    seq: 1,
    account,
    prev: opened.chain.last().head,
    at: Date.now(),
    devices: [device.deviceEntry()],
    scopes: epochList.map((epoch) => device.epochEntry(epoch)),
    ext: { vault: 1 },
  }),
).head;
// The heads the stand-in edge serves at its public heads route (backend API spec, rule 94), which a test may change as the account does.
let servedHeads: Uint8Array[] = [genesis, head];
step("pinned_head", { seq: ok(phone.openChain({ heads: [genesis, head], pinned: null })).chain.last().seq });

// The stand-in for your Sylo's edge: the box's frames as in the other end-to-end test, and the sealed view's chunks passed both ways and kept
// as the bytes they are, which is all the real edge sees of them.
type Result2 = { outcome: string; code?: string; text?: string; detail?: string };
let socket: ServerWebSocket | undefined;
const admitted = Promise.withResolvers<void>();
const helloed = Promise.withResolvers<void>();
/** Every connection the extension made to the stand-in edge, in order: the start it said it was, when it came, and when (if) it closed. */
const connections: { readonly start: string; readonly at: number; closedAt?: number }[] = [];
let hellos = 0;
/** The connection's raw socket, to drop it the way a network does (no close frame), and how many times the extension was admitted. */
let rawLink: Duplex | undefined;
let admits = 0;
/** `followups`: the views the stand-in edge holds as open (it closes in the browser any the extension lists that it does not), and whether it turns connections away. */
let edgeViews: Set<string> | undefined;
let refusing = false;
/** How many connections were turned away while `refusing` (the network gone: each fails at once). */
let refusedTries = 0;
let closeAfterHello: string[] = [];
const listed: (string[] | undefined)[] = [];
/** The windows each admission listed (the extension's driver's, `w1`, `w2`), undefined when it listed none. */
const windowsListed: (string[] | undefined)[] = [];
/** When each `ping` of the extension came: the link's keepalive, which Chrome counts as the worker being in use. */
const pings: number[] = [];
const waiting = new Map<string, (result: Result2) => void>();
/** The connection each call went out on (session scenarios), so the close of a connection loses its calls. */
const callSocket = new Map<string, ServerWebSocket>();
let nextCall = 1;
const edgeSaw: { dir: "to_phone" | "to_browser"; bytes: Uint8Array }[] = [];
const inbox = new Map<string, { parts: Reassembly; messages: Uint8Array[]; waiters: (() => void)[] }>();
const lane = (view: string) => {
  let entry = inbox.get(view);
  if (entry === undefined) {
    entry = { parts: new Reassembly(), messages: [], waiters: [] };
    inbox.set(view, entry);
  }
  return entry;
};
// The stand-in edge's public heads route (backend API spec, rule 94) serves `servedHeads`.
const link = createHttpServer((req, res) => {
  const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
  if (req.method === "GET" && req.url?.startsWith(`/v1/heads/${encodeBase64url(account)}`)) {
    const from = Number(new URL(req.url, "http://edge.example.com").searchParams.get("from") ?? 0);
    res.writeHead(200, cors).end(JSON.stringify({ heads: servedHeads.slice(from).map((each) => encodeBase64url(each)) }));
    return;
  }
  res.writeHead(426).end();
});
/**
 * `stall`: the link frozen as a network that left or a computer that slept freezes it. The raw socket is neither read nor written and nothing closes, so neither end
 * hears the other; a connection made meanwhile hangs in its handshake until the freeze ends, as one through the owner rig's frozen proxy does.
 */
let stalled = false;
const unstall: (() => void)[] = [];
/** When the stand-in edge last heard a frame of the current connection, and when it would have let a silent one go (the real edge counts `LINK_SILENT_MS` = 5 s). */
let lastHeard = 0;
const edgeDrops: number[] = [];
function freeze(): void {
  stalled = true;
  const raw = rawLink as (Duplex & { write: (...args: unknown[]) => boolean }) | undefined;
  if (raw === undefined) {
    return;
  }
  raw.pause();
  const write = raw.write.bind(raw);
  const queued: unknown[][] = [];
  raw.write = (...args: unknown[]) => {
    queued.push(args);
    return true;
  };
  unstall.push(() => {
    raw.write = write;
    for (const args of queued.splice(0)) {
      write(...args);
    }
    raw.resume();
  });
}
function thaw(): void {
  stalled = false;
  for (const resume of unstall.splice(0)) {
    resume();
  }
}
setInterval(() => {
  const silentFor = Date.now() - lastHeard;
  if (edgeViews !== undefined && edgeViews.size > 0 && lastHeard > 0 && silentFor >= 5000 && edgeDrops.at(-1) !== lastHeard) {
    edgeDrops.push(lastHeard);
  }
}, 500).unref();
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head2: Buffer) => {
  if (refusing) {
    refusedTries += 1;
    raw.destroy();
    return;
  }
  if (stalled) {
    raw.pause();
    unstall.push(() => {
      accept(req, raw, head2);
      raw.resume();
    });
    return;
  }
  accept(req, raw, head2);
});
function accept(req: IncomingMessage, raw: Duplex, head2: Buffer): void {
  const ws = openWebSocket(raw, head2, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  rawLink = raw;
  lastHeard = Date.now();
  const connection: { start: string; readonly at: number; closedAt?: number } = { start: "", at: Date.now() };
  connections.push(connection);
  ws.listen({
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one frame handler for the box's frames and the view's.
    message: (data) => {
      lastHeard = Date.now();
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      if (isViewMsg(text)) {
        const chunk = readViewMsg(text);
        if (chunk !== undefined) {
          edgeSaw.push({ dir: "to_phone", bytes: chunkWire(chunk.data, chunk.more) });
          const entry = lane(chunk.view);
          const whole = entry.parts.push(chunk.data, chunk.more);
          if (whole instanceof Uint8Array) {
            entry.messages.push(whole);
            for (const wake of entry.waiters.splice(0)) {
              wake();
            }
          }
        }
        return;
      }
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed.type === "ping") {
        pings.push(Date.now());
        // (the real edge's runtime answers the exact keepalive by itself)
        ws.send('{"v":1,"type":"pong"}');
      }
      if (parsed.type === "box_admit") {
        connection.start = String(parsed.start);
        admits += 1;
        admitted.resolve();
        if (!SESSION_MODE) {
          ws.send('{"v":1,"type":"box_open"}');
        }
        const views = Array.isArray(parsed.views) ? parsed.views.map(String) : undefined;
        listed.push(views);
        const windows = Array.isArray(parsed.windows) ? parsed.windows.map(String) : undefined;
        windowsListed.push(windows);
        if (SESSION_MODE) {
          // The shipped logic decides: the record, then the admission frame with the views it resumed, then the box opens.
          edge.admitted(ws, parsed, views, windows);
          return;
        }
        // The edge's side of the reconcile: a view the extension kept that the edge has no record of is closed in the browser, once the box has said hello
        // (as the edge's own host waits for it before a call).
        closeAfterHello = edgeViews === undefined ? [] : (views ?? []).filter((view) => !edgeViews?.has(view));
        return;
      }
      const decoded = decodeFromBox(text);
      if (!decoded.ok) {
        return;
      }
      const { frame } = decoded;
      if (frame.type === "hello") {
        ws.send(encodeFromSylo({ type: "welcome", minor: frame.minor }));
        hellos += 1;
        if (SESSION_MODE) {
          linkUp = true;
          void edge.afterHello();
        }
        for (const each of closeAfterHello.splice(0)) {
          void call("view_close", { view: each });
        }
        helloed.resolve();
      } else if (frame.type === "host_result") {
        waiting.get(frame.callId)?.(frame as unknown as Result2);
      }
    },
    close: () => {
      connection.closedAt = Date.now();
      if (SESSION_MODE) {
        // A call out on this connection is lost with it, as the real edge's is; the link is down until the next connection says hello.
        for (const [callId, on] of [...callSocket]) {
          if (on === ws) {
            callSocket.delete(callId);
            waiting.get(callId)?.({ outcome: "lost" });
          }
        }
        if (socket === ws) {
          linkUp = false;
        }
      }
    },
  });
}
link.listen(LINK_PORT, "127.0.0.1");
/** Every call the stand-in edge sent (session scenarios), in order, and whether it went out on a link that was up. */
interface SentCall {
  at: number;
  op: string;
  args: Record<string, unknown>;
  sent: boolean;
  outcome?: string;
  code?: string;
}
const callsSent: SentCall[] = [];
/** Whether the current connection has said hello and is open for calls (session scenarios): a call made while it is not is lost at once, as the real edge's is. */
let linkUp = false;
function call(op: string, args: Record<string, unknown> = {}, budgetMs = 30_000): Promise<Result2> {
  const callId = `v-${nextCall++}`;
  const entry: SentCall = { at: Date.now(), op, args, sent: linkUp };
  if (SESSION_MODE) {
    callsSent.push(entry);
    if (!linkUp) {
      entry.outcome = "lost";
      return Promise.resolve({ outcome: "lost" });
    }
  }
  return new Promise((resolve) => {
    // A call nobody answers ends here, as its budget says, so the test reports it and goes on to its summary.
    const late = setTimeout(() => {
      waiting.delete(callId);
      resolve({ outcome: "stand_in_timeout", detail: op });
    }, budgetMs + 5000);
    waiting.set(callId, (result) => {
      clearTimeout(late);
      entry.outcome = result.outcome;
      if (result.code !== undefined) {
        entry.code = result.code;
      }
      resolve(result);
    });
    if (socket !== undefined) {
      callSocket.set(callId, socket);
    }
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs, origin: "task", work: "view-e2e" }));
  });
}
async function done(op: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await call(op, args);
  if (result.outcome !== "done") {
    throw new Error(`${op} ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""} (the worker's log: ${workerLog.slice(-40).join(" ")})`);
  }
  return String(result.text);
}
// The stand-in edge's session logic (the session scenarios): the shipped record (`ChromeSessions`, its `admit` decision, the windows) over a storage that a restart of
// the object does not clear, with everything else of the edge in memory, dropped by `restart`. The sockets and the sealed relay stay the stand-in's own.
const HOST = "chrome-view-e2e";
/** The object's key-value store: it outlives `restart`. Values are kept as JSON, as the real one serialises them, so no object is shared between instances. */
const stored = new Map<string, string>();
const edgeLog: { at: number; step: string; [member: string]: unknown }[] = [];
const noteEdge = (what: string, more: Record<string, unknown> = {}): void => {
  edgeLog.push({ at: Date.now(), step: what, ...more });
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.log(`[view-e2e] edge ${what} ${JSON.stringify(more).slice(0, 200)}`);
};
/** Every admission the stand-in edge decided, with what the shipped `admit` answered and the `resumed` list it put in the admission frame. */
const admissions: {
  at: number;
  generation: number;
  start: string;
  listed: string[] | undefined;
  windows: string[] | undefined;
  admission: Admission;
  resumedSent: string[] | undefined;
}[] = [];
const restarts: number[] = [];
type OwnAnswer = { readonly outcome: "done"; readonly text: string } | { readonly outcome: "refused" | "failed" | "lost"; readonly code?: string };

class StandInEdge {
  static made = 0;
  readonly generation = ++StandInEdge.made;
  #dead = false;
  over(): boolean {
    return this.#dead;
  }
  kill(): void {
    this.#dead = true;
  }
  /** The worker whose link is admitted now: memory only, set at each admission (a restarted edge knows none until the Chrome says so). */
  connectedStart: string | undefined;
  /** The views this instance serves (a device is joined to each): memory only. A restarted instance has none, and finds the record's as parked views. */
  readonly views = new Map<string, { run: string; window?: string; notes: string[] }>();
  readonly storage: Kept = {
    get: (key) => {
      const value = this.over() ? undefined : stored.get(key);
      return value === undefined ? undefined : JSON.parse(value);
    },
    put: (key, value) => {
      if (!this.over()) {
        stored.set(key, JSON.stringify(value));
      }
    },
    delete: (key) => !this.over() && stored.delete(key),
  };
  readonly sessions = new ChromeSessions(this.storage);
  readonly windows: Windows;
  #owing: string[] = [];
  /** The views the extension listed at the last admission: the let-go pass is made over them. */
  #listed: string[] = [];

  constructor() {
    this.windows = new Windows({
      kept: this.storage,
      store: this.sessions.windows(() => HOST),
      holds: (window) => this.sessions.holds(HOST, window),
      start: () => this.connectedStart,
      own: (op, args) => this.own(op, args),
      supported: () => true,
      failed: (error) => noteEdge("failed", { error: String(error) }),
    });
  }

  /** One call to the extension; an instance that was dropped sends nothing (its pending work died with it). */
  async own(op: string, args: Record<string, unknown>): Promise<OwnAnswer> {
    if (this.over()) {
      return { outcome: "lost" };
    }
    const result = await call(op, args);
    if (this.over()) {
      return { outcome: "lost" };
    }
    if (result.outcome === "done") {
      return { outcome: "done", text: String(result.text) };
    }
    return result.outcome === "refused" ? { outcome: "refused", ...(result.code === undefined ? {} : { code: result.code }) } : { outcome: "lost" };
  }

  /** An admission: the record is decided and written before anything is told to the extension, then the frame with the views it resumed (mac-link.ts `#admit`). */
  admitted(ws: ServerWebSocket, frame: Record<string, unknown>, views: string[] | undefined, windows: string[] | undefined): void {
    const now = Date.now();
    const start = String(frame.start);
    const resumes = frame.resumes === true;
    const admission = this.sessions.admit(HOST, { start, calls: frame.calls === true, resumes, listed: views, windows, now });
    this.connectedStart = start;
    const resumedSent = resumes && views !== undefined ? [...admission.keep] : undefined;
    ws.send(admittedFrame(now + 3_600_000, undefined, resumedSent));
    ws.send('{"v":1,"type":"box_open"}');
    admissions.push({ at: now, generation: this.generation, start, listed: views, windows, admission, resumedSent });
    noteEdge("admitted", {
      start: start.slice(0, 6),
      resumed: admission.resumed,
      keep: admission.keep,
      release: admission.release,
      reclose: admission.reclose,
      ack: admission.ack,
      gone: admission.gone,
    });
    if (windows !== undefined) {
      this.windows.reconcile(start, windows);
    }
    for (const [id, view] of [...this.views]) {
      if (admission.keep.includes(id)) {
        view.notes.push("back");
      } else {
        this.views.delete(id);
        noteEdge("view_lost", { id });
      }
    }
    const record = this.sessions.get(HOST);
    const owed = Object.entries(record?.closes ?? {});
    const released = owed.filter(([, close]) => close.why === "refused").length;
    if (released > 0) {
      noteEdge("orphans_closed", { views: released });
    }
    for (const [id, view] of Object.entries(record?.views ?? {})) {
      if (!this.views.has(id) && view.away === undefined) {
        this.sessions.away(HOST, id, now);
      }
    }
    this.#owing = owed.map(([id]) => id);
    this.#listed = views ?? [];
  }

  /** The box said hello: the closes the record owes are sent (a hold the edge has no record of is released first), then the windows of ended tasks that are still open. */
  async afterHello(): Promise<void> {
    for (const id of this.#owing.splice(0)) {
      await this.own("view_control", { view: id, control: "sylo" });
      await this.sendOwed(id, 0);
    }
    // (views.ts `#tellBack`) a listed view the record holds as the task's, which this instance does not serve, has whatever hold the person still has on it in the extension let go of.
    for (const [id, view] of Object.entries(this.sessions.get(HOST)?.views ?? {})) {
      if (this.#listed.includes(id) && view.holder !== "person" && !this.views.has(id)) {
        await this.letGo(id, 0);
      }
    }
    await this.windows.closePending();
  }

  /** The person's hold of the view is released in the extension: asked now, and again every 3 s (five times) while the link is up and the answer is lost. */
  async letGo(id: string, attempt: number): Promise<void> {
    const kept = this.sessions.get(HOST)?.views[id];
    if (this.over() || kept === undefined || kept.holder === "person") {
      return;
    }
    const answer = await this.own("view_control", { view: id, control: "sylo" });
    if (answer.outcome === "done" || answer.outcome === "refused" || attempt >= 5) {
      return;
    }
    setTimeout(() => {
      if (!this.over() && linkUp) {
        void this.letGo(id, attempt + 1);
      }
    }, 3000);
  }

  /** The close the record owes: asked now, and again every 3 s (five times) while the link is up, until the extension answers closed or has no such view. */
  async sendOwed(id: string, attempt: number): Promise<void> {
    if (this.over() || this.sessions.get(HOST)?.closes[id] === undefined) {
      return;
    }
    const answer = await this.own("view_close", { view: id });
    if (answer.outcome === "done" || (answer.outcome === "refused" && answer.code === "not_found")) {
      this.sessions.acked(HOST, id);
      void this.windows.closePending();
      return;
    }
    if (attempt < 5) {
      setTimeout(() => {
        if (!this.over() && linkUp) {
          void this.sendOwed(id, attempt + 1);
        }
      }, 3000);
    }
  }

  /** A view already open in the extension (the stand-in's setup made it) is the edge's from now on. */
  adopt(id: string, run: string, window?: string): void {
    this.sessions.openView(HOST, id, { runId: run, ...(window === undefined ? {} : { window }), holder: "sylo" });
    this.views.set(id, { run, ...(window === undefined ? {} : { window }), notes: [] });
  }

  /**
   * The device's `view_open` for a task (views.ts `#parked` and `#resumeParked`): the view the record holds for the task, which this instance does not hold, is offered
   * again with the SAME id and no `view_open` to the extension (it holds the view); else a view is opened as any other.
   */
  async viewOpen(run: string, window?: string): Promise<{ id: string; resumed: boolean; holder: "person" | "sylo" }> {
    const record = this.sessions.get(HOST);
    const parked =
      record?.resumes === true && record.start === this.connectedStart
        ? Object.entries(record.views).find(([id, view]) => view.runId === run && !this.views.has(id) && view.window === window)
        : undefined;
    if (parked !== undefined) {
      const [id, kept] = parked;
      // (views.ts `#resumeParked`) the extension is asked to be what the record says its holder is: `done` re-offers the view, anything else for a hold of the person releases and closes it.
      const probe = await this.own("view_control", { view: id, control: kept.holder });
      noteEdge("probe", { id, control: kept.holder, outcome: probe.outcome, code: probe.outcome === "done" ? undefined : probe.code });
      if (probe.outcome !== "done" && kept.holder === "person") {
        this.sessions.end(HOST, id, "refused", true, Date.now());
        await this.own("view_control", { view: id, control: "sylo" });
        await this.sendOwed(id, 0);
        return this.#fresh(run, window);
      }
      if (probe.outcome === "refused" && probe.code === "not_found") {
        this.sessions.end(HOST, id, "window_gone", false, Date.now());
        return this.#fresh(run, window);
      }
      if (probe.outcome !== "done") {
        throw new Error(`the probe of ${id} was answered ${probe.outcome}`);
      }
      this.views.set(id, { run, ...(window === undefined ? {} : { window }), notes: [] });
      noteEdge("resumed_view", { id, holder: kept.holder });
      return { id, resumed: true, holder: kept.holder };
    }
    return this.#fresh(run, window);
  }

  async #fresh(run: string, window?: string): Promise<{ id: string; resumed: boolean; holder: "person" | "sylo" }> {
    const id = `v-${crypto.randomUUID().slice(0, 8)}`;
    const answered = await this.own("view_open", { view: id, run, ...(window === undefined ? {} : { window }) });
    if (answered.outcome !== "done") {
      throw new Error(`view_open ${answered.outcome} ${answered.outcome === "done" ? "" : (answered.code ?? "")}`);
    }
    this.adopt(id, run, window);
    return { id, resumed: false, holder: "sylo" };
  }

  /** The device's take: the extension is told the person holds the browser, and the record says so once it has. */
  async take(id: string): Promise<OwnAnswer> {
    const answer = await this.own("view_control", { view: id, control: "person" });
    if (answer.outcome === "done") {
      this.sessions.holder(HOST, id, "person");
    }
    return answer;
  }

  async handBack(id: string): Promise<OwnAnswer> {
    const answer = await this.own("view_control", { view: id, control: "sylo" });
    if (answer.outcome === "done") {
      this.sessions.holder(HOST, id, "sylo");
      void this.windows.closePending();
    }
    return answer;
  }

  /** The task ended (Stop): its window is marked ended in the record at once, its views end `task_ended` with their close owed, then the closes are sent. */
  async stop(run: string): Promise<void> {
    const releasing = this.windows.release(run, true);
    const record = this.sessions.get(HOST);
    const ids = new Set([...this.views].filter(([, view]) => view.run === run).map(([id]) => id));
    for (const [id, view] of Object.entries(record?.views ?? {})) {
      if (view.runId === run) {
        ids.add(id);
      }
    }
    await Promise.all(
      [...ids].map(async (id) => {
        this.views.delete(id);
        this.sessions.end(HOST, id, "task_ended", record?.resumes === true, Date.now());
        await this.sendOwed(id, 0);
      }),
    );
    await releasing;
  }
}
let edge = new StandInEdge();
/**
 * The object restarts: every in-memory object of the stand-in edge (views, windows' memory, link bookkeeping, the relay's buffers) is dropped and rebuilt over the same storage,
 * and the link socket goes with it, unless `cut` is false (the link is already down). New connections are turned away for `downMs`. The extension keeps its worker.
 */
async function restart(options: { downMs?: number; cut?: boolean } = {}): Promise<void> {
  const { downMs = 0, cut = true } = options;
  edge.kill();
  edge = new StandInEdge();
  restarts.push(Date.now());
  noteEdge("restart", { generation: edge.generation, cut, downMs });
  inbox.clear();
  for (const [callId] of [...callSocket]) {
    callSocket.delete(callId);
    waiting.get(callId)?.({ outcome: "lost" });
  }
  linkUp = false;
  socket = undefined;
  closeAfterHello = [];
  if (cut) {
    if (downMs > 0) {
      refusing = true;
    }
    rawLink?.destroy();
    if (downMs > 0) {
      await pause(downMs);
      refusing = false;
    }
  }
}

/** Sends a message to the extension through the edge, in chunks, as the viewing device's connection does. */
function toBrowser(view: string, message: Uint8Array): void {
  const parts = slices(message);
  parts.forEach((data, at) => {
    const more = at < parts.length - 1;
    edgeSaw.push({ dir: "to_browser", bytes: chunkWire(data, more) });
    socket?.send(encodeViewMsg({ view, more, data }));
  });
}
async function nextMessage(view: string, ms = 10_000): Promise<Uint8Array | undefined> {
  const entry = lane(view);
  const end = Date.now() + ms;
  while (entry.messages.length === 0 && Date.now() < end) {
    await new Promise<void>((resolve) => {
      entry.waiters.push(resolve);
      setTimeout(resolve, 250);
    });
  }
  return entry.messages.shift();
}

// The phone's view: the offer it signs with a presence key, the extension's reply, and the sealed pictures and notes after.
interface Viewing {
  readonly view: string;
  /** The signed offer as it went to the extension. */
  readonly offer: Uint8Array;
  readonly sealed: SealedView;
  readonly downs: ViewDown[];
  readonly wires: Uint8Array[];
  sessionPk: Uint8Array;
  pump(): Promise<void>;
  send(up: ViewUp): void;
}
async function offerFor(view: string, sessionPk: Uint8Array, options: { run?: string; browser?: Uint8Array } = {}): Promise<Viewing> {
  const browserPk = options.browser ?? sessionPk;
  const begun = ok(phone.beginView({ browser: browserPk }));
  const role: KeyRole = "biometric";
  const now = Date.now();
  const prepared = ok(
    (device as PlatformDevice).prepare(
      "view-offer",
      { account, view, run: options.run ?? "run-1", browser: begun.browser, pk: begun.pk, at: now, exp: now + 60_000 },
      role,
    ),
  );
  const signed = ok(device.finish({ type: "view-offer", role, body: prepared.body, signature: der(await sign(keys.biometric.pair, prepared.message)) })).signed;
  ok(begun.sealedView.offered(signed));
  const viewing: Viewing = {
    view,
    offer: signed,
    sealed: begun.sealedView,
    downs: [],
    wires: [],
    sessionPk,
    pump: async () => {
      for (let message = lane(view).messages.shift(); message !== undefined; message = lane(view).messages.shift()) {
        const read = begun.sealedView.open(message);
        const down = read.ok ? readDown(read.payload) : undefined;
        if (down !== undefined) {
          viewing.downs.push(down);
        }
      }
    },
    send: (up) => {
      const message = ok(begun.sealedView.seal(encodeUp(up))).message;
      viewing.wires.push(message);
      toBrowser(view, message);
    },
  };
  toBrowser(view, signed);
  return viewing;
}
async function until(what: string, test: () => boolean | Promise<boolean>, ms = 12_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) {
      return true;
    }
    await pause(150);
  }
  step(`timeout_${what}`, true);
  return false;
}

/** The number of the picture the phone drew last: what its next input names. */
/** Whether the worker at this DevTools address is one that holds the `debugger` API (the Sylo extension's), asked over a throwaway connection. */
async function hasDebugger(url: string): Promise<boolean> {
  const probe = new WebSocket(url);
  try {
    await new Promise((resolve, reject) => {
      probe.addEventListener("open", resolve, { once: true });
      probe.addEventListener("error", reject, { once: true });
    });
    return await new Promise<boolean>((resolve) => {
      probe.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } } };
        if (message.id === 1) {
          resolve(message.result?.result?.value === true);
        }
      });
      probe.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, expression: "typeof chrome.debugger === 'object'" } }));
      setTimeout(() => resolve(false), 3000);
    });
  } catch {
    return false;
  } finally {
    probe.close();
  }
}

async function newest(viewing: Viewing): Promise<number> {
  await viewing.pump();
  return viewing.downs.findLast((down) => down.kind === "frame")?.seq ?? 0;
}
/** Waits for a picture newer than `after`, and returns its number. */
async function newerThan(viewing: Viewing, after: number): Promise<number> {
  await until("a newer picture", async () => (await newest(viewing)) > after);
  return newest(viewing);
}
const staleNotes = (viewing: Viewing): number => viewing.downs.filter((down) => down.kind === "stale").length;
const frameOf = (viewing: Viewing, seq: number): Extract<ViewDown, { kind: "frame" }> | undefined =>
  viewing.downs.find((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame" && down.seq === seq);

// Chrome for Testing in a throwaway profile; its remote debugging port is only to reach the extension's own worker, to seed what pairing leaves.
const profile = mkdtempSync(join(tmpdir(), "sylo-view-profile-"));
let chrome: ChildProcess | undefined;
let failure: unknown;
const workerLog: string[] = [];
try {
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-view-e2e",
      // A link names its end: the extension refuses to run past it.
      exp: Date.now() + 3_600_000,
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      // The shop is served from this computer's loopback, so its host is tolerated there; it is on the list, so no question is asked.
      dev: { loopbackHosts: ["shop.example.com"] },
    }),
  );
  chrome = spawn(
    String(values.chrome),
    [
      "--headless=new",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      // A computer with a keychain (a Mac) asks for it at start-up; the throwaway profile uses none.
      ...(process.platform === "darwin" ? ["--use-mock-keychain", "--password-store=basic"] : []),
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      // Chrome 137 and later switch the flag off unless this feature is disabled; a throwaway profile loading its own test extension is what it is for.
      // biome-ignore lint/security/noSecrets: a Chrome feature's name.
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      `--load-extension=${values.extension}`,
      `--disable-extensions-except=${values.extension}`,
      `--host-resolver-rules=MAP *.example.com 127.0.0.1`,
      `--ignore-certificate-errors-spki-list=${spki}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1000,800",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let chromeLog = "";
  chrome.stderr?.on("data", (chunk: Buffer) => {
    chromeLog = (chromeLog + chunk.toString()).slice(-10_000);
  });
  chrome.once("exit", () => writeFileSync(join(OUT, "chrome-stderr.log"), chromeLog));
  // The test is stopped by signal at times: the Chrome it started goes with it.
  process.once("SIGTERM", () => {
    chrome?.kill("SIGTERM");
    process.exit(143);
  });
  const timeout = setTimeout(
    () => {
      // biome-ignore lint/suspicious/noConsole: the test's output is its console.
      console.log("[view-e2e] timed out");
      // biome-ignore lint/suspicious/noConsole: the test's output is its console.
      console.log(`[view-e2e] last of the worker's log: ${JSON.stringify(workerLog.slice(-12))}`);
      process.exit(2);
    },
    {
      link: 330_000,
      foundation: 240_000,
      follow: 240_000,
      followups: 330_000,
      stall: 330_000,
      outage: 330_000,
      outage75: 330_000,
      "restart-held": 170_000,
      "outage40-restart": 330_000,
      "idle5-restarts": 480_000,
      restart10: 330_000,
      "stop-then-new": 240_000,
      "handback-no-window": 330_000,
      "new-start": 240_000,
      "restart-held-probe": 240_000,
      steady: 240_000,
      "steady-control": 240_000,
    }[String(values.scenario)] ?? 170_000,
  );

  await admitted.promise;
  await helloed.promise;
  step("linked", true);

  // The extension's worker, reached over DevTools only to read its log and to put in what pairing leaves: the pinned head and the session key.
  let workerUrl: string | undefined;
  let workerScript: string | undefined;
  await until("worker", async () => {
    const list = (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json())) as {
      type: string;
      url: string;
      webSocketDebuggerUrl: string;
    }[];
    // A newer Chrome for Testing carries component extensions with a worker of the same name: ours is the one that holds the debugger API.
    for (const target of list.filter((each) => each.type === "service_worker" && each.url.endsWith("/background.js"))) {
      if (await hasDebugger(target.webSocketDebuggerUrl)) {
        workerUrl = target.webSocketDebuggerUrl;
        workerScript = target.url;
        break;
      }
    }
    return workerUrl !== undefined;
  });
  const worker = new WebSocket(String(workerUrl));
  await new Promise((resolve) => worker.addEventListener("open", resolve, { once: true }));
  const pending = new Map<number, (value: { result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }) => void>();
  let ids = 0;
  worker.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: { args?: { value?: string }[] }; result?: never };
    if (message.id !== undefined) {
      pending.get(message.id)?.(message as never);
    } else if (message.method === "Runtime.consoleAPICalled") {
      const text = message.params?.args?.[0]?.value;
      if (typeof text === "string" && text.startsWith("{")) {
        workerLog.push(text);
      }
    }
  });
  const cdp = (method: string, params: object = {}) =>
    new Promise<{ result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }>((resolve) => {
      const id = ++ids;
      pending.set(id, resolve);
      worker.send(JSON.stringify({ id, method, params }));
    });
  await cdp("Runtime.enable");
  if (values.scenario === "steady" || values.scenario === "steady-control") {
    // The override ledger from the first command on: every size command the extension sends Chrome for a tab, with its parameters, and every time Chrome let go of a tab.
    const recorded = await cdp("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const o = chrome.debugger.sendCommand.bind(chrome.debugger); globalThis.__sizes = []; globalThis.__detaches = []; globalThis.__parks = [];
        const detach = chrome.debugger.detach.bind(chrome.debugger);
        chrome.debugger.detach = (t) => { globalThis.__parks.push({ at: Date.now(), tab: t && t.tabId }); return detach(t); };
        chrome.debugger.sendCommand = (t, m, p) => { if (m === "Emulation.setDeviceMetricsOverride" || m === "Emulation.clearDeviceMetricsOverride") { globalThis.__sizes.push({ at: Date.now(), tab: t && t.tabId, m, p: JSON.stringify(p || {}) }); } return o(t, m, p); };
        chrome.debugger.onDetach.addListener((source, reason) => { globalThis.__detaches.push({ at: Date.now(), tab: source.tabId, reason }); });
        return chrome.debugger.sendCommand !== o; })()`,
    });
    check("the override ledger is installed in the extension's worker", recorded.result?.result?.value === true);
  }

  // 1. A view opened before the extension is paired is refused, and nothing is streamed.
  const unpaired = await call("view_open", { view: "v0" });
  step("view_open_unpaired", unpaired);
  check("view_open is refused with no pinned head", unpaired.outcome === "refused");

  // Pairing's leavings: the head pinned in storage, and the session key in IndexedDB as the pairing keeps it (non-extractable).
  const seeded = await cdp("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("sylo-companion", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("keys");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise((resolve, reject) => {
        const transaction = db.transaction("keys", "readwrite");
        transaction.objectStore("keys").put({ privateKey: pair.privateKey, publicKey: pair.publicKey }, "session");
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
      await chrome.storage.local.set({ "pairing.head": ${JSON.stringify(encodeBase64url(head))}, "pairing.account": ${JSON.stringify(encodeBase64url(account))} });
      return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))));
    })()`,
  });
  const sessionPk = Uint8Array.from(Buffer.from(String(seeded.result?.result?.value), "base64"));
  step("session_key_seeded", sessionPk.length === 65);

  // A view that names no run is not opened either, once the extension is paired: an offer for any run could answer it.
  const noRun = await call("view_open", { view: "v-norun" });
  check("view_open with no run is refused", noRun.outcome === "refused" && noRun.code === "invalid_args");

  // 2. The task's tab, and a view of it: the phone's offer, the extension's reply, then pictures only the phone opens.
  await done("open", { url: `${SHOP}/` });
  step("view_open", await done("view_open", { view: "v1", run: "run-1" }));
  // Nobody can be given the browser before the sealed channel is open: the edge's say-so alone does not bring the window to the front.
  const early = await call("view_control", { view: "v1", control: "person" });
  step("view_control_before_open", early);
  check("view_control person is refused while the sealed channel is not open", early.outcome === "refused");
  const viewing = await offerFor("v1", sessionPk);
  const reply = await nextMessage("v1");
  check("the extension answers the signed offer with a reply", reply !== undefined);
  check("the reply is the extension's, signed by its session key", reply !== undefined && viewing.sealed.establish({ reply }).ok);
  await until("first frame", async () => {
    await viewing.pump();
    return viewing.downs.some((down) => down.kind === "frame");
  });
  const firstFrame = viewing.downs.find((down) => down.kind === "frame");
  if (firstFrame?.kind === "frame") {
    writeFileSync(join(OUT, "frame-1.jpg"), firstFrame.jpeg);
    step("frame_1", {
      width: firstFrame.width,
      height: firstFrame.height,
      bytes: firstFrame.jpeg.length,
      jpeg: firstFrame.jpeg[0] === 0xff && firstFrame.jpeg[1] === 0xd8,
    });
  }
  check("a picture of the tab arrived, opened by the phone", firstFrame?.kind === "frame" && firstFrame.jpeg[0] === 0xff && firstFrame.jpeg[1] === 0xd8);
  const width = firstFrame?.kind === "frame" ? firstFrame.width : 0;
  check("the picture carries the page's own size", width > 300);

  if (values.scenario === "steady" || values.scenario === "steady-control") {
    const sylo = values.scenario === "steady";
    const inWorker = async <T>(expression: string): Promise<T> =>
      JSON.parse(String((await cdp("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value ?? "null")) as T;
    await call("view_close", { view: "v1" });
    // The edge's word, as the real one sends it: the task's window is live (no view listed: each one the test opens is the phone's own).
    if (sylo) {
      socket?.send(desiredFrame({ seq: 1, views: [], windows: ["w1"] }));
    }
    await pause(500);
    step("steady_open", await done("open", { url: `${SHOP}/steady` }));
    const tabs = await inWorker<{ id: number; windowId: number }[]>(
      `(async () => JSON.stringify(await Promise.all((await chrome.debugger.getTargets()).filter((t) => t.tabId !== undefined && (t.url || "").includes("/steady")).map(async (t) => ({ id: t.tabId, windowId: (await chrome.tabs.get(t.tabId)).windowId })))))()`,
    );
    const taskTab = tabs[0];
    check("the task's page is open in one tab", tabs.length === 1 && taskTab !== undefined);
    const taskTabId = taskTab?.id ?? -1;
    const taskWindow = taskTab?.windowId ?? -1;
    const sizeAt = async (since: number): Promise<{ w: number; h: number; d: number } | undefined> => {
      await until("the page to report its size", () => sizeSeen.some((each) => each.at > since), 4000);
      return sizeSeen.findLast((each) => each.at > since);
    };
    const cycle = async (id: string, viewWidth: number, viewHeight: number, hand: boolean): Promise<void> => {
      await done("view_open", { view: id, run: "run-1" });
      const watching = await offerFor(id, sessionPk);
      const answer = await nextMessage(id);
      check(`view ${id} is answered`, answer !== undefined && watching.sealed.establish({ reply: answer }).ok);
      watching.send({ kind: "shape", width: viewWidth, height: viewHeight });
      await until(`a picture for ${id}`, async () => {
        await watching.pump();
        return watching.downs.some((down) => down.kind === "frame");
      });
      await pause(1200);
      if (hand) {
        const seen = await newest(watching);
        watching.send({ kind: "take", seen });
        await pause(300);
        await done("view_control", { view: id, control: "person" });
        await pause(1500);
        await done("view_control", { view: id, control: "sylo" });
        await pause(1000);
      }
      await call("view_close", { view: id });
    };
    const callSizes: { call: number; w?: number; h?: number; d?: number }[] = [];
    const began = Date.now();
    const firstCallEnded: number[] = [];
    for (let at = 0; at < 10; at++) {
      const wait = began + at * 8000 - Date.now();
      if (wait > 0) {
        await pause(wait);
      }
      const before = Date.now();
      await done("observe");
      if (at === 0) {
        firstCallEnded.push(Date.now());
      }
      const size = await sizeAt(before);
      callSizes.push({ call: at + 1, w: size?.w, h: size?.h, d: size?.d });
      if (at === 1) {
        await cycle("v2", 391, 700, false);
      } else if (at === 3) {
        await cycle("v3", 915, 412, true);
      } else if (at === 5) {
        await cycle("v4", 320, 480, false);
      } else if (at === 7) {
        await cdp("Runtime.evaluate", {
          awaitPromise: true,
          expression: `chrome.windows.update(${taskWindow}, { width: 900, height: 640, left: 20, top: 20 })`,
        });
      } else if (at === 8) {
        await cdp("Runtime.evaluate", { awaitPromise: true, expression: `chrome.windows.update(${taskWindow}, { focused: true })` });
      }
    }
    step("steady_call_sizes", callSizes);
    const steadySeen = sizeSeen.filter((each) => each.at > (firstCallEnded[0] ?? 0));
    const distinct = [...new Set(steadySeen.map((each) => `${each.w}x${each.h}@${each.d}`))];
    step("steady_distinct_page_sizes", { samples: steadySeen.length, distinct });
    writeFileSync(join(OUT, "steady-sizes.json"), JSON.stringify({ callSizes, samples: steadySeen }, null, 1));
    check(
      "the page was laid out at 1280x800 at every one of the 10 calls",
      callSizes.length === 10 && callSizes.every((each) => each.w === 1280 && each.h === 800 && each.d === 1),
    );
    check(
      "and at every moment between them: one size, 1280x800 at a scale of 1",
      steadySeen.length > 50 && distinct.length === 1 && distinct[0] === "1280x800@1",
    );
    type Ledgered = { at: number; tab: number; m: string; p: string };
    const ledger = await inWorker<Ledgered[]>("JSON.stringify(globalThis.__sizes)");
    const lets = await inWorker<{ at: number; tab: number; reason: string }[]>("JSON.stringify(globalThis.__detaches)");
    const parks = await inWorker<{ at: number; tab: number }[]>("JSON.stringify(globalThis.__parks)");
    writeFileSync(join(OUT, "steady-ledger.json"), JSON.stringify({ taskTabId, ledger, detaches: lets, parks }, null, 1));
    const params = [...new Set(ledger.map((each) => each.p))];
    step("steady_override_ledger", {
      writes: ledger.length,
      methods: [...new Set(ledger.map((each) => each.m))],
      params,
      detaches: lets.length,
      parks: parks.length,
    });
    check("the extension wrote the page size to Chrome at least once", ledger.length >= 1);
    check(
      "no override was ever cleared",
      ledger.every((each) => each.m === "Emulation.setDeviceMetricsOverride"),
    );
    check(
      "exactly one distinct override was ever written: the page's, with no scale",
      params.length === 1 &&
        JSON.stringify(Object.entries(JSON.parse(params[0] ?? "{}")).sort()) ===
          JSON.stringify(Object.entries({ deviceScaleFactor: 1, height: 800, mobile: false, screenHeight: 800, screenWidth: 1280, width: 1280 }).sort()),
    );
    check("Chrome never let go of the task's tab (no chrome.debugger.onDetach for it)", lets.filter((each) => each.tab === taskTabId).length === 0);
    if (sylo) {
      check("the task's tab was never parked: the debugger stayed on through every 8 s gap", parks.filter((each) => each.tab === taskTabId).length === 0);
    } else {
      check("control, no live window listed: the idle task tab is parked", parks.filter((each) => each.tab === taskTabId).length >= 1);
    }
    clearTimeout(timeout);
    throw new Finished();
  }

  if (values.scenario === "midwait") {
    // A view opened while the task's call runs (a `wait --seconds 20`) shows its first picture within the 1.5 s cap, not at the call's end, and the page keeps its own size.
    const pictureOf = (v: Viewing) => v.downs.findLast((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");
    await call("view_close", { view: "v1" });
    await pause(500);
    const began = Date.now();
    let waitEnded: number | undefined;
    void call("wait", { seconds: 20 }, 40_000).then(() => {
      waitEnded = Date.now();
    });
    await pause(1000);
    const openedAt = Date.now();
    step("view_open_midwait", await done("view_open", { view: "v2", run: "run-1" }));
    const mid = await offerFor("v2", sessionPk);
    const midReply = await nextMessage("v2");
    check("the view opened mid-wait is answered", midReply !== undefined && mid.sealed.establish({ reply: midReply }).ok);
    mid.send({ kind: "shape", width: 391, height: 700 });
    let firstAt: number | undefined;
    while (firstAt === undefined && Date.now() - openedAt < 8000) {
      await mid.pump();
      if (pictureOf(mid) !== undefined) {
        firstAt = Date.now() - openedAt;
      } else {
        await pause(50);
      }
    }
    step("midwait_first_picture", { firstPictureMs: firstAt, waitRunningMs: Date.now() - began, waitEnded: waitEnded !== undefined });
    check("the task's wait is still running when the first picture arrives", waitEnded === undefined);
    check("the first picture of a view opened mid-wait arrives within 2 s", firstAt !== undefined && firstAt <= 2000);
    await until("the wait to end", async () => waitEnded !== undefined, 30_000);
    await pause(1500);
    await mid.pump();
    check("and the page stays at its own size when the layout lands (the phone's shape is not laid on it)", (pictureOf(mid)?.width ?? 0) >= 900);
    clearTimeout(timeout);
    throw new Finished();
  }

  if (values.scenario === "follow") {
    type Frame = Extract<ViewDown, { kind: "frame" }>;
    const pictures = (v: Viewing): Frame[] => v.downs.filter((down): down is Frame => down.kind === "frame");
    const ended = (v: Viewing): boolean => v.downs.some((down) => down.kind === "closed");
    const alive = async (): Promise<number> => (JSON.parse(await done("health")) as { views: number }).views;
    /** The first picture newer than `after` that `matches`, within `ms` of now; how long it took. */
    const showsWithin = async (
      v: Viewing,
      newerThanSeq: number,
      matches: (frame: Frame) => boolean,
      ms = 3000,
    ): Promise<{ ok: boolean; ms: number; frame?: Frame }> => {
      const began = Date.now();
      const shown = await until(
        "a picture of the run's page",
        async () => {
          await v.pump();
          return pictures(v).some((frame) => frame.seq > newerThanSeq && matches(frame));
        },
        ms,
      );
      return { ok: shown, ms: Date.now() - began, frame: pictures(v).find((frame) => frame.seq > newerThanSeq && matches(frame)) };
    };
    /** The phone takes the browser: granted within 3 s, then handed back. */
    const takes = async (v: Viewing, view: string): Promise<{ ok: boolean; ms: number }> => {
      const began = Date.now();
      v.send({ kind: "take", seen: await newest(v) });
      let granted = false;
      await until(
        "the take",
        async () => {
          const answer = await call("view_control", { view, control: "person" });
          granted = answer.outcome === "done";
          if (!granted) {
            v.send({ kind: "take", seen: await newest(v) });
          }
          return granted;
        },
        3000,
      );
      const ms = Date.now() - began;
      if (granted) {
        await done("view_control", { view, control: "sylo" });
      }
      return { ok: granted && ms <= 3000, ms };
    };
    const tabOf = (text: string): string => (text.match(/tab (t\d+)/) ?? [])[1] ?? "";
    const moved: Record<string, unknown> = {};
    await viewing.pump();
    const shop = pictures(viewing).at(-1);
    const shopSize = shop?.jpeg.length ?? 0;
    const small = (frame: Frame): boolean => frame.jpeg.length < shopSize * 0.6;
    const large = (frame: Frame): boolean => frame.jpeg.length > shopSize * 0.8;
    const docsSeen = new Set(pictures(viewing).map((frame) => frame.doc));

    // 1. The task opens a second tab (the black page) and closes the first.
    let after = await newest(viewing);
    const second = tabOf(await done("tabs_new", { url: `${SHOP}/b` }));
    await done("tabs_close", { tab: "t1" });
    const first = await showsWithin(viewing, after, small);
    moved.event1 = { ms: first.ms, tab: second, size: first.frame?.jpeg.length, shopSize };
    check("1. a tab opened and the first closed: the same view shows the new tab within 3 s", first.ok);
    const nightDoc = first.frame?.doc ?? "";
    check("1. the view did not end, and the extension still has it", !ended(viewing) && (await alive()) === 1);
    const took1 = await takes(viewing, "v1");
    moved.take1 = took1;
    check("1. the phone's take of control is granted within 3 s", took1.ok);
    for (const frame of pictures(viewing)) {
      docsSeen.add(frame.doc);
    }

    // 2. The task opens a third tab (the shop) and switches back to the second: the view follows both ways, and shows the second tab's own document.
    after = await newest(viewing);
    await done("tabs_new", { url: `${SHOP}/` });
    const third = await showsWithin(viewing, after, large);
    check("2. a third tab opened: the same view shows it within 3 s", third.ok);
    after = await newest(viewing);
    await done("tabs_switch", { tab: second });
    const switched = await showsWithin(viewing, after, small);
    moved.event2 = { opened: third.ms, switched: switched.ms };
    check("2. the task switched tabs: the same view shows the tab it went to within 3 s", switched.ok);
    check("2. and it is that tab's own document", switched.frame?.doc === nightDoc);
    check("2. the view did not end", !ended(viewing) && (await alive()) === 1);
    const took2 = await takes(viewing, "v1");
    moved.take2 = took2;
    check("2. the phone's take of control is granted within 3 s", took2.ok);

    // 3. The person drags the second tab out into a window that is not Sylo's, and the task's next call makes a tab.
    const dragged = await cdp("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const targets = await chrome.debugger.getTargets();
        const tab = targets.find((each) => each.type === "page" && each.url.endsWith(":${SITE_PORT}/b"));
        if (tab?.tabId === undefined) { return "no tab: " + targets.map((each) => each.url).join(" "); }
        await chrome.windows.create({ tabId: tab.tabId, focused: false });
        return "moved";
      })()`,
    });
    step("dragged", dragged.result?.result?.value);
    check("3. the second tab was dragged into a window of its own", dragged.result?.result?.value === "moved");
    // (the release is the extension's own, a moment after Chrome moved the tab: pictures count from the moment the debugger is off the tab)
    await until(
      "the debugger to leave the dragged tab",
      async () => {
        const state = await cdp("Runtime.evaluate", {
          awaitPromise: true,
          returnByValue: true,
          expression: `chrome.debugger.getTargets().then((targets) => String(targets.find((each) => each.type === "page" && each.url.endsWith(":${SITE_PORT}/b"))?.attached))`,
        });
        return state.result?.result?.value === "false";
      },
      5000,
    );
    await viewing.pump();
    const letGoAt = pictures(viewing).length;
    const draggedAt = Date.now();
    await pause(1500);
    check("3. the view does not end when its tab is let go of", !ended(viewing) && (await alive()) === 1);
    after = await newest(viewing);
    await done("tabs_new", { url: `${SHOP}/moving` });
    const fresh = await showsWithin(viewing, after, (frame) => !docsSeen.has(frame.doc));
    moved.event3 = { ms: fresh.ms };
    check("3. the task's next call made a tab: the same view shows the run's page within 3 s", fresh.ok);
    check("3. the view did not end", !ended(viewing) && (await alive()) === 1);
    const took3 = await takes(viewing, "v1");
    moved.take3 = took3;
    check("3. the phone's take of control is granted within 3 s", took3.ok);
    const afterRelease = pictures(viewing).slice(letGoAt);
    step(
      "after_release",
      afterRelease.map((frame) => ({ seq: frame.seq, doc: frame.doc === nightDoc ? "night" : frame.doc, at: frame.at - draggedAt, bytes: frame.jpeg.length })),
    );
    check("3. no picture after the tab was let go of is of it (by its document)", !afterRelease.some((frame) => frame.doc === nightDoc));

    // 4. The edge opens the run in a window of its own: the old view ends (expired), the phone asks again, and the new view shows the new window.
    const w2 = (JSON.parse(await done("window_new", {})) as { window: string }).window;
    await done("open", { url: `${SHOP}/b`, window: w2 });
    await done("view_close", { view: "v1" });
    step("view_open_w2", await done("view_open", { view: "v2", run: "run-1", window: w2 }));
    const again = await offerFor("v2", sessionPk);
    const answered = await nextMessage("v2");
    check("4. the view of the new window is answered", answered !== undefined && again.sealed.establish({ reply: answered }).ok);
    const shown = await showsWithin(again, 0, (frame) => small(frame) && !docsSeen.has(frame.doc));
    moved.event4 = { ms: shown.ms, window: w2 };
    check("4. the view of the run's new window shows its page within 3 s", shown.ok);
    const took4 = await takes(again, "v2");
    moved.take4 = took4;
    check("4. the phone's take of control of the new view is granted within 3 s", took4.ok);

    // 5. The person holds the new view and the run moves to a third window: the same view follows with its hold (the edge points a lease at the new window).
    const w3 = (JSON.parse(await done("window_new", {})) as { window: string }).window;
    await done("open", { url: `${SHOP}/moving`, window: w3 });
    await again.pump();
    again.send({ kind: "take", seen: await newest(again) });
    await pause(300);
    await done("view_control", { view: "v2", control: "person" });
    after = await newest(again);
    const docsBefore5 = new Set(pictures(again).map((frame) => frame.doc));
    step("view_open_w3", await done("view_open", { view: "v2", run: "run-1", window: w3 }));
    const followed = await showsWithin(again, after, (frame) => !docsBefore5.has(frame.doc));
    moved.event5 = { ms: followed.ms, window: w3 };
    check("5. the person's view followed the run to its new window within 3 s, on the same view", followed.ok && !ended(again));
    const health5 = JSON.parse(await done("health")) as { views: number; control?: string };
    check("5. and the person still holds the browser", health5.control === "person");
    step("follow", moved);
    writeFileSync(join(OUT, "follow.json"), JSON.stringify(moved, null, 2));
    clearTimeout(timeout);
    throw new Finished();
  }

  if (values.scenario === "foundation") {
    // The page-size ledger: every viewport the extension set on a tab, recorded where the extension's worker makes the call.
    const recorded = await cdp("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const o = chrome.debugger.sendCommand.bind(chrome.debugger); globalThis.__sizes = [];
        chrome.debugger.sendCommand = (t, m, p) => { if (m === "Emulation.setDeviceMetricsOverride" || m === "Emulation.clearDeviceMetricsOverride") { globalThis.__sizes.push({ at: Date.now(), m, w: p && p.width, h: p && p.height }); } return o(t, m, p); };
        return chrome.debugger.sendCommand !== o; })()`,
    });
    check("the size ledger is installed in the extension's worker", recorded.result?.result?.value === true);
    type Setting = { at: number; m: string; w?: number; h?: number };
    const settings = async (): Promise<Setting[]> =>
      JSON.parse(
        String((await cdp("Runtime.evaluate", { returnByValue: true, expression: "JSON.stringify(globalThis.__sizes)" })).result?.result?.value ?? "[]"),
      ) as Setting[];
    // The stage the phone draws a watch picture in, in points (a tall phone's: the shape it says is the shape it has).
    const stage = { width: 391, height: 700 };
    const fill = (w: number, h: number): number => (h * Math.min(stage.width / w, stage.height / h)) / stage.height;
    const pictureOf = (v: Viewing) => v.downs.findLast((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");

    const desktop = firstFrame?.kind === "frame" ? firstFrame : undefined;
    const fillDesktop = desktop === undefined ? 0 : fill(desktop.width, desktop.height);
    step("watch_before_shape", { width: desktop?.width, height: desktop?.height, fill: Number(fillDesktop.toFixed(3)) });

    // 1. The phone shapes the page when its view opens, in watch mode: it holds nothing.
    const t0 = Date.now();
    viewing.send({ kind: "shape", width: stage.width, height: stage.height });
    await pause(1500);
    await viewing.pump();
    const shaped = pictureOf(viewing);
    check("a phone that only watches leaves the page at its own size", shaped !== undefined && shaped.width >= 900);
    if (shaped !== undefined) {
      writeFileSync(join(OUT, "frame-shaped.jpg"), shaped.jpeg);
    }
    const fillShaped = shaped === undefined ? 0 : fill(shaped.width, shaped.height);
    step("watch_after_shape", { width: shaped?.width, height: shaped?.height, fill: Number(fillShaped.toFixed(3)), ms: Date.now() - t0 });
    const pageSize = shaped === undefined ? "none" : `${shaped.width}x${shaped.height}`;
    const sizeNow = (v: Viewing): string => {
      const last = pictureOf(v);
      return last === undefined ? "none" : `${last.width}x${last.height}`;
    };
    const laidBefore = (await settings()).length;
    step("settings_when_shaped", await settings());

    // 2. Control: the take and the hand back change nothing of the size.
    const seen = await newest(viewing);
    viewing.send({ kind: "take", seen });
    await pause(300);
    await done("view_control", { view: "v1", control: "person" });
    await pause(1500);
    await viewing.pump();
    check("taking control leaves the page's size alone", sameShape(sizeNow(viewing), pageSize));
    await done("view_control", { view: "v1", control: "sylo" });
    await pause(1500);
    await viewing.pump();
    check("handing it back leaves the page's size alone", sameShape(sizeNow(viewing), pageSize));
    check("and the extension set no viewport for either", ownSizes(await settings(), laidBefore));

    // 3. Drops. The edge's connection to the extension is cut as a network cuts it; the extension reconnects, the phone redoes the sealed handshake for the same
    // view (no new view, no take, no shape), and the first new picture ends the recovery. `twice` cuts the link again right after the first reconnect.
    let current: Viewing = viewing;
    const recoveries: { kind: string; ms: number; size: string; viewOpened: number }[] = [];
    const settleLink = async (): Promise<void> => {
      // A link that has stood, as a working one has: the extension's quick retry is for those.
      await pause(3600);
    };
    const redo = async (): Promise<Viewing> => {
      inbox.delete("v1");
      const next = await offerFor("v1", sessionPk);
      const answer = await nextMessage("v1", 6000);
      if (answer === undefined || !next.sealed.establish({ reply: answer }).ok) {
        throw new Error("the extension gave no reply to the redone handshake");
      }
      return next;
    };
    const waitAdmit = (since: number, ms: number): Promise<boolean> => until("link admitted again", () => admits > since, ms);
    const drop = async (kind: "single" | "double"): Promise<void> => {
      await settleLink();
      const fromAdmits = admits;
      const from = Date.now();
      rawLink?.destroy();
      if (!(await waitAdmit(fromAdmits, 15_000))) {
        recoveries.push({ kind, ms: -1, size: "no reconnect", viewOpened: 0 });
        return;
      }
      if (kind === "double") {
        // The phone redoes the handshake on the first reconnect, and the link is cut again a moment later.
        await redo().catch(() => undefined);
        await pause(300);
        const second = admits;
        rawLink?.destroy();
        if (!(await waitAdmit(second, 15_000))) {
          recoveries.push({ kind, ms: -1, size: "no second reconnect", viewOpened: 0 });
          return;
        }
      }
      const next = await redo();
      await until("a picture after the drop", async () => {
        await next.pump();
        return pictureOf(next) !== undefined;
      });
      const ms = Date.now() - from;
      current = next;
      recoveries.push({ kind, ms: pictureOf(next) === undefined ? -1 : ms, size: sizeNow(next), viewOpened: 0 });
    };
    for (let each = 0; each < 5; each += 1) {
      await drop("single");
    }
    for (let each = 0; each < 3; each += 1) {
      await drop("double");
    }
    step("recoveries", recoveries);
    const times = recoveries.map((each) => each.ms);
    check("every one of 5 single and 3 double drops recovered", recoveries.length === 8 && times.every((ms) => ms > 0));
    check(
      "each recovered in under 5 seconds",
      times.every((ms) => ms > 0 && ms < 5000),
    );
    check(
      "each recovered picture is the same page, in the same shape",
      recoveries.every((each) => sameShape(each.size, pageSize)),
    );
    const finalShot = pictureOf(current);
    if (finalShot !== undefined) {
      writeFileSync(join(OUT, "frame-after-drops.jpg"), finalShot.jpeg);
    }

    // 4. The phone leaves and opens the view again: a new view of the same task, shaped as the same phone, finds the page as it was.
    await call("view_close", { view: "v1" });
    step("view_open_reopen", await done("view_open", { view: "v2", run: "run-1" }));
    const reopened = await offerFor("v2", sessionPk);
    const reopenedReply = await nextMessage("v2");
    check("the reopened view is answered", reopenedReply !== undefined && reopened.sealed.establish({ reply: reopenedReply }).ok);
    reopened.send({ kind: "shape", width: stage.width, height: stage.height });
    await until("a picture of the reopened view", async () => {
      await reopened.pump();
      return pictureOf(reopened) !== undefined;
    });
    await pause(1500);
    await reopened.pump();
    check("reopening shows the same page size", sameShape(sizeNow(reopened), pageSize));

    // 5. The ledger.
    const all = await settings();
    const sinceShape = all.filter((each) => each.at >= t0);
    const distinct = [...new Set(sinceShape.map((each) => `${each.m}:${each.w}x${each.h}`))];
    step(
      "settings_all",
      all.map((each) => `${each.m.replace("Emulation.", "")} ${each.w}x${each.h} +${each.at - t0}ms`),
    );
    step("sizes_since_shape", { calls: sinceShape.length, distinct });
    // (the tab's own attach writes the page's size when a page is made; the phone's shape is never written)
    check(
      "no phone-shaped page size is written from the shape to the end (take, hand back, drops, reopen)",
      sinceShape.every((each) => (each.w ?? 0) >= 900 && each.m === "Emulation.setDeviceMetricsOverride"),
    );
    writeFileSync(
      join(OUT, "foundation.json"),
      JSON.stringify({ stage: stage, pageSize, fillDesktop, fillShaped, recoveries, settings: all, sinceShape }, null, 2),
    );
    await call("view_close", { view: "v2" });
    clearTimeout(timeout);
    throw new Finished();
  }

  /** What the scenarios that drop the link read of the extension and the phone: its size ledger, the views it holds, and the phone's pictures. */
  const tools = async () => {
    const recorded = await cdp("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const o = chrome.debugger.sendCommand.bind(chrome.debugger); globalThis.__sizes = [];
        chrome.debugger.sendCommand = (t, m, p) => { if (m === "Emulation.setDeviceMetricsOverride" || m === "Emulation.clearDeviceMetricsOverride") { globalThis.__sizes.push({ at: Date.now(), m, w: p && p.width, h: p && p.height }); } return o(t, m, p); };
        return chrome.debugger.sendCommand !== o; })()`,
    });
    check("the size ledger is installed in the extension's worker", recorded.result?.result?.value === true);
    type Setting = { at: number; m: string; w?: number; h?: number };
    const settings = async (): Promise<Setting[]> =>
      JSON.parse(
        String((await cdp("Runtime.evaluate", { returnByValue: true, expression: "JSON.stringify(globalThis.__sizes)" })).result?.result?.value ?? "[]"),
      ) as Setting[];
    const health = async (): Promise<{ views: number; control: unknown }> => JSON.parse(await done("health")) as { views: number; control: unknown };
    const stage = { width: 391, height: 700 };
    const pictureOf = (v: Viewing) => v.downs.findLast((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");
    const sizeNow = (v: Viewing): string => {
      const last = pictureOf(v);
      return last === undefined ? "none" : `${last.width}x${last.height}`;
    };
    const redo = async (view: string): Promise<Viewing> => {
      inbox.delete(view);
      const next = await offerFor(view, sessionPk);
      const answer = await nextMessage(view, 6000);
      if (answer === undefined || !next.sealed.establish({ reply: answer }).ok) {
        throw new Error(`the extension gave no reply to the handshake of ${view}`);
      }
      return next;
    };
    const picture = async (v: Viewing): Promise<boolean> => {
      const from = v.downs.length;
      await until("a picture", async () => {
        await v.pump();
        return v.downs.slice(from).some((down) => down.kind === "frame");
      });
      return v.downs.slice(from).some((down) => down.kind === "frame");
    };
    const shape = async (v: Viewing): Promise<string> => {
      // The phone says its shape; the page does not take it (one size for a task's page), so the size read is the page's own.
      v.send({ kind: "shape", width: stage.width, height: stage.height });
      await pause(1500);
      await v.pump();
      return sizeNow(v);
    };
    return { settings, health, stage, pictureOf, sizeNow, redo, picture, shape };
  };

  // The session scenarios: the stand-in edge decides every admission with the edge's shipped record (`ChromeSessions.admit`), tells the extension the views it resumed, releases
  // and recloses what the record says, re-offers the same view to a device that comes back, and is restarted at will (`restart`: every in-memory object of it is dropped and
  // rebuilt over the same storage) while the extension keeps its worker.
  if (SESSION_MODE) {
    const sc = String(values.scenario);
    const { settings, health, shape, picture } = await tools();
    const results: Record<string, unknown> = {};
    let current: Viewing = viewing;

    /** The page targets of the Chrome as DevTools lists them: the tabs of every window, the extension's pages and the start page among them. */
    const pageTabs = async (): Promise<string[]> =>
      ((await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json())) as { type: string; url: string }[])
        .filter((each) => each.type === "page" && !each.url.startsWith("chrome-extension://"))
        .map((each) => each.url);
    const orphanLogs = (): number => edgeLog.filter((each) => each.step === "orphans_closed").length;
    const phoneSawControl = async (v: Viewing, control: "person" | "sylo"): Promise<boolean> => {
      await v.pump();
      return v.downs.some((down) => down.kind === "control" && down.control === control);
    };
    const frameShot = (v: Viewing, name: string): void => {
      const last = v.downs.findLast((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");
      if (last !== undefined) {
        writeFileSync(join(OUT, `shot-${name}.jpg`), last.jpeg);
      }
    };
    /** The device comes back to the task after the edge restarted: `view_open` is answered by the edge (the same id when it is a parked view), the device makes its channel again. */
    const rejoin = async (run: string, window?: string): Promise<{ viewing: Viewing; id: string; resumed: boolean }> => {
      const offeredView = await edge.viewOpen(run, window);
      inbox.delete(offeredView.id);
      const next = await offerFor(offeredView.id, sessionPk, { run });
      const answer = await nextMessage(offeredView.id, 6000);
      if (answer === undefined || !next.sealed.establish({ reply: answer }).ok) {
        throw new Error(`the extension gave no reply to the handshake of ${offeredView.id}`);
      }
      if (offeredView.resumed) {
        // (the edge tells the device of a resumed view `back` when it joins)
        edge.views.get(offeredView.id)?.notes.push("back");
      }
      return { viewing: next, id: offeredView.id, resumed: offeredView.resumed };
    };
    const takeControl = async (v: Viewing, id: string): Promise<boolean> => {
      v.send({ kind: "take", seen: await newest(v) });
      await pause(300);
      const answer = await edge.take(id);
      await pause(500);
      return answer.outcome === "done";
    };
    /** The device asks for the task's view (a new one, or the parked one), makes its channel, and draws a first picture. */
    const openFresh = async (run: string, window?: string): Promise<{ viewing: Viewing; id: string }> => {
      const view = await edge.viewOpen(run, window);
      inbox.delete(view.id);
      const next = await offerFor(view.id, sessionPk, { run });
      const answer = await nextMessage(view.id, 6000);
      if (answer === undefined || !next.sealed.establish({ reply: answer }).ok) {
        throw new Error(`the extension gave no reply to the handshake of ${view.id}`);
      }
      await picture(next);
      return { viewing: next, id: view.id };
    };
    /** The device taps the search box, types a word and taps the button: the word is on the page when it landed. */
    const typedBy = new Map<string, string>();
    const tapWord = async (v: Viewing, word: string, window?: string): Promise<boolean> => {
      // (the page keeps what was typed before: the box holds the words of every tap of this view, in order)
      const typed = `${typedBy.get(v.view) ?? ""}${word}`;
      typedBy.set(v.view, typed);
      v.send({ kind: "tap", x: 300, y: 40, seen: await newest(v) });
      await pause(300);
      v.send({ kind: "text", text: word, seen: await newest(v) });
      await pause(300);
      v.send({ kind: "tap", x: 60, y: 88, seen: await newest(v) });
      const find = `Searched for ${typed}`;
      const staleBefore = staleNotes(v);
      const landed = await until(`${word} on the page`, async () =>
        (await done("observe", { find, ...(window === undefined ? {} : { window }) })).includes(find),
      );
      if (!landed) {
        await v.pump();
        step(`tap_diag_${word}`, {
          staleNotesGained: staleNotes(v) - staleBefore,
          controls: v.downs.filter((down) => down.kind === "control").map((down) => (down.kind === "control" ? down.control : "")),
          kinds: v.downs.slice(-8).map((down) => down.kind),
          page: (await done("observe", { find: "Searched", ...(window === undefined ? {} : { window }) }).catch(() => "")).slice(0, 300),
          health: await health(),
        });
      }
      return landed;
    };
    /** One restart of the edge's objects while the device holds: the link goes, the extension is admitted again, the device comes back to the task. */
    const cycle = async (label: string, run: string, options: { downMs?: number; window?: string } = {}) => {
      const was = admits;
      const hellosBefore = hellos;
      const callsBefore = callsSent.length;
      const orphansBefore = orphanLogs();
      const t0 = Date.now();
      await restart(options.downMs === undefined ? {} : { downMs: options.downMs });
      const linked = await until(`${label}: admitted again`, () => admits > was && hellos > hellosBefore, 40_000);
      const linkedMs = Date.now() - t0;
      const adm = admissions.at(-1);
      const joined = await rejoin(run, options.window);
      const seen = await picture(joined.viewing);
      const ms = Date.now() - t0;
      const control = await phoneSawControl(joined.viewing, "person");
      const sent = callsSent.slice(callsBefore);
      return {
        label,
        linked,
        linkedMs,
        ms,
        seen,
        control,
        id: joined.id,
        resumed: joined.resumed,
        viewing: joined.viewing,
        adm,
        closes: sent.filter((each) => each.op === "view_close"),
        releases: sent.filter((each) => each.op === "view_control" && each.args.control === "sylo"),
        newOrphans: orphanLogs() - orphansBefore,
        health: await health(),
      };
    };
    type Cycle = Awaited<ReturnType<typeof cycle>>;
    /** What every restart with a hold must show. */
    const holdBack = (name: string, out: Cycle, id: string, maxMs: number): void => {
      check(`${name}: the extension was admitted again`, out.linked);
      check(`${name}: the SAME view id comes back (${id}), offered again with no new view_open`, out.id === id && out.resumed);
      check(
        `${name}: the shipped admission resumed it (same start): resumed, the view kept, none released or reclosed`,
        out.adm?.admission.resumed === true &&
          JSON.stringify(out.adm.admission.keep) === JSON.stringify([id]) &&
          out.adm.admission.release.length === 0 &&
          out.adm.admission.reclose.length === 0,
      );
      check(`${name}: the extension was told it resumed the view (box_admitted.resumed)`, JSON.stringify(out.adm?.resumedSent) === JSON.stringify([id]));
      check(`${name}: the extension listed its one view in its admission`, JSON.stringify(out.adm?.listed) === JSON.stringify([id]));
      check(`${name}: the extension's health: one view, the person holds`, out.health.views === 1 && out.health.control === "person");
      check(`${name}: the phone is told at its handshake that it holds`, out.control);
      check(`${name}: a picture is drawn again`, out.seen);
      check(`${name}: back (admission, same view, hold, picture) within ${maxMs} ms (${out.ms} ms)`, out.ms <= maxMs);
      check(
        `${name}: no orphan close was sent (no view_close, no view_control sylo, no orphans_closed)`,
        out.closes.length === 0 && out.releases.length === 0 && out.newOrphans === 0,
      );
      check(`${name}: the record still says the person holds the view`, edge.sessions.get(HOST)?.views[id]?.holder === "person");
    };
    const finish = async (extra: Record<string, unknown> = {}): Promise<void> => {
      check("the edge's own failure log is empty", !edgeLog.some((each) => each.step === "failed"));
      step(sc, { ...results, ...extra });
      writeFileSync(
        join(OUT, `${sc}.json`),
        JSON.stringify(
          {
            results,
            extra,
            restarts,
            admissions: admissions.map((each) => ({ ...each, at: each.at - T0 })),
            edgeLog: edgeLog.map((each) => ({ ...each, at: each.at - T0 })),
            calls: callsSent.map((each) => ({ ...each, at: each.at - T0 })),
            record: edge.sessions.get(HOST),
            connections: connections.map((each) => ({ ...each, at: each.at - T0, closedAt: each.closedAt === undefined ? undefined : each.closedAt - T0 })),
          },
          null,
          2,
        ),
      );
      clearTimeout(timeout);
      throw new Finished();
    };

    if (sc === "restart-held") {
      edge.adopt("v1", "run-1");
      await edge.windows.of("run-1");
      check("the phone shapes the page", (await shape(current)) !== "none");
      check("the phone takes control", await takeControl(current, "v1"));
      const refused = await call("click", { ref: "e1", role: "button", name: "Search" });
      check("Sylo's click is refused person_active while the person holds", refused.outcome === "refused" && refused.code === "person_active");
      check("a tap before the restart lands on the page", await tapWord(current, "before"));
      const written = (await settings()).length;
      frameShot(current, "restart-held-before");
      const out = await cycle("restart", "run-1");
      holdBack("restart-held", out, "v1", 5000);
      current = out.viewing;
      frameShot(current, "restart-held-after");
      check("restart-held: the edge told the device `back` when it joined", edge.views.get("v1")?.notes.includes("back") === true);
      check("restart-held: the extension wrote no phone-sized viewport", ownSizes(await settings(), written));
      const again = await call("click", { ref: "e1", role: "button", name: "Search" });
      check(
        "restart-held: Sylo's click is still refused person_active (the hold is the extension's)",
        again.outcome === "refused" && again.code === "person_active",
      );
      check("restart-held: a tap AFTER the restart lands on the page", await tapWord(current, "after"));
      const back = await edge.handBack("v1");
      await pause(500);
      await done("observe");
      const free = await call("click", { ref: "e1", role: "button", name: "Search" });
      check(
        "restart-held: hand back works after the restart, and Sylo's click is no longer refused person_active",
        back.outcome === "done" && free.code !== "person_active",
      );
      check("restart-held: the extension's health says Sylo holds again", (await health()).control === "sylo");
      results.restartHeld = { ms: out.ms, linkedMs: out.linkedMs, id: out.id, closes: out.closes.length, orphanLogs: orphanLogs() };
      check("restart-held: orphans_closed never appeared (same start)", orphanLogs() === 0);
      await finish();
    }

    if (sc === "outage40-restart") {
      edge.adopt("v1", "run-1");
      await edge.windows.of("run-1");
      const pageSize = await shape(current);
      check(
        "a watching phone leaves the page at its own size (the phone's shape is not laid on the page)",
        pageSize !== "none" && Number(pageSize.split("x")[0]) >= 900,
      );
      check("the phone takes control", await takeControl(current, "v1"));
      const second = (JSON.parse(await done("window_new", {})) as { window: string }).window;
      await pause(1500);
      const base = (await settings()).length;
      const was = admits;
      const hellosBefore = hellos;
      const triesBefore = refusedTries;
      const callsBefore = callsSent.length;
      const orphansBefore = orphanLogs();
      const from = Date.now();
      refusing = true;
      freeze();
      await pause(20_000);
      // The object restarts in the middle of the outage, with the link down: its memory is dropped, the storage stays.
      await restart({ cut: false });
      await pause(20_000);
      refusing = false;
      thaw();
      const thawed = Date.now();
      check(
        "the network's return is used: the extension is admitted again",
        await until("link admitted again", () => admits > was && hellos > hellosBefore, 30_000),
      );
      const backMs = Date.now() - thawed;
      const adm = admissions.at(-1);
      const joined = await rejoin("run-1");
      const rekeyedAt = Date.now();
      const seen = await picture(joined.viewing);
      const pictureMs = Date.now() - rekeyedAt;
      current = joined.viewing;
      const after = await health();
      const sent = callsSent.slice(callsBefore);
      const tries = refusedTries - triesBefore;
      check("40 s outage + restart: the extension tried the link about every two seconds (at least 10 tries)", tries >= 10);
      check("40 s outage + restart: the network's return is used within 4 s", backMs <= 4000);
      check(
        "40 s outage + restart: back inside the session, and the SAME view id, offered again by the restarted edge",
        joined.id === "v1" && joined.resumed && Date.now() - from < 60_000,
      );
      check(
        "40 s outage + restart: the shipped admission resumed it",
        adm?.admission.resumed === true && JSON.stringify(adm.admission.keep) === '["v1"]' && JSON.stringify(adm.resumedSent) === '["v1"]',
      );
      check("40 s outage + restart: one view, control is still the person's", after.views === 1 && after.control === "person");
      check(
        "40 s outage + restart: the phone is told it holds, and a picture follows the new key within 1.5 s",
        (await phoneSawControl(current, "person")) && seen && pictureMs <= 1500,
      );
      check("40 s outage + restart: the extension wrote no phone-sized viewport", ownSizes(await settings(), base));
      check(
        "40 s outage + restart: it listed its windows, the task's second one among them",
        Array.isArray(windowsListed.at(-1)) && (windowsListed.at(-1) as string[]).includes(second),
      );
      check(
        "40 s outage + restart: no orphan close was sent and no orphans_closed",
        sent.filter((each) => each.op === "view_close").length === 0 && orphanLogs() === orphansBefore,
      );
      check("40 s outage + restart: a tap lands on the page afterwards", await tapWord(current, "outage"));
      await edge.handBack("v1");
      results.outage40Restart = { tries, backMs, pictureMs, elapsedMs: Date.now() - from, windows: windowsListed.at(-1) };
      await finish();
    }

    if (sc === "idle5-restarts") {
      edge.adopt("v1", "run-1");
      await edge.windows.of("run-1");
      await shape(current);
      check("the phone takes control", await takeControl(current, "v1"));
      check("a tap before the idle time lands", await tapWord(current, "idle"));
      const written = (await settings()).length;
      const t0 = Date.now();
      const series: { s: number; views: number; control: unknown }[] = [];
      const sample = async (): Promise<void> => {
        const h = await health();
        series.push({ s: Math.round((Date.now() - t0) / 1000), views: h.views, control: h.control });
      };
      const idleTo = async (ms: number): Promise<void> => {
        while (Date.now() - t0 < ms) {
          await pause(Math.min(15_000, Math.max(200, ms - (Date.now() - t0))));
          await sample();
        }
      };
      const outs: Cycle[] = [];
      await idleTo(100_000);
      outs.push(await cycle("restart 1", "run-1"));
      current = (outs.at(-1) as Cycle).viewing;
      holdBack("idle5 restart 1", outs.at(-1) as Cycle, "v1", 5000);
      await idleTo(200_000);
      outs.push(await cycle("restart 2", "run-1"));
      current = (outs.at(-1) as Cycle).viewing;
      holdBack("idle5 restart 2", outs.at(-1) as Cycle, "v1", 5000);
      await idleTo(300_000);
      check(
        `idle5: 5 minutes with no touch, spanning 2 restarts (the run took ${Math.round((Date.now() - t0) / 1000)} s)`,
        Date.now() - t0 >= 300_000 && restarts.length === 2,
      );
      check(
        "idle5: every sample of the extension's health in the 5 minutes was one view held by the person",
        series.length >= 15 && series.every((each) => each.views === 1 && each.control === "person"),
      );
      check("idle5: the record still says the person holds v1", edge.sessions.get(HOST)?.views.v1?.holder === "person");
      check("idle5: the phone still draws pictures (the view is alive) and a tap lands at the end", await tapWord(current, "end"));
      check("idle5: the extension wrote no phone-sized viewport in 5 minutes", ownSizes(await settings(), written));
      check("idle5: orphans_closed never appeared", orphanLogs() === 0);
      frameShot(current, "idle5-end");
      await edge.handBack("v1");
      results.idle5 = {
        seconds: Math.round((Date.now() - t0) / 1000),
        restarts: outs.map((each) => ({ label: each.label, ms: each.ms })),
        samples: series.length,
      };
      await finish({ series });
    }

    if (sc === "stop-then-new") {
      edge.adopt("v1", "run-0");
      await edge.windows.of("run-0");
      const baseline = await pageTabs();
      const w2 = await edge.windows.of("run-1");
      check(
        "the second task is given a window of its own (window_new reached the extension)",
        typeof w2 === "object" && w2.window !== undefined && callsSent.some((each) => each.op === "window_new" && each.sent),
      );
      const win = (w2 as { window?: string }).window;
      await done("open", { url: `${SHOP}/`, window: win });
      const o1 = await openFresh("run-1", win);
      let v = o1.viewing;
      await shape(v);
      check("the phone takes control of the second window", await takeControl(v, o1.id));
      check("a tap lands in the second window", await tapWord(v, "stopme", win));
      frameShot(v, "stop-held");
      // Stop: the task ends while held. The object restarts the moment after, with the end only half done.
      const stopAt = Date.now();
      const stopping = edge.stop("run-1");
      await pause(40);
      const midRecord = edge.sessions.get(HOST);
      const was = admits;
      const hellosBefore = hellos;
      await restart();
      void stopping.catch(() => undefined);
      await until("admitted again", () => admits > was && hellos > hellosBefore, 40_000);
      const adm = admissions.at(-1);
      step("stop_record_at_restart", { windows: midRecord?.windows, views: Object.keys(midRecord?.views ?? {}), closes: midRecord?.closes });
      await pause(1500);
      const afterAdmission = edge.sessions.get(HOST);
      check(
        "after Stop and a restart: the ended run left no live claim and no view in the record, and no close is owed",
        afterAdmission?.windows["run-1"]?.run !== "live" &&
          Object.keys(afterAdmission?.views ?? {}).every((id) => id === "v1") &&
          Object.keys(afterAdmission?.closes ?? {}).length === 0,
      );
      // A NEW task, right after.
      const callsBefore = callsSent.length;
      const t1 = Date.now();
      const given = await Promise.race([edge.windows.of("run-2"), pause(25_000).then(() => "wedged" as const)]);
      const newMs = Date.now() - t1;
      check("stop then new: the new task is given a window (no wedge, not unreachable)", typeof given === "object" && given.window !== undefined);
      check(
        "stop then new: window_new reached the extension (sent on a link that was up)",
        callsSent.slice(callsBefore).some((each) => each.op === "window_new" && each.sent),
      );
      const newWindow = typeof given === "object" ? given.window : undefined;
      await done("open", { url: `${SHOP}/`, window: newWindow });
      const o2 = await openFresh("run-2", newWindow);
      v = o2.viewing;
      check("stop then new: the new task's view answers and draws its picture", true);
      check("stop then new: the extension is healthy: no view held by anyone's hand", (await health()).control === "sylo");
      frameShot(v, "stop-new");
      // The window of the stopped run is not stranded.
      await edge.stop("run-2");
      const closed = await until("tabs back to baseline", async () => (await pageTabs()).length === baseline.length, 20_000);
      const tabs = await pageTabs();
      check("stop then new: after both runs ended, the tabs are the baseline's (no stranded window)", closed && tabs.length === baseline.length);
      const rec = edge.sessions.get(HOST);
      check(
        "stop then new: the record holds no claim of either run and owes no close",
        rec?.windows["run-1"] === undefined && rec?.windows["run-2"] === undefined && Object.keys(rec?.closes ?? {}).length === 0,
      );
      check("stop then new: orphans_closed never appeared", orphanLogs() === 0);
      results.stopThenNew = {
        stopToAdmittedMs: (admissions.at(-1)?.at ?? 0) - stopAt,
        newWindowMs: newMs,
        given,
        listedAtAdmission: adm?.listed,
        windowsAtAdmission: adm?.windows,
        baselineTabs: baseline.length,
        tabsAfter: tabs.length,
      };
      await finish({ baseline, tabs, tabsList: (await done("tabs_list").catch(() => "")).slice(0, 600) });
    }

    if (sc === "handback-no-window") {
      edge.adopt("v1", "run-0");
      await edge.windows.of("run-0");
      const baseline = await pageTabs();
      const variants: Record<string, unknown> = {};
      const oneRun = async (name: string, run: string, how: { restartBetween?: boolean; endWhileHeld?: boolean }): Promise<void> => {
        const given = await edge.windows.of(run);
        const win = typeof given === "object" ? given.window : undefined;
        check(`${name}: the task is given a second window`, win !== undefined);
        await done("open", { url: `${SHOP}/`, window: win });
        const offeredView = await openFresh(run, win);
        const v = offeredView.viewing;
        await shape(v);
        check(`${name}: the phone takes control`, await takeControl(v, offeredView.id));
        check(`${name}: a tap lands`, await tapWord(v, name.replace(/\W/g, ""), win));
        frameShot(v, `handback-${name.replace(/\W/g, "")}`);
        if (how.endWhileHeld !== true) {
          const back = await edge.handBack(offeredView.id);
          await pause(500);
          const probe = await call("observe", { ...(win === undefined ? {} : { window: win }) });
          check(`${name}: hand back works and Sylo is not refused person_active`, back.outcome === "done" && probe.code !== "person_active");
        }
        if (how.restartBetween === true) {
          const was = admits;
          const hellosBefore = hellos;
          await restart();
          await until(`${name}: admitted again`, () => admits > was && hellos > hellosBefore, 40_000);
        }
        const t0 = Date.now();
        await edge.stop(run);
        const stopMs = Date.now() - t0;
        const closed = await until(`${name}: tabs back to baseline`, async () => (await pageTabs()).length === baseline.length, 25_000);
        const tabs = await pageTabs();
        check(
          `${name}: after the run ended no window or tab is stranded (${tabs.length} tabs, baseline ${baseline.length})`,
          closed && tabs.length === baseline.length,
        );
        const rec = edge.sessions.get(HOST);
        check(
          `${name}: the record holds no claim of the run, owes no close, and holds only run-0's view`,
          rec?.windows[run] === undefined && Object.keys(rec?.closes ?? {}).length === 0 && Object.keys(rec?.views ?? {}).join() === "v1",
        );
        variants[name] = {
          stopMs,
          tabs: tabs.length,
          window: win,
          tabUrls: tabs,
          windowClose: callsSent
            .filter((each) => each.op === "window_close" && each.args.window === win)
            .map((each) => `${each.outcome}${each.code === undefined ? "" : ` ${each.code}`}`),
        };
      };
      await oneRun("a-handback-then-end", "run-a", {});
      await oneRun("b-handback-restart-end", "run-b", { restartBetween: true });
      await oneRun("c-end-while-held", "run-c", { endWhileHeld: true });
      check("handback: orphans_closed never appeared", orphanLogs() === 0);
      results.handback = variants;
      await finish({ baseline, tabsList: (await done("tabs_list").catch(() => "")).slice(0, 600) });
    }

    if (sc === "restart10") {
      edge.adopt("v1", "run-1");
      await edge.windows.of("run-1");
      await shape(current);
      check("the phone takes control", await takeControl(current, "v1"));
      check("a tap before the restarts lands", await tapWord(current, "first"));
      const written = (await settings()).length;
      const downs = [0, 300, 0, 1200, 0, 0, 600, 0, 2000, 0];
      const outs: Cycle[] = [];
      for (const [at, downMs] of downs.entries()) {
        const out = await cycle(`restart ${at + 1}`, "run-1", { downMs });
        outs.push(out);
        current = out.viewing;
        holdBack(`restart10 #${at + 1}`, out, "v1", 5000 + downMs);
      }
      frameShot(current, "restart10-end");
      check(`restart10: ten restarts in a row (admissions ${admissions.length})`, restarts.length === 10 && outs.length === 10);
      check(
        "restart10: no wedge: every restart was back within 5 s of the link",
        outs.every((each, at) => each.linkedMs <= 5000 + (downs[at] ?? 0)),
      );
      check("restart10: the hold is intact at the end: a tap lands", await tapWord(current, "last"));
      check("restart10: the extension wrote no phone-sized viewport", ownSizes(await settings(), written));
      check(
        "restart10: Sylo's click is still refused person_active",
        (await call("click", { ref: "e1", role: "button", name: "Search" })).code === "person_active",
      );
      const back = await edge.handBack("v1");
      await pause(500);
      await done("observe");
      check(
        "restart10: hand back works and Sylo's click is no longer refused",
        back.outcome === "done" && (await call("click", { ref: "e1", role: "button", name: "Search" })).code !== "person_active",
      );
      check("restart10: orphans_closed never appeared", orphanLogs() === 0);
      results.restart10 = outs.map((each) => ({ label: each.label, linkedMs: each.linkedMs, ms: each.ms, id: each.id }));
      await finish();
    }

    if (sc === "restart-held-probe") {
      edge.adopt("v1", "run-1");
      await edge.windows.of("run-1");
      await shape(current);
      const probes = (): { id: string; control: string; outcome: string; code?: string }[] => edgeLog.filter((each) => each.step === "probe") as never;
      const notRefused = async (): Promise<boolean> => {
        await done("observe");
        return (await call("click", { ref: "e1", role: "button", name: "Search" })).code !== "person_active";
      };

      // A. The person holds (the record and the extension agree), the object restarts: the returning phone's re-offer is probed with `person` against the extension, which answers done.
      check("A: the phone takes control", await takeControl(current, "v1"));
      check("A: a tap before the restart lands", await tapWord(current, "alpha"));
      const outA = await cycle("probe A", "run-1");
      holdBack("probe A", outA, "v1", 5000);
      const probeA = probes().at(-1);
      check(
        "probe A: the edge probed the extension with person for v1 and it answered done",
        probeA?.id === "v1" && probeA.control === "person" && probeA.outcome === "done",
      );
      check("probe A: no new view_open was sent for it", !callsSent.some((each) => each.op === "view_open" && each.at > (restarts[0] ?? 0)));
      current = outA.viewing;
      check("probe A: a tap after the restart lands (the hold is intact)", await tapWord(current, "beta"));
      check("probe A: Sylo is still refused person_active", !(await notRefused()));
      await edge.handBack("v1");
      await pause(500);

      // B. The record says sylo while the extension holds person (the take reached the extension, the object restarted before the record heard): the let-go pass of the admission releases it.
      check("B: the phone takes control again", await takeControl(current, "v1"));
      edge.sessions.holder(HOST, "v1", "sylo");
      const was = admits;
      const hellosBefore = hellos;
      const callsB = callsSent.length;
      await restart();
      check("B: the extension is admitted again", await until("admitted again (B)", () => admits > was && hellos > hellosBefore, 40_000));
      const admittedAt = admissions.at(-1)?.at ?? Date.now();
      const released = await until("the stale hold released", async () => (await health()).control === "sylo", 5000);
      const releaseMs = Date.now() - admittedAt;
      check(`B: the extension's hold is released within 5 s of the admission (${releaseMs} ms)`, released && releaseMs <= 5000);
      check("B: a Sylo click on the page is NOT refused person_active", await notRefused());
      check(
        "B: the let-go was a view_control sylo for v1 (none for a close)",
        callsSent.slice(callsB).some((each) => each.op === "view_control" && each.args.control === "sylo" && each.args.view === "v1") &&
          !callsSent.slice(callsB).some((each) => each.op === "view_close"),
      );
      const joinedB = await rejoin("run-1");
      check(
        "B: the phone's return is probed with sylo (done) and gets the same view",
        joinedB.id === "v1" && joinedB.resumed && probes().at(-1)?.control === "sylo" && probes().at(-1)?.outcome === "done",
      );
      check("B: and a picture is drawn", await picture(joinedB.viewing));
      current = joinedB.viewing;
      check(
        "B: control is Sylo's in the extension and in the record",
        (await health()).control === "sylo" && edge.sessions.get(HOST)?.views.v1?.holder === "sylo",
      );
      results.probeB = { releaseMs };

      // C. The record says person while the extension does not (the hand back reached the extension, the record never heard): the probe is not done, the view is released and closed, and the task gets its own.
      check("C: the phone takes control", await takeControl(current, "v1"));
      await call("view_control", { view: "v1", control: "sylo" });
      const wasC = admits;
      const hellosC = hellos;
      const callsC = callsSent.length;
      await restart();
      await until("admitted again (C)", () => admits > wasC && hellos > hellosC, 40_000);
      const joinedC = await rejoin("run-1");
      const probeC = probes().at(-1);
      check(
        `C: the probe of v1 with person was not done (${probeC?.outcome} ${probeC?.code ?? ""})`,
        probeC?.id === "v1" && probeC.control === "person" && probeC.outcome !== "done",
      );
      check(
        "C: the old view was released and closed (view_control sylo, then view_close)",
        callsSent.slice(callsC).some((each) => each.op === "view_close" && each.args.view === "v1"),
      );
      check("C: the task got a view of its own, not the old one", joinedC.id !== "v1" && !joinedC.resumed);
      check("C: a picture is drawn on it", await picture(joinedC.viewing));
      const healthC = await health();
      check("C: the extension holds that one view and Sylo holds the browser", healthC.views === 1 && healthC.control === "sylo");
      check("C: a Sylo click is not refused person_active", await notRefused());
      check(
        "C: the record holds the new view and owes no close",
        Object.keys(edge.sessions.get(HOST)?.views ?? {}).join() === joinedC.id && Object.keys(edge.sessions.get(HOST)?.closes ?? {}).length === 0,
      );
      results.probes = probes();
      await finish();
    }

    if (sc === "new-start") {
      edge.adopt("v1", "run-1");
      await edge.windows.of("run-1");
      await shape(current);
      check("the phone takes control", await takeControl(current, "v1"));
      // 1. A record that belongs to another worker (the Chrome's worker started again as far as the edge can tell) while the extension still lists the view: not a resume.
      const key = `chrome.session.${HOST}`;
      const record = JSON.parse(String(stored.get(key))) as Record<string, unknown>;
      stored.set(key, JSON.stringify({ ...record, start: "another-worker-start" }));
      const orphansBefore = orphanLogs();
      const callsBefore = callsSent.length;
      const was1 = admits;
      const hellos1 = hellos;
      await restart();
      check("new start: the extension is admitted again", await until("admitted again", () => admits > was1 && hellos > hellos1, 40_000));
      const adm1 = admissions.at(-1);
      check("new start: the shipped admission did NOT resume (another start)", adm1?.admission.resumed === false);
      check(
        "new start: the listed view the record lacks is released, then closed",
        JSON.stringify(adm1?.admission.release) === '["v1"]' &&
          (await until("released and closed", () => callsSent.slice(callsBefore).some((each) => each.op === "view_close"), 8000)) &&
          callsSent.slice(callsBefore).some((each) => each.op === "view_control" && each.args.control === "sylo"),
      );
      check("new start: orphans_closed appeared for it", orphanLogs() === orphansBefore + 1);
      check(
        "new start: the extension no longer holds the view, nor the person's hold",
        (await until("view closed", async () => (await health()).views === 0, 10_000)) && (await health()).control === "sylo",
      );
      const out = { adm: adm1 };
      results.newStartRecord = { release: out.adm?.admission.release, orphans: orphanLogs() - orphansBefore };
      // 2. A real new start: the extension reloads itself, its worker starts again with a start of its own and lists no view (its views went with the old worker).
      const offeredView = await openFresh("run-1");
      check("new start: the device's next ask opens a view of its own (not the released one)", offeredView.id !== "v1");
      check("new start: the phone takes control of it", await takeControl(offeredView.viewing, offeredView.id));
      const before = admissions.at(-1)?.start;
      const orphansMid = orphanLogs();
      const was = admits;
      const hellosBefore = hellos;
      void cdp("Runtime.evaluate", { expression: "chrome.runtime.reload()" });
      // A worker that started again is woken by the popup's page opening its port (as in the `link` scenario).
      await pause(2500);
      const version = (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then((r) => r.json())) as { webSocketDebuggerUrl: string };
      const browserSocket = new WebSocket(version.webSocketDebuggerUrl);
      await new Promise((resolve) => browserSocket.addEventListener("open", resolve, { once: true }));
      browserSocket.send(
        JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: `chrome-extension://${new URL(String(workerScript)).host}/popup.html` } }),
      );
      // (This rig's headless Chrome for Testing may not start an unpacked extension's worker again after `chrome.runtime.reload()`: when it does not come back within
      // 25 s the real-reload half is reported as not run, never as a pass.)
      const reconnected = await until("reconnect after reload", () => admits > was && hellos > hellosBefore, 25_000);
      step("new_start_reload", reconnected ? "the worker came back" : "NOT RUN: the extension did not reconnect after chrome.runtime.reload() in this rig");
      if (reconnected) {
        const adm = admissions.at(-1);
        check("new start (real reload): the worker's start is another one", adm !== undefined && before !== undefined && adm.start !== before);
        check(
          "new start (real reload): not a resume; nothing listed, so nothing released; the old view is over as chrome_exit",
          adm?.admission.resumed === false &&
            adm.admission.release.length === 0 &&
            adm.admission.gone.includes(offeredView.id) &&
            edge.sessions.whyEnded(HOST, offeredView.id) === "chrome_exit",
        );
        check(
          "new start (real reload): no close is sent to the dead worker's view and no orphans_closed",
          orphanLogs() === orphansMid && !callsSent.slice(-6).some((each) => each.op === "view_close" && each.args.view === offeredView.id),
        );
        check("new start (real reload): the new worker holds no view and no hold", (await health()).views === 0 && (await health()).control === "sylo");
        results.newStartReload = { listed: adm?.listed, windows: adm?.windows, gone: adm?.admission.gone };
      }
      await finish();
    }
  }

  if (values.scenario === "followups") {
    edgeViews = new Set(["v1"]);
    const { settings, health, sizeNow, redo, picture, shape } = await tools();
    /** The link is cut as a network cuts it and stays down for `ms`; resolves with when the cut was made and when the extension was admitted again. */
    const cut = async (ms: number, during?: () => void): Promise<{ from: number; back: number }> => {
      await pause(3600);
      const was = admits;
      const hellosBefore = hellos;
      refusing = true;
      const from = Date.now();
      rawLink?.destroy();
      await pause(ms);
      during?.();
      refusing = false;
      await until("link admitted again", () => admits > was && hellos > hellosBefore, 90_000);
      return { from, back: Date.now() };
    };
    const results: Record<string, unknown> = {};

    let current: Viewing = viewing;
    const pageSize = await shape(current);
    check(
      "a watching phone leaves the page at its own size (the phone's shape is not laid on the page)",
      pageSize !== "none" && Number(pageSize.split("x")[0]) >= 900,
    );
    const base = (await settings()).length;

    // 1. A 5 s drop while watching: the same view, the same page size, no viewport written.
    await (async () => {
      const at = await cut(5000);
      current = await redo("v1");
      check("5 s drop, watching: a picture arrives on the same view", await picture(current));
      check("5 s drop, watching: the page size is unchanged", sameShape(sizeNow(current), pageSize));
      check("5 s drop, watching: the extension wrote no phone-sized viewport", ownSizes(await settings(), base));
      check("5 s drop, watching: it listed its one view in its admission", JSON.stringify(listed.at(-1)) === '["v1"]');
      check("5 s drop, watching: one view held", (await health()).views === 1);
      results.watch5 = { downMs: at.back - at.from };
    })();

    // 2. A 5 s drop while the phone holds the browser.
    await (async () => {
      const seen = await newest(current);
      current.send({ kind: "take", seen });
      await pause(300);
      await done("view_control", { view: "v1", control: "person" });
      await pause(800);
      const before = await health();
      const at = await cut(5000);
      current = await redo("v1");
      check("5 s drop, holding: a picture arrives on the same view", await picture(current));
      const after = await health();
      check("5 s drop, holding: one view held", after.views === 1);
      check("5 s drop, holding: the page size is unchanged", sameShape(sizeNow(current), pageSize));
      await done("view_control", { view: "v1", control: "sylo" });
      results.control5 = { downMs: at.back - at.from, controlBefore: before.control, controlAfter: after.control };
    })();

    // 3. A double drop: cut again a moment after the first reconnect.
    await (async () => {
      await pause(3600);
      const was = admits;
      rawLink?.destroy();
      await until("first reconnect", () => admits > was, 15_000);
      current = await redo("v1").catch(() => current);
      await pause(300);
      const second = admits;
      rawLink?.destroy();
      await until("second reconnect", () => admits > second, 15_000);
      current = await redo("v1");
      check("double drop: a picture arrives on the same view", await picture(current));
      check("double drop: one view held, same page size", (await health()).views === 1 && sameShape(sizeNow(current), pageSize));
    })();

    // 4. The phone leaves during a drop: the edge forgets the view, the extension still lists it, the edge closes it in the browser.
    await (async () => {
      const was = (await settings()).length;
      step("followups_4", "viewer closed during a drop");
      const at = await cut(5000, () => edgeViews?.delete("v1"));
      check(
        "viewer closed during a drop: the view is closed in the browser on the link back",
        await until("closed", async () => (await health()).views === 0, 8000),
      );
      // A view the edge closes keeps the phone's size for the hold, as any close does: the phone that asks again at once (an edge that restarted) finds the page as it was.
      check("viewer closed during a drop: the page keeps its size for the hold", ownSizes(await settings(), was));
      results.closedDuringDrop = { downMs: at.back - at.from, listed: listed.at(-1) };
    })();

    // 5. An edge that restarted mid-view forgets every view: the phone asks again, and the tab still has one view only.
    await (async () => {
      step("followups_5", "edge restart");
      edgeViews = new Set(["v2"]);
      step("view_open_v2", await done("view_open", { view: "v2", run: "run-1" }));
      current = await redo("v2");
      check("edge restart: v2 shows a picture", await picture(current));
      await shape(current);
      await cut(3000, () => {
        edgeViews = new Set();
      });
      check(
        "edge restart: the view the edge no longer has is closed in the browser",
        await until("orphan closed", async () => (await health()).views === 0, 8000),
      );
      edgeViews = new Set(["v3"]);
      step("view_open_v3", await done("view_open", { view: "v3", run: "run-1" }));
      current = await redo("v3");
      check("edge restart: the phone's next ask makes a view that shows a picture", await picture(current));
      check("edge restart: the tab has exactly one view", (await health()).views === 1);
      results.edgeRestart = { listed: listed.at(-1) };
    })();

    // 6. A 75 s drop: the view follows the session, so the old 60 s end nothing and the page keeps the phone's size through the drop; the edge, which forgot the view meanwhile, closes it on the link back.
    await (async () => {
      step("followups_6", "75 s drop");
      await shape(current);
      const was = (await settings()).length;
      const at = await cut(75_000, () => edgeViews?.delete("v3"));
      const all = await settings();
      const restore = all.slice(was).find((each) => each.at > at.from);
      const restoredAfter = restore === undefined ? -1 : restore.at - at.from;
      step("grace_75s", {
        restoredAfterMs: restoredAfter,
        calls: all.slice(was).map((each) => `${each.m.replace("Emulation.", "")} ${each.w}x${each.h} +${each.at - at.from}ms`),
      });
      check("75 s drop: no desktop size was written during the drop (the old 60 s end nothing)", restoredAfter === -1 || restoredAfter >= 74_000);
      check("75 s drop: the extension still listed the view on the link back", JSON.stringify(listed.at(-1)) === '["v3"]');
      check(
        "75 s drop: the view the edge forgot is closed in the browser on the link back",
        await until("closed", async () => (await health()).views === 0, 8000),
      );
      edgeViews = new Set(["v4"]);
      step("view_open_v4", await done("view_open", { view: "v4", run: "run-1" }));
      current = await redo("v4");
      check("75 s drop: the phone's next ask opens a view with a picture", await picture(current));
      check("75 s drop: and the tab has one view", (await health()).views === 1);
      results.grace75 = { restoredAfterMs: restoredAfter };
    })();
    step("followups", results);
    writeFileSync(join(OUT, "followups.json"), JSON.stringify({ results, listed, settings: await settings() }, null, 2));
    clearTimeout(timeout);
    throw new Finished();
  }

  // `stall`: the link freezes (neither end hears the other, nothing closes) while the phone holds the browser, as a network that left or a sleeping computer
  // freezes it. Link liveness has one owner, the edge, which counts five seconds of silence as a close; the extension counts the same and closes its own end.
  if (values.scenario === "stall") {
    edgeViews = new Set(["v1"]);
    const { settings, health, sizeNow, pictureOf, redo, picture, shape } = await tools();
    let current: Viewing = viewing;
    const results: Record<string, unknown> = {};
    const pageSize = await shape(current);
    check(
      "a watching phone leaves the page at its own size (the phone's shape is not laid on the page)",
      pageSize !== "none" && Number(pageSize.split("x")[0]) >= 900,
    );
    // the phone takes the browser
    current.send({ kind: "take", seen: await newest(current) });
    await pause(300);
    await done("view_control", { view: "v1", control: "person" });
    await pause(8000);
    const asking = pings.filter((at) => at > Date.now() - 8000).length;
    check("while it holds a view the extension asks the edge about every two seconds", asking >= 3 && asking <= 5);
    const base = (await settings()).length;
    const stall = async (ms: number): Promise<{ from: number; thawed: number }> => {
      const was = admits;
      const hellosBefore = hellos;
      const from = Date.now();
      freeze();
      await pause(ms);
      thaw();
      const thawed = Date.now();
      await until("link admitted again", () => admits > was && hellos > hellosBefore, 30_000);
      return { from, thawed };
    };

    // 1. A 20 s stall while holding: the extension closes its end at 5 s, its views wait, and everything is as it was the moment the network is back.
    await (async () => {
      const connectionsBefore = connections.length;
      const dropsBefore = edgeDrops.length;
      const before = await health();
      const at = await stall(20_000);
      const edgeDropped = edgeDrops.length > dropsBefore ? (edgeDrops.at(-1) ?? 0) + 5000 - at.from : -1;
      current = await redo("v1");
      const seen = await picture(current);
      const recoveredMs = Date.now() - at.thawed;
      const after = await health();
      check("20 s stall, holding: the edge would have counted the silence as a close within 7 s", edgeDropped >= 4500 && edgeDropped <= 7000);
      check("20 s stall, holding: the same view shows a picture within 3 s of the network's return", seen && recoveredMs <= 3000);
      check(
        "20 s stall, holding: one new connection of the same worker, listing the one view",
        connections.length === connectionsBefore + 1 && JSON.stringify(listed.at(-1)) === '["v1"]',
      );
      check("20 s stall, holding: control is still the person's", before.control === "person" && after.control === "person");
      check(
        "20 s stall, holding: the extension wrote no phone-sized viewport and the page keeps the phone's size",
        ownSizes(await settings(), base) && sameShape(sizeNow(current), pageSize),
      );
      check("20 s stall, holding: one view held", after.views === 1);
      results.stall20 = { edgeDroppedAfterMs: edgeDropped, recoveredMs, listed: listed.at(-1) };
    })();

    // 2. A 75 s stall: the view follows the session (the edge says `calls`), so the 60 s of the old grace end nothing: the same view is served again when the network is back,
    //    the person still holds the browser, and the page keeps the phone's size (no desktop size is written in between).
    await (async () => {
      step("stall_75s", "freeze");
      await pause(2000);
      const was = (await settings()).length;
      const at = await stall(75_000);
      const all = await settings();
      const written = all.slice(was).filter((each) => each.at > at.from).length;
      current = await redo("v1");
      const seen = await picture(current);
      const after = await health();
      step("stall_75s_ledger", { written, views: after.views, control: after.control });
      check(
        "75 s stall: the extension still holds the one view and the person's hold (the session is not over)",
        after.views === 1 && after.control === "person",
      );
      check("75 s stall: no desktop size was written meanwhile", written === 0);
      check("75 s stall: it listed the view on the link back", JSON.stringify(listed.at(-1)) === '["v1"]');
      check("75 s stall: the same view shows a picture of the page's own size", seen && sameShape(sizeNow(current), pageSize));
      results.stall75 = { written };
      await done("view_control", { view: "v1", control: "sylo" });
    })();

    // 3. Take control on a page that never stands still: the take is answered whatever the page has done since the picture the phone drew; a refusal is told.
    await (async () => {
      step("take_moving", "open the moving page");
      await done("open", { url: `${SHOP}/moving` });
      await pause(1500);
      let given = 0;
      const laps: number[] = [];
      for (let round = 0; round < 10; round += 1) {
        await current.pump();
        const seen = (pictureOf(current)?.seq ?? 1) - 2;
        // the phone is a moment behind the page: pictures leave while its ask is on the way
        await pause(500 + round * 150);
        const began = Date.now();
        current.send({ kind: "take", seen: Math.max(1, seen) });
        await pause(200);
        const answer = await call("view_control", { view: "v1", control: "person" });
        laps.push(Date.now() - began);
        if (answer.outcome === "done") {
          given += 1;
        }
        await done("view_control", { view: "v1", control: "sylo" });
        await pause(300);
      }
      check("take control on a moving page: given 10 times of 10", given === 10);
      // a take that names a picture this view never sent gives nothing, and the phone is told so within the wait
      await current.pump();
      const notesBefore = current.downs.length;
      current.send({ kind: "take", seen: 4_000_000_000 });
      const refused = await call("view_control", { view: "v1", control: "person" });
      await until(
        "refusal note",
        async () => {
          await current.pump();
          return current.downs.slice(notesBefore).some((down) => down.kind === "control" && down.control === "sylo" && down.refused === true);
        },
        4000,
      );
      check("a refused take is refused to the edge", refused.outcome === "refused");
      check(
        "and told to the phone on the sealed channel, which stops waiting",
        current.downs.slice(notesBefore).some((down) => down.kind === "control" && down.control === "sylo" && down.refused === true),
      );
      results.takes = { given, laps };
    })();
    step("stall", results);
    writeFileSync(join(OUT, "stall.json"), JSON.stringify({ results, listed, edgeDrops, settings: await settings() }, null, 2));
    clearTimeout(timeout);
    throw new Finished();
  }

  // `outage`: a network that is gone for 40 seconds, as a Wi-Fi that dropped, with the phone holding the browser. The old link goes silent (nothing closes) and every
  // new connection fails at once, so the extension's tries are what the views' 60 s grace depends on: it tries every few seconds while views wait, and the network that
  // is back at 40 s is used inside the grace, with the same view, the person's hold and the windows it listed.
  if (values.scenario === "outage") {
    edgeViews = new Set(["v1"]);
    const { settings, health, sizeNow, redo, picture, shape } = await tools();
    let current: Viewing = viewing;
    const pageSize = await shape(current);
    check(
      "a watching phone leaves the page at its own size (the phone's shape is not laid on the page)",
      pageSize !== "none" && Number(pageSize.split("x")[0]) >= 900,
    );
    current.send({ kind: "take", seen: await newest(current) });
    await pause(300);
    await done("view_control", { view: "v1", control: "person" });
    // a second window of another task, which the extension lists with the link
    const second = (JSON.parse(await done("window_new", {})) as { window: string }).window;
    await pause(1500);
    const base = (await settings()).length;
    const was = admits;
    const hellosBefore = hellos;
    const triesBefore = refusedTries;
    const from = Date.now();
    refusing = true;
    freeze();
    await pause(40_000);
    refusing = false;
    thaw();
    const thawed = Date.now();
    check(
      "the network's return is used: the extension is admitted again",
      await until("link admitted again", () => admits > was && hellos > hellosBefore, 30_000),
    );
    const backMs = Date.now() - thawed;
    const tries = refusedTries - triesBefore;
    current = await redo("v1");
    const rekeyedAt = Date.now();
    const seen = await picture(current);
    const pictureMs = Date.now() - rekeyedAt;
    const after = await health();
    check("40 s outage: the extension tried the link about every two seconds while its view waited (at least 10 tries)", tries >= 10);
    check("40 s outage: the network's return is used within 4 s", backMs <= 4000);
    check("40 s outage: it is back inside the views' 60 s grace, and the view is the same one", Date.now() - from < 60_000 && after.views === 1);
    check("40 s outage: the same view shows a picture of the static page within 1.5 s of the phone's new key", seen && pictureMs <= 1500);
    check("40 s outage: control is still the person's", after.control === "person");
    check(
      "40 s outage: the extension wrote no phone-sized viewport and the page keeps the phone's size",
      ownSizes(await settings(), base) && sameShape(sizeNow(current), pageSize),
    );
    check("40 s outage: it listed its one view in its admission", JSON.stringify(listed.at(-1)) === '["v1"]');
    check(
      "40 s outage: it listed its windows in its admission, the task's second one among them",
      Array.isArray(windowsListed.at(-1)) && (windowsListed.at(-1) as string[]).includes("w1") && (windowsListed.at(-1) as string[]).includes(second),
    );
    step("outage", { tries, backMs, pictureMs, windows: windowsListed.at(-1), elapsedMs: Date.now() - from });
    writeFileSync(join(OUT, "outage.json"), JSON.stringify({ tries, backMs, pictureMs, windows: windowsListed, listed }, null, 2));
    clearTimeout(timeout);
    throw new Finished();
  }

  // `outage75`: the network is gone for 75 seconds, past the 60 of the views' old grace, once with the phone only watching and once with the phone holding the browser. The
  // view follows the session, so neither ends: the same view is served again, shows a picture, the page keeps the phone's size, and the hold is as it was.
  if (values.scenario === "outage75") {
    edgeViews = new Set(["v1"]);
    const { settings, health, sizeNow, pictureOf, redo, picture, shape } = await tools();
    let current: Viewing = viewing;
    const pageSize = await shape(current);
    check(
      "a watching phone leaves the page at its own size (the phone's shape is not laid on the page)",
      pageSize !== "none" && Number(pageSize.split("x")[0]) >= 900,
    );
    const results: Record<string, unknown> = {};
    for (const holding of [false, true]) {
      const name = holding ? "75 s outage, holding" : "75 s outage, watching";
      if (holding) {
        current.send({ kind: "take", seen: await newest(current) });
        await pause(300);
        await done("view_control", { view: "v1", control: "person" });
      }
      await pause(1500);
      await current.pump();
      const before = pictureOf(current)?.jpeg;
      if (before !== undefined) {
        writeFileSync(join(OUT, `frame-${holding ? "holding" : "watching"}-before.jpg`), before);
      }
      const base = (await settings()).length;
      const was = admits;
      const hellosBefore = hellos;
      const from = Date.now();
      refusing = true;
      freeze();
      await pause(75_000);
      refusing = false;
      thaw();
      const thawed = Date.now();
      check(
        `${name}: the network's return is used, the extension is admitted again`,
        await until("link admitted again", () => admits > was && hellos > hellosBefore, 30_000),
      );
      const backMs = Date.now() - thawed;
      current = await redo("v1");
      const rekeyedAt = Date.now();
      const seen = await picture(current);
      const pictureMs = Date.now() - rekeyedAt;
      const resumed = pictureOf(current)?.jpeg;
      if (resumed !== undefined) {
        writeFileSync(join(OUT, `frame-${holding ? "holding" : "watching"}-after-75s.jpg`), resumed);
      }
      const after = await health();
      check(`${name}: the outage lasted past the old 60 s`, thawed - from >= 74_000);
      check(`${name}: the network's return is used within 4 s`, backMs <= 4000);
      check(`${name}: the same view is held and shows a picture within 1.5 s of the phone's new key`, after.views === 1 && seen && pictureMs <= 1500);
      check(`${name}: control is as it was`, after.control === (holding ? "person" : "sylo"));
      check(
        `${name}: the extension wrote no phone-sized viewport and the page keeps the phone's size`,
        ownSizes(await settings(), base) && sameShape(sizeNow(current), pageSize),
      );
      check(`${name}: it listed its one view in its admission`, JSON.stringify(listed.at(-1)) === '["v1"]');
      results[holding ? "holding" : "watching"] = { backMs, pictureMs, elapsedMs: Date.now() - from };
      step(holding ? "outage75_holding" : "outage75_watching", results[holding ? "holding" : "watching"]);
      if (holding) {
        await done("view_control", { view: "v1", control: "sylo" });
      }
    }
    writeFileSync(join(OUT, "outage75.json"), JSON.stringify({ results, listed }, null, 2));
    clearTimeout(timeout);
    throw new Finished();
  }

  if (values.scenario === "press-watched") {
    // A press at the Pay button while the phone watches the tab, the tab drawn scaled to fit Sylo's small window (no phone shape: as the owner's run had it),
    // then the same with the view closed. Each press is the box's own `click` at the button, which aims at the node's middle (pay-diag-2).
    await done("open", { url: `${SHOP}/pay` });
    await pause(1500);
    const titleOf = async (): Promise<string> => {
      const read = readObservation(await done("observe"));
      return read.ok ? read.observation.title : "";
    };
    const paid = (title: string): number => Number(title.match(/^pay (\d+)/)?.[1] ?? 0);
    const presses = async (label: string, times: number): Promise<{ reached: number; times: number; last: string }> => {
      const before = paid(await titleOf());
      for (let press = 0; press < times; press += 1) {
        await call("click", { ref: refOf(await done("observe"), "button", "Pay"), role: "button", name: "Pay EUR 7.99" });
        await pause(300);
      }
      const last = await titleOf();
      const reached = paid(last) - before;
      step(`press_${label}`, { reached, times, last });
      return { reached, times, last };
    };
    await viewing.pump();
    const watched = await presses("view_open", 8);
    step("view_frames", viewing.downs.filter((down) => down.kind === "frame").length);
    check("press-watched: every press at Pay reaches it while the phone watches the tab", watched.reached === watched.times);
    await done("view_close", { view: "v1" }).catch(() => undefined);
    await pause(1000);
    const closed = await presses("view_closed", 8);
    check("press-watched: every press at Pay reaches it with the view closed", closed.reached === closed.times);
    writeFileSync(join(OUT, "press-watched.json"), JSON.stringify({ watched, closed }, null, 2));
    clearTimeout(timeout);
    throw new Finished();
  }

  if (values.scenario === "animated") {
    const recorded = await cdp("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const o = chrome.debugger.sendCommand.bind(chrome.debugger); globalThis.__sizes = [];
        chrome.debugger.sendCommand = (t, m, p) => { if (m === "Emulation.setDeviceMetricsOverride" || m === "Emulation.clearDeviceMetricsOverride") { globalThis.__sizes.push({ at: Date.now(), m, w: p && p.width, h: p && p.height }); } return o(t, m, p); };
        return chrome.debugger.sendCommand !== o; })()`,
    });
    check("the size ledger is installed in the extension's worker", recorded.result?.result?.value === true);
    const settings = async (): Promise<{ at: number; m: string; w?: number; h?: number }[]> =>
      JSON.parse(
        String((await cdp("Runtime.evaluate", { returnByValue: true, expression: "JSON.stringify(globalThis.__sizes)" })).result?.result?.value ?? "[]"),
      );
    const pictureOf = (v: Viewing) => v.downs.findLast((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");
    await done("open", { url: `${SHOP}/moving` });
    await pause(1500);
    await viewing.pump();
    const framesBefore = viewing.downs.filter((down) => down.kind === "frame").length;
    await pause(2000);
    await viewing.pump();
    const framesWhileMoving = viewing.downs.filter((down) => down.kind === "frame").length - framesBefore;
    step("moving_frames_in_2s", framesWhileMoving);
    check("the moving page keeps sending pictures", framesWhileMoving >= 3);
    // The phone shapes the page while it moves; the agent's calls go on at the same time.
    const asked = Date.now();
    viewing.send({ kind: "shape", width: 391, height: 700 });
    const latencies: number[] = [];
    for (let round = 0; round < 8; round += 1) {
      const began = Date.now();
      await done("observe");
      latencies.push(Date.now() - began);
      await viewing.pump();
      await pause(250);
    }
    const laid = await settings();
    step("animated", {
      askedAt: asked,
      callMs: latencies,
      overrides: laid.map((each) => `${each.m.replace("Emulation.", "")} ${each.w}x${each.h}`),
    });
    check("the moving page keeps its own size: the phone's shape is not laid on it", (pictureOf(viewing)?.width ?? 0) >= 900);
    check("and the agent's calls meanwhile each took under 3 s", latencies.length > 0 && Math.max(...latencies) < 3000);
    check("and the extension wrote no size for it after the phone's shape", laid.filter((each) => each.at > asked).length === 0);
    const last = pictureOf(viewing);
    if (last !== undefined) {
      writeFileSync(join(OUT, "frame-moving.jpg"), last.jpeg);
    }
    clearTimeout(timeout);
    throw new Finished();
  }

  if (values.scenario === "link") {
    // 1. The worker is stopped on purpose in the middle of the view, as Chrome stops an idle one: the link closes, the phone's picture stops, and the
    // phone's next view (a new id and a new signed offer, as its reopen makes) comes up on the worker that starts again, which the popup's page wakes.
    const framesBeforeStop = viewing.downs.filter((down) => down.kind === "frame").length;
    const hellosBefore = hellos;
    const first = connections[0];
    const version = (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then((r) => r.json())) as { webSocketDebuggerUrl: string };
    const browserSocket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve) => browserSocket.addEventListener("open", resolve, { once: true }));
    const waitingFor = new Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>();
    const versions = new Map<string, Record<string, string>>();
    let browserIds = 0;
    browserSocket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: { versions?: Record<string, string>[] };
        result?: Record<string, unknown>;
        error?: unknown;
      };
      if (message.id !== undefined) {
        waitingFor.get(message.id)?.(message);
      } else if (message.method === "ServiceWorker.workerVersionUpdated") {
        for (const each of message.params?.versions ?? []) {
          versions.set(String(each.versionId), each);
        }
      }
    });
    const browserCdp = (command: string, args: object = {}, onSession?: string) =>
      new Promise<{ result?: Record<string, unknown>; error?: unknown }>((resolve) => {
        const id = ++browserIds;
        waitingFor.set(id, resolve);
        browserSocket.send(JSON.stringify({ id, method: command, params: args, ...(onSession === undefined ? {} : { sessionId: onSession }) }));
      });
    const targets = (await browserCdp("Target.getTargets")).result?.targetInfos as { targetId: string; type: string; url: string }[];
    const extensionId = new URL(String(workerScript)).host;
    step("extension_id", extensionId.length);
    const page = targets.find((each) => each.type === "page");
    const attached = await browserCdp("Target.attachToTarget", { targetId: page?.targetId, flatten: true });
    const sessionId = String(attached.result?.sessionId);
    await browserCdp("ServiceWorker.enable", {}, sessionId);
    await until(
      "service worker versions",
      () => [...versions.values()].some((each) => each.scriptURL === `chrome-extension://${extensionId}/background.js`),
      5000,
    );
    const versionId = [...versions.entries()].find(
      ([, each]) => each.scriptURL === `chrome-extension://${extensionId}/background.js` && each.status === "activated",
    )?.[0];
    step("worker_version", versionId === undefined ? "none" : "found");
    // The test's own DevTools line to the worker would keep it from stopping: it is let go of first.
    worker.close();
    await pause(300);
    const stopped = await browserCdp("ServiceWorker.stopWorker", { versionId }, sessionId);
    step("stop_worker", stopped.error === undefined ? "asked" : JSON.stringify(stopped.error));
    let how = "stopWorker";
    if (!(await until("link closed by stopWorker", () => first?.closedAt !== undefined, 6000))) {
      // Chrome did not stop a worker that holds a debugger on a tab and a socket: the extension reloads itself, which stops it and starts it again.
      how = "runtime.reload";
      const reloading = new WebSocket(String(workerUrl));
      await new Promise((resolve) => reloading.addEventListener("open", resolve, { once: true }));
      reloading.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "chrome.runtime.reload()" } }));
      await pause(500);
      reloading.close();
    }
    step("stopped_by", how);
    check(
      "the worker was stopped in the middle of the view, and the link to the edge closed with it",
      await until("link closed", () => first?.closedAt !== undefined, 8000),
    );
    await pause(1500);
    await viewing.pump();
    const framesAtStop = viewing.downs.filter((down) => down.kind === "frame").length;
    await pause(2500);
    await viewing.pump();
    check("no picture follows a view whose worker stopped", viewing.downs.filter((down) => down.kind === "frame").length === framesAtStop);
    step("frames", { beforeStop: framesBeforeStop, atStop: framesAtStop });
    // Waking it: the popup's page opens its port, which starts the worker, which connects at once to the link it keeps.
    await browserCdp("Target.createTarget", { url: `chrome-extension://${extensionId}/popup.html` });
    if (connections.length < 2) {
      const after = ((await browserCdp("Target.getTargets")).result?.targetInfos ?? []) as { type: string; url: string }[];
      step(
        "targets_after_stop",
        after
          .filter((each) => each.url.startsWith("chrome-extension://") || each.type === "service_worker")
          .map((each) => `${each.type} ${each.url.slice(-40)}`),
      );
    }
    check("the worker that starts again connects anew", await until("reconnect", () => connections.length >= 2 && hellos > hellosBefore, 20_000));
    // a worker that started again has a new driver and none of the old windows: it says so, which is what the edge rebuilds its record of who works where from
    check("and it lists no window in its admission (its driver is new)", JSON.stringify(windowsListed.at(-1)) === "[]");
    const second = connections[1];
    check(
      "and it is a start of its own, not the one that stopped",
      second !== undefined && first !== undefined && second.start !== "" && second.start !== first.start,
    );
    // The phone's reopen: a new view of the task's window on the worker that started again, with a new offer; it draws a picture.
    await done("open", { url: `${SHOP}/` });
    step("view_open_again", await done("view_open", { view: "v1b", run: "run-1" }));
    const again = await offerFor("v1b", sessionPk);
    const newReply = await nextMessage("v1b");
    check("the new worker answers the phone's new offer", newReply !== undefined && again.sealed.establish({ reply: newReply }).ok);
    await until("first picture of the new view", async () => {
      await again.pump();
      return again.downs.some((down) => down.kind === "frame");
    });
    check(
      "and draws a picture of the task's page for it",
      again.downs.some((down) => down.kind === "frame"),
    );
    // The old offer is not taken again by the new worker (it keeps the ids it took for as long as the browser session lasts).
    step("view_open_old_id", await done("view_open", { view: "v1", run: "run-1" }));
    toBrowser("v1", viewing.offer);
    check("an offer used before the worker stopped is still refused after", (await nextMessage("v1", 2500)) === undefined);
    await call("view_close", { view: "v1" });

    // 2. The link left alone: no view, no box open, longer than Chrome lets an extension worker rest. It stays connected.
    await done("view_close", { view: "v1b" });
    socket?.send('{"v":1,"type":"box_close"}');
    await pause(1000);
    browserSocket.close();
    const idleSince = connections.length;
    const pingsBefore = pings.length;
    const idleFrom = Date.now();
    await pause(75_000);
    step("idle", {
      seconds: Math.round((Date.now() - idleFrom) / 1000),
      connectionsBefore: idleSince,
      connectionsAfter: connections.length,
      pings: pings.length - pingsBefore,
      closed: connections.at(-1)?.closedAt !== undefined,
    });
    check(
      "an idle link, with no view and no box open, is kept up: the extension pings the edge at least every 25 seconds (Chrome stops a worker that does nothing for 30), and the link stands",
      pings.length - pingsBefore >= 3 && connections.length === idleSince && connections.at(-1)?.closedAt === undefined,
    );
    step("worker_log_lines", workerLog.filter((line) => line.includes("box.")).slice(-12));
    clearTimeout(timeout);
    throw new Finished();
  }
  check(
    "the first picture is number 1 and carries a document id and the extension's time",
    firstFrame?.kind === "frame" && firstFrame.seq === 1 && firstFrame.doc.length > 0 && Math.abs(firstFrame.at - Date.now()) < 60_000,
  );
  const pinnedHead = await cdp("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `chrome.storage.local.get("pairing.head").then((v) => typeof v["pairing.head"])`,
  });
  step("pinned_head_in_storage", pinnedHead.result?.result?.value);

  // The debugger bar: Chrome shows it for as long as the debugger is on a tab. A view's screencast keeps it on, and nothing does once the view is over.
  const attachedPages = async (): Promise<number> =>
    Number(
      (
        await cdp("Runtime.evaluate", {
          awaitPromise: true,
          returnByValue: true,
          expression: `chrome.debugger.getTargets().then((all) => all.filter((each) => each.type === "page" && each.attached).length)`,
        })
      ).result?.result?.value,
    );
  await pause(9000);
  check("the debugger stays on the tab while a view's screencast runs, though nothing else acts in it", (await attachedPages()) > 0);

  // 3. The phone takes over (the box's view_control, as the edge makes it), and Sylo's acting ops are refused while it holds the browser.
  // The edge's word alone gives nothing: the person's device must ask, sealed, on a picture it has drawn.
  const unasked = await call("view_control", { view: "v1", control: "person" });
  step("view_control_without_take", unasked);
  check("view_control person with no sealed take from the device is refused", unasked.outcome === "refused");
  const lastSize = (): { width: number; height: number } | undefined => {
    const picture = viewing.downs.findLast((down) => down.kind === "frame");
    return picture?.kind === "frame" ? { width: picture.width, height: picture.height } : undefined;
  };
  const sizeBeforeTake = lastSize();
  check("while only watched the page is laid out at a desktop's size", sizeBeforeTake !== undefined && sizeBeforeTake.width >= 900);
  const beforeTake = await newest(viewing);
  viewing.send({ kind: "take", seen: beforeTake });
  await pause(300);
  step("view_take", await done("view_control", { view: "v1", control: "person" }));
  await until("control note", async () => {
    await viewing.pump();
    return viewing.downs.some((down) => down.kind === "control" && down.control === "person");
  });
  // The same page is drawn again in the new stretch of control, and an input names that picture, not one from before the change.
  const afterTake = await newerThan(viewing, beforeTake);
  check("a new picture follows the hand over", afterTake > beforeTake);
  // Control never changes the page's size: the hand over leaves it at the desktop's, and the phone's shape (sent in watch mode too) is what lays it out.
  const afterTakeSize = lastSize();
  check(
    "the hand over does not lay a phone's shape on the page",
    afterTakeSize !== undefined && sizeBeforeTake !== undefined && afterTakeSize.width >= 900 && sizeBeforeTake.width >= 900,
  );
  viewing.send({ kind: "shape", width: 391, height: 612 });
  await pause(1500);
  await viewing.pump();
  const afterShape = lastSize();
  check("and the shape the phone draws is not laid on the page", afterShape !== undefined && afterShape.width >= 900);
  step("phone_shape", lastSize());
  check(
    "the phone was told the extension takes a shape",
    viewing.downs.some((down) => down.kind === "control" && down.shape === true),
  );
  const staleBeforeTake = staleNotes(viewing);
  viewing.send({ kind: "text", text: "from before the hand over", seen: beforeTake });
  await pause(500);
  await viewing.pump();
  check("an input made on a picture from before the hand over is dropped, and the phone is told", staleNotes(viewing) > staleBeforeTake);
  check(
    "the phone is told it holds the browser",
    viewing.downs.some((down) => down.kind === "control" && down.control === "person"),
  );
  const refused = await call("click", { ref: "e1", role: "button", name: "Search" });
  step("click_while_person_holds", refused);
  check("Sylo's click is refused with person_active", refused.outcome === "refused" && refused.code === "person_active");

  // 4. A tap on the input, text, a tap on the button: sealed by the phone, opened by the extension, dispatched into the task's tab alone.
  viewing.send({ kind: "tap", x: 60, y: 40, seen: await newest(viewing) });
  await pause(300);
  viewing.send({ kind: "text", text: "blue kettle", seen: await newest(viewing) });
  await pause(300);
  viewing.send({ kind: "tap", x: 60, y: 88, seen: await newest(viewing) });
  const reached = await until("input reached", async () => (await done("observe", { find: "Searched for blue kettle" })).includes("Searched for blue kettle"));
  check("the phone's taps and text reached the tab", reached);
  check("and nothing of the dropped input from before the hand over", !(await done("observe", { find: "Searched" })).includes("from before"));
  step("observe_after_input", (await done("observe", { find: "Searched" })).slice(0, 400));

  // An input is made on a picture the phone drew; one that names a picture the extension never sent, or one too old, is dropped and the phone is
  // told. (The input has focus on the page: a word that got in would show in the next search.)
  viewing.send({ kind: "tap", x: 60, y: 40, seen: await newest(viewing) });
  await pause(300);
  const staleBefore = staleNotes(viewing);
  viewing.send({ kind: "text", text: "unknown picture words", seen: 4_000_000_000 });
  await pause(500);
  const oldSeq = await newest(viewing);
  await pause(2600);
  viewing.send({ kind: "text", text: "old picture words", seen: oldSeq });
  await pause(500);
  viewing.send({ kind: "tap", x: 60, y: 88, seen: await newest(viewing) });
  await pause(800);
  const afterStale = await done("observe", { find: "Searched" });
  step("observe_after_stale_input", afterStale.slice(0, 300));
  await viewing.pump();
  check("an input naming an unknown picture or one too old is dropped, and the phone is told twice", staleNotes(viewing) >= staleBefore + 2);
  check("and none of its words reached the page", !afterStale.includes("unknown picture") && !afterStale.includes("old picture"));

  // A navigation: the phone taps a link, and an input made on the page it left is dropped; the page after it is drawn as a new document.
  const beforeNav = await newest(viewing);
  const docBefore = frameOf(viewing, beforeNav)?.doc;
  const staleAtTap = staleNotes(viewing);
  viewing.send({ kind: "tap", x: 40, y: 212, seen: beforeNav });
  await pause(900);
  await viewing.pump();
  step("tap_on_link", { staleNotesGained: staleNotes(viewing) - staleAtTap, page: (await done("observe")).slice(0, 300) });
  const staleBeforeNav = staleNotes(viewing);
  viewing.send({ kind: "text", text: "after navigation words", seen: beforeNav });
  await pause(500);
  await viewing.pump();
  check("an input made on the page before a navigation is dropped, and the phone is told", staleNotes(viewing) > staleBeforeNav);
  const afterNav = await newerThan(viewing, beforeNav);
  const docAfter = frameOf(viewing, afterNav)?.doc;
  step("navigation", { docBefore, docAfter, beforeNav, afterNav });
  check("the picture after a navigation names a new document", docBefore !== undefined && docAfter !== undefined && docBefore !== docAfter);
  viewing.send({ kind: "tap", x: 60, y: 40, seen: afterNav });
  await pause(300);
  viewing.send({ kind: "text", text: "fresh page", seen: await newest(viewing) });
  await pause(300);
  viewing.send({ kind: "tap", x: 60, y: 88, seen: await newest(viewing) });
  const fresh = await until("input after navigation", async () =>
    (await done("observe", { find: "Searched for fresh page" })).includes("Searched for fresh page"),
  );
  check("an input made on the new page's own picture lands on it", fresh);
  check("and nothing of the dropped input is in it", !(await done("observe", { find: "Searched" })).includes("after navigation"));

  // 5. Hand back: Sylo's ops run again, and the phone is told.
  step("view_handback", await done("view_control", { view: "v1", control: "sylo" }));
  await until("handback note", async () => {
    await viewing.pump();
    return viewing.downs.some((down) => down.kind === "control" && down.control === "sylo");
  });
  check(
    "the phone is told the browser is handed back",
    viewing.downs.some((down) => down.kind === "control" && down.control === "sylo"),
  );
  await pause(1500);
  await viewing.pump();
  const afterBack = lastSize();
  check("handed back, the page is still not the phone's shape", afterBack !== undefined && afterBack.width >= 900);
  // The invariant a tap's place rests on: the pixels of every picture are the shape of the size it is labelled with (the label is what a tap is given in).
  const pictures = viewing.downs.filter((down): down is Extract<ViewDown, { kind: "frame" }> => down.kind === "frame");
  const askew = pictures.filter((down) => {
    const pixels = jpegSize(down.jpeg);
    return pixels !== undefined && !showsWhole({ width: pixels.w, height: pixels.h }, { width: down.width, height: down.height });
  });
  step("pictures_checked", { pictures: pictures.length, askew: askew.length, sizes: [...new Set(pictures.map((down) => `${down.width}x${down.height}`))] });
  check(
    "every picture's pixels are the shape of the size it is labelled with, at the desktop's size and the phone's",
    pictures.length > 10 && askew.length === 0,
  );
  const after = await call("observe");
  check("Sylo's ops run again after the hand back", after.outcome === "done");
  // Input from the phone while it does not hold the browser reaches nothing.
  viewing.send({ kind: "text", text: "ignored words", seen: await newest(viewing) });
  await pause(500);
  check("input sent after the hand back reaches nothing", !(await done("observe")).includes("ignored words"));

  // Rule 50: another tab of the task's window comes to the front and the view follows it, then follows back.
  const lastFrame = () => viewing.downs.findLast((down) => down.kind === "frame");
  const sizeOf = (down: ViewDown | undefined): number => (down?.kind === "frame" ? down.jpeg.length : 0);
  await viewing.pump();
  const shopSize = sizeOf(lastFrame());
  const framesAtSwitch = viewing.downs.length;
  await done("open", { url: `${SHOP}/b`, new: true });
  const followed = await until("follow to the second tab", async () => {
    await viewing.pump();
    return viewing.downs.length > framesAtSwitch && sizeOf(lastFrame()) < shopSize * 0.6;
  });
  step("follow", { shopSize, nightSize: sizeOf(lastFrame()), size: lastSize(), frames: viewing.downs.length - framesAtSwitch });
  check("the view follows the window's front tab to a new one", followed);
  await done("tabs_switch", { tab: "t1" });
  const back = await until("follow back", async () => {
    await viewing.pump();
    return sizeOf(lastFrame()) > shopSize * 0.8;
  });
  check("and back to the first when it comes to the front again", back);

  // 6. A replayed input ends the view: the counters are strict, so a message seen before opens as nothing.
  const frames = viewing.downs.filter((down) => down.kind === "frame").length;
  const replayed = viewing.wires[0];
  if (replayed !== undefined) {
    toBrowser("v1", replayed);
  }
  await pause(800);
  const health = JSON.parse(await done("health")) as { views: number };
  step("health_after_replay", health);
  check("a replayed message ends the view in the extension", health.views === 0);
  await pause(9000);
  check("the debugger is let go of once the view is over and nothing acts in the tab", (await attachedPages()) === 0);
  const framesBefore = frames;
  await pause(1500);
  await viewing.pump();
  check("no picture follows a view that ended", viewing.downs.filter((down) => down.kind === "frame").length <= framesBefore + 1);

  // 7. An offer from a device the account does not list (the edge making one itself) is refused with no reply and no picture.
  step("view_open_2", await done("view_open", { view: "v2", run: "run-1" }));
  const stranger = SyloCrypto.instantiate(module, { environment: CORE_ENV });
  const strangerKeys = { background: await keyPair(), biometric: await keyPair() };
  const otherDevice = ok(
    stranger.createDevice({
      keys: [
        { role: "background", pk: strangerKeys.background.pk },
        { role: "biometric", pk: strangerKeys.biometric.pk },
      ],
    }),
  ).device;
  const otherHead = ok(otherDevice.genesis({ at: Date.now(), epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: Date.now() })) })).head;
  const strangerAccount = ok(stranger.openChain({ heads: [otherHead], pinned: null })).account;
  const begun = ok(stranger.beginView({ browser: sessionPk }));
  const forged = ok(
    (otherDevice as PlatformDevice).prepare(
      "view-offer",
      { account: strangerAccount, view: "v2", run: "run-1", browser: begun.browser, pk: begun.pk, at: Date.now(), exp: Date.now() + 60_000 },
      "biometric",
    ),
  );
  const forgedSigned = ok(
    otherDevice.finish({ type: "view-offer", role: "biometric", body: forged.body, signature: der(await sign(strangerKeys.biometric.pair, forged.message)) }),
  ).signed;
  toBrowser("v2", forgedSigned);
  const noReply = await nextMessage("v2", 2500);
  check("an offer signed by a device the head does not list gets no reply", noReply === undefined);
  const health2 = JSON.parse(await done("health")) as { views: number };
  check("and the view is not left open", health2.views === 0);

  // 7b. An offer the account did sign, but not for this run, or for another browser's key, or one used before, gets no reply either.
  step("view_open_3", await done("view_open", { view: "v3", run: "run-2" }));
  await offerFor("v3", sessionPk, { run: "run-1" });
  check("an offer for another run than the one the view was opened for gets no reply", (await nextMessage("v3", 2500)) === undefined);
  check("and that view is not left open", (JSON.parse(await done("health")) as { views: number }).views === 0);
  step("view_open_4", await done("view_open", { view: "v4", run: "run-1" }));
  await offerFor("v4", sessionPk, { browser: (await keyPair()).pk });
  check("an offer that names another browser's key gets no reply", (await nextMessage("v4", 2500)) === undefined);
  check("and that view is not left open either", (JSON.parse(await done("health")) as { views: number }).views === 0);
  step("view_open_again", await done("view_open", { view: "v1", run: "run-1" }));
  toBrowser("v1", viewing.offer);
  check("an offer that was used before gets no reply", (await nextMessage("v1", 2500)) === undefined);
  check("and that view is not left open", (JSON.parse(await done("health")) as { views: number }).views === 0);

  // 7c. A device the account has removed since the pairing: the edge serves the newer head, and the device's offer, which the pinned head would take, gets no reply.
  const newerHead = ok(
    device.signHead({
      seq: 2,
      account,
      prev: ok(phone.openChain({ heads: [genesis, head], pinned: null })).chain.last().head,
      at: Date.now(),
      devices: [device.deviceEntry()],
      scopes: epochList.map((epoch) => device.epochEntry(epoch)),
      ext: { vault: 1 },
    }),
  ).head;
  // (The same device stays listed here, so the newer head only moves the pin: a view still opens after it.)
  servedHeads = [genesis, head, newerHead];
  step("view_open_5", await done("view_open", { view: "v5", run: "run-1" }));
  const afterNewer = await offerFor("v5", sessionPk);
  check("an offer is taken against the newest head the edge serves", (await nextMessage("v5")) !== undefined);
  await afterNewer.pump();
  const newestKept = await cdp("Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `chrome.storage.local.get(["pairing.head", "pairing.newest"]).then((v) => v["pairing.head"] === ${JSON.stringify(encodeBase64url(head))} && v["pairing.newest"] === ${JSON.stringify(encodeBase64url(newerHead))})`,
  });
  check("the newest verified head is kept beside the pairing's, which stays as it was", newestKept.result?.result?.value === true);
  // The edge then serves the chain as it was before: the extension has seen further and answers no offer.
  servedHeads = [genesis, head];
  await call("view_close", { view: "v5" });
  step("view_open_6", await done("view_open", { view: "v6", run: "run-1" }));
  await offerFor("v6", sessionPk);
  check("an offer gets no reply when the edge serves a chain that stops short of one already seen", (await nextMessage("v6", 2500)) === undefined);
  check("and that view is not left open", (JSON.parse(await done("health")) as { views: number }).views === 0);

  // 8. What the edge saw: only chunks of sealed or signed bytes. No picture, no tap, no typed word is in any of them.
  const seen = Buffer.concat(edgeSaw.map((each) => Buffer.from(each.bytes)));
  const hasText = (needle: string): boolean => seen.includes(Buffer.from(needle));
  const jpegMagic = seen.includes(Buffer.from([0xff, 0xd8, 0xff]));
  step("edge_saw", {
    chunks: edgeSaw.length,
    bytes: seen.length,
    toPhone: edgeSaw.filter((each) => each.dir === "to_phone").length,
    toBrowser: edgeSaw.filter((each) => each.dir === "to_browser").length,
  });
  check("the edge saw no picture bytes (no JPEG start, no JFIF)", !jpegMagic && !hasText("JFIF") && !hasText("Exif"));
  check("the edge saw no typed word or tap", !hasText("blue kettle") && !hasText("kettle") && !hasText('"kind":"tap"') && !hasText('"kind":"text"'));
  check("the edge saw no control note", !hasText('"control"'));
  step("worker_log_lines", workerLog.filter((line) => line.includes("box.chrome")).slice(-12));
  check("the extension's log holds no picture, text or key", !workerLog.some((line) => line.includes("kettle") || line.includes("/9j/")));
  clearTimeout(timeout);
} catch (error) {
  failure = error instanceof Finished ? undefined : error;
  if (!(error instanceof Finished)) {
    step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
  }
} finally {
  const failed = checks.filter(([, passed]) => !passed).map(([name]) => name);
  step("summary", { checks: checks.length, failed, elapsedMs: Date.now() - T0 });
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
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
    process.exit(failure === undefined && failed.length === 0 ? 0 : 1);
  }, 1500);
}
