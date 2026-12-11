// The Web Store build (`build.mjs --store`) asks Chrome for no host permission, so its service worker's fetches to the backend are CORS-checked like a page's. This runs that
// kind of build (no host_permissions) in a real Chrome for Testing and makes the worker's pairing-shaped requests (a preflighted POST carrying a bearer, a
// body type and a request proof, then a preflighted GET) against the backend's own `withCors` middleware: they must arrive, with the worker's origin, once
// the origin is listed, and must be refused by Chrome when it is not.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// Not run by CI (it needs a Chrome for Testing); the backend's half is held by apps/api/src/cors.test.ts.
// Run: node --conditions=@sylo/source cors-e2e.ts --chrome <binary> --extension <dist built with --store>
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { extensionOrigins, withCors } from "../../api/src/cors.ts";

const { values } = parseArgs({ options: { chrome: { type: "string" }, extension: { type: "string" } } });
const EXTENSION_ORIGINS = extensionOrigins("staging");
const DEBUG_PORT = 20540;
const LISTED_PORT = 20541;
const UNLISTED_PORT = 20542;
const failures: string[] = [];
const check = (name: string, passed: boolean, detail?: unknown): void => {
  console.log(`[cors-e2e] check ${passed ? "ok" : "FAILED"} ${name}${passed || detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!passed) {
    failures.push(name);
  }
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const certDir = mkdtempSync(join(tmpdir(), "sylo-cors-cert-"));
const profile = mkdtempSync(join(tmpdir(), "sylo-cors-profile-"));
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
    "/CN=api.example.com",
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

/** What a stand-in backend saw: each request's method, path and origin, and the headers a preflight asked to send. */
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly origin: string | undefined;
  readonly asked: string | undefined;
}
const seen: Seen[] = [];
const record = (incoming: IncomingMessage): void => {
  seen.push({
    method: incoming.method ?? "",
    path: incoming.url ?? "",
    origin: incoming.headers.origin,
    asked: incoming.headers["access-control-request-headers"] as string | undefined,
  });
};
const app = (_incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
  outgoing.writeHead(200, { "content-type": "application/json" });
  outgoing.end(JSON.stringify({ ok: true }));
  return Promise.resolve();
};
const tls = { key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) };
let listedHandler: (incoming: IncomingMessage, outgoing: ServerResponse) => Promise<void> = app;
const listed = createServer(tls, (incoming, outgoing) => {
  record(incoming);
  void listedHandler(incoming, outgoing);
});
const unlisted = createServer(tls, (incoming, outgoing) => {
  record(incoming);
  void withCors(app, ["https://app.example.com"], EXTENSION_ORIGINS)(incoming, outgoing);
});
await Promise.all([
  new Promise<void>((done) => listed.listen(LISTED_PORT, "127.0.0.1", done)),
  new Promise<void>((done) => unlisted.listen(UNLISTED_PORT, "127.0.0.1", done)),
]);

let chrome: ChildProcess | undefined;
try {
  const manifest = JSON.parse(readFileSync(join(String(values.extension), "manifest.json"), "utf8")) as Record<string, unknown>;
  check("the build asks for no host permission, required or optional", !("host_permissions" in manifest) && !("optional_host_permissions" in manifest));
  chrome = spawn(
    String(values.chrome),
    [
      "--headless=new",
      "--use-mock-keychain",
      "--password-store=basic",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--load-extension=${values.extension}`,
      `--disable-extensions-except=${values.extension}`,
      // biome-ignore lint/security/noSecrets: a Chrome feature's name.
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--host-resolver-rules=MAP *.example.com 127.0.0.1",
      `--ignore-certificate-errors-spki-list=${spki}`,
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  /** The Sylo worker among the service workers Chrome for Testing starts for its own component extensions. */
  const evaluateIn = async (url: string, expression: string): Promise<unknown> => {
    const socket = new WebSocket(url);
    await new Promise((done) => socket.addEventListener("open", done, { once: true }));
    const answered = new Promise<{ result?: { result?: { value?: unknown } } }>((done) =>
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number };
        if (message.id === 1) {
          done(message);
        }
      }),
    );
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    const answer = await answered;
    socket.close();
    return answer.result?.result?.value;
  };
  let worker: { webSocketDebuggerUrl: string; url: string } | undefined;
  // The build's own name: a store build's is its environment's ("Sylo Staging" for staging's), never one written here.
  const ours = `chrome.runtime.getManifest().name === ${JSON.stringify(String(manifest.name))} && chrome.runtime.getManifest().version`;
  for (let waited = 0; worker === undefined && waited < 30_000; waited += 300) {
    const targets = (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)
      .then((answer) => answer.json())
      .catch(() => [])) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    for (const each of targets.filter((target) => target.type === "service_worker" && target.url.startsWith("chrome-extension://"))) {
      if ((await evaluateIn(each.webSocketDebuggerUrl, ours)) === manifest.version) {
        worker = each;
      }
    }
    if (worker === undefined) {
      await sleep(300);
    }
  }
  if (worker === undefined) {
    throw new Error("no extension worker");
  }
  const workerUrl = new URL(worker.url);
  const origin = `${workerUrl.protocol}//${workerUrl.host}`;
  // The "unlisted" backend allows staging's Web Store extension's origin, as staging's backend does, so the build under test must not be that item.
  check("the build under test is not loaded as the Web Store item", !EXTENSION_ORIGINS.includes(origin), origin);
  listedHandler = withCors(app, [origin], EXTENSION_ORIGINS);
  const socket = new WebSocket(worker.webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done, { once: true }));
  let nextId = 1;
  const waiting = new Map<number, (value: { result?: { result?: { value?: unknown } }; error?: unknown }) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number };
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message as never);
    }
  });
  const evaluate = async (expression: string): Promise<unknown> => {
    const id = nextId++;
    const answered = new Promise<{ result?: { result?: { value?: unknown } }; error?: unknown }>((done) => waiting.set(id, done));
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    const answer = await answered;
    return answer.result?.result?.value ?? answer.error;
  };

  const manifestSeen = (await evaluate("JSON.stringify(chrome.runtime.getManifest().host_permissions ?? null)")) as string;
  check("Chrome's own reading of the loaded manifest has no host permission", manifestSeen === "null", manifestSeen);

  // A pairing's shape: a POST with a body type, a bearer and a request proof (all three make it preflighted), then a GET with a bearer.
  const call = (port: number, path: string, method: string): string => `(async () => {
    try {
      const answer = await fetch("https://api.example.com:${port}${path}", {
        method: ${JSON.stringify(method)},
        headers: { authorization: "Bearer test", "content-type": "application/json", "sylo-proof": "AAAA" },
        ${method === "GET" ? "" : 'body: JSON.stringify({ ticket: "x" }),'}
      });
      return JSON.stringify({ status: answer.status, body: await answer.json() });
    } catch (error) {
      return JSON.stringify({ error: String(error) });
    }
  })()`;
  const post = JSON.parse((await evaluate(call(LISTED_PORT, "/v1/pairings", "POST"))) as string) as {
    status?: number;
    body?: { ok?: boolean };
    error?: string;
  };
  check("a listed worker's preflighted POST is answered and read", post.status === 200 && post.body?.ok === true, post);
  const get = JSON.parse((await evaluate(call(LISTED_PORT, "/v1/pairings/find/2222", "GET"))) as string) as { status?: number; error?: string };
  check("a listed worker's preflighted GET is answered and read", get.status === 200, get);
  const preflights = seen.filter((each) => each.method === "OPTIONS");
  check(
    "the backend saw the extension's origin on the preflight and the request after it, and the headers pairing sends",
    preflights.length >= 1 &&
      preflights.every((each) => each.origin === origin && /authorization/.test(each.asked ?? "") && /sylo-proof/.test(each.asked ?? "")) &&
      seen.filter((each) => each.method === "POST").every((each) => each.origin === origin),
    seen,
  );
  const refused = JSON.parse((await evaluate(call(UNLISTED_PORT, "/v1/pairings", "POST"))) as string) as { status?: number; error?: string };
  check("a worker whose origin is not listed is refused by Chrome", refused.error !== undefined && refused.status === undefined, refused);
  console.log(`[cors-e2e] origin: ${origin}`);
  socket.close();
} finally {
  chrome?.kill("SIGTERM");
  listed.close();
  unlisted.close();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
  rmSync(certDir, { recursive: true, force: true });
}
console.log(`[cors-e2e] ${failures.length === 0 ? "passed" : `failed: ${failures.join("; ")}`}`);
process.exit(failures.length === 0 ? 0 : 1);
