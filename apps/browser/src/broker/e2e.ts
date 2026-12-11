// What the box's end-to-end tests share: a box started for one test file on a Docker network of its own, serving that file's pages from
// an address of a documentation range, which the box's URL policy takes for a public site's; your Sylo's side of a connection, reading
// every frame through the protocol's own decoder; and the person's hands, as neko takes them from a view. The tests run only when asked:
// SYLO_BOX_TEST=1, after `pnpm --filter @sylo/browser box build`.
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { decodeFromBox, encodeFromSylo, type FromBoxFrame } from "@sylo/protocol/box/frames";
import { type Observation, readObservation } from "@sylo/protocol/box/observation";
import { type CheckoutField, readBoxCheckout } from "@sylo/protocol/box/ops";
import type { Recogniser } from "@sylo/protocol/box/recognisers";
import { DEFAULT_IMAGE, type StartedBox, startBox, stopBox } from "../box.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs the end-to-end tests, which start boxes in Docker.
export const ENABLED = process.env.SYLO_BOX_TEST === "1";
// biome-ignore lint/style/noProcessEnv: the image to start, for a developer whose own build carries another tag.
export const IMAGE = process.env.SYLO_BOX_IMAGE ?? DEFAULT_IMAGE;
// biome-ignore lint/style/noProcessEnv: CI keeps the boxes after the tests, so a failure's logs can be read from them.
const KEEP = process.env.SYLO_BOX_KEEP === "1";
// biome-ignore lint/style/noProcessEnv: the CI run that started these boxes, whose job removes them by this label once the tests end.
const CI_RUN = process.env.SYLO_CI_RUN;
/** The label every test box and network carries in CI (`sylo.ci.run=<run id>`); none outside it. */
export const RUN_LABEL: string | undefined = CI_RUN === undefined || CI_RUN === "" ? undefined : `sylo.ci.run=${CI_RUN}`;
/** The test sites, each a name the box resolves to its own address on the test network. Two, so a frame can be another site's. */
export const SHOP = "https://shop.example.com:8443";
export const PAY = "https://pay.example.net:8443";
/** Names the box resolves to addresses its URL policy refuses: loopback, where the pages' server listens too, and a private one. */
export const LOOP = "https://loop.example.com:8443";
export const LAN = "https://lan.example.com";

export type Result = Extract<FromBoxFrame, { type: "host_result" }>;
type Hello = Extract<FromBoxFrame, { type: "hello" }>;
export type Args = Record<string, string | number | boolean | string[]>;

/** How long past its budget a call may go unanswered before the test says so, rather than waiting out the test's own timeout. */
const ANSWER_GRACE_MS = 30_000;

/**
 * Your Sylo's side of one connection. The box keeps results by callId across connections, so each connection names its calls apart. A
 * connection that drops fails its unanswered calls and its hello at once, naming the code, so a broker that died reads as that and not as a
 * test timing out.
 */
export class Sylo {
  readonly #socket: WebSocket;
  readonly #results = new Map<string, Result[]>();
  readonly #waiters = new Map<string, { resolve: (result: Result) => void; reject: (error: Error) => void }>();
  readonly hello: Promise<Hello>;
  readonly #prefix = `s${randomUUID().slice(0, 8)}-`;
  #next = 1;
  #closing = false;
  // Read through a method: inside the constructor's listeners the field would read as the false it starts at, though close() sets it later.
  #isClosing(): boolean {
    return this.#closing;
  }
  #dropped: Error | undefined;

  /** `minor` is the welcome's; the box's own by default. */
  constructor(url: string, secret: string, minor?: number) {
    this.#socket = new WebSocket(url, { protocols: ["sylo.box"], headers: { authorization: `Bearer ${secret}` } });
    const hello = Promise.withResolvers<Hello>();
    this.hello = hello.promise;
    // Nobody may be waiting on the hello when the connection drops (a test that closed it itself, or a race already lost).
    this.hello.catch(() => undefined);
    this.#socket.addEventListener("message", (event) => {
      const decoded = decodeFromBox(String(event.data));
      if (!decoded.ok) {
        throw new Error(`the box sent a frame your Sylo refuses: ${decoded.code}`);
      }
      const { frame } = decoded;
      if (frame.type === "hello") {
        this.#socket.send(encodeFromSylo({ type: "welcome", minor: minor ?? frame.minor }));
        hello.resolve(frame);
      } else if (frame.type === "host_result") {
        this.#results.set(frame.callId, [...(this.#results.get(frame.callId) ?? []), frame]);
        this.#waiters.get(frame.callId)?.resolve(frame);
        this.#waiters.delete(frame.callId);
      }
    });
    this.#socket.addEventListener("close", (event) => {
      const error = new Error(
        `the box's connection ${this.#isClosing() ? "was closed" : "dropped"} (code ${event.code}) with ${this.#waiters.size} calls unanswered`,
      );
      this.#dropped = error;
      hello.reject(error);
      // A connection the test closed itself leaves its calls be, as before: the box keeps their results for the next one.
      if (!this.#isClosing()) {
        for (const waiter of this.#waiters.values()) {
          waiter.reject(error);
        }
        this.#waiters.clear();
      }
    });
  }

  results(callId: string): readonly Result[] {
    return this.#results.get(callId) ?? [];
  }

  send(callId: string, op: string, args: Args = {}, budgetMs = 30_000): void {
    this.#socket.send(encodeFromSylo({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "e2e" }));
  }

  result(callId: string): Promise<Result> {
    const known = this.#results.get(callId)?.[0];
    if (known !== undefined) {
      return Promise.resolve(known);
    }
    if (this.#dropped !== undefined && !this.#closing) {
      return Promise.reject(this.#dropped);
    }
    return new Promise((resolve, reject) => this.#waiters.set(callId, { resolve, reject }));
  }

  async call(op: string, args: Args = {}, budgetMs = 30_000): Promise<Result> {
    const callId = `${this.#prefix}${this.#next++}`;
    const answered = this.result(callId);
    this.send(callId, op, args, budgetMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${op} had no answer ${budgetMs + ANSWER_GRACE_MS} ms after it was sent`)), budgetMs + ANSWER_GRACE_MS);
    });
    try {
      return await Promise.race([answered, late]);
    } finally {
      clearTimeout(timer);
      this.#waiters.delete(callId);
    }
  }

  async done(op: string, args: Args = {}): Promise<string> {
    const result = await this.call(op, args);
    if (result.outcome !== "done" || result.text === undefined) {
      throw new Error(`${op} ended ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""}`);
    }
    return result.text;
  }

  close(): void {
    this.#closing = true;
    this.#socket.close();
  }
}

export function observed(text: string): Observation {
  const read = readObservation(text);
  if (!read.ok) {
    throw new Error(`not an observation:\n${text}`);
  }
  return read.observation;
}

/** The node an observation lists with this role and a name holding `name`: its ref, role and name, as a call names it. */
export function node(text: string, role: string, name: string): { ref: string; role: string; name?: string } {
  const found = observed(text).nodes.find((each) => each.role === role && each.ref !== undefined && (each.name ?? "").includes(name));
  if (found?.ref === undefined) {
    throw new Error(`no ${role} "${name}" in:\n${text}`);
  }
  return { ref: found.ref, role: found.role, ...(found.name === undefined ? {} : { name: found.name }) };
}

/**
 * A checkout's read that names the card field a payment types in, with the total read; else a failure saying what the box answered and the
 * page as it observed it, which holds nothing of a card (a secret-class field is written with its name alone).
 */
export async function readCardField(
  sylo: Sylo,
  run: string,
  place: { ref: string; role: string; name?: string },
): Promise<{ readonly amount: number; readonly currency: string; readonly field: CheckoutField }> {
  const answer = await sylo.done("checkout_read", { run, ...place });
  const read = readBoxCheckout(answer);
  if (read?.kind !== "certain" || read.card.kind !== "field") {
    const page = await sylo.done("observe").catch((error: unknown) => String(error));
    throw new Error(`checkout_read named no card field: ${answer}\nThe page as the box observed it:\n${page}`);
  }
  const { kind: _, ...field } = read.card;
  return { amount: read.amount, currency: read.currency, field };
}

/** A call's text when it ends done; else a failure saying how it ended and the page as the box observed it, which holds nothing of a card. */
export async function doneOrPage(sylo: Sylo, op: string, args: Args = {}): Promise<string> {
  const result = await sylo.call(op, args);
  if (result.outcome === "done" && result.text !== undefined) {
    return result.text;
  }
  const page = await sylo.done("observe").catch((error: unknown) => String(error));
  throw new Error(`${op} ended ${result.outcome} ${result.code ?? ""} ${result.detail ?? ""}\nThe page as the box observed it:\n${page}`);
}

/** A card's month or year as the recogniser's field for it writes it (the crypto objects spec, rule 157), as a device's core writes it. */
export function partAs(recogniser: Recogniser, is: "month" | "year", value: number): string | number {
  switch (recogniser.fields.find((field) => field.is === is)?.form) {
    case "int":
      return value;
    case "mm":
      return String(value).padStart(2, "0");
    case "yy":
      return String(value % 100).padStart(2, "0");
    default:
      return String(value);
  }
}

export function docker(args: readonly string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      said = (said + chunk.toString("utf8")).slice(-600);
    });
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`docker ${args.slice(0, 5).join(" ")} exited ${code}${said === "" ? "" : `: ${said.trim()}`}`)),
    );
    child.stdin.end(input);
  });
}

export interface TestBoxOptions {
  readonly name: string;
  /** 0 to 31: which /28 the file's network takes (`slotNet`), so files running at once, or kept up after, never share one. */
  readonly slot: number;
  readonly port: number;
  /** Below 32768, Linux's ephemeral range: neko binds it in the box, and a port in that range can be taken by Chrome's own sockets first, so neko exits and the box never answers. */
  readonly udpPort: number;
  readonly brokerPort: number;
  /** The pages' server: an ES module run by the box's Node as its user, serving over TLS on port 8443 with the certificate made for it. */
  readonly pages: string;
  /**
   * Chrome takes the pages' certificate as one with no error, by its key, rather than every certificate whatever its errors: a fill types
   * only into a page Chrome loaded with no certificate error (the browser-box spec, rule 77).
   */
  readonly trusted?: boolean;
  /** More names the box resolves to its own address, which the pages' certificate names too: a processor's, served by the pages' server. */
  readonly names?: readonly string[];
  /** The pages' server runs as root, so it may listen on port 443 as well, where a processor's own origin has no port. */
  readonly root?: boolean;
  /** The box holds a processor's test-mode host too, for that processor's recurring check (a sandbox on another host). */
  readonly sandboxRecognisers?: boolean;
  /** Chrome writes its network log, every request of every frame and worker, which `netLogSummary` reads after a failure. */
  readonly netLog?: boolean;
}

export interface TestBox {
  readonly box: StartedBox;
  /** `docker exec` as the box's user. */
  readonly user: readonly string[];
  stop(): Promise<void>;
}

/**
 * The /28 a slot's network takes, and the box's address in it (.2): slots 0 to 15 in 192.0.2.0/24, 16 to 31 in 198.51.100.0/24, both kept for
 * documentation (RFC 5737), so no network a runner is on is ever one of them.
 */
export function slotNet(slot: number): { readonly prefix: string; readonly base: number; readonly address: string } {
  const prefix = slot < 16 ? "192.0.2" : "198.51.100";
  const base = 16 * (slot % 16);
  return { prefix, base, address: `${prefix}.${base + 2}` };
}

const TEST_NETWORK_LABEL = "sylo.test-network=1";
const STALE_MINUTES = 60;

/**
 * A cancelled or killed run leaves its boxes and networks up, and a network under another name can hold the subnet this one needs: remove
 * every labelled test network older than an hour, its boxes first. A younger one may belong to a run in progress, and stays.
 */
async function removeStaleTestNetworks(): Promise<void> {
  const ids = (await docker(["network", "ls", "-q", "--filter", `label=${TEST_NETWORK_LABEL}`]).catch(() => "")).split("\n").filter((id) => id !== "");
  for (const id of ids) {
    const info = await docker(["network", "inspect", id, "--format", "{{.Created}}|{{range .Containers}}{{.Name}} {{end}}"]).catch(() => "");
    const [created = "", boxes = ""] = info.trim().split("|");
    const madeAt = Date.parse(
      created
        .replace(/(\.\d{3})\d*/, "$1")
        .replace(" +0000 UTC", "Z")
        .replace(" ", "T"),
    );
    if (Date.now() - madeAt < STALE_MINUTES * 60_000) {
      continue;
    }
    for (const box of boxes.split(" ").filter((name) => name !== "")) {
      await docker(["rm", "-f", box]).catch(() => undefined);
    }
    await docker(["network", "rm", id]).catch(() => undefined);
  }
}

/**
 * A box on a network of its own (`slotNet`, the box at .2 of it), its sites resolving to that address and the refused names to theirs, with
 * Chrome taking the pages' made-up certificate, and the pages' server answering.
 */
export async function startTestBox(options: TestBoxOptions): Promise<TestBox> {
  const network = `${options.name}-net`;
  const { prefix, base, address } = slotNet(options.slot);
  // What a run that stopped half way left: its box, then its network, which Docker won't remove while a container is on it.
  await stopBox(options.name).catch(() => undefined);
  await docker(["network", "rm", network]).catch(() => undefined);
  await removeStaleTestNetworks();
  await docker([
    "network",
    "create",
    "--label",
    TEST_NETWORK_LABEL,
    ...(RUN_LABEL === undefined ? [] : ["--label", RUN_LABEL]),
    "--subnet",
    `${prefix}.${base}/28`,
    "--gateway",
    `${prefix}.${base + 1}`,
    network,
  ]);
  // The pages' key, made here so Chrome can be told it before it starts: the SHA-256 of its public key, as the switch takes it.
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = createHash("sha256")
    .update(key.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  const box = await startBox({
    name: options.name,
    image: IMAGE,
    port: options.port,
    udpPort: options.udpPort,
    brokerPort: options.brokerPort,
    chromeFlags: [
      options.trusted === true ? `--ignore-certificate-errors-spki-list=${spki}` : "--ignore-certificate-errors",
      ...(options.netLog === true ? [`--log-net-log=${NET_LOG}`, "--net-log-capture-mode=Default"] : []),
    ].join(" "),
    network: { name: network, address },
    ...(RUN_LABEL === undefined ? {} : { label: RUN_LABEL }),
    ...(options.sandboxRecognisers === true ? { sandboxRecognisers: true } : {}),
    hosts: {
      "shop.example.com": address,
      "pay.example.net": address,
      "loop.example.com": "127.0.0.1",
      "lan.example.com": "10.0.0.1",
      ...Object.fromEntries((options.names ?? []).map((name) => [name, address])),
    },
  });
  const user = ["exec", "-i", "-u", "neko", options.name];
  await docker([...user, "sh", "-c", "umask 077 && cat > /tmp/pages-key.pem"], String(key.privateKey.export({ type: "pkcs8", format: "pem" })));
  const names = `subjectAltName=${["shop.example.com", "pay.example.net", ...(options.names ?? [])].map((name) => `DNS:${name}`).join(",")}`;
  const certificate = ["-x509", "-key", "/tmp/pages-key.pem", "-days", "1", "-subj", "/CN=shop.example.com", "-addext", names];
  await docker([...user, "openssl", "req", ...certificate, "-out", "/tmp/pages-cert.pem"]);

  await docker([...user, "sh", "-c", "cat > /tmp/pages.mjs"], options.pages);
  await docker(["exec", "-d", "-u", options.root === true ? "root" : "neko", options.name, "/usr/local/bin/node", "/tmp/pages.mjs"]);
  await pagesUp(user);
  return {
    box,
    user,
    async stop() {
      if (KEEP) {
        return;
      }
      try {
        await stopBox(options.name);
      } finally {
        await docker(["network", "rm", network]).catch(() => undefined);
      }
    },
  };
}

// The pages' server answers once it listens: asked from inside the box, a few times a second.
async function pagesUp(user: readonly string[]): Promise<void> {
  const ask =
    "require('node:https').get('https://127.0.0.1:8443/', { rejectUnauthorized: false }, (r) => process.exit(r.statusCode < 500 ? 0 : 1)).on('error', () => process.exit(1))";
  for (let tries = 0; tries < 40; tries++) {
    if (
      await docker([...user, "/usr/local/bin/node", "-e", ask]).then(
        () => true,
        () => false,
      )
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("the test pages never answered");
}

/** Where a test box's Chrome writes its network log (`TestBoxOptions.netLog`). */
const NET_LOG = "/tmp/sylo-net-log.json";

/**
 * The requests in the last `seconds` of a test box's network log, from every frame and worker: each method, host and path once, how many
 * times, and how the last ended (`done`, Chrome's error name, or `unfinished`). Never a query, a header or a body.
 */
export async function netLogSummary(test: TestBox, seconds: number): Promise<string> {
  return summarisedNetLog(await docker([...test.user, "sh", "-c", `cat ${NET_LOG} 2>/dev/null || true`]).catch(() => ""), seconds);
}

/** `netLogSummary` of a network log's text, as Chrome writes it: its constants on the first line, then one event a line. */
export function summarisedNetLog(text: string, seconds: number): string {
  const events = text.split("\n").map(parsedLine);
  const constants = (events.find((each) => isRecord(each) && isRecord(each.constants)) as { constants: NetLogConstants } | undefined)?.constants ?? {};
  const requests = new Map<number, NetLogRequest>();
  let latest = 0;
  for (const event of events) {
    if (isNetLogEvent(event)) {
      latest = Math.max(latest, Number(event.time ?? 0));
      noted(requests, event, constants);
    }
  }
  const lines = new Map<string, { count: number; outcome: string }>();
  for (const seen of [...requests.values()].filter((each) => each.time >= latest - seconds * 1000).sort((a, b) => a.time - b.time)) {
    const key = `${seen.method} ${seen.at.slice(0, 120)}`;
    lines.set(key, { count: (lines.get(key)?.count ?? 0) + 1, outcome: seen.outcome });
  }
  return [...lines].map(([key, { count, outcome }]) => `  ${key} x${count}: ${outcome}`).join("\n") || "  (no request in the log)";
}

interface NetLogConstants {
  readonly logEventTypes?: Record<string, number>;
  readonly netError?: Record<string, number>;
}

interface NetLogEvent {
  readonly type?: number;
  readonly phase?: number;
  readonly time?: string;
  readonly source: { readonly id: number };
  readonly params?: Record<string, unknown>;
}

interface NetLogRequest {
  readonly method: string;
  readonly at: string;
  readonly time: number;
  outcome: string;
}

// A request's start, as its method, host and path, and how it ended: an error Chrome names, or done once the request is no longer alive.
function noted(requests: Map<number, NetLogRequest>, event: NetLogEvent, constants: NetLogConstants): void {
  const params = event.params ?? {};
  const types = constants.logEventTypes ?? {};
  const url = event.type === types.URL_REQUEST_START_JOB && typeof params.url === "string" ? URL.parse(params.url) : null;
  if (url?.protocol.startsWith("http") === true) {
    requests.set(event.source.id, {
      method: String(params.method ?? ""),
      at: `${url.host}${url.pathname}`,
      time: Number(event.time ?? 0),
      outcome: "unfinished",
    });
  }
  const seen = requests.get(event.source.id);
  if (seen !== undefined && typeof params.net_error === "number" && params.net_error < 0) {
    seen.outcome = Object.entries(constants.netError ?? {}).find(([, code]) => code === params.net_error)?.[0] ?? String(params.net_error);
  } else if (seen?.outcome === "unfinished" && event.type === types.REQUEST_ALIVE && event.phase === 2) {
    seen.outcome = "done";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNetLogEvent(value: unknown): value is NetLogEvent {
  return isRecord(value) && isRecord(value.source) && typeof value.source.id === "number";
}

// One line of a network log, its constants or an event, each ending in a comma; undefined for any other line.
function parsedLine(line: string): unknown {
  const text = line.trim().replace(/,$/, "");
  try {
    // The constants' line opens the log's one object, which closes only at its end.
    return JSON.parse(text.startsWith('{"constants":') ? `${text}}` : text);
  } catch {
    return undefined;
  }
}

/** X keysyms neko takes: a printable ASCII character is its own code; these are the keys a person's keyboard has besides. */
export const KEY = { enter: 0xff0d, tab: 0xff09, backspace: 0xff08, escape: 0xff1b, shift: 0xffe1, ctrl: 0xffe3 } as const;
/** What a US keyboard types with Shift held: neko presses the key a keysym is on, and these need Shift as a person's would. */
const SHIFTED = /[A-Z~!@#$%^&*()_+{}|:"<>?]/;

/**
 * The person's hands: a view of their own, which your Sylo gives control of the window, and keys sent as neko's own client sends them over
 * the view's connection, which the broker passes to neko unread. Nothing of the person's goes through a call of the box's.
 */
export class Person {
  readonly #sylo: Sylo;
  readonly #socket: WebSocket;
  readonly view: string;
  /** Every size neko has told this view the screen is, as "<width>x<height>", in order: the first is the screen as the view found it. */
  readonly screens: string[] = [];

  private constructor(sylo: Sylo, socket: WebSocket, view: string, first: string) {
    this.#sylo = sylo;
    this.#socket = socket;
    this.view = view;
    this.#hear(first);
    socket.addEventListener("message", (event) => this.#hear(String(event.data)));
  }

  #hear(data: string): void {
    try {
      const message = JSON.parse(data) as { event?: string; payload?: { width?: number; height?: number; screen_size?: { width?: number; height?: number } } };
      let size: { width?: number; height?: number } | undefined;
      if (message.event === "system/init") {
        size = message.payload?.screen_size;
      } else if (message.event === "screen/updated") {
        size = message.payload;
      }
      if (size?.width !== undefined && size.height !== undefined) {
        this.screens.push(`${size.width}x${size.height}`);
      }
    } catch {
      // not neko's JSON: nothing of the screen in it
    }
  }

  /** The shape of this view's picture, as the app's view tells the box (`sylo/viewport`); the box follows it only while this view holds control. */
  viewport(width: number, height: number): void {
    this.#send("sylo/viewport", { width, height });
  }

  /** The screen as neko last told this view, "<width>x<height>". */
  get screen(): string | undefined {
    return this.screens.at(-1);
  }

  /** Waits until neko tells this view the screen is `size`. */
  async screenBecomes(size: string, ms = 20_000): Promise<void> {
    for (let waited = 0; this.screen !== size; waited += 100) {
      if (waited >= ms) {
        throw new Error(`the screen is ${this.screen ?? "unknown"}, not ${size}`);
      }
      await settle(100);
    }
  }

  /** Sets a made-up relay (a view needs one), opens the view and its connection, and waits for neko's first message on it. */
  static async join(sylo: Sylo, box: StartedBox, view = "p1"): Promise<Person> {
    // biome-ignore lint/security/noSecrets: a made-up relay credential, the test's own.
    const relay = { urls: ["turn:turn.example.com:3478?transport=udp"], username: "box-user", credential: "box-credential" };
    await sylo.done("relay_set", relay);
    await sylo.done("view_open", { view });
    const socket = new WebSocket(box.brokerUrl.replace("/sylo", `/sylo/view/${view}`), {
      protocols: ["sylo.box"],
      headers: { authorization: `Bearer ${box.secret}` },
    });
    const first = await new Promise<string>((resolve, reject) => {
      socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
      socket.addEventListener("close", () => reject(new Error("the view's connection closed")), { once: true });
    });
    return new Person(sylo, socket, view, first);
  }

  /** Takes the window, does what `hands` does with it, and hands it back to your Sylo. */
  async holding(hands: () => Promise<void>): Promise<void> {
    await this.#sylo.done("view_control", { view: this.view, control: "person" });
    try {
      await hands();
      // neko's keys reach Chrome through the X server in moments; this leaves Chrome time to act on the last before the hand-back.
      await settle(400);
    } finally {
      await this.#sylo.done("view_control", { view: this.view, control: "sylo" });
    }
  }

  async type(text: string): Promise<void> {
    for (const character of text) {
      const keysym = character.codePointAt(0) ?? 0;
      if (keysym < 0x20 || keysym > 0x7e) {
        throw new Error("the person's typing here is printable ASCII");
      }
      await this.press(keysym, SHIFTED.test(character) ? [KEY.shift] : []);
    }
  }

  // Downs and ups only: neko's keypress lets go of every key held first, a modifier included.
  async press(keysym: number, modifiers: readonly number[] = []): Promise<void> {
    for (const key of [...modifiers, keysym]) {
      this.#send("control/keydown", { keysym: key });
    }
    for (const key of [keysym, ...[...modifiers].reverse()]) {
      this.#send("control/keyup", { keysym: key });
    }
    await settle(15);
  }

  /** A tap at a point of the screen, in its pixels: the screen is 1920 wide and 1200 high, Chrome's toolbar at the top. */
  async tap(x: number, y: number): Promise<void> {
    this.#send("control/buttonpress", { x, y, code: 1 });
    await settle(100);
  }

  /**
   * Taps an empty part of the page, low on the screen, so the keys the person types next go to the page and not to Chrome's address bar,
   * where a window's focus starts: your Sylo's clicks act inside the page and leave that focus where it was.
   */
  async tapThePage(): Promise<void> {
    await this.holding(() => this.tap(960, 1050));
  }

  /** What the person types in the address bar, then Enter. */
  async go(address: string): Promise<void> {
    await this.press(0x6c, [KEY.ctrl]);
    await settle(200);
    await this.type(address);
    await this.press(KEY.enter);
  }

  async leave(): Promise<void> {
    this.#socket.close();
    await this.#sylo.done("view_close", { view: this.view });
  }

  #send(event: string, payload: Record<string, unknown>): void {
    this.#socket.send(JSON.stringify({ event, payload }));
  }
}

export function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
