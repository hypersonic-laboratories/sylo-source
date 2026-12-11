// A watched task tab holds still, in a real Chrome for Testing: the extension, loaded unpacked into a throwaway profile, connects out to a stand-in for your Sylo's edge, opens a
// task tab in its own small window on a page that does not move, and a stand-in for the person's phone watches it through the sealed view for ten seconds. Before the fix, a
// tab drawn scaled down to fit the small window was redrawn big and small by every picture taken of it, and each redraw was a screencast frame that wanted the next picture: the
// view photographed a still page about twenty times a second and the tab flipped size as often. What is counted here is the extension's own commands to the tab
// (`Page.captureScreenshot`, `Emulation.setDeviceMetricsOverride`) and Chrome's own word that a window of the person's changed its bounds, over the ten seconds.
// Pass: at most 11 pictures (the page is taken again once a second), at most one size write (the view starting), and no window `onBoundsChanged`.
// Run: node --conditions=@sylo/source watch-e2e.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder> [--env local] [--port 20560] [--seconds 10]
// (`dist` must name this test's stand-in edge: node build.mjs --env local --edge ws://127.0.0.1:<port>/ --wasm <sylo_crypto.wasm> --out <dist>.)
// Chrome is headless with its own user-data-dir, `--use-mock-keychain --password-store=basic`, and never the person's Chrome.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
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
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { encodeUp, encodeViewMsg, isViewMsg, Reassembly, readDown, readViewMsg, slices, type ViewDown, type ViewUp } from "@sylo/protocol/box/view";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";

const { values } = parseArgs({
  options: {
    chrome: { type: "string" },
    extension: { type: "string" },
    wasm: { type: "string" },
    out: { type: "string" },
    port: { type: "string" },
    env: { type: "string" },
    seconds: { type: "string" },
  },
});
const CORE_ENV = (values.env ?? "local") as "production" | "staging" | "local";
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-watch-out-"));
mkdirSync(OUT, { recursive: true });
const LINK_PORT = Number(values.port ?? 20560);
const SITE_PORT = LINK_PORT + 1;
const DEBUG_PORT = LINK_PORT + 2;
const SHOP = `https://shop.example.com:${SITE_PORT}`;
const WATCH_MS = Number(values.seconds ?? 10) * 1000;
/** What a watch of this length may cost: a picture a second (the page is taken again once a second), and the one size write of the view starting. */
const MAX_PICTURES = Math.ceil(WATCH_MS / 1000) + 1;
const MAX_SIZE_WRITES = 1;
if (!readFileSync(join(String(values.extension), "background.js"), "utf8").includes(`"ws://127.0.0.1:${LINK_PORT}/"`)) {
  console.error(`[watch-e2e] build the extension for this test's edge: node build.mjs --env local --edge ws://127.0.0.1:${LINK_PORT}/ --out <dist>`);
  process.exit(2);
}
const T0 = Date.now();
const report: Record<string, unknown> = {};
const checks: [string, boolean][] = [];
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[watch-e2e] ${name}: ${typeof value === "string" ? value.slice(0, 300) : JSON.stringify(value).slice(0, 300)}`);
};
const check = (name: string, passed: boolean): void => {
  checks.push([name, passed]);
  console.log(`[watch-e2e] check ${passed ? "ok" : "FAILED"} ${name}`);
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The test site: a page that does not move at all (no caret, no animation), so every picture of it after the first is a picture of the same page.
const certDir = mkdtempSync(join(tmpdir(), "sylo-watch-cert-"));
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
const PAGE = `<!doctype html><meta charset="utf-8"><title>Still</title><body style="margin:0;background:#fff;font:16px sans-serif"><h1 style="margin:0;position:absolute;left:20px;top:110px">Kettle shop</h1><p style="position:absolute;left:20px;top:200px">Nothing on this page moves.</p></body>`;
const sites = createServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (_req, res) => {
  res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
});
sites.listen(SITE_PORT, "127.0.0.1");

// The phone: a device whose keys are WebCrypto keys, and the account's head it signed. The extension pins the head.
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
const servedHeads: Uint8Array[] = [genesis, head];

// The stand-in for your Sylo's edge: the box's frames, and the sealed view's chunks passed both ways and kept as the bytes they are.
type Answer = { outcome: string; code?: string; text?: string; detail?: string };
let socket: ServerWebSocket | undefined;
const admitted = Promise.withResolvers<void>();
const helloed = Promise.withResolvers<void>();
const waiting = new Map<string, (result: Answer) => void>();
let nextCall = 1;
const inbox = new Map<string, { parts: Reassembly; messages: Uint8Array[]; waiters: (() => void)[] }>();
const lane = (view: string) => {
  let entry = inbox.get(view);
  if (entry === undefined) {
    entry = { parts: new Reassembly(), messages: [], waiters: [] };
    inbox.set(view, entry);
  }
  return entry;
};
const link = createHttpServer((req, res) => {
  const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
  if (req.method === "GET" && req.url?.startsWith(`/v1/heads/${encodeBase64url(account)}`)) {
    const from = Number(new URL(req.url, "http://edge.example.com").searchParams.get("from") ?? 0);
    res.writeHead(200, cors).end(JSON.stringify({ heads: servedHeads.slice(from).map((each) => encodeBase64url(each)) }));
    return;
  }
  res.writeHead(426).end();
});
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head2: Buffer) => {
  const ws = openWebSocket(raw, head2, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  ws.listen({
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one frame handler for the box's frames, as the other harnesses have.
    message: (data) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      if (isViewMsg(text)) {
        const chunk = readViewMsg(text);
        if (chunk !== undefined) {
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
        ws.send('{"v":1,"type":"pong"}');
      }
      if (parsed.type === "box_admit") {
        admitted.resolve();
        ws.send('{"v":1,"type":"box_open"}');
        return;
      }
      const decoded = decodeFromBox(text);
      if (!decoded.ok) {
        return;
      }
      const { frame } = decoded;
      if (frame.type === "hello") {
        ws.send(encodeFromSylo({ type: "welcome", minor: frame.minor }));
        helloed.resolve();
      } else if (frame.type === "host_result") {
        waiting.get(frame.callId)?.(frame as unknown as Answer);
      }
    },
    close: () => undefined,
  });
});
link.listen(LINK_PORT, "127.0.0.1");
function call(op: string, args: Record<string, unknown> = {}, budgetMs = 30_000): Promise<Answer> {
  const callId = `w-${nextCall++}`;
  return new Promise((resolve) => {
    const late = setTimeout(() => {
      waiting.delete(callId);
      resolve({ outcome: "stand_in_timeout", detail: op });
    }, budgetMs + 5000);
    waiting.set(callId, (result) => {
      clearTimeout(late);
      resolve(result);
    });
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs, origin: "task", work: "watch-e2e" }));
  });
}
async function done(op: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await call(op, args);
  if (result.outcome !== "done") {
    throw new Error(`${op} ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""}`);
  }
  return String(result.text);
}
function toBrowser(view: string, message: Uint8Array): void {
  const parts = slices(message);
  parts.forEach((data, at) => {
    socket?.send(encodeViewMsg({ view, more: at < parts.length - 1, data }));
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

// The phone's view: the offer it signs with a presence key, the extension's reply, and the sealed pictures after.
interface Viewing {
  readonly view: string;
  readonly sealed: SealedView;
  readonly downs: ViewDown[];
  pump(): Promise<void>;
  send(up: ViewUp): void;
}
async function offerFor(view: string, sessionPk: Uint8Array): Promise<Viewing> {
  const begun = ok(phone.beginView({ browser: sessionPk }));
  const role: KeyRole = "biometric";
  const now = Date.now();
  const prepared = ok(
    (device as PlatformDevice).prepare("view-offer", { account, view, run: "run-1", browser: begun.browser, pk: begun.pk, at: now, exp: now + 60_000 }, role),
  );
  const signed = ok(device.finish({ type: "view-offer", role, body: prepared.body, signature: der(await sign(keys.biometric.pair, prepared.message)) })).signed;
  ok(begun.sealedView.offered(signed));
  const viewing: Viewing = {
    view,
    sealed: begun.sealedView,
    downs: [],
    pump: async () => {
      for (let message = lane(view).messages.shift(); message !== undefined; message = lane(view).messages.shift()) {
        const read = begun.sealedView.open(message);
        const down = read.ok ? readDown(read.payload) : undefined;
        if (down !== undefined) {
          viewing.downs.push(down);
        }
      }
    },
    send: (up) => toBrowser(view, ok(begun.sealedView.seal(encodeUp(up))).message),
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

const profile = mkdtempSync(join(tmpdir(), "sylo-watch-profile-"));
let chrome: ChildProcess | undefined;
let failure: unknown;
try {
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-watch-e2e",
      exp: Date.now() + 3_600_000,
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      dev: { loopbackHosts: ["shop.example.com"] },
    }),
  );
  chrome = spawn(
    String(values.chrome),
    [
      "--headless=new",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "--use-mock-keychain",
      "--password-store=basic",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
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
  process.once("SIGTERM", () => {
    chrome?.kill("SIGTERM");
    process.exit(143);
  });
  const timeout = setTimeout(() => {
    console.log("[watch-e2e] timed out");
    process.exit(2);
  }, 120_000 + WATCH_MS);

  await admitted.promise;
  await helloed.promise;
  step("linked", true);

  let workerUrl: string | undefined;
  await until("worker", async () => {
    const list = (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json())) as {
      type: string;
      url: string;
      webSocketDebuggerUrl: string;
    }[];
    for (const target of list.filter((each) => each.type === "service_worker" && each.url.endsWith("/background.js"))) {
      if (await hasDebugger(target.webSocketDebuggerUrl)) {
        workerUrl = target.webSocketDebuggerUrl;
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
    const message = JSON.parse(String(event.data)) as { id?: number };
    if (message.id !== undefined) {
      pending.get(message.id)?.(message as never);
    }
  });
  const cdp = (method: string, params: object = {}) =>
    new Promise<{ result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }>((resolve) => {
      const id = ++ids;
      pending.set(id, resolve);
      worker.send(JSON.stringify({ id, method, params }));
    });
  await cdp("Runtime.enable");
  const evaluate = async (expression: string): Promise<unknown> =>
    (await cdp("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;

  // Pairing's leavings: the head pinned in storage, and the session key in IndexedDB as the pairing keeps it (non-extractable).
  const seeded = await evaluate(`(async () => {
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
    })()`);
  const sessionPk = Uint8Array.from(Buffer.from(String(seeded), "base64"));

  // The extension's own commands to the tab are counted from here, and Chrome's word that a window of the person's changed its bounds.
  await evaluate(`(() => { const o = chrome.debugger.sendCommand.bind(chrome.debugger); globalThis.__seen = { pictures: [], sizes: [], bounds: [] };
      chrome.debugger.sendCommand = (t, m, p) => {
        if (m === "Page.captureScreenshot") { globalThis.__seen.pictures.push(Date.now()); }
        if (m === "Emulation.setDeviceMetricsOverride" || m === "Emulation.clearDeviceMetricsOverride") { globalThis.__seen.sizes.push({ at: Date.now(), m, w: p && p.width, h: p && p.height, scale: p && p.scale }); }
        return o(t, m, p);
      };
      if (chrome.windows.onBoundsChanged) { chrome.windows.onBoundsChanged.addListener((w) => globalThis.__seen.bounds.push({ at: Date.now(), id: w.id, w: w.width, h: w.height })); }
      return true; })()`);

  // The task's tab in Sylo's own small window, drawn scaled down to fit it: the shape a watch of a tab has on a person's screen.
  await done("open", { url: `${SHOP}/` });
  const sizesBeforeView = (await evaluate("globalThis.__seen.sizes")) as { scale?: number }[];
  step("sizes_before_the_view", sizesBeforeView);
  check(
    "the task tab is drawn scaled down to fit Sylo's window before anyone watches it",
    sizesBeforeView.some((each) => typeof each.scale === "number" && each.scale < 1),
  );

  step("view_open", await done("view_open", { view: "v1", run: "run-1" }));
  const viewing = await offerFor("v1", sessionPk);
  const reply = await nextMessage("v1");
  check("the extension answers the signed offer with a reply signed by its session key", reply !== undefined && viewing.sealed.establish({ reply }).ok);
  await until("first frame", async () => {
    await viewing.pump();
    return viewing.downs.some((down) => down.kind === "frame");
  });
  check(
    "a first picture reached the phone",
    viewing.downs.some((down) => down.kind === "frame"),
  );

  // From the first picture on, the page is left alone for the watch. Everything counted up to here (the open, the first picture, the view's own size write) is the start.
  await pause(1500);
  await viewing.pump();
  await evaluate("globalThis.__seen = { pictures: [], sizes: [], bounds: [] }; true");
  const framesBefore = viewing.downs.filter((down) => down.kind === "frame").length;
  const watchStart = Date.now();
  while (Date.now() - watchStart < WATCH_MS) {
    await pause(250);
    await viewing.pump();
  }
  const counted = (await evaluate("globalThis.__seen")) as {
    pictures: number[];
    sizes: { at: number; m: string; w?: number; h?: number; scale?: number }[];
    bounds: unknown[];
  };
  const framesAfter = viewing.downs.filter((down) => down.kind === "frame").length;
  step("watch", {
    seconds: WATCH_MS / 1000,
    pictures: counted.pictures.length,
    sizeWrites: counted.sizes.length,
    boundsChanged: counted.bounds.length,
    framesToPhone: framesAfter - framesBefore,
    sizes: counted.sizes,
  });
  check(
    `at most ${MAX_PICTURES} pictures were taken of the still page in ${WATCH_MS / 1000} s (${counted.pictures.length})`,
    counted.pictures.length <= MAX_PICTURES,
  );
  check(`at most ${MAX_SIZE_WRITES} size writes in ${WATCH_MS / 1000} s of watching (${counted.sizes.length})`, counted.sizes.length <= MAX_SIZE_WRITES);
  check("no window of the person's changed its bounds while it was watched", counted.bounds.length === 0);
  check("the phone still got a picture now and then", framesAfter - framesBefore >= 1);
  clearTimeout(timeout);
} catch (error) {
  failure = error;
  step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
} finally {
  const failed = checks.filter(([, passed]) => !passed).map(([name]) => name);
  step("summary", { checks: checks.length, failed, elapsedMs: Date.now() - T0 });
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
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
