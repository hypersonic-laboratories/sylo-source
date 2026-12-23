// The server image tried for real in Docker, from the repository's root, on Linux or Windows:
//
//   node --conditions=@sylo/source apps/selfhost/src/trials.ts [--image <tag>] [--key-file <env file>] [--renewal] [--prefix <name>] [trial ...]
//
// With no trial named it runs those that need no model key: missing, frontdoor, start, paths, forged, signin, identity, restart, kill, limits, outside,
// own-database, caps, pebble, walk. With --key-file (an env file holding OPENROUTER_API_KEY, read here and handed to Docker by name, never printed) it runs
// turn, kill-turn and measure instead, which sign dev users in through the front door with the terminal client and talk to the model, on an image of
// their own it builds from the one named, with trial-deployment.ts in deployment.ts's place. Every container, network, volume and image it makes is
// named sylo-selfhost-image* (or --prefix's name), and all but the image are removed at the end; ports 18443, 18444 and 18480 on loopback. It exits 1
// at the first trial that fails.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { FORGED, PATH_CASES, type ProbeCase, type Received } from "./front-probe.ts";
import { HOST, isTurn, type Asked as ModelCall, REPLY, ROOT_PEM } from "./model-stand-in.ts";

const DEFAULT_PREFIX = "sylo-selfhost-image";
/** A name Docker takes for a container, a volume, a network and an image's repository alike. */
const PREFIX_NAME = /^[a-z0-9][a-z0-9_.-]{0,39}$/;
/** What every name the trials make starts with: --prefix names another, so trials run from two checkouts on one machine never meet. */
const PREFIX = trialPrefix(process.argv.slice(2)) ?? DEFAULT_PREFIX;
const SERVER = `${PREFIX}-server`;
const DATA = `${PREFIX}-data`;
const HTTPS = 18443;
const HTTP = 18480;
/** The front-door probe's published https port. */
const PROBE_PORT = 18444;
/** The model trials' own image, built from the one under trial (`trialVariant`). */
const VARIANT = `${PREFIX}:trial-local`;
const ROOT = new URL("../../../", import.meta.url);
// biome-ignore lint/security/noSecrets: an image digest, pinned.
const PEBBLE_IMAGE = "ghcr.io/letsencrypt/pebble:2.10.3@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef";
// biome-ignore lint/security/noSecrets: an image digest, pinned.
const POSTGRES_IMAGE = "postgres:17-alpine@sha256:eee6c6e1b0894fa4fe0075eb054af9fd1cf39a35321c2d4110626cfe506411fb";
const USERS = ["dev-server-a", "dev-server-b", "dev-server-c", "dev-server-d"] as const;
/** A fingerprint as the start prints it: twenty symbols of the pairing alphabet (31, with no I, L or O) in four groups (crypto objects spec, rule 366). */
const FINGERPRINT = /^\s+fingerprint\s+([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}(?:-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}){3})\s/m;

/** The crypto core as a device runs it, from the repository's own source and built module: the trial is the app's client, not the server. */
interface ClientCore {
  serverChallenge(origin: string): { ok: true; challenge: object; nonce: Uint8Array; origin: string } | { ok: false; code: string };
  verifyServerProof(input: { challenge: object; proof: Uint8Array }): {
    ok: boolean;
    code?: string;
    fingerprint?: string;
    identity?: Uint8Array;
    server?: Uint8Array;
    origin?: string;
    release?: string;
  };
  serverFingerprint(identity: Uint8Array): { ok: boolean; fingerprint?: string };
}
interface CryptoPackage {
  // biome-ignore lint/style/useNamingConvention: the crypto package's own export.
  readonly SyloCrypto: { instantiate(module: unknown, options: { environment: string; server?: Uint8Array }): ClientCore };
}
// The selfhost package doesn't depend on the crypto package, so its source is loaded by its path when a trial runs, as build.ts loads the home's builder.
const CRYPTO_ENTRY = new URL("crypto/wasm/ts/index.ts", ROOT).href;
const CRYPTO_NODE = new URL("crypto/wasm/ts/node.ts", ROOT).href;

async function clientCore(server?: Uint8Array, environment = "production"): Promise<ClientCore> {
  const { SyloCrypto } = (await import(CRYPTO_ENTRY)) as CryptoPackage;
  const { loadModule } = (await import(CRYPTO_NODE)) as { loadModule(): Promise<unknown> };
  return SyloCrypto.instantiate(await loadModule(), { environment, ...(server === undefined ? {} : { server }) });
}

/** The newest fingerprint the server printed, since `since` when given. */
function printedFingerprint(container: string, since?: string): string | undefined {
  const lines = logs(container, since)
    .split("\n")
    .filter((line) => FINGERPRINT.test(`${line}\n`));
  return lines.at(-1)?.match(FINGERPRINT)?.[1];
}

/** One proof asked as the app asks it, through the front door on `port`, dialling `origin`, and the core's verdict on it, with the proof's own bytes. */
async function askProof(
  core: ClientCore,
  origin: string,
  port = HTTPS,
): Promise<{ verdict: ReturnType<ClientCore["verifyServerProof"]>; proof: Uint8Array; nonce: string }> {
  const drawn = core.serverChallenge(origin);
  if (!drawn.ok) {
    throw new Error(`the core refused ${origin}: ${drawn.code}`);
  }
  const nonce = Buffer.from(drawn.nonce).toString("base64url");
  const answer = await postTo(port, "/.well-known/sylo-server", { nonce });
  const proof = answer?.status === 200 ? (JSON.parse(answer.body) as { proof?: unknown }).proof : undefined;
  if (typeof proof !== "string") {
    throw new Error(`no proof came back from the front door: ${answer?.status ?? "nothing"} ${(answer?.body ?? "").slice(0, 80)}`);
  }
  const bytes = new Uint8Array(Buffer.from(proof, "base64url"));
  return { verdict: core.verifyServerProof({ challenge: drawn.challenge, proof: bytes }), proof: bytes, nonce };
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The docker command line; a secret goes in `env` and only its name on the command line. */
function docker(args: readonly string[], env: Readonly<Record<string, string>> = {}, input?: string): Run {
  // biome-ignore lint/style/noProcessEnv: docker runs with this process's environment (its PATH and its context), plus a secret by name.
  const run = spawnSync("docker", [...args], { encoding: "utf8", env: { ...process.env, ...env }, input, maxBuffer: 64 * 1024 * 1024 });
  return { status: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
}

function must(args: readonly string[], env: Readonly<Record<string, string>> = {}): string {
  const run = docker(args, env);
  if (run.status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${run.stderr.trim().split("\n").at(-1) ?? ""}`);
  }
  return run.stdout.trim();
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** The front door's answer on loopback, its certificate taken as it is: the trials check the server, not the authority. */
function front(
  path: string,
  headers: Readonly<Record<string, string>> = {},
  port = HTTPS,
): Promise<{ readonly status: number; readonly body: string; readonly headers: Readonly<Record<string, string | string[] | undefined>> } | undefined> {
  return new Promise((resolve) => {
    // A connection of its own each time: a kept-alive one can outlive the container behind Docker's port proxy and hang.
    const asked = request({ host: "127.0.0.1", port, path, headers, agent: false, rejectUnauthorized: false, timeout: 5_000 }, (answer) => {
      let body = "";
      answer.setEncoding("utf8");
      answer.on("data", (chunk: string) => {
        body += chunk;
      });
      answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body, headers: answer.headers }));
    });
    asked.once("error", () => resolve(undefined));
    asked.once("timeout", () => asked.destroy(new Error("timed out")));
    asked.end();
  });
}

/** The desktop window's page origins: WebView2's on Windows, and WebKit's on a Mac and on Linux. */
const WINDOW_ORIGINS = ["https://tauri.localhost", "tauri://localhost"] as const;

/** More GETs of the proof's route than one source may ask it a minute (120, the edge's limit for the route). */
const PAST_PROOF_LIMIT = 125;

/**
 * The desktop window's health check (apps/app/src/core/chat/health.ts `chatProbe`) as a browser judges it: a GET of the proof's route from each of the
 * window's origins is answered by the edge, 404 with Access-Control-Allow-Origin `*` (or the origin), which is what lets the window's page read it; and
 * so it stays for one source past the route's limit, as a GET takes none of it. Without that header the browser refuses the page the answer, and the
 * window takes a server that answered for no network.
 */
async function windowHealthCheck(): Promise<string> {
  const allowedFor = async (origin: string): Promise<string> => {
    const answer = await front("/.well-known/sylo-server", { origin });
    const allowed = answer?.headers["access-control-allow-origin"];
    if (answer?.status !== 404 || (allowed !== "*" && allowed !== origin) || answer.body.trim() !== '{"error":"not_found"}') {
      throw new Error(
        `the window's health check from ${origin} answered ${answer?.status ?? "nothing"}, Access-Control-Allow-Origin ${String(allowed ?? "none")}`,
      );
    }
    return String(allowed);
  };
  const said: string[] = [];
  for (const origin of WINDOW_ORIGINS) {
    said.push(`${origin} 404 allowed ${await allowedFor(origin)}`);
  }
  for (let ask = 0; ask < PAST_PROOF_LIMIT; ask += 1) {
    await allowedFor(WINDOW_ORIGINS[0]);
  }
  return `the desktop window's health check (GET /.well-known/sylo-server): ${said.join(", ")}, and still so after ${PAST_PROOF_LIMIT} asks from one source`;
}

/** A JSON post through the front door, as an app makes one. */
function post(path: string, body: unknown): Promise<{ readonly status: number; readonly body: string } | undefined> {
  return postTo(HTTPS, path, body);
}

/** A JSON post to the front door published on `port`. */
function postTo(port: number, path: string, body: unknown): Promise<{ readonly status: number; readonly body: string } | undefined> {
  return new Promise((resolve) => {
    const text = JSON.stringify(body);
    const headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) };
    const asked = request({ host: "127.0.0.1", port, path, method: "POST", headers, agent: false, rejectUnauthorized: false, timeout: 10_000 }, (answer) => {
      let received = "";
      answer.setEncoding("utf8");
      answer.on("data", (chunk: string) => {
        received += chunk;
      });
      answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body: received }));
    });
    asked.once("error", () => resolve(undefined));
    asked.once("timeout", () => asked.destroy(new Error("timed out")));
    asked.end(text);
  });
}

async function until<T>(what: string, timeoutMs: number, check: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const started = Date.now();
  for (;;) {
    const found = await check();
    if (found !== undefined) {
      return found;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`${what}: not within ${Math.round(timeoutMs / 1000)} s`);
    }
    await sleep(1_000);
  }
}

/** Waits for the whole server: the backend's health through the front door, and the edge's own route behind it; a server that stopped fails at once. */
async function serving(timeoutMs = 240_000, container = SERVER, port = HTTPS): Promise<number> {
  const started = Date.now();
  await until("the backend's health through the front door", timeoutMs, async () => {
    if (docker(["inspect", "--format", "{{.State.Running}}", container]).stdout.trim() !== "true") {
      const last = logs(container).trim().split("\n").at(-1) ?? "";
      throw new Error(`the server stopped: ${last}`);
    }
    return (await front("/health", {}, port))?.status === 200 ? true : undefined;
  });
  // The edge answers a plain request for its connection itself; the backend would answer its JSON 404.
  const edge = await front("/connect", {}, port);
  if (edge === undefined || edge.body.includes('"not_found"')) {
    throw new Error("the front door didn't route /connect to the edge");
  }
  return Date.now() - started;
}

/** workerd's own lines in the server's output, the last few that say it failed: what it printed when it refused to load or crashed. */
function edgeErrors(container = SERVER): string {
  const lines = logs(container)
    .split("\n")
    .filter((line) => line.startsWith("[edge]") && /uncaught|error|exception|refus|fatal/i.test(line));
  return lines.slice(-3).join(" | ") || "nothing (no line of the edge's says it failed)";
}

/** The edge's own health inside the container, on its loopback port, which the front door gives to the backend: `200 ok` when it holds. */
function edgeHealth(container = SERVER): string {
  const ask = "fetch('http://127.0.0.1:8787/health').then(async (r) => console.log(r.status, (await r.text()).trim()), () => console.log('no answer'))";
  const run = docker(["exec", container, "node", "-e", ask]);
  return run.stdout.trim() || run.stderr.trim().split("\n").at(-1) || "no answer";
}

function logs(container: string, since?: string): string {
  const run = docker(["logs", ...(since === undefined ? [] : ["--since", since]), container]);
  return `${run.stdout}${run.stderr}`;
}

function remove(...names: string[]): void {
  for (const name of names) {
    docker(["rm", "--force", "--volumes", name]);
  }
}

interface Context {
  readonly image: string;
  /** The model key, read from the key file; never printed. */
  readonly key: string | undefined;
  /** A folder standing for the home of the terminal client's dev users, outside this machine's own. */
  readonly chatHome: string;
  readonly devKeys: string | undefined;
  readonly renewal: boolean;
}

function serverEnv(context: Context): { readonly args: string[]; readonly env: Record<string, string> } {
  const args = [
    "-e",
    "SYLO_ADDRESS=127.0.0.1",
    "-e",
    "SYLO_ALLOWED_EMAILS=person@example.com",
    "-e",
    "SYLO_TEST_TLS=internal",
    "-e",
    `SYLO_TEST_PUBLIC_PORT=${HTTPS}`,
    "-e",
    "OPENROUTER_API_KEY",
    ...(context.devKeys === undefined ? [] : ["-e", "SYLO_TEST_DEV_SIGN_IN_KEYS"]),
  ];
  // Without a key the server still starts; turns then wait for one, as the edge says in its log.
  const env: Record<string, string> = { OPENROUTER_API_KEY: context.key ?? "sk-or-v1-trial-without-a-model-key" };
  if (context.devKeys !== undefined) {
    env.SYLO_TEST_DEV_SIGN_IN_KEYS = context.devKeys;
  }
  return { args, env };
}

function startServer(context: Context): void {
  const { args, env } = serverEnv(context);
  must(
    [
      "run",
      "--detach",
      "--name",
      SERVER,
      "--restart",
      "no",
      "-v",
      `${DATA}:/data`,
      "-p",
      `127.0.0.1:${HTTPS}:443`,
      "-p",
      `127.0.0.1:${HTTP}:80`,
      ...args,
      context.image,
    ],
    env,
  );
}

function keyHashes(): string {
  return must(["exec", SERVER, "sh", "-c", "cd /data/keys && sha256sum *.env"]);
}

/** Where the terminal client reaches a server: the environment its files and crypto core are for, the front door's port, and that door's authority. */
interface Door {
  readonly env: "local" | "staging";
  readonly port: number;
  readonly root: string;
  /** A server of a person's own: its key id, base64url, which the client's device names in every head (the client's SYLO_CHAT_SERVER). */
  readonly server?: string;
}

/** The terminal client, as a dev user signed in through the front door, trusting the front door's own authority. */
function chat(context: Context, user: string, args: readonly string[], timeoutMs = 180_000, door?: Door): Promise<Run> {
  const { env, port, root, server } = door ?? { env: "local", port: HTTPS, root: join(context.chatHome, "caddy-root.crt") };
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--conditions=@sylo/source",
        "tools/chat/src/main.ts",
        "--env",
        env,
        "--user",
        user,
        "--api",
        `https://127.0.0.1:${port}`,
        "--url",
        `wss://127.0.0.1:${port}/connect`,
        ...args,
      ],
      {
        cwd: ROOT,
        env: {
          // biome-ignore lint/style/noProcessEnv: the client runs with this process's PATH, its home moved to the trial's folder.
          ...process.env,
          HOME: context.chatHome,
          USERPROFILE: context.chatHome,
          NODE_EXTRA_CA_CERTS: root,
          ...(server === undefined ? {} : { SYLO_CHAT_SERVER: server }),
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("exit", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

/** The front door's own authority, which the terminal client is told to trust: written into the trial's folder, its path returned. */
function copyCaddyRoot(context: Context, container = SERVER, name = "caddy-root.crt"): string {
  const root = must(["exec", container, "cat", "/data/caddy/pki/authorities/local/root.crt"]);
  const path = join(context.chatHome, name);
  writeFileSync(path, `${root}\n`);
  return path;
}

/** Each process's resident memory in the container, read from /proc as the image carries no ps. */
function residentMemory(): string {
  return must([
    "exec",
    SERVER,
    "sh",
    "-c",
    'for p in /proc/[0-9]*; do n=$(cat $p/comm 2>/dev/null); r=$(grep VmRSS $p/status 2>/dev/null | tr -s " " | cut -d" " -f2); [ -n "$r" ] && echo "$n $r"; done | sort | awk \'{a[$1]+=$2} END {for (k in a) printf "%s %d MB; ", k, a[k]/1024}\'',
  ]);
}

const TRIALS: Readonly<Record<string, (context: Context) => Promise<string>>> = {
  async missing(context) {
    const run = docker(["run", "--rm", "--name", `${PREFIX}-missing`, context.image]);
    const all = `${run.stdout}${run.stderr}`;
    for (const name of ["SYLO_ADDRESS is missing", "OPENROUTER_API_KEY is missing", "SYLO_ALLOWED_EMAILS is missing"]) {
      if (!all.includes(name)) {
        throw new Error(`the refusal doesn't say "${name}"`);
      }
    }
    if (run.status !== 2) {
      throw new Error(`exit ${run.status}, not 2`);
    }
    const malformed = docker(
      [
        "run",
        "--rm",
        "--name",
        `${PREFIX}-malformed`,
        "-e",
        "SYLO_ADDRESS=https://203.0.113.7",
        "-e",
        "OPENROUTER_API_KEY",
        "-e",
        "SYLO_ALLOWED_EMAILS=nobody",
        context.image,
      ],
      { OPENROUTER_API_KEY: "sk-or-v1-trial-without-a-model-key" },
    );
    if (malformed.status !== 2 || !`${malformed.stderr}`.includes("no https://") || !malformed.stderr.includes("entry 1 is not an email address")) {
      throw new Error("a malformed address and email weren't refused in words");
    }
    return `exit 2 with the three missing named; a malformed address and email refused the same way:\n${run.stderr.trim()}`;
  },

  async start(context) {
    remove(SERVER);
    docker(["volume", "rm", DATA]);
    startServer(context);
    let ms: number;
    try {
      ms = await serving();
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; workerd said: ${edgeErrors()}`, { cause: error });
    }
    // First: the edge loaded on raw workerd and its health judges the configuration sound, which nothing but a real start can show.
    const health = edgeHealth();
    if (health !== "200 ok") {
      throw new Error(`the edge's own health answered ${health}; workerd said: ${edgeErrors()}`);
    }
    const first = logs(SERVER);
    if (!first.includes('"state":"made"') || !first.includes('"event":"postgres.made"')) {
      throw new Error("the first start didn't make its keys and its database");
    }
    copyCaddyRoot(context);
    return `the edge's own health 200 ok on workerd; serving in ${Math.round(ms / 1000)} s; keys and database made at the first start; /health from the backend, /connect from the edge`;
  },

  async frontdoor(context) {
    const name = `${PREFIX}-probe`;
    remove(name);
    const probe = fileURLToPath(new URL("front-probe.ts", import.meta.url));
    must([
      "run",
      "--detach",
      "--name",
      name,
      "--mount",
      "type=tmpfs,destination=/data",
      "--mount",
      `type=bind,source=${probe},target=/opt/sylo/selfhost/front-probe.ts,readonly`,
      "-p",
      `127.0.0.1:${PROBE_PORT}:443`,
      "--entrypoint",
      "node",
      context.image,
      "/opt/sylo/selfhost/front-probe.ts",
      "--probe",
    ]);
    try {
      await until("the probe's own cases", 90_000, () => (logs(name).includes("probe.ready") ? true : undefined));
      // One request from outside the container, through the published port, as a client's arrives.
      await front("/v1/place", { ...FORGED, "x-probe": "outside" }, PROBE_PORT);
      const report = await until("the probe's report", 90_000, () => {
        const line = logs(name)
          .split("\n")
          .find((entry) => entry.startsWith("probe.report "));
        return line === undefined ? undefined : (JSON.parse(line.slice("probe.report ".length)) as { cases: ProbeCase[]; outside?: Received });
      });
      return judgeProbe(report.cases, report.outside);
    } finally {
      remove(name);
    }
  },

  async paths() {
    const answers: string[] = [];
    // The connection, the health check and the server's proof are routes; the identity trial asks the proof's.
    for (const path of PATH_CASES.filter((target) => target !== "/connect" && target !== "/health" && target !== "/.well-known/sylo-server")) {
      const answer = await front(path);
      const by = answeredBy(answer?.body);
      // Each is refused by whichever service the split sent it to: none is a route either serves.
      if ((answer?.status !== 400 && answer?.status !== 404) || by === "no one we know") {
        throw new Error(`${path} answered ${answer?.status ?? "nothing"} from ${by}: ${(answer?.body ?? "").slice(0, 80)}`);
      }
      // The edge has its proof's route by its one spelling: another, which the front door sends it, is no route there. A path the front door keeps
      // from the edge, the site icons among them, is the backend's answer, and nothing is fetched for it.
      const expected = expectedUpstream(path);
      if (expected !== undefined && by !== `the ${expected}`) {
        throw new Error(`${path}, which the front door sends the ${expected}, answered ${answer.status} from ${by}`);
      }
      answers.push(`${path} ${answer.status} ${answer.body.trim()} from ${by}`);
    }
    // The edge's place route signs a place token, its country XX on workerd, which has no lookup; the backend has no such route.
    const place = await front("/v1/place", FORGED);
    const country = place?.status === 200 ? (JSON.parse(place.body) as { place?: { country?: string } }).place?.country : undefined;
    if (country === undefined) {
      throw new Error(`/v1/place with forged address headers answered ${place?.status ?? "nothing"}: ${(place?.body ?? "").slice(0, 80)}`);
    }
    answers.push(`/v1/place with every address header forged: 200, a place token for country ${country}, from the edge's place route`);
    answers.push(await windowHealthCheck());
    return answers.join("; ");
  },

  async forged() {
    // A joiner's lookup that finds nothing counts 5 of its source's 150 a minute (backend API spec, rules 127 and 130), so one source's 31st waits.
    for (let ask = 1; ask <= 40; ask += 1) {
      const forged = `198.51.100.${ask}`;
      const answer = await front("/v1/pairings/find/ZZZZ", { "X-Real-IP": forged, "X-Forwarded-For": forged, "CF-Connecting-IP": forged });
      if (answer?.status === 429) {
        return `${ask - 1} lookups each forging another X-Real-IP, then 429: all counted as the one address they came from`;
      }
    }
    throw new Error("40 lookups forging 40 addresses were never limited: the forged header was taken as their source");
  },

  async signin() {
    // A standalone server with no mail sender prints each sign-in code on the backend's own output, which reaches the container's.
    const since = new Date().toISOString();
    const asked = await post("/auth/email/start", { email: "person@example.com" });
    const challenge = asked?.status === 200 ? (JSON.parse(asked.body) as { challenge?: string }).challenge : undefined;
    if (challenge === undefined) {
      throw new Error(`the sign-in start answered ${asked?.status ?? "nothing"}`);
    }
    const shown = await until(
      "the printed sign-in code",
      30_000,
      () => logs(SERVER, since).match(/Sylo sign-in code for person@example\.com: ([A-Z]{4}-[A-Z]{4})/)?.[1],
    );
    // A code of digits, the kind Sylo's own service sends, is refused for its shape before the challenge is looked at.
    const digits = await post("/auth/email/verify", { challenge, code: "123456" });
    if (digits?.status !== 400) {
      throw new Error(`a code of digits answered ${digits?.status ?? "nothing"}: the server takes letter codes alone`);
    }
    // As the app sends it: its 8 letters, without the hyphen it is shown with.
    const verified = await post("/auth/email/verify", { challenge, code: shown.replace("-", "") });
    if (verified?.status !== 200) {
      throw new Error(`the printed code didn't sign in (${verified?.status ?? "nothing"})`);
    }
    const strangerSince = new Date().toISOString();
    const stranger = await post("/auth/email/start", { email: "stranger@example.com" });
    await sleep(2_000);
    if (stranger?.status !== 200 || logs(SERVER, strangerSince).includes("stranger@example.com")) {
      throw new Error("an address not on the list was answered differently, or its code was printed");
    }
    return "a code of digits refused (400); the letter code printed in docker logs signed in through the front door; an address not on the list got the same answer and no code";
  },

  async identity(context) {
    const origin = `https://127.0.0.1:${HTTPS}`;
    // The banner follows the front door's start, so a client may be served a moment before it is printed.
    const printed = await until("the fingerprint in the start's banner", 30_000, () => printedFingerprint(SERVER));
    const { server, said } = await firstUse(origin, printed);
    said.push(await keptAcrossRestart(origin, printed, server));
    said.push(await anotherOnFreshVolume(context, printed, server));
    return said.join("\n  ");
  },

  async restart(context) {
    // A listed and an unlisted address each asked before the restart, and a wrong code tried on each after it: the same answer.
    const asked = await Promise.all([PERSON, STRANGER].map((email) => post("/auth/email/start", { email })));
    const challenges = asked.map((answer) => (answer?.status === 200 ? (JSON.parse(answer.body) as { challenge?: string }).challenge : undefined));
    const before = keyHashes();
    const stopped = Date.now();
    must(["stop", "--time", "30", SERVER]);
    const stopMs = Date.now() - stopped;
    const code = must(["inspect", "--format", "{{.State.ExitCode}}", SERVER]);
    const stopLog = logs(SERVER, "1m");
    if (code !== "0" || !stopLog.includes("database system is shut down")) {
      throw new Error(`docker stop: exit ${code}, Postgres ${stopLog.includes("database system is shut down") ? "stopped" : "not shut down cleanly"}`);
    }
    const restarted = new Date().toISOString();
    must(["start", SERVER]);
    await serving();
    if (keyHashes() !== before) {
      throw new Error("the second start made new keys");
    }
    const second = logs(SERVER, restarted);
    if (!second.includes('"state":"kept"') || second.includes("postgres.made")) {
      throw new Error("the second start didn't keep its keys and database");
    }
    const tried = await Promise.all(challenges.map((challenge) => post("/auth/email/verify", { challenge, code: "BBBBBBBB" })));
    const [listed, unlisted] = tried.map((answer) => `${answer?.status ?? "nothing"} ${answer?.body.trim() ?? ""}`);
    if (challenges.includes(undefined) || listed !== '401 {"error":"wrong_code"}' || unlisted !== listed) {
      throw new Error(`a wrong code after the restart: ${listed} for a listed address's challenge, ${unlisted} for an unlisted one's`);
    }
    return `docker stop took ${Math.round(stopMs / 100) / 10} s, exit 0, Postgres shut down cleanly; restarted with the same keys (sha256 equal) and database; a wrong code tried after it on a listed and an unlisted address's challenge asked before it answered alike, ${listed}\n  ${await unlistedKeyMadeOnKeptVolume(context)}`;
  },

  async kill() {
    must(["kill", SERVER]);
    const restarted = new Date().toISOString();
    must(["start", SERVER]);
    const ms = await serving();
    const after = logs(SERVER, restarted);
    return `killed and started again: serving in ${Math.round(ms / 1000)} s${after.includes("was interrupted") ? ", Postgres recovered from its log" : ""}`;
  },

  async limits() {
    // The edge's counts start afresh on the minute: from the start of one, every count is this trial's, and its requests take a few seconds of it.
    await sleep(MINUTE_MS - (Date.now() % MINUTE_MS) + 2_000);
    const said: string[] = [];
    for (const route of LIMITED) {
      said.push(await limitedFromOneAddress(route));
    }
    return said.join("\n  ");
  },

  async outside(context) {
    const net = `${PREFIX}-net`;
    const pg = `${PREFIX}-pg`;
    const server = `${PREFIX}-outside`;
    const volume = `${PREFIX}-data-outside`;
    const clear = () => {
      remove(server, pg);
      docker(["volume", "rm", volume]);
      docker(["network", "rm", net]);
    };
    // A server on the outside database, on its own volume.
    const startOn = (name: string, data: string) =>
      must(
        [
          "run",
          "--detach",
          "--name",
          name,
          "--network",
          net,
          "-v",
          `${data}:/data`,
          "-e",
          "SYLO_ADDRESS=127.0.0.1",
          "-e",
          "SYLO_TEST_TLS=internal",
          "-e",
          "SYLO_ALLOWED_EMAILS=person@example.com",
          "-e",
          "OPENROUTER_API_KEY",
          "-e",
          "DATABASE_URL",
          "-e",
          "DATABASE_TLS=off",
          context.image,
        ],
        { OPENROUTER_API_KEY: "sk-or-v1-trial-without-a-model-key", DATABASE_URL: `postgres://sylo:trial-password-outside@${pg}:5432/sylo` },
      );
    const healthy = (name: string) =>
      until(`the server on the outside database (${name})`, 240_000, () => {
        const health = docker(["exec", name, "node", "/opt/sylo/selfhost/health.ts"]);
        return health.status === 0 ? true : undefined;
      });
    clear();
    must(["network", "create", net]);
    try {
      must(
        ["run", "--detach", "--name", pg, "--network", net, "-e", "POSTGRES_USER=sylo", "-e", "POSTGRES_DB=sylo", "-e", "POSTGRES_PASSWORD", POSTGRES_IMAGE],
        {
          POSTGRES_PASSWORD: "trial-password-outside",
        },
      );
      await until("the outside Postgres", 60_000, () => (docker(["exec", pg, "pg_isready", "-U", "sylo", "-d", "sylo"]).status === 0 ? true : undefined));
      // Its first start restarts once it has made its database; the second readiness is the one that lasts.
      await sleep(3_000);
      await until("the outside Postgres again", 60_000, () => (docker(["exec", pg, "pg_isready", "-U", "sylo", "-d", "sylo"]).status === 0 ? true : undefined));
      startOn(server, volume);
      await healthy(server);
      const output = logs(server);
      const inside = must(["exec", server, "ls", "-A", "/data/postgres"]);
      const migrations = must(["exec", pg, "psql", "-U", "sylo", "-d", "sylo", "-tAc", "SELECT count(*) FROM api.schema_migrations"]);
      if (output.includes("[postgres]") || output.includes("postgres.made") || inside !== "") {
        throw new Error("the inside Postgres started beside the outside one");
      }
      await until("the outside server's banner", 30_000, () => printedFingerprint(server));
      // No folder of the volume holds the person's own database: the rest of what a server writes there decides, before the database is asked.
      const named = await refusedWithoutKey(server);
      if (named.startsWith("/data/postgres")) {
        throw new Error(`without its key files, a server on the outside database named ${named}`);
      }
      // A whole new volume on the same database is the own-database trial's.
      return [
        `served on the outside Postgres (${migrations} migrations applied there); the inside one never started, its folder empty`,
        `its two key files removed, the next start stopped, exit 2: ${named}`,
      ].join("\n  ");
    } finally {
      clear();
    }
  },

  async "own-database"(context) {
    const net = `${PREFIX}-own-net`;
    const pg = `${PREFIX}-own-pg`;
    const [first, second, third] = ["first", "second", "third"].map((name) => `${PREFIX}-own-${name}`) as [string, string, string];
    const data = (server: string) => `${server}-data`;
    const password = "trial-password-own";
    const url = (host: string, secret: string) => `postgres://sylo:${secret}@${host}:5432/sylo`;
    const clear = () => {
      remove(first, second, third, pg);
      for (const server of [first, second, third]) {
        docker(["volume", "rm", data(server)]);
      }
      docker(["network", "rm", net]);
    };
    // A server on a volume of its own, on the database `databaseUrl` names; the URL reaches Docker by name alone.
    const startOn = (server: string, databaseUrl: string) =>
      must(
        [
          "run",
          "--detach",
          "--name",
          server,
          "--network",
          net,
          "-v",
          `${data(server)}:/data`,
          ...["-e", "SYLO_ADDRESS=127.0.0.1", "-e", "SYLO_TEST_TLS=internal", "-e", "SYLO_ALLOWED_EMAILS=person@example.com"],
          ...["-e", "OPENROUTER_API_KEY", "-e", "DATABASE_URL", "-e", "DATABASE_TLS=off"],
          context.image,
        ],
        { OPENROUTER_API_KEY: "sk-or-v1-trial-without-a-model-key", DATABASE_URL: databaseUrl },
      );
    const healthy = (server: string) =>
      until(`the server on its own database (${server})`, 240_000, () => {
        if (must(["inspect", "--format", "{{.State.Status}}", server]) === "exited") {
          throw new Error(`${server} stopped: ${logs(server).trim().split("\n").at(-1) ?? ""}`);
        }
        return docker(["exec", server, "node", "/opt/sylo/selfhost/health.ts"]).status === 0 ? true : undefined;
      });
    // A start that refuses: its exit code, and what it said, which must name no secret of the database's.
    const refused = async (server: string, secret: string): Promise<string> => {
      const code = await until(`${server}'s refusal`, 120_000, () => {
        const [status, exit] = must(["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", server]).split(" ");
        return status === "exited" ? exit : undefined;
      });
      const said = logs(server);
      if (code !== "2" || said.includes(secret) || said.includes("postgres://") || said.includes(pg)) {
        throw new Error(`${server} exited ${code}, or its words named the database's address or secret: ${said.trim().split("\n").at(-1) ?? ""}`);
      }
      if (said.includes('"event":"migrate.done"') || said.includes('"event":"server_key"')) {
        throw new Error(`${server} went on past its key before it stopped`);
      }
      return said.trim().split("\n").at(-1) ?? "";
    };
    // The key files on a server's volume, read by a container of the image that starts nothing.
    const keyFiles = (server: string) =>
      must(["run", "--rm", "-v", `${data(server)}:/data:ro`, "--entrypoint", "ls", context.image, "-A", "/data/keys"])
        .split("\n")
        .filter((name) => name.startsWith("server"));
    clear();
    must(["network", "create", net]);
    try {
      must(
        ["run", "--detach", "--name", pg, "--network", net, "-e", "POSTGRES_USER=sylo", "-e", "POSTGRES_DB=sylo", "-e", "POSTGRES_PASSWORD", POSTGRES_IMAGE],
        {
          POSTGRES_PASSWORD: password,
        },
      );
      await until("the own Postgres", 60_000, () => (docker(["exec", pg, "pg_isready", "-U", "sylo", "-d", "sylo"]).status === 0 ? true : undefined));
      // Its first start restarts once it has made its database; the second readiness is the one that lasts.
      await sleep(3_000);
      await until("the own Postgres again", 60_000, () => (docker(["exec", pg, "pg_isready", "-U", "sylo", "-d", "sylo"]).status === 0 ? true : undefined));
      const said: string[] = [];

      // A new volume on an empty database: the database answers that no server used it, and the key is made.
      startOn(first, url(pg, password));
      await healthy(first);
      const printed = await until("the first server's banner", 30_000, () => printedFingerprint(first));
      if (!logs(first).includes('"event":"server_key","state":"made"')) {
        throw new Error("the first start on an empty database made no key");
      }
      const migrations = must(["exec", pg, "psql", "-U", "sylo", "-d", "sylo", "-tAc", "SELECT count(*) FROM api.schema_migrations"]);
      said.push(`a new volume on an empty database: served, its key made, printed ${printed}; ${migrations} migrations applied there`);
      must(["stop", "--time", "30", first]);

      // A new volume on that database, now a server's: refused before any key, migration or service.
      startOn(second, url(pg, password));
      const words = await refused(second, password);
      if (!words.includes("already belongs to a server") || !words.includes("point DATABASE_URL at an empty database")) {
        throw new Error(`a new volume on a used database said: ${words}`);
      }
      if (keyFiles(second).length > 0) {
        throw new Error(`a new volume on a used database kept ${keyFiles(second).join(", ")}`);
      }
      said.push(`a new volume on that used database: exit 2, no key made: ${words}`);

      // The first server's two key files restored onto the new volume: it starts as that server.
      must([
        "run",
        "--rm",
        "-v",
        `${data(first)}:/from:ro`,
        "-v",
        `${data(second)}:/data`,
        "--entrypoint",
        "cp",
        context.image,
        "-p",
        "/from/keys/server.env",
        "/from/keys/server-id.env",
        "/data/keys/",
      ]);
      const restored = new Date().toISOString();
      must(["start", second]);
      await healthy(second);
      const again = await until("the restored server's banner", 30_000, () => printedFingerprint(second, restored));
      if (again !== printed || !logs(second, restored).includes('"event":"server_key","state":"kept"')) {
        throw new Error(`with the first server's key files restored, the new volume printed ${again} after ${printed}`);
      }
      said.push(`the two key files restored onto it: served, the key kept, printed ${again}, the same`);
      must(["stop", "--time", "30", second]);

      // Wrong credentials, then a database nobody answers for: each refused in words, and no key made on a guess.
      const wrong = "trial-password-wrong";
      startOn(third, url(pg, wrong));
      const credentials = await refused(third, wrong);
      if (!credentials.includes("SQLSTATE 28P01") || keyFiles(third).length > 0) {
        throw new Error(`wrong credentials: ${credentials}`);
      }
      said.push(`wrong credentials: exit 2, no key made: ${credentials}`);
      remove(third);
      docker(["volume", "rm", data(third)]);
      startOn(third, url(`${PREFIX}-own-nowhere`, password));
      const nowhere = await refused(third, password);
      if (!nowhere.includes("didn't answer") || keyFiles(third).length > 0) {
        throw new Error(`a database nobody answers for: ${nowhere}`);
      }
      said.push(`a database nobody answers for: exit 2, no key made: ${nowhere}`);
      return said.join("\n  ");
    } finally {
      clear();
    }
  },

  async caps(context) {
    const name = `${PREFIX}-caps`;
    const said: string[] = [];
    try {
      // As on a host's own network, where a port under 1024 takes the capability: Docker's own network lets any user bind one.
      said.push(await startsAndStops(context, name, [...LEAST_CAPS, "--sysctl", "net.ipv4.ip_unprivileged_port_start=1024"]));
      said.push(await startsAndStops(context, name, [...LEAST_CAPS, "--security-opt", "no-new-privileges"]));
      const none = await startsAndStops(context, name, ["--cap-drop=ALL"]).catch((error: unknown) => (error instanceof Error ? error.message : ""));
      if (!none.includes("EPERM")) {
        throw new Error(`with no capability at all the start didn't stop on EPERM: ${none}`);
      }
      said.push("with none (--cap-drop=ALL alone) the start stops: EPERM");
      return `${LEAST_CAPS.join(" ")}:\n  ${said.join("\n  ")}`;
    } finally {
      remove(name);
      docker(["volume", "rm", `${name}-data`]);
    }
  },

  async pebble(context) {
    const net = `${PREFIX}-acme`;
    const pebble = `${PREFIX}-pebble`;
    const server = `${PREFIX}-front-test`;
    const work = mkdtempSync(join(tmpdir(), "sylo-pebble-"));
    remove(server, pebble);
    docker(["network", "rm", net]);
    must(["network", "create", "--subnet", "192.0.2.0/24", net]);
    try {
      const config = {
        pebble: {
          listenAddress: "0.0.0.0:14000",
          managementListenAddress: "0.0.0.0:15000",
          certificate: "test/certs/localhost/cert.pem",
          privateKey: "test/certs/localhost/key.pem",
          httpPort: 80,
          tlsPort: 443,
          externalAccountBindingRequired: false,
          retryAfter: { authz: 3, order: 5 },
          keyAlgorithm: "ecdsa",
          profiles: {
            default: { description: "The default profile", validityPeriod: 7_776_000 },
            shortlived: { description: "Ten minutes, for a renewal rehearsal", validityPeriod: 600 },
          },
        },
      };
      writeFileSync(join(work, "pebble-config.json"), JSON.stringify(config));
      must([
        "create",
        "--name",
        pebble,
        "--network",
        net,
        "--network-alias",
        "pebble",
        "--ip",
        "192.0.2.20",
        "-e",
        "PEBBLE_VA_NOSLEEP=1",
        PEBBLE_IMAGE,
        "-config",
        "/test/pebble-config.json",
        "-strict",
      ]);
      must(["cp", join(work, "pebble-config.json"), `${pebble}:/test/pebble-config.json`]);
      must(["cp", `${pebble}:/test/certs/pebble.minica.pem`, join(work, "pebble-root.pem")]);
      must(["start", pebble]);
      must(
        [
          "create",
          "--name",
          server,
          "--network",
          net,
          "--ip",
          "192.0.2.10",
          "-e",
          "SYLO_ADDRESS=192.0.2.10",
          "-e",
          "SYLO_TEST_ACME_DIRECTORY=https://pebble:14000/dir",
          "-e",
          "SYLO_TEST_ACME_ROOT=/tmp/pebble-root.pem",
          "-e",
          "SYLO_TEST_RENEW_INTERVAL=30s",
          "-e",
          "SYLO_ALLOWED_EMAILS=person@example.com",
          "-e",
          "OPENROUTER_API_KEY",
          context.image,
        ],
        { OPENROUTER_API_KEY: "sk-or-v1-trial-without-a-model-key" },
      );
      must(["cp", join(work, "pebble-root.pem"), `${server}:/tmp/pebble-root.pem`]);
      must(["start", server]);
      const read =
        "const s=require('tls').connect({host:'127.0.0.1',port:443,rejectUnauthorized:false},()=>{const c=s.getPeerCertificate();" +
        "console.log(JSON.stringify({issuer:c.issuer&&c.issuer.CN,san:c.subjectaltname,serial:c.serialNumber,to:c.valid_to}));s.end()});s.on('error',()=>{})";
      const served = () => {
        const run = docker(["exec", server, "node", "-e", read]);
        const cert =
          run.status === 0 && run.stdout.trim() !== "" ? (JSON.parse(run.stdout) as { issuer?: string; san?: string; serial: string; to: string }) : undefined;
        return cert?.issuer?.includes("Pebble") === true ? cert : undefined;
      };
      const first = await until("a certificate from Pebble", 120_000, served);
      let renewed = "";
      if (context.renewal) {
        const next = await until("a renewal", 480_000, () => {
          const now = served();
          return now !== undefined && now.serial !== first.serial ? now : undefined;
        });
        renewed = `; renewed unattended to serial ${next.serial}`;
      }
      return `issued by ${first.issuer} for ${first.san}, until ${first.to}${renewed}`;
    } finally {
      remove(server, pebble);
      docker(["network", "rm", net]);
      rmSync(work, { recursive: true, force: true });
    }
  },

  walk: walkThrough,

  async turn(context) {
    const [user] = USERS;
    const sent = await chat(context, user, ["--send", "What is 7 times 6? Answer in one short sentence.", "--wait-reply", "--timeout", "150"]);
    if (sent.status !== 0 || !sent.stdout.includes("42")) {
      throw new Error(`no answer through the front door (exit ${sent.status}): ${sent.stderr.trim().split("\n").at(-1) ?? ""}`);
    }
    const reply =
      sent.stdout
        .trim()
        .split("\n")
        .filter((line) => line.includes("42"))
        .at(-1) ?? "";
    return `signed in by dev sign-in at the backend through the front door, answered: ${reply.trim()}`;
  },

  async "kill-turn"(context) {
    const user = USERS[1];
    const sent = await chat(context, user, ["--send", "Write me a 400-word story about a hedgehog who keeps a lighthouse.", "--timeout", "60"]);
    if (sent.status !== 0) {
      throw new Error(`the message wasn't taken (exit ${sent.status})`);
    }
    // Long enough for the run to be on its model call.
    await sleep(6_000);
    must(["kill", SERVER]);
    await sleep(10_000);
    const restarted = new Date().toISOString();
    must(["start", SERVER]);
    await serving();
    // The person's device comes back, as the app does after a restart.
    const back = await chat(context, user, ["--send", "Is the story ready?", "--wait-reply", "--timeout", "240"], 300_000);
    if (back.status !== 0) {
      throw new Error(`no answer after the restart (exit ${back.status})`);
    }
    // The run writes a long story through its own steps; give it the time a slow model takes.
    const after = await until("the interrupted run's end", 480_000, () => {
      const lines = logs(SERVER, restarted);
      return lines.includes('"run.end"') ? lines : undefined;
    });
    const resumed = after.includes('"run.resumed"');
    return `killed during the run's model call, started 10 s later: the run ${resumed ? "resumed by itself at the restart" : "started again"} and ended, and the device's new message was answered`;
  },

  async measure(context) {
    const size = Number(must(["image", "inspect", "--format", "{{.Size}}", context.image]));
    await sleep(20_000);
    const idleStats = must(["stats", "--no-stream", "--format", "{{.MemUsage}}", SERVER]);
    const idle = residentMemory();
    const answers = await Promise.all(USERS.map((user) => chat(context, user, ["--send", "Say hello in three words.", "--wait-reply", "--timeout", "150"])));
    const awake = answers.filter((answer) => answer.status === 0).length;
    const busyStats = must(["stats", "--no-stream", "--format", "{{.MemUsage}}", SERVER]);
    const busy = residentMemory();
    return [`image ${Math.round(size / 1e6)} MB`, `idle: docker ${idleStats}; ${idle}`, `${awake} accounts awake: docker ${busyStats}; ${busy}`].join("\n  ");
  },
};

const NEED_KEY = new Set(["turn", "kill-turn", "measure"]);
const DEFAULT = [
  "missing",
  "frontdoor",
  "start",
  "paths",
  "forged",
  "signin",
  "identity",
  "restart",
  "kill",
  "limits",
  "outside",
  "own-database",
  "caps",
  "pebble",
  "walk",
];

/**
 * A volume set up before the backend had a key for its unlisted addresses' challenges, as an earlier image left it: the server stopped, that file taken
 * off its volume, and started again, which makes the file and keeps every other key.
 */
async function unlistedKeyMadeOnKeptVolume(context: Context): Promise<string> {
  const others = () =>
    keyHashes()
      .split("\n")
      .filter((line) => !line.endsWith("unlisted.env"))
      .join("\n");
  const kept = others();
  must(["stop", "--time", "30", SERVER]);
  must(["run", "--rm", "-v", `${DATA}:/data`, "--entrypoint", "rm", context.image, "/data/keys/unlisted.env"]);
  const started = new Date().toISOString();
  must(["start", SERVER]);
  await serving();
  const made = logs(SERVER, started).includes('"event":"unlisted_key","state":"made"');
  const mode = must(["exec", SERVER, "stat", "-c", "%n %a %U", "/data/keys/unlisted.env"]);
  if (!made || others() !== kept || mode !== "/data/keys/unlisted.env 600 sylo-api") {
    throw new Error(
      `a start on a volume without unlisted.env: ${made ? "made it" : "didn't say it made it"} (${mode}), its other keys ${others() === kept ? "kept" : "changed"}`,
    );
  }
  return "a start on the volume with unlisted.env taken off, as an earlier image left it, made it again, the backend's alone (600), and kept every other key";
}

/**
 * A device at first use, then pinned: the proof checked under the key it carries, its fingerprint the printed one; then on an install pinned to that key,
 * a replayed answer and an answer for another address refused. Also the key files' modes, and the edge's log of the route holding its status alone.
 */
async function firstUse(origin: string, printed: string): Promise<{ readonly server: Uint8Array; readonly said: string[] }> {
  const since = new Date().toISOString();
  const first = await askProof(await clientCore(), origin);
  if (!first.verdict.ok || first.verdict.fingerprint !== printed || first.verdict.origin !== origin) {
    throw new Error(`the first proof: ${JSON.stringify({ ok: first.verdict.ok, code: first.verdict.code, fingerprint: first.verdict.fingerprint })}`);
  }
  const computed = (await clientCore()).serverFingerprint(first.verdict.identity ?? new Uint8Array()).fingerprint;
  if (computed !== printed) {
    throw new Error(`the fingerprint the client computes from the proof's key, ${computed}, isn't the printed one`);
  }
  const server = first.verdict.server ?? new Uint8Array();
  const pinned = await clientCore(server);
  const again = await askProof(pinned, origin);
  const replayed = pinned.serverChallenge(origin);
  const replay = replayed.ok ? pinned.verifyServerProof({ challenge: replayed.challenge, proof: again.proof }) : undefined;
  const relayed = await askProof(pinned, `https://192.0.2.10:${HTTPS}`);
  if (!again.verdict.ok || replay?.code !== "wrong_challenge" || relayed.verdict.code !== "wrong_origin") {
    throw new Error(`pinned: ${again.verdict.code ?? "passes"}; a replayed answer ${replay?.code}; another address ${relayed.verdict.code}`);
  }
  const modes = must(["exec", SERVER, "stat", "-c", "%n %a %U", "/data/keys/server.env", "/data/keys/server-id.env"]);
  if (modes !== "/data/keys/server.env 600 sylo-edge\n/data/keys/server-id.env 644 root") {
    throw new Error(`the key files' modes: ${modes}`);
  }
  // The image's one release, as the banner prints it, the proof states it and the backend's start line names it.
  const output = logs(SERVER);
  const printedRelease = output.match(/^\s+release\s+(\S+)$/m)?.[1];
  const backendRelease = output.match(/"event":"server\.listening"[^\n]*?"release":"([^"]+)"/)?.[1];
  if (first.verdict.release === undefined || printedRelease !== first.verdict.release || backendRelease !== first.verdict.release) {
    throw new Error(`the release: printed ${printedRelease}, proved ${first.verdict.release}, the backend's start line ${backendRelease}`);
  }
  const lines = logs(SERVER, since);
  const seen = [first, again, relayed].some((asked) => lines.includes(asked.nonce) || lines.includes(Buffer.from(asked.proof).toString("base64url")));
  if (!lines.includes('"server_proof.answered"') || seen || lines.includes("192.0.2.10")) {
    throw new Error("the edge's log of the route holds more than its status");
  }
  return {
    server,
    said: [
      `printed at start: ${printed}`,
      `the proof through the front door verifies on an install with no pin; the fingerprint the client computes from its key: ${computed}, the same`,
      "pinned to that key: passes; a replayed answer is wrong_challenge; dialled at another address, wrong_origin",
      `key files: ${modes.replace("\n", "; ")}; the edge's log of the route names its status alone`,
      `release ${printedRelease}: the same in the banner, the proof and the backend's start line`,
    ],
  };
}

/** Stopped and started again: the same key, the same fingerprint printed, and the install pinned to it still passes. */
async function keptAcrossRestart(origin: string, printed: string, server: Uint8Array): Promise<string> {
  must(["stop", "--time", "30", SERVER]);
  const restarted = new Date().toISOString();
  must(["start", SERVER]);
  await serving();
  const again = await until("the banner after the restart", 30_000, () => printedFingerprint(SERVER, restarted));
  const kept = await askProof(await clientCore(server), origin);
  if (again !== printed || !kept.verdict.ok || !logs(SERVER, restarted).includes('"event":"server_key","state":"kept"')) {
    throw new Error(`after a restart: printed ${again}, the pinned install ${kept.verdict.ok ? "passes" : kept.verdict.code}`);
  }
  return `restarted: the key kept, printed ${again}, the same; the pinned install passes`;
}

/** A server on a volume of its own is another server: another fingerprint printed, at which the install pinned to the first stops. */
async function anotherOnFreshVolume(context: Context, printed: string, server: Uint8Array): Promise<string> {
  const fresh = `${PREFIX}-fresh`;
  const freshData = `${PREFIX}-fresh-data`;
  remove(fresh);
  docker(["volume", "rm", freshData]);
  const { args, env } = serverEnv(context);
  const ported = args.map((arg) => (arg === `SYLO_TEST_PUBLIC_PORT=${HTTPS}` ? `SYLO_TEST_PUBLIC_PORT=${PROBE_PORT}` : arg));
  try {
    must(
      ["run", "--detach", "--name", fresh, "--restart", "no", "-v", `${freshData}:/data`, "-p", `127.0.0.1:${PROBE_PORT}:443`, ...ported, context.image],
      env,
    );
    await until("the fresh server", 240_000, async () => ((await front("/health", {}, PROBE_PORT))?.status === 200 ? true : undefined));
    const other = await until("the fresh server's banner", 30_000, () => printedFingerprint(fresh));
    const changed = await askProof(await clientCore(server), `https://127.0.0.1:${PROBE_PORT}`, PROBE_PORT);
    if (other === printed || changed.verdict.code !== "server_changed" || changed.verdict.fingerprint !== other) {
      throw new Error(`a fresh volume's server: printed ${other}, the pinned install ${changed.verdict.code} ${changed.verdict.fingerprint}`);
    }
    // A first start decides its key before it makes its database, so the folder is empty there and the key is made.
    if (!logs(fresh).includes('"event":"server_key","state":"made"')) {
      throw new Error("a fresh volume's first start didn't make its key");
    }
    const named = await refusedWithoutKey(fresh);
    if (!named.startsWith("/data/postgres holds its database")) {
      throw new Error(`without its key files, a server on its own database named ${named}`);
    }
    return [
      `a fresh volume: printed ${other}, another, its key made at its first start; the install pinned to the first is server_changed there, shown ${changed.verdict.fingerprint}`,
      `its two key files removed, the next start stopped, exit 2: ${named}`,
    ].join("\n  ");
  } finally {
    remove(fresh);
    docker(["volume", "rm", freshData]);
  }
}

/**
 * Removes both key files from a server's volume and starts it again, which must stop at once, exit 2, naming what on the volume shows a server ran there.
 * The whole log is read: no earlier start of the container says it.
 */
async function refusedWithoutKey(container: string): Promise<string> {
  must(["exec", container, "rm", "/data/keys/server.env", "/data/keys/server-id.env"]);
  must(["stop", "--time", "30", container]);
  must(["start", container]);
  const code = await until("the start without its key", 60_000, () => {
    const [status, exit] = must(["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", container]).split(" ");
    return status === "exited" ? exit : undefined;
  });
  const named = logs(container).match(/is gone, but a server ran on this volume: (\S+ holds [^.]+)\. Restore it from a backup of this volume\./)?.[1];
  if (code !== "2" || named === undefined) {
    throw new Error(`without its key files the start exited ${code}: ${logs(container).trim().split("\n").at(-1) ?? ""}`);
  }
  return named;
}

/**
 * The capabilities a start and its stop need, and no others (README, "Run"): the supervisor gives each process its user and the volume's files their
 * owners and modes (CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID), stops them (KILL), and Caddy's file capability must be in the bounding set.
 */
export const LEAST_CAPS = [
  "--cap-drop=ALL",
  ...["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID", "KILL", "NET_BIND_SERVICE"].map((capability) => `--cap-add=${capability}`),
];

/** A first start on a volume of its own with `options`, serving once its banner is out and its health passes, then a stop that ends cleanly. */
async function startsAndStops(context: Context, name: string, options: readonly string[]): Promise<string> {
  remove(name);
  docker(["volume", "rm", `${name}-data`]);
  const { args, env } = serverEnv(context);
  must(["run", "--detach", "--name", name, "--restart", "no", "-v", `${name}-data:/data`, ...options, ...args, context.image], env);
  await until(`the server with ${options.join(" ")}`, 120_000, () => {
    const state = must(["inspect", "--format", "{{.State.Status}}", name]);
    if (state === "exited") {
      throw new Error(logs(name).match(/"event":"start\.failed"[^\n]*/)?.[0] ?? `exited: ${logs(name).trim().split("\n").at(-1) ?? ""}`);
    }
    return printedFingerprint(name) !== undefined && docker(["exec", name, "node", "/opt/sylo/selfhost/health.ts"]).status === 0 ? true : undefined;
  });
  const stopped = Date.now();
  must(["stop", name]);
  const stopMs = Date.now() - stopped;
  const code = must(["inspect", "--format", "{{.State.ExitCode}}", name]);
  const output = logs(name);
  if (code !== "0" || output.includes('"killed":1') || !output.includes("database system is shut down")) {
    throw new Error(`with ${options.join(" ")} the stop: exit ${code}, a process killed or Postgres not shut down`);
  }
  const extra = options.filter((option) => !LEAST_CAPS.includes(option)).join(" ");
  return `${extra === "" ? "alone" : `with ${extra}`}: served, and docker stop ended cleanly in ${Math.round(stopMs / 100) / 10} s`;
}

const MINUTE_MS = 60_000;

/**
 * The routes the edge counts per source on a standalone server, as the `limits` trial asks them, with the answer each gives below its limit: a place
 * token, and a call's stop on the tunnel's route, with a request proof of the form the route takes, which the relay answers 404 as no account has a home.
 */
const LIMITED = [
  { name: "/v1/place", method: "GET", path: "/v1/place", headers: {}, answered: 200 },
  { name: "the tunnel's route", method: "POST", path: `/home/${"A".repeat(43)}/calls/trial/end`, headers: { "sylo-proof": "A".repeat(86) }, answered: 404 },
] as const;

interface Asked {
  readonly status: number;
  readonly body: string;
  readonly retryAfter: string | undefined;
}

/**
 * 31 asks of a route from this machine, each forging another address in every header a client could, then one from inside the container: the 31st
 * must be refused as the cloud refuses, and the other address answered at once after. What happened, or a throw at the first thing that is wrong.
 */
async function limitedFromOneAddress(route: (typeof LIMITED)[number]): Promise<string> {
  const answered: number[] = [];
  let refusal: Asked | undefined;
  for (let ask = 1; ask <= 31 && refusal === undefined; ask += 1) {
    const forged = `198.51.100.${ask}`;
    const headers = { ...route.headers, "cf-connecting-ip": forged, "x-real-ip": forged, "x-forwarded-for": forged, forwarded: `for=${forged}` };
    const answer = await askFront(route.method, route.path, headers);
    if (answer === undefined) {
      throw new Error(`${route.name}: no answer to request ${ask}`);
    }
    refusal = answer.status === 429 ? answer : undefined;
    if (refusal === undefined) {
      answered.push(answer.status);
    }
  }
  judgeLimited(route, answered, refusal);
  const inside = askFromInside(route.method, route.path, route.headers);
  if (inside !== route.answered) {
    throw new Error(`${route.name}: another address, the container's own, was answered ${inside} at once after`);
  }
  const forgedThen = 'each forging another address in every header, then 429 {"error":"rate_limited"} with Retry-After 60';
  return `${route.name}: 30 answered ${route.answered}, ${forgedThen}; from the container's own address at once after, ${inside}`;
}

/** Throws unless 30 were answered as the route answers below its limit and the next was refused with the cloud's body and wait. */
function judgeLimited(route: (typeof LIMITED)[number], answered: readonly number[], refusal: Asked | undefined): void {
  if (refusal === undefined) {
    throw new Error(`${route.name}: 31 requests from one address, each forging another, were never limited: a forged header was taken as their source`);
  }
  if (answered.length !== 30 || answered.some((status) => status !== route.answered)) {
    const statuses = [...new Set(answered)].join(", ");
    throw new Error(`${route.name}: refused after ${answered.length} requests answered ${statuses}, not 30 answered ${route.answered}`);
  }
  if (refusal.body.trim() !== '{"error":"rate_limited"}' || refusal.retryAfter !== "60") {
    throw new Error(`${route.name}: the refusal said ${refusal.body.trim()} with Retry-After ${refusal.retryAfter ?? "none"}`);
  }
}

/** One request through the front door on loopback, as the trials' other requests arrive: its status, body and Retry-After. */
function askFront(method: string, path: string, headers: Readonly<Record<string, string>>): Promise<Asked | undefined> {
  return new Promise((resolve) => {
    const sent = { ...(method === "POST" ? { "content-length": "0" } : {}), ...headers };
    const asked = request(
      { host: "127.0.0.1", port: HTTPS, path, method, headers: sent, agent: false, rejectUnauthorized: false, timeout: 10_000 },
      (answer) => {
        let body = "";
        answer.setEncoding("utf8");
        answer.on("data", (chunk: string) => {
          body += chunk;
        });
        answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body, retryAfter: answer.headers["retry-after"]?.toString() }));
      },
    );
    asked.once("error", () => resolve(undefined));
    asked.once("timeout", () => asked.destroy(new Error("timed out")));
    asked.end();
  });
}

/**
 * The same request from inside the container, to the front door on the container's own loopback, which it sees as another address than a request
 * from this machine; its status, 0 for no answer. The options go as base64, which no shell or argument quoting changes.
 */
function askFromInside(method: string, path: string, headers: Readonly<Record<string, string>>): number {
  const options = { host: "127.0.0.1", port: 443, path, method, headers: { ...(method === "POST" ? { "content-length": "0" } : {}), ...headers } };
  const encoded = Buffer.from(JSON.stringify({ ...options, rejectUnauthorized: false, timeout: 10_000 })).toString("base64");
  const script =
    `const o=JSON.parse(Buffer.from('${encoded}','base64').toString());const r=require('node:https').request(o,(a)=>{a.resume();` +
    "a.on('end',()=>console.log(a.statusCode))});r.on('error',()=>console.log(0));r.on('timeout',()=>r.destroy());r.end()";
  const run = docker(["exec", SERVER, "node", "-e", script]);
  return Number(run.stdout.trim()) || 0;
}

/** Which layer refused a path, by its body: the backend's refusals are JSON naming an error code, the edge's 404 plain text. */
function answeredBy(body: string | undefined): string {
  const text = body?.trim() ?? "";
  if (/^\{"error":"[a-z_]+"\}$/.test(text)) {
    return "the backend";
  }
  return text === "Not found" ? "the edge" : "no one we know";
}

/** The upstream a target must reach: the edge's own path, or the backend for a dev route and the backend's own; undefined, either may. */
function expectedUpstream(asked: string): "edge" | "backend" | undefined {
  // Caddy's path matcher ignores case and decodes escapes, so the proof's path spelled otherwise reaches the edge too.
  if (asked === "/connect" || asked.toLowerCase().replaceAll("%2e", ".") === "/.well-known/sylo-server") {
    return "edge";
  }
  const keptFromTheEdge = asked.includes("dev") || asked === "/health" || asked.startsWith("/.well-known/") || asked.startsWith("/v1/favicon");
  return keptFromTheEdge ? "backend" : undefined;
}

/** Throws when what an upstream got carries a forged address, a Forwarded header, no X-Real-IP, or, at the edge, two addresses that differ. */
function judgeAddresses(entry: Received | undefined): void {
  if (entry === undefined) {
    throw new Error("a forged request reached no upstream");
  }
  const values = Object.values(entry.headers).filter((value) => value !== undefined);
  const forged = Object.values(FORGED).map((value) => value.replace("for=", ""));
  if (values.some((value) => forged.some((address) => value.includes(address)))) {
    throw new Error(`a forged address reached the ${entry.upstream}: ${JSON.stringify(entry.headers)}`);
  }
  if (entry.headers.forwarded !== undefined || entry.headers["x-real-ip"] === undefined) {
    throw new Error(`the ${entry.upstream} got Forwarded, or no X-Real-IP: ${JSON.stringify(entry.headers)}`);
  }
  if (entry.upstream === "edge" && entry.headers["cf-connecting-ip"] !== entry.headers["x-real-ip"]) {
    throw new Error(`the edge got two addresses: ${JSON.stringify(entry.headers)}`);
  }
}

/** What the front door sent each upstream: the path split's cases and the address headers, each said, and a throw at the first that is wrong. */
function judgeProbe(cases: readonly ProbeCase[], outside: Received | undefined): string {
  const said: string[] = [];
  for (const entry of cases.filter((probe) => !probe.forged)) {
    const to = entry.received === undefined ? `the front door itself, ${entry.status}` : `${entry.received.upstream} as ${entry.received.target}`;
    said.push(`${entry.asked} -> ${to}`);
    const expected = expectedUpstream(entry.asked);
    if (expected !== undefined && entry.received?.upstream !== expected) {
      throw new Error(`${entry.asked} reached ${to}, not the ${expected}`);
    }
  }
  for (const entry of [...cases.filter((probe) => probe.forged).map((probe) => probe.received), outside]) {
    judgeAddresses(entry);
  }
  const edge = cases.find((probe) => probe.forged && probe.received?.upstream === "edge")?.received?.headers;
  const backend = cases.find((probe) => probe.forged && probe.received?.upstream === "backend")?.received?.headers;
  said.push(`every address header forged, on /v1/place the edge got ${JSON.stringify(edge)}, on /health the backend got ${JSON.stringify(backend)}`);
  said.push(`a request from outside the container through the published port arrived as ${outside?.headers["x-real-ip"]}`);
  return said.join("\n  ");
}

/**
 * The walk's own server and stand-in model, on a network of their own. Its range is a documentation one, which the edge's outbound filter (public
 * addresses only) takes for public, as it takes a provider's; the server is published on PROBE_PORT, which no other trial holds while it runs.
 */
const WALK = {
  server: `${PREFIX}-walk`,
  data: `${PREFIX}-walk-data`,
  model: `${PREFIX}-walk-model`,
  net: `${PREFIX}-walk-net`,
  subnet: "198.51.100.0/24",
  modelAddress: "198.51.100.30",
} as const;
const PERSON = "person@example.com";
const STRANGER = "stranger@example.com";
/** The walk's person as the terminal client's files name them: its device, made here, becomes their account's first. */
const WALK_USER = "walk-person";
/** Where the walk talks to its server: the client's staging files and crypto core, as the server checks and signs as staging. */
const WALK_DOOR = { env: "staging", port: PROBE_PORT } as const;

// The terminal client's enrolment, loaded by its path as the crypto core is: the sign-in names the identity of the device it makes.
const CHAT_ENROLL = new URL("tools/chat/src/enroll.ts", ROOT).href;
interface ChatEnroll {
  deviceIdentity(input: { readonly home: string; readonly env: "staging"; readonly user: string; readonly server: Uint8Array }): Promise<Uint8Array>;
}

/** The model provider's host the image calls: production's MODEL_BASE_URL as the build carried it into the edge bundle's description. */
function carriedModelHost(image: string): string {
  const script = "const b=JSON.parse(require('fs').readFileSync('/opt/sylo/edge/bundle.json','utf8'));console.log(b.settings.MODEL_BASE_URL)";
  const base = URL.parse(must(["run", "--rm", "--entrypoint", "node", image, "-e", script]));
  if (base?.protocol !== "https:" || !HOST.test(base.hostname)) {
    throw new Error(`the image carries no https model address with a host name: ${base?.href ?? "none"}`);
  }
  return base.hostname;
}

/** The stand-in model, started on the walk's network at its own address; the root it signs its certificate with, copied to `root`, and that root's hash. */
async function startModel(context: Context, host: string, key: string, root: string): Promise<string> {
  const standIn = fileURLToPath(new URL("model-stand-in.ts", import.meta.url));
  must(
    [
      ...["run", "--detach", "--name", WALK.model, "--network", WALK.net, "--ip", WALK.modelAddress],
      ...["--mount", `type=bind,source=${standIn},target=/opt/sylo/selfhost/model-stand-in.ts,readonly`, "-e", "STAND_IN_KEY"],
      ...["--entrypoint", "node", context.image, "/opt/sylo/selfhost/model-stand-in.ts", "--host", host],
    ],
    { STAND_IN_KEY: key },
  );
  const hash = await until("the stand-in model", 60_000, () => {
    if (must(["inspect", "--format", "{{.State.Status}}", WALK.model]) === "exited") {
      throw new Error(`the stand-in model stopped: ${logs(WALK.model).trim().split("\n").at(-1) ?? ""}`);
    }
    return logs(WALK.model).match(/^stand-in\.ready ([0-9a-f]{8})$/m)?.[1];
  });
  must(["cp", `${WALK.model}:${ROOT_PEM}`, root]);
  return hash;
}

/**
 * The image as shipped, with three things of the trial's: the provider's host name resolving to the stand-in, the stand-in's root among the system's,
 * in the hashed folder workerd reads them from, and the image's own test setting that has it check and sign as staging, which takes a dev device.
 */
function startWalkServer(context: Context, host: string, key: string, root: string, hash: string): void {
  must(
    [
      ...["create", "--name", WALK.server, "--restart", "no", "--network", WALK.net, "--add-host", `${host}:${WALK.modelAddress}`],
      ...["-v", `${WALK.data}:/data`, "-p", `127.0.0.1:${PROBE_PORT}:443`, "-e", "SYLO_ADDRESS=127.0.0.1", "-e", `SYLO_ALLOWED_EMAILS=${PERSON}`],
      ...["-e", "SYLO_TEST_TLS=internal", "-e", `SYLO_TEST_PUBLIC_PORT=${PROBE_PORT}`, "-e", "STANDALONE_ENVIRONMENT=staging", "-e", "OPENROUTER_API_KEY"],
      context.image,
    ],
    { OPENROUTER_API_KEY: key },
  );
  must(["cp", root, `${WALK.server}:/etc/ssl/certs/${hash}.0`]);
  must(["start", WALK.server]);
}

/**
 * The person's sign-in by the code the server printed, naming the identity of the terminal's device, whose session the client then keeps. The device
 * is made for the server it was given, whose key id a first proof says, as an app's first use takes it.
 */
async function signedInByPrintedCode(context: Context, server: Uint8Array): Promise<string> {
  const { deviceIdentity } = (await import(CHAT_ENROLL)) as ChatEnroll;
  const identity = await deviceIdentity({ home: context.chatHome, env: WALK_DOOR.env, user: WALK_USER, server });
  const since = new Date().toISOString();
  const started = await postTo(PROBE_PORT, "/auth/email/start", { email: PERSON });
  const challenge = started?.status === 200 ? (JSON.parse(started.body) as { challenge?: string }).challenge : undefined;
  if (challenge === undefined) {
    throw new Error(`the sign-in start answered ${started?.status ?? "nothing"}`);
  }
  const shown = await until(
    "the printed sign-in code",
    30_000,
    () => logs(WALK.server, since).match(/Sylo sign-in code for person@example\.com: ([A-Z]{4}-[A-Z]{4})/)?.[1],
  );
  const code = shown.replace("-", "");
  const verified = await postTo(PROBE_PORT, "/auth/email/verify", { challenge, code, identity: Buffer.from(identity).toString("base64url") });
  const session = verified?.status === 200 ? (JSON.parse(verified.body) as { session?: unknown }).session : undefined;
  if (typeof session !== "string") {
    throw new Error(`the printed code didn't sign in (${verified?.status ?? "nothing"} ${(verified?.body ?? "").slice(0, 80)})`);
  }
  // Kept as the client keeps a session of its own sign-in: it renews from it, and its first token makes this device the account's first.
  const sessions = join(context.chatHome, ".sylo", `sessions-${WALK_DOOR.env}.json`);
  writeFileSync(sessions, `${JSON.stringify({ [WALK_USER]: { session } }, null, 2)}\n`, { mode: 0o600 });
  return `${PERSON}: the code printed in docker logs signed in through the front door, naming the identity of the terminal's device`;
}

/** An address not on the list: its start answered as anyone's, no code printed, and a code tried for its challenge refused. */
async function strangerRefused(): Promise<string> {
  const since = new Date().toISOString();
  const started = await postTo(PROBE_PORT, "/auth/email/start", { email: STRANGER });
  const challenge = started?.status === 200 ? (JSON.parse(started.body) as { challenge?: string }).challenge : undefined;
  await sleep(2_000);
  if (challenge === undefined || /sign-in code for/.test(logs(WALK.server, since))) {
    throw new Error(`an address not on the list was answered ${started?.status ?? "nothing"}, or a code was printed for it`);
  }
  const tried = await postTo(PROBE_PORT, "/auth/email/verify", { challenge, code: "BBBBBBBB" });
  if (tried === undefined || tried.status === 200 || tried.body.includes('"session"')) {
    throw new Error(`a code tried for an address not on the list answered ${tried?.status ?? "nothing"}`);
  }
  return `${STRANGER}: its start answered as anyone's, no code printed, and a code tried for it refused: ${tried.status} ${tried.body.trim()}`;
}

/** What reached the stand-in: at least one streamed turn, and every call that sends anything with the person's key and the routing that keeps nothing. */
function modelCalls(): string {
  const asked = logs(WALK.model)
    .split("\n")
    .filter((line) => line.startsWith("stand-in.asked "))
    .map((line) => JSON.parse(line.slice("stand-in.asked ".length)) as ModelCall);
  const turns = asked.filter(isTurn);
  const unguarded = asked.filter((call) => call.method === "POST" && (!call.key || !call.privacy));
  if (turns.length === 0 || unguarded.length > 0) {
    throw new Error(`the stand-in saw ${turns.length} streamed turns, and these without the key or the routing: ${JSON.stringify(unguarded)}`);
  }
  const paths = [...new Set(asked.map((call) => `${call.method} ${call.path}`))].join(", ");
  return `the stand-in, at the host the image carries over workerd's checked TLS, took ${asked.length} calls (${paths}), each POST with the person's key, provider.zdr and data_collection deny`;
}

/**
 * The person's first walk through the shipped image: sign-in by the printed code, an address not on the list refused, and a message from the
 * terminal client, enrolled as the account's first device, answered by the stand-in model. A second device's join is not walked (README, "Try it").
 */
async function walkThrough(context: Context): Promise<string> {
  const work = mkdtempSync(join(tmpdir(), "sylo-walk-"));
  const clear = () => {
    remove(WALK.server, WALK.model);
    docker(["volume", "rm", WALK.data]);
    docker(["network", "rm", WALK.net]);
  };
  // A key of the trial's own, which the stand-in expects as the bearer: the person's, as far as the server can tell.
  const key = `sk-or-v1-stand-in-${randomBytes(16).toString("hex")}`;
  clear();
  must(["network", "create", "--subnet", WALK.subnet, WALK.net]);
  try {
    const host = carriedModelHost(context.image);
    const root = join(work, "model-root.pem");
    startWalkServer(context, host, key, root, await startModel(context, host, key, root));
    try {
      await serving(240_000, WALK.server, PROBE_PORT);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; workerd said: ${edgeErrors(WALK.server)}`, { cause: error });
    }
    const proved = await askProof(await clientCore(undefined, WALK_DOOR.env), `https://127.0.0.1:${PROBE_PORT}`, PROBE_PORT);
    const server = proved.verdict.server;
    if (!proved.verdict.ok || server === undefined) {
      throw new Error(`the walk's server proved nothing at first use: ${proved.verdict.code ?? "no key id"}`);
    }
    const door: Door = { ...WALK_DOOR, root: copyCaddyRoot(context, WALK.server, "walk-root.crt"), server: Buffer.from(server).toString("base64url") };
    const said = [await signedInByPrintedCode(context, server), await strangerRefused()];
    const sent = await chat(context, WALK_USER, ["--send", "Hello from the walk.", "--wait-reply", "--timeout", "150"], 240_000, door);
    if (sent.status !== 0 || !sent.stdout.includes(REPLY)) {
      const last = sent.stderr.trim().split("\n").at(-1) ?? "";
      throw new Error(`no answer from the stand-in model (exit ${sent.status}): ${last}; workerd said: ${edgeErrors(WALK.server)}`);
    }
    said.push("the terminal client enrolled as the account's first device, sent a message, and the stand-in model's words came back to it");
    said.push(modelCalls());
    return said.join("\n  ");
  } catch (error) {
    const kept = join(tmpdir(), `${WALK.server}.log`);
    writeFileSync(kept, `${logs(WALK.server)}\n--- the stand-in model\n${logs(WALK.model)}`);
    throw new Error(`${error instanceof Error ? error.message : String(error)} (the walk's output: ${kept})`, { cause: error });
  } finally {
    clear();
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Builds the model trials' own image from the one under trial: trial-deployment.ts in deployment.ts's place, the edge and the backend as `local`,
 * which takes the dev users' keys. The image's own build has no such file, and no other change is made.
 */
function trialVariant(image: string): string {
  const build = docker(
    ["build", "--tag", VARIANT, "--file", "-", fileURLToPath(new URL(".", import.meta.url))],
    {},
    `FROM ${image}\nCOPY trial-deployment.ts /opt/sylo/selfhost/deployment.ts\n`,
  );
  if (build.status !== 0) {
    throw new Error(`the trials' own build failed: ${build.stderr.trim().split("\n").at(-1) ?? ""}`);
  }
  return VARIANT;
}

/** The model key from an env file, by name; the value never reaches the output. */
function readKey(file: string): string {
  const line = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("OPENROUTER_API_KEY="));
  const value = line
    ?.slice("OPENROUTER_API_KEY=".length)
    .trim()
    .replace(/^["']|["']$/g, "");
  if (value === undefined || value === "") {
    throw new Error(`${file} holds no OPENROUTER_API_KEY`);
  }
  return value;
}

/** Makes the dev users' sign-in keys in the trial's own home folder, and returns the public keys the backend takes. */
function devKeys(chatHome: string): string {
  // biome-ignore lint/style/noProcessEnv: the tool runs with this process's PATH, its home moved to the trial's folder.
  const env = { ...process.env, HOME: chatHome, USERPROFILE: chatHome };
  const run = spawnSync(process.execPath, ["--conditions=@sylo/source", "tools/chat/src/dev-key.ts", "--env", "local", ...USERS], {
    cwd: ROOT,
    env,
    encoding: "utf8",
  });
  const line = run.stdout.split("\n").find((entry) => entry.startsWith("DEV_SIGN_IN_KEYS="));
  if (run.status !== 0 || line === undefined) {
    throw new Error(`dev-key failed: ${run.stderr.trim()}`);
  }
  return line.slice("DEV_SIGN_IN_KEYS=".length);
}

/** Runs the trials in order, saying each one's result, until one fails; whether all passed. */
async function runAll(order: readonly string[], context: Context): Promise<boolean> {
  for (const name of order) {
    const started = Date.now();
    try {
      const result = await TRIALS[name]?.(context);
      say(`PASS ${name} (${Math.round((Date.now() - started) / 1000)} s): ${result ?? ""}`);
    } catch (error) {
      say(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
      // The server's own output, content-free as its logs are, for whoever reads the failure.
      const kept = join(tmpdir(), `${PREFIX}-${name}.log`);
      writeFileSync(kept, logs(SERVER));
      say(`  the server's output: ${kept}`);
      return false;
    }
  }
  return true;
}

/** The prefix the command line names, when it is one Docker takes; undefined otherwise, and `main` refuses a malformed one before any trial runs. */
function trialPrefix(args: readonly string[]): string | undefined {
  const named = parseArgs({ args: [...args], options: { prefix: { type: "string" } }, strict: false, allowPositionals: true }).values.prefix;
  return typeof named === "string" && PREFIX_NAME.test(named) ? named : undefined;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      image: { type: "string", default: `${PREFIX}:dev` },
      "key-file": { type: "string" },
      renewal: { type: "boolean", default: false },
      prefix: { type: "string", default: DEFAULT_PREFIX },
    },
  });
  if (!PREFIX_NAME.test(values.prefix)) {
    say("--prefix is 1 to 40 lower-case letters, digits and . _ -, starting with a letter or digit");
    return 2;
  }
  const chosen = positionals.length === 0 ? DEFAULT : positionals;
  const unknown = chosen.filter((name) => TRIALS[name] === undefined);
  if (unknown.length > 0) {
    say(`no such trial: ${unknown.join(", ")} (there are ${Object.keys(TRIALS).join(", ")})`);
    return 2;
  }
  const key = values["key-file"] === undefined ? undefined : readKey(values["key-file"]);
  const modelTrials = chosen.filter((name) => NEED_KEY.has(name));
  if (key === undefined && modelTrials.length > 0) {
    say(`${modelTrials.join(", ")} talk to the model: give --key-file`);
    return 2;
  }
  if (modelTrials.length > 0 && chosen.some((name) => !NEED_KEY.has(name) && name !== "start")) {
    say(`${modelTrials.join(", ")} run on the trials' own local build, the others on the image itself: name them in runs of their own`);
    return 2;
  }
  const chatHome = mkdtempSync(join(tmpdir(), "sylo-server-trial-"));
  mkdirSync(join(chatHome, ".sylo"), { recursive: true });
  const context: Context = {
    image: modelTrials.length > 0 ? trialVariant(values.image) : values.image,
    key,
    chatHome,
    devKeys: modelTrials.length > 0 ? devKeys(chatHome) : undefined,
    renewal: values.renewal,
  };
  // The later trials run on the server `start` made; start one when none was named.
  const needsServer = chosen.some((name) =>
    ["paths", "forged", "signin", "identity", "restart", "kill", "limits", "turn", "kill-turn", "measure"].includes(name),
  );
  const order = needsServer && !chosen.includes("start") ? ["start", ...chosen] : chosen;
  let failed = false;
  try {
    failed = !(await runAll(order, context));
  } finally {
    if (order.includes("start")) {
      remove(SERVER);
      docker(["volume", "rm", DATA]);
    }
    rmSync(chatHome, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

// Run, not imported: a test reads LEAST_CAPS from here.
if (import.meta.main) {
  process.exitCode = await main();
}
