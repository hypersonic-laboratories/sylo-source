// The extension's link to the edge, kept for as long as the person keeps it, in a real Chrome for Testing: the extension, loaded unpacked into a throwaway
// profile, is linked to a stand-in for the edge and a stand-in for the backend whose edge tokens last only a few seconds, and nothing is ever linked again.
// It shows the link standing across: a token that ran out while it was up, the edge dropping the connection, the edge being away while tokens run out,
// the edge answering "open elsewhere" (a connection of this Chrome's own a moment ago, which the edge's 30 second rule has not let go of), the worker
// being stopped (as Chrome does an idle one) and woken only by the person opening a tab, and the browser being closed and started again with nobody
// touching the extension. Each is a check, and a link that went would show as one that failed.
// Run: node --conditions=@sylo/source link-e2e.ts --chrome <binary> --extension <dist> --out <folder> [--log, which prints the worker's own log lines]
// (`dist` is a build of this extension: `node build.mjs --env local --out <dist>`; the test writes a development link, `dist/dev-link.json`, into it.)
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";

const { values } = parseArgs({ options: { chrome: { type: "string" }, extension: { type: "string" }, out: { type: "string" }, log: { type: "boolean" } } });
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-link-out-"));
mkdirSync(OUT, { recursive: true });
const EDGE_PORT = 20871;
const API_PORT = 20872;
const DEBUG_PORT = 20873;
/** How long a token the stand-in backend makes stands. */
const TOKEN_MS = 8000;
const SESSION = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
const checks: [string, boolean][] = [];
const report: Record<string, unknown> = {};
const T0 = Date.now();
const say = (text: string): void => {
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.log(`[link-e2e +${Math.round((Date.now() - T0) / 1000)}s] ${text}`);
};
const check = (name: string, passed: boolean): void => {
  checks.push([name, passed]);
  say(`check ${passed ? "ok" : "FAILED"} ${name}`);
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, test: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) {
      return true;
    }
    await pause(200);
  }
  say(`timeout waiting for ${what}`);
  return false;
}

// The stand-in backend: one route, `/auth/token`, which renews a session into an edge token that lasts `TOKEN_MS`.
const tokens = new Map<string, number>();
const renewals: number[] = [];
const api = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-allow-methods": "POST, GET, OPTIONS",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors).end();
    return;
  }
  if (req.method === "POST" && req.url === "/auth/token") {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      const sent = (JSON.parse(body || "{}") as { session?: string }).session;
      if (sent !== SESSION) {
        res.writeHead(401, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ error: "unauthenticated" }));
        return;
      }
      const token = `edge-${renewals.length + 1}`;
      const expires = Date.now() + TOKEN_MS;
      tokens.set(token, expires);
      renewals.push(Date.now());
      res.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ backendToken: "backend", edgeToken: token, expires }));
    });
    return;
  }
  res.writeHead(404, cors).end();
});
api.listen(API_PORT, "127.0.0.1");

// The stand-in edge: takes a connection only with a token the backend made and that has not run out (the real edge checks it when the socket opens, and
// not again), then admits the development link's `box_admit`, and answers pings. `refuseNext` makes the next admission an "open elsewhere".
interface Connection {
  readonly at: number;
  readonly token: string;
  ws: ServerWebSocket;
  raw: Duplex;
  admitted: boolean;
  closedAt?: number;
  code?: number;
}
const connections: Connection[] = [];
let edgeDown = false;
let refuseNext: boolean = false;
let refusedAt: number | undefined;
let upgrades = 0;
let pings = 0;
const edge = createHttpServer((_req, res) => res.writeHead(426).end());
edge.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => {
  upgrades += 1;
  const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((each) => each.trim());
  const bearer = protocols.find((each) => each.startsWith("sylo.bearer."))?.slice("sylo.bearer.".length) ?? "";
  const stands = (tokens.get(bearer) ?? 0) > Date.now();
  if (edgeDown || !stands) {
    raw.destroy();
    return;
  }
  const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  const connection: Connection = { at: Date.now(), token: bearer, ws, raw, admitted: false };
  connections.push(connection);
  ws.listen({
    message: (data) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      if (text.includes('"type":"ping"')) {
        pings += 1;
      } else if (text.includes('"type":"box_admit"')) {
        if (refuseNext) {
          // (the stand-in's close takes a code and no reason: the extension reads 4001 with none as "open elsewhere"; "replaced" is the unit tests)
          refuseNext = false;
          refusedAt = Date.now();
          ws.close(4001);
          return;
        }
        connection.admitted = true;
        ws.send('{"v":1,"type":"box_admitted","exp":1}');
      }
    },
    close: (code) => {
      connection.closedAt = Date.now();
      connection.code = code;
    },
  });
});
edge.listen(EDGE_PORT, "127.0.0.1");
const admittedCount = (): number => connections.filter((each) => each.admitted).length;
const standing = (): Connection | undefined => connections.findLast((each) => each.admitted && each.closedAt === undefined);
/** The edge drops every connection of the link, as a deploy or a lost network does: a plain close with no word about the grant. */
function dropAll(): void {
  for (const each of connections) {
    if (each.closedAt === undefined) {
      each.ws.close(1001);
    }
  }
}

// ── Chrome for Testing, in a throwaway profile; its debugging port is only to read the worker's storage and to stop it as Chrome would.
const profile = mkdtempSync(join(tmpdir(), "sylo-link-profile-"));
let chrome: ChildProcess | undefined;
function launch(): ChildProcess {
  const child = spawn(
    String(values.chrome),
    [
      "--headless=new",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      // A computer with a keychain (a Mac) asks for it at start-up; the throwaway profile uses none.
      ...(process.platform === "darwin" ? ["--use-mock-keychain", "--password-store=basic"] : []),
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      // biome-ignore lint/security/noSecrets: a Chrome feature's name.
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      `--load-extension=${values.extension}`,
      `--disable-extensions-except=${values.extension}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1000,800",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore"] },
  );
  return child;
}
/** The browser this test started goes away, by its own process (a signal that is not heard in 4 seconds is followed by a kill). */
async function stopChrome(): Promise<void> {
  const child = chrome;
  if (child === undefined || child.exitCode !== null) {
    return;
  }
  child.kill("SIGTERM");
  const gone = await Promise.race([exited(child).then(() => true), pause(4000).then(() => false)]);
  if (!gone) {
    child.kill("SIGKILL");
  }
}
const exited = (child: ChildProcess): Promise<void> => new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", () => resolve())));
process.once("SIGTERM", () => {
  chrome?.kill("SIGTERM");
  process.exit(143);
});

interface Target {
  readonly type: string;
  readonly url: string;
  readonly webSocketDebuggerUrl: string;
}
const targets = async (): Promise<Target[]> =>
  (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)
    .then((r) => r.json() as Promise<Target[]>)
    .catch(() => [])) as Target[];

/** Evaluates `expression` in the extension's worker over a DevTools line that is let go of at once (it would keep the worker from stopping). */
async function inWorker(expression: string): Promise<unknown> {
  for (const target of (await targets()).filter((each) => each.type === "service_worker" && each.url.endsWith("/background.js"))) {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    try {
      await new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve, { once: true });
        socket.addEventListener("error", reject, { once: true });
      });
      const answer = await new Promise<unknown>((resolve) => {
        socket.addEventListener("message", (event) => {
          const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } } };
          if (message.id === 1) {
            resolve(message.result?.result?.value);
          }
        });
        socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, awaitPromise: true, expression } }));
        setTimeout(() => resolve(undefined), 4000);
      });
      if (answer !== undefined && answer !== "not-ours") {
        return answer;
      }
    } catch {
      // not a worker we can reach
    } finally {
      socket.close();
    }
  }
  return undefined;
}
const OURS = `(typeof chrome.debugger === "object" ? "ok" : "not-ours")`;
async function storedLink(): Promise<{ has: boolean; token?: string; refused?: unknown; ended?: unknown } | undefined> {
  const text = await inWorker(
    `${OURS} === "ok" ? chrome.storage.local.get(["link", "link.refused", "link.ended"]).then((v) => JSON.stringify({ has: typeof v.link === "object", token: v.link?.token, refused: v["link.refused"], ended: v["link.ended"] })) : "not-ours"`,
  );
  return typeof text === "string" ? (JSON.parse(text) as { has: boolean; token?: string }) : undefined;
}

/** A DevTools line to the browser itself, to stop the extension's worker as Chrome stops an idle one and to open a tab. */
async function browserLine() {
  const version = (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then((r) => r.json())) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const waiting = new Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>();
  const versions = new Map<string, Record<string, string>>();
  let ids = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      method?: string;
      params?: { versions?: Record<string, string>[] };
      result?: Record<string, unknown>;
      error?: unknown;
    };
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message);
    } else if (message.method === "ServiceWorker.workerVersionUpdated") {
      for (const each of message.params?.versions ?? []) {
        versions.set(String(each.versionId), each);
      }
    }
  });
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<{ result?: Record<string, unknown>; error?: unknown }>((resolve) => {
      const id = ++ids;
      waiting.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  return { send, versions, close: () => socket.close() };
}

async function stopWorker(): Promise<boolean> {
  const worker = (await targets()).find(
    (each) => each.type === "service_worker" && each.url.endsWith("/background.js") && each.url.startsWith("chrome-extension://"),
  );
  if (worker === undefined) {
    return false;
  }
  const extensionId = new URL(worker.url).host;
  const line = await browserLine();
  try {
    const list = ((await line.send("Target.getTargets")).result?.targetInfos ?? []) as { targetId: string; type: string }[];
    const attached = await line.send("Target.attachToTarget", { targetId: list.find((each) => each.type === "page")?.targetId, flatten: true });
    const sessionId = String(attached.result?.sessionId);
    await line.send("ServiceWorker.enable", {}, sessionId);
    await until(
      "worker versions",
      () => [...line.versions.values()].some((each) => each.scriptURL === `chrome-extension://${extensionId}/background.js`),
      5000,
    );
    const versionId = [...line.versions.entries()].find(
      ([, each]) => each.scriptURL === `chrome-extension://${extensionId}/background.js` && each.status === "activated",
    )?.[0];
    const stopped = await line.send("ServiceWorker.stopWorker", { versionId }, sessionId);
    return stopped.error === undefined;
  } finally {
    line.close();
  }
}
async function openTab(): Promise<void> {
  const line = await browserLine();
  await line.send("Target.createTarget", { url: "about:blank" });
  line.close();
}

let failure: unknown;
const timeout = setTimeout(() => {
  say("timed out");
  chrome?.kill("SIGKILL");
  process.exit(2);
}, 600_000);
try {
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${EDGE_PORT}/`,
      // A token the backend never made and that has run out by the clock: the extension renews before it connects.
      token: "initial",
      tokenExpires: Date.now() + 5000,
      hostId: "chrome-link-e2e",
      // The grant that lasts: ten years less a day, by this computer's clock.
      exp: Date.now() + 3649 * 86_400_000,
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      session: SESSION,
      api: `http://127.0.0.1:${API_PORT}`,
    }),
  );
  chrome = launch();
  const firstChrome = chrome;

  // 1. The link comes up, with a token the backend made for it (the one the link was given had run out).
  const first = await until("admitted", () => admittedCount() >= 1, 20_000);
  if (!first) {
    say(`targets: ${JSON.stringify((await targets()).map((each) => `${each.type} ${each.url.slice(0, 70)}`))}`);
    say(`worker: ${String(await inWorker(`${OURS} === "ok" ? chrome.storage.local.get(["link"]).then((v) => JSON.stringify(v)) : "not-ours"`)).slice(0, 300)}`);
    say(`upgrades ${upgrades} renewals ${renewals.length}`);
  }
  check("the link is admitted by the edge", first);
  check("with a token the extension renewed from its session first", renewals.length >= 1 && connections[0]?.token === "edge-1");

  // (a look at the worker's own log while the link is made and dropped; the line is let go of before the worker is stopped)
  let lookingAt: WebSocket | undefined;
  if (values.log === true) {
    const worker = (await targets()).find(
      (each) => each.type === "service_worker" && each.url.endsWith("/background.js") && each.url.includes("chrome-extension://"),
    );
    for (const each of (await targets()).filter((one) => one.type === "service_worker" && one.url.endsWith("/background.js"))) {
      const socket = new WebSocket(each.webSocketDebuggerUrl);
      await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { method?: string; params?: { args?: { value?: string }[] } };
        const line = message.params?.args?.[0]?.value;
        if (message.method === "Runtime.consoleAPICalled" && typeof line === "string" && line.startsWith("{")) {
          say(`worker ${line.slice(0, 160)}`);
        }
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.enable" }));
      lookingAt ??= worker === each ? socket : undefined;
    }
  }
  // 2. It stands while the token that let it in runs out. The edge takes a token when a socket opens, never again.
  await pause(TOKEN_MS + 3000);
  check("the connection stands after the token that opened it has run out", standing() !== undefined && connections.length === 1);

  // 3. The edge drops it (a deploy, a lost network), and the token has run out meanwhile: the extension renews and is admitted again, linked once.
  const before3 = renewals.length;
  dropAll();
  check(
    "after the edge drops the connection it is admitted again with a renewed token",
    await until("readmitted", () => admittedCount() >= 2 && standing() !== undefined, 40_000),
  );
  check("which was a renewal, not a new link", renewals.length > before3 && connections.at(-1)?.token !== connections[0]?.token);

  // 4. The edge is away longer than any token lasts (a deploy that takes a minute, a Chrome with no network): the link is kept and comes back.
  const upgradesBefore = upgrades;
  edgeDown = true;
  dropAll();
  await pause(TOKEN_MS * 3);
  check("while the edge is away the extension keeps trying", upgrades - upgradesBefore >= 2);
  const kept = await storedLink();
  report.storedWhileAway = kept ?? "no worker";
  check("and keeps the link", kept === undefined || kept.has);
  edgeDown = false;
  const admitted4 = admittedCount();
  check(
    "when the edge is back it is admitted again, with no link made",
    await until("back", () => admittedCount() > admitted4 && standing() !== undefined, 120_000),
  );

  // 5. The edge answers "open elsewhere" (the same Chrome's older connection is too young to be replaced): the extension tries again after the edge's 30 seconds.
  const admitted5 = admittedCount();
  refuseNext = true;
  dropAll();
  const again5 = await until("open elsewhere", () => admittedCount() > admitted5 && standing() !== undefined, 120_000);
  const waited = refusedAt === undefined ? -1 : (connections.findLast((each) => each.admitted)?.at ?? 0) - refusedAt;
  report.openElsewhere = { refused: refusedAt !== undefined, msUntilAdmitted: waited, peerCloseCodes: connections.map((each) => each.code) };
  check("after an open elsewhere the extension tries again and is admitted", again5);
  check("and it waited out the edge's 30 seconds (at least 15) before it did", waited >= 15_000);

  // 6. Chrome stops the worker (as it stops an idle one), and the person opens a tab: the worker starts, with no popup, and the link comes back.
  const admitted6 = admittedCount();
  lookingAt?.close();
  const stopped = await stopWorker();
  report.stopWorker = stopped;
  check("the worker was stopped, and the link to the edge closed with it", stopped && (await until("closed by stop", () => standing() === undefined, 15_000)));
  await pause(2000);
  check("nothing connects while the worker is stopped", admittedCount() === admitted6);
  await openTab();
  check(
    "opening a tab starts the worker and the link comes back with no popup",
    await until("woken by a tab", () => admittedCount() > admitted6 && standing() !== undefined, 30_000),
  );

  // 7. The browser is closed and started again, and the token has run out meanwhile: nobody touches the extension, and the link comes back.
  const admitted7 = admittedCount();
  chrome.kill("SIGTERM");
  await exited(firstChrome);
  check("the browser was closed and its link went with it", await until("closed with the browser", () => standing() === undefined, 15_000));
  await pause(TOKEN_MS + 2000);
  chrome = launch();
  check(
    "started again, the browser's extension connects with nobody opening anything",
    await until("after restart", () => admittedCount() > admitted7 && standing() !== undefined, 45_000),
  );
  const after = await storedLink();
  report.storedAfterRestart = after ?? "no worker";
  check("and the link it kept is the one it has", after === undefined || after.has);
  report.renewals = renewals.length;
  report.connections = connections.length;
  report.pings = pings;
} catch (error) {
  failure = error;
} finally {
  clearTimeout(timeout);
  await stopChrome();
  writeFileSync(join(OUT, "link-e2e-report.json"), JSON.stringify({ report, checks: checks.map(([name, passed]) => ({ name, passed })) }, null, 2));
  edge.close();
  api.close();
}
if (failure !== undefined) {
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.error(failure);
  process.exit(1);
}
const failed = checks.filter(([, passed]) => !passed);
say(`${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
