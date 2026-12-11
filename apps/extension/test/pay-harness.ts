// What the payment end-to-end scripts share: a stand-in for your Sylo's edge (one WebSocket the extension opens, `box_admit` first, then `box_open`, then the
// box's frames), and a Chrome for Testing with the extension loaded unpacked into a throwaway profile, never anyone's own. It reaches the extension's worker
// over Chrome's debugging port only to put in what pairing leaves (the account's pinned head) and to read the worker's log.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { readObservation } from "@sylo/protocol/box/observation";
import { isViewMsg, Reassembly, readViewMsg } from "@sylo/protocol/box/view";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";

export type Result = { outcome: string; code?: string; text?: string; detail?: string };

export const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The node an observation lists with this role and a name holding `name`: its ref, role and name, as a call names it. */
export function node(text: string, role: string, name: string): { ref: string; role: string; name?: string } {
  const read = readObservation(text);
  const found = read.ok ? read.observation.nodes.find((each) => each.role === role && each.ref !== undefined && (each.name ?? "").includes(name)) : undefined;
  if (found?.ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role: found.role, ...(found.name === undefined ? {} : { name: found.name }) };
}

export interface HarnessOptions {
  readonly name: string;
  readonly chrome: string;
  readonly extension: string;
  readonly out: string;
  readonly linkPort: number;
  readonly debugPort: number;
  readonly hostId: string;
  /** The hosts served from this computer's loopback, which a development build tolerates. */
  readonly loopbackHosts?: readonly string[];
  /** Chrome's `--host-resolver-rules`, and a certificate Chrome takes for whatever name it is asked for (for the sites this script serves itself). */
  readonly hostRules?: string;
  readonly certificate?: boolean;
}

export class Harness {
  readonly report: Record<string, unknown> = {};
  readonly checks: [string, boolean][] = [];
  /** Every result frame the link received, as text. */
  readonly results: string[] = [];
  readonly workerLog: string[] = [];
  /** The certificate for the sites this script serves, when it asked for one. */
  readonly tls: { readonly key: Buffer; readonly cert: Buffer } | undefined;
  readonly #options: HarnessOptions;
  readonly #certDir = mkdtempSync(join(tmpdir(), "sylo-pay-cert-"));
  readonly #profile = mkdtempSync(join(tmpdir(), "sylo-pay-profile-"));
  readonly #spki: string | undefined;
  readonly #admitted = Promise.withResolvers<void>();
  readonly #helloed = Promise.withResolvers<{ ops: string[] }>();
  readonly #waiting = new Map<string, (result: Result) => void>();
  /** The link a call went out on, so a call whose link is cut answers `lost` as the edge's own would. */
  readonly #sentOn = new Map<string, ServerWebSocket>();
  /** Those waiting for the next hello (a link that came back). */
  readonly #links: (() => void)[] = [];
  /** What the extension sent over the link for each view, whole messages in order, and who waits for the next one (a view's sealed channel passes through the edge unread). */
  readonly #lanes = new Map<string, { readonly parts: Reassembly; readonly messages: Uint8Array[]; readonly waiters: (() => void)[] }>();
  /** Whether the extension is admitted and has said hello over a link now; and when it last was not (a cut, a refusal), 0 while it never was. */
  linked = false;
  droppedAt = 0;
  /** How many times the extension has said hello over a link. */
  hellos = 0;
  #raw: Duplex | undefined;
  #refuseUntil = 0;
  readonly #link = createHttpServer((req, res) => this.#http(req, res));
  /** The account's heads the stand-in edge serves at its public heads route (backend API spec, rule 94), which the extension reads to check a phone's view offer. */
  heads: { readonly account: string; readonly list: readonly string[] } | undefined;
  #socket: ServerWebSocket | undefined;
  #next = 1;
  #chrome: ChildProcess | undefined;
  #chromeLog = "";
  #worker: WebSocket | undefined;
  #ids = 0;
  readonly #pending = new Map<number, (value: { result?: { result?: { value?: unknown } } }) => void>();

  constructor(options: HarnessOptions) {
    this.#options = options;
    mkdirSync(options.out, { recursive: true });
    if (options.certificate === true) {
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
          join(this.#certDir, "key.pem"),
          "-out",
          join(this.#certDir, "cert.pem"),
        ],
        { stdio: "ignore" },
      );
      this.#spki = execFileSync("sh", [
        "-c",
        `openssl x509 -pubkey -noout -in '${join(this.#certDir, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
      ])
        .toString()
        .trim();
      this.tls = { key: readFileSync(join(this.#certDir, "key.pem")), cert: readFileSync(join(this.#certDir, "cert.pem")) };
    }
    this.#link.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => this.#upgrade(req, raw, head));
    this.#link.listen(options.linkPort, "127.0.0.1");
    process.once("SIGTERM", () => {
      this.#chrome?.kill("SIGTERM");
      process.exit(143);
    });
  }

  step(name: string, value: unknown): void {
    this.report[name] = value;
    // biome-ignore lint/suspicious/noConsole: the script reports to its stdout, which the job returns.
    console.log(`[${this.#options.name}] ${name}: ${typeof value === "string" ? value.slice(0, 600) : JSON.stringify(value).slice(0, 600)}`);
  }

  check(name: string, passed: boolean): void {
    this.checks.push([name, passed]);
    // biome-ignore lint/suspicious/noConsole: the script reports to its stdout, which the job returns.
    console.log(`[${this.#options.name}] check ${passed ? "ok" : "FAILED"} ${name}`);
  }

  #upgrade(req: IncomingMessage, raw: Duplex, head: Buffer): void {
    if (Date.now() < this.#refuseUntil) {
      raw.end("HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\n");
      return;
    }
    const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
    this.#socket = ws;
    this.#raw = raw;
    ws.listen({
      message: (data) => {
        const text = typeof data === "string" ? data : new TextDecoder().decode(data);
        if (this.#viewChunk(text)) {
          return;
        }
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (parsed.type === "ping") {
          ws.send('{"v":1,"type":"pong"}');
          return;
        }
        if (parsed.type === "box_admit") {
          this.#admitted.resolve();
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
          this.#hello([...frame.ops]);
        } else if (frame.type === "host_result") {
          this.results.push(text);
          this.#waiting.get(frame.callId)?.(frame as unknown as Result);
        }
      },
      close: () => {
        if (this.#socket === ws) {
          this.linked = false;
          this.droppedAt = Date.now();
        }
        for (const [callId, on] of [...this.#sentOn]) {
          if (on === ws) {
            this.#sentOn.delete(callId);
            this.#waiting.get(callId)?.({ outcome: "lost" });
          }
        }
      },
    });
  }

  /**
   * The link cut with no close frame (what the extension saw as 1006 on staging), and no new one let in for `ms`: the extension reconnects on its own
   * once the edge takes it again.
   */
  cutLink(ms: number): void {
    this.#refuseUntil = Date.now() + ms;
    this.linked = false;
    this.droppedAt = Date.now();
    this.#raw?.destroy();
  }

  /** Resolves true when the extension says hello over a link again within `ms`, false when it does not (what the edge's `admitted` waits for). */
  async nextHello(ms: number): Promise<boolean> {
    const back = new Promise<boolean>((resolve) => this.#links.push(() => resolve(true)));
    return Promise.race([back, settle(ms).then(() => false)]);
  }

  /** Writes a frame to the extension over the link, as the edge relays a view's message; false while no link is up. */
  sendRaw(text: string): boolean {
    if (this.#socket === undefined || !this.linked) {
      return false;
    }
    this.#socket.send(text);
    return true;
  }

  #http(req: IncomingMessage, res: import("node:http").ServerResponse): void {
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    if (req.method === "GET" && this.heads !== undefined && req.url?.startsWith(`/v1/heads/${this.heads.account}`) === true) {
      const from = Number(new URL(req.url, "http://edge.example.com").searchParams.get("from") ?? 0);
      res.writeHead(200, cors).end(JSON.stringify({ heads: this.heads.list.slice(from) }));
      return;
    }
    res.writeHead(426).end();
  }

  /** The extension said hello: the link is up, and whoever waited for it to come back is told. */
  #hello(ops: string[]): void {
    this.linked = true;
    this.hellos += 1;
    this.#helloed.resolve({ ops });
    for (const link of this.#links.splice(0)) {
      link();
    }
  }

  /** A view's chunk passes to its lane, whole messages at a time; false for any other frame. */
  #viewChunk(text: string): boolean {
    if (!isViewMsg(text)) {
      return false;
    }
    const chunk = readViewMsg(text);
    if (chunk !== undefined) {
      const lane = this.#lane(chunk.view);
      const whole = lane.parts.push(chunk.data, chunk.more);
      if (whole instanceof Uint8Array) {
        lane.messages.push(whole);
        for (const wake of lane.waiters.splice(0)) {
          wake();
        }
      }
    }
    return true;
  }

  #lane(view: string): { readonly parts: Reassembly; readonly messages: Uint8Array[]; readonly waiters: (() => void)[] } {
    let lane = this.#lanes.get(view);
    if (lane === undefined) {
      lane = { parts: new Reassembly(), messages: [], waiters: [] };
      this.#lanes.set(view, lane);
    }
    return lane;
  }

  /** The next whole message the extension sent for a view, or undefined after `ms`. */
  async nextViewMessage(view: string, ms = 10_000): Promise<Uint8Array | undefined> {
    const lane = this.#lane(view);
    const end = Date.now() + ms;
    while (lane.messages.length === 0 && Date.now() < end) {
      await new Promise<void>((resolve) => {
        lane.waiters.push(resolve);
        setTimeout(resolve, 250);
      });
    }
    return lane.messages.shift();
  }

  /** The messages the extension sent for a view that nobody has read yet, taken. */
  takeViewMessages(view: string): Uint8Array[] {
    return this.#lane(view).messages.splice(0);
  }

  /**
   * What pairing leaves besides the pinned head: the extension's session key, in IndexedDB as the pairing keeps it (non-extractable). Its public key is
   * what the phone's view offer is made for.
   */
  async seedSession(): Promise<Uint8Array> {
    const seeded = await this.#evaluate("Runtime.evaluate", {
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
        return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))));
      })()`,
    });
    return Uint8Array.from(Buffer.from(String(seeded.result?.result?.value), "base64"));
  }

  /** Resolves when the extension has said hello over a link again (after a cut). */
  linkBack(): Promise<void> {
    return new Promise((resolve) => this.#links.push(resolve));
  }

  /** Starts Chrome with the extension and waits for it to say hello over the link. */
  async start(): Promise<{ ops: string[] }> {
    const { out, extension, debugPort } = this.#options;
    writeFileSync(
      join(extension, "dev-link.json"),
      JSON.stringify({
        edge: `ws://127.0.0.1:${this.#options.linkPort}/`,
        token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
        hostId: this.#options.hostId,
        exp: Date.now() + 3_600_000,
        secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
        dev: { loopbackHosts: this.#options.loopbackHosts ?? [] },
      }),
    );
    this.#chrome = spawn(
      this.#options.chrome,
      [
        "--headless=new",
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        ...(process.platform === "darwin" ? ["--use-mock-keychain", "--password-store=basic"] : []),
        `--user-data-dir=${this.#profile}`,
        `--remote-debugging-port=${debugPort}`,
        // biome-ignore lint/security/noSecrets: a Chrome feature's name.
        "--disable-features=DisableLoadExtensionCommandLineSwitch",
        `--load-extension=${extension}`,
        `--disable-extensions-except=${extension}`,
        ...(this.#options.hostRules === undefined ? [] : [`--host-resolver-rules=${this.#options.hostRules}`]),
        ...(this.#spki === undefined ? [] : [`--ignore-certificate-errors-spki-list=${this.#spki}`]),
        "--no-first-run",
        "--no-default-browser-check",
        "--window-size=1100,800",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    this.#chrome.stderr?.on("data", (chunk: Buffer) => {
      this.#chromeLog = (this.#chromeLog + chunk.toString()).slice(-10_000);
    });
    this.#chrome.once("exit", () => writeFileSync(join(out, "chrome-stderr.log"), this.#chromeLog));
    await this.#admitted.promise;
    const hello = await this.#helloed.promise;
    await this.#reachWorker();
    return hello;
  }

  /** The extension's worker, found by its holding the debugger API (a newer Chrome for Testing carries component extensions with a worker of the same name). */
  async #reachWorker(): Promise<void> {
    const port = this.#options.debugPort;
    let url: string | undefined;
    for (let tries = 0; tries < 100 && url === undefined; tries++) {
      const list = (await debugTargets(port)) as { type: string; url: string; webSocketDebuggerUrl: string }[];
      for (const target of list.filter((each) => each.type === "service_worker" && each.url.endsWith("/background.js"))) {
        if (await hasDebugger(target.webSocketDebuggerUrl)) {
          url = target.webSocketDebuggerUrl;
          break;
        }
      }
      if (url === undefined) {
        await settle(150);
      }
    }
    const worker = new WebSocket(String(url));
    await new Promise((resolve) => worker.addEventListener("open", resolve, { once: true }));
    worker.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: { args?: { value?: string }[] } };
      if (message.id !== undefined) {
        this.#pending.get(message.id)?.(message as never);
      } else if (message.method === "Runtime.consoleAPICalled") {
        const text = message.params?.args?.[0]?.value;
        if (typeof text === "string" && text.startsWith("{")) {
          this.workerLog.push(text);
        }
      }
    });
    this.#worker = worker;
    await this.#evaluate("Runtime.enable");
  }

  #evaluate(method: string, params: object = {}): Promise<{ result?: { result?: { value?: unknown } } }> {
    return new Promise((resolve) => {
      const id = ++this.#ids;
      this.#pending.set(id, resolve);
      this.#worker?.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Pairing's leavings: the head the phone pinned and the account it belongs to, put into the extension's storage (base64url). */
  async pin(pin: { readonly head: string; readonly account: string }): Promise<void> {
    await this.#evaluate("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `chrome.storage.local.set({ "pairing.head": ${JSON.stringify(pin.head)}, "pairing.account": ${JSON.stringify(pin.account)} })`,
    });
  }

  call(op: string, args: Record<string, unknown> = {}, budgetMs = 60_000): Promise<Result> {
    const callId = `pay-${this.#next++}`;
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve({ outcome: "timeout", code: op }), budgetMs + 5000);
      this.#waiting.set(callId, (result) => {
        clearTimeout(late);
        resolve(result);
      });
      if (this.#socket === undefined) {
        resolve({ outcome: "lost" });
        return;
      }
      this.#sentOn.set(callId, this.#socket);
      this.#socket.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs, origin: "task", work: "pay-e2e" }));
    });
  }

  async done(op: string, args: Record<string, unknown> = {}): Promise<string> {
    const result = await this.call(op, args);
    if (result.outcome !== "done") {
      throw new Error(`${op} ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""}`);
    }
    return String(result.text);
  }

  /** Evaluates `expression` in the page of the tab whose address starts with `prefix`, over Chrome's own debugging port, and returns its JSON value. */
  async evaluate(prefix: string, expression: string): Promise<unknown> {
    const list = (await debugTargets(this.#options.debugPort)) as {
      type: string;
      url: string;
      webSocketDebuggerUrl: string;
    }[];
    const target = list.find((each) => each.type === "page" && each.url.startsWith(prefix));
    if (target === undefined) {
      return undefined;
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
    const value = await new Promise<unknown>((resolve) => {
      ws.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } } };
        if (message.id === 1) {
          resolve(message.result?.result?.value);
        }
      });
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
      setTimeout(() => resolve(undefined), 8000);
    });
    ws.close();
    return value;
  }

  /**
   * A picture of a tab whose address starts with `prefix`, taken over Chrome's own debugging port (never the extension's). It makes the extension park its
   * debugger for a moment, so it is taken before a payment is pending or after it ended, never during one.
   */
  async shot(name: string, prefix: string): Promise<void> {
    const list = (await debugTargets(this.#options.debugPort)) as {
      type: string;
      url: string;
      webSocketDebuggerUrl: string;
    }[];
    const target = list.find((each) => each.type === "page" && each.url.startsWith(prefix));
    if (target === undefined) {
      return;
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
    const data = await new Promise<string>((resolve) => {
      ws.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: { data?: string } };
        if (message.id === 1) {
          resolve(message.result?.data ?? "");
        }
      });
      ws.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } }));
      setTimeout(() => resolve(""), 8000);
    });
    ws.close();
    if (data !== "") {
      writeFileSync(join(this.#options.out, `${name}.png`), Buffer.from(data, "base64"));
    }
    await settle(1200);
  }

  /** Writes the report and Chrome's log, stops the Chrome this started (by its own pid) and the link, and exits: 0 when every check held and nothing failed. */
  async finish(failure: unknown): Promise<never> {
    this.step("worker_log_tail", this.workerLog.slice(-6));
    writeFileSync(join(this.#options.out, "report.json"), JSON.stringify({ report: this.report, checks: this.checks }, null, 2));
    this.#chrome?.kill("SIGTERM");
    this.#socket?.close(1000);
    this.#link.close();
    await settle(1500);
    rmSync(this.#profile, { recursive: true, force: true });
    rmSync(this.#certDir, { recursive: true, force: true });
    const failed = this.checks.filter(([, passed]) => !passed);
    // biome-ignore lint/suspicious/noConsole: the script reports to its stdout, which the job returns.
    console.log(
      `[${this.#options.name}] ${this.checks.length - failed.length}/${this.checks.length} checks passed${failure === undefined ? "" : ", and the run failed"}`,
    );
    process.exit(failure === undefined && failed.length === 0 ? 0 : 1);
  }

  /** Ends a run that took too long: the same files as `finish`, and the exit code 2. */
  stop(): void {
    this.step("timed_out", this.workerLog.slice(-12));
    this.#chrome?.kill("SIGTERM");
    process.exit(2);
  }
}

/** Whether the worker at this DevTools address is one that holds the `debugger` API (the Sylo extension's), asked over a throwaway connection. */
/** Chrome's debugging port answers with nothing, or not at all, for a moment while Chrome starts or a busy host is slow: the list is asked for again. */
async function debugTargets(port: number): Promise<unknown> {
  for (let tries = 1; ; tries++) {
    try {
      return await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    } catch (error) {
      if (tries >= 20) {
        throw error;
      }
      await settle(500);
    }
  }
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
