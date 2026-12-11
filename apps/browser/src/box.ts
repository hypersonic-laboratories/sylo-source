import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
/** The image's build context: the repository's root, as the broker shares its workspace (image/Dockerfile.dockerignore keeps the rest out). */
export const IMAGE_CONTEXT = join(PACKAGE, "..", "..");
export const DOCKERFILE = join(PACKAGE, "image", "Dockerfile");
/** Docker's default seccomp profile plus the namespaces Chrome's own sandbox needs: what a local box runs under. */
export const SECCOMP_PROFILE = join(PACKAGE, "seccomp.json");

/** The AppArmor profile (apparmor.profile, loaded on the host) a box runs under on a Docker host with AppArmor, which refuses the mounts bubblewrap makes. */
export const APPARMOR_PROFILE = "sylo-box";
/** Each box's password, by name; gitignored. */
export const LOCAL_STATE = join(PACKAGE, ".local");

export const DEFAULT_IMAGE = "sylo-browser:local";
export const DEFAULT_NAME = "sylo-browser-box";
export const DEFAULT_PORT = 8780;
export const DEFAULT_UDP_PORT = 52000;
// The browser-box spec's port, path, subprotocol and start variables (rules 4, 6 and 7), as @sylo/protocol/box/ops has them: the runner uses
// Node's own modules alone, so CI starts a box with nothing installed. box.test.ts holds the two in step.
export const BOX_PORT = 8790;
export const BOX_PATH = "/sylo";
export const BOX_SUBPROTOCOL = "sylo.box";
export const START_ENV = "SYLO_BOX_START";
export const SECRET_ENV = "SYLO_BOX_SECRET";
/** As `@sylo/protocol/box/ops` names it: a box that takes its build's test-mode recognisers too, for a recurring check alone. */
export const SANDBOX_RECOGNISERS_ENV = "SYLO_BOX_SANDBOX_RECOGNISERS";
/** The broker's port as a local box publishes it, on this machine only; in the box it is the spec's (BOX_PORT). */
export const DEFAULT_BROKER_PORT = BOX_PORT;
/** neko's page and WebSocket in the box. Chrome has no DevTools port: the broker drives it over a pipe. */
export const NEKO_PORT = 8080;
/** Cloudflare Containers' limits as far as Docker can copy them: no /dev/shm (--ipc=none), 2 vCPU, 6 GiB, not privileged. */
export const LIMITS = { cpus: "2", memory: "6g" } as const;

const READY_TIMEOUT_MS = 120_000;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

export interface IceServer {
  readonly urls: readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

export interface BoxOptions {
  /** The container's name: one box per name. */
  readonly name?: string;
  readonly image?: string;
  /** The port neko's page is published on, on this machine. */
  readonly port?: number;
  /** The UDP port neko's video leaves by: the same on this machine and in the box, as neko advertises the box's own. */
  readonly udpPort?: number;
  /** The port the broker is published on, on this machine only (the browser-box spec, rule 10). */
  readonly brokerPort?: number;
  /** The start's id and secret your Sylo made (rule 4); new ones are made when absent. */
  readonly start?: string;
  readonly secret?: string;
  /** Publish on every interface and advertise this address to viewers, for a phone on the same network; otherwise only this machine. */
  readonly lanAddress?: string;
  /** Chrome's own sandbox, under SECCOMP_PROFILE (the default); false runs Chrome without it, under Docker's default profile. */
  readonly sandbox?: boolean;
  /** The box's IANA time zone; this machine's by default. */
  readonly timeZone?: string;
  /** More Chrome switches, space-separated. */
  readonly chromeFlags?: string;
  /** TURN or STUN servers for neko and its viewers, as on Cloudflare; without them the video goes straight to the UDP port. */
  readonly iceServers?: { readonly backend: readonly IceServer[]; readonly frontend: readonly IceServer[] };
  /**
   * A Docker network the box joins, and its address there, in place of Docker's default bridge: the end-to-end tests serve their pages from
   * the box on an address of a documentation range, which the box's URL policy takes as a public site's, as it refuses private ones.
   */
  readonly network?: { readonly name: string; readonly address: string };
  /** Names and the IPv4 addresses they resolve to in the box (its /etc/hosts), for the end-to-end tests' sites. */
  readonly hosts?: Readonly<Record<string, string>>;
  /**
   * The box also holds a processor's test-mode host, for the recurring check of a processor whose test mode answers on another host than its
   * live one; never set where a person pays, and no device or your Sylo takes such a recogniser.
   */
  readonly sandboxRecognisers?: boolean;
  /** A Docker label (`key=value`) the container carries, so a CI job can remove what it started and nothing else. */
  readonly label?: string;
}

/** BoxOptions with every default filled in. */
export interface Box {
  readonly name: string;
  readonly image: string;
  readonly port: number;
  readonly udpPort: number;
  readonly brokerPort: number;
  readonly lanAddress: string | undefined;
  readonly sandbox: boolean;
  readonly timeZone: string;
  readonly chromeFlags: string | undefined;
  readonly iceServers: BoxOptions["iceServers"];
  readonly network: BoxOptions["network"];
  readonly hosts: Readonly<Record<string, string>>;
  readonly sandboxRecognisers: boolean;
  readonly label: string | undefined;
}

/** neko's login with control, for a developer to watch on neko's own page; the broker makes every other credential itself. */
export interface Passwords {
  readonly admin: string;
}

/** A start's id and secret (the browser-box spec, rule 4). */
export interface BoxStart {
  readonly start: string;
  readonly secret: string;
}

export interface StartedBox {
  readonly name: string;
  /** neko's page on this machine. */
  readonly url: string;
  /** neko's page for a phone on the same network, with lanAddress. */
  readonly lanUrl: string | undefined;
  /** neko's password, with control; also in passwordFile. */
  readonly password: string;
  readonly passwordFile: string;
  /** Your Sylo's connection to the broker, on this machine (rule 10). */
  readonly brokerUrl: string;
  /** The start's id and secret, also in startFile, which the broker's upgrade needs. */
  readonly start: string;
  readonly secret: string;
  readonly startFile: string;
  /** Chrome's version, from its program in the box. */
  readonly chrome: string;
  readonly sandbox: boolean;
}

export type BoxState = "absent" | "created" | "running" | "paused" | "restarting" | "removing" | "exited" | "dead";

export interface BoxStatus {
  readonly name: string;
  readonly state: BoxState;
  /** Docker's health check of neko's page, while the box has one. */
  readonly health: string | undefined;
  readonly url: string | undefined;
  /** Chrome's version, from its program in the box, while the box runs. */
  readonly chrome: string | undefined;
  readonly sandbox: boolean | undefined;
}

export function resolveBox(options: BoxOptions = {}): Box {
  const box: Box = {
    name: options.name ?? DEFAULT_NAME,
    image: options.image ?? DEFAULT_IMAGE,
    port: options.port ?? DEFAULT_PORT,
    udpPort: options.udpPort ?? DEFAULT_UDP_PORT,
    brokerPort: options.brokerPort ?? DEFAULT_BROKER_PORT,
    lanAddress: options.lanAddress,
    sandbox: options.sandbox ?? true,
    timeZone: options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    chromeFlags: options.chromeFlags,
    iceServers: options.iceServers,
    network: options.network,
    hosts: options.hosts ?? {},
    sandboxRecognisers: options.sandboxRecognisers ?? false,
    label: options.label,
  };
  checkName(box.name);
  checkNetwork(box);
  for (const [what, port] of [
    ["port", box.port],
    ["udpPort", box.udpPort],
    ["brokerPort", box.brokerPort],
  ] as const) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error(`${what} ${port} isn't a port`);
    }
  }
  return box;
}

// What Docker would misread in a test box's network and hosts: a network name that reads as a switch, an address that isn't one.
function checkNetwork(box: Box): void {
  if (box.network !== undefined && (!NAME.test(box.network.name) || isIP(box.network.address) === 0)) {
    throw new Error(`${box.network.name} ${box.network.address} isn't a network and an address on it`);
  }
  for (const [name, address] of Object.entries(box.hosts)) {
    if (!HOST.test(name) || isIP(address) !== 4) {
      throw new Error(`${name} ${address} isn't a name and an address`);
    }
  }
}

function checkName(name: string): void {
  if (!NAME.test(name)) {
    throw new Error(`${name} isn't a container name`);
  }
}

export function newPasswords(): Passwords {
  return { admin: randomBytes(18).toString("base64url") };
}

const START_FORM = /^[A-Za-z0-9_-]{22}$/;
const SECRET_FORM = /^[A-Za-z0-9_-]{43}$/;

/** A new start's id and secret, as your Sylo makes them (rule 4): 16 and 32 random bytes in base64url. */
export function newStart(): BoxStart {
  return { start: randomBytes(16).toString("base64url"), secret: randomBytes(32).toString("base64url") };
}

/** The start's id and secret given, checked, or new ones. */
export function startOf(options: BoxOptions): BoxStart {
  if (options.start === undefined && options.secret === undefined) {
    return newStart();
  }
  if (options.start === undefined || options.secret === undefined || !START_FORM.test(options.start) || !SECRET_FORM.test(options.secret)) {
    throw new Error("a start needs both its id (22 base64url characters) and its secret (43)");
  }
  return { start: options.start, secret: options.secret };
}

/** The box's environment: the start, neko's login with control and how it reaches viewers, and the launcher's switches (image/chrome-launch.sh). */
export function boxEnv(box: Box, passwords: Passwords, start: BoxStart = newStart()): Record<string, string> {
  const env: Record<string, string> = {
    [START_ENV]: start.start,
    [SECRET_ENV]: start.secret,
    NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: passwords.admin,
    // neko listens on the box's loopback unless told otherwise; a local box publishes its page for a developer.
    SYLO_BOX_NEKO_BIND: `:${NEKO_PORT}`,
    // One UDP port for every peer; neko advertises it at this address, which viewers must reach.
    NEKO_WEBRTC_UDPMUX: String(box.udpPort),
    NEKO_WEBRTC_NAT1TO1: box.lanAddress ?? "127.0.0.1",
    TZ: box.timeZone,
    CHROME_SANDBOX: box.sandbox ? "1" : "0",
  };
  if (box.iceServers !== undefined) {
    env.NEKO_WEBRTC_ICESERVERS_BACKEND = JSON.stringify(box.iceServers.backend);
    env.NEKO_WEBRTC_ICESERVERS_FRONTEND = JSON.stringify(box.iceServers.frontend);
  }
  if (box.chromeFlags !== undefined) {
    env.CHROME_EXTRA_FLAGS = box.chromeFlags;
  }
  if (box.sandboxRecognisers) {
    env[SANDBOX_RECOGNISERS_ENV] = "1";
  }
  return env;
}

/** Docker's --env-file format: one KEY=value a line, taken as is. */
export function envFileText(env: Readonly<Record<string, string>>): string {
  return Object.entries(env)
    .map(([key, value]) => {
      if (/[\r\n]/.test(value)) {
        throw new Error(`${key} holds a line break, which an env file can't carry`);
      }
      return `${key}=${value}\n`;
    })
    .join("");
}

/** `docker run` for a box: Containers' limits, neko's page and video published, the broker's port on this machine only, and nothing else. */
export function runArgs(box: Box, envFile: string, apparmor = false): string[] {
  const host = box.lanAddress === undefined ? "127.0.0.1" : "0.0.0.0";
  const seccomp = box.sandbox ? ["--security-opt", `seccomp=${SECCOMP_PROFILE}`] : [];
  const confinement = apparmor ? ["--security-opt", `apparmor=${APPARMOR_PROFILE}`] : [];
  return [
    "run",
    "--detach",
    "--name",
    box.name,
    "--ipc=none",
    ...(box.label === undefined ? [] : ["--label", box.label]),
    "--cpus",
    LIMITS.cpus,
    "--memory",
    LIMITS.memory,
    ...seccomp,
    ...confinement,
    ...(box.network === undefined ? [] : ["--network", box.network.name, "--ip", box.network.address]),
    ...Object.entries(box.hosts).flatMap(([name, address]) => ["--add-host", `${name}:${address}`]),
    "--publish",
    `${host}:${box.port}:${NEKO_PORT}/tcp`,
    "--publish",
    `${host}:${box.udpPort}:${box.udpPort}/udp`,
    "--publish",
    `127.0.0.1:${box.brokerPort}:${BOX_PORT}/tcp`,
    "--env-file",
    envFile,
    box.image,
  ];
}

export interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** What becomes of a Docker command's output: kept for the caller, or shown as it goes (a build's progress). */
type Output = "capture" | "show";

/** Whether Docker's host has AppArmor, whose default profile refuses the mounts of the jail every run of your Sylo's code is built with. */
export async function hostHasAppArmor(): Promise<boolean> {
  const info = await docker(["info", "--format", "{{json .SecurityOptions}}"]);
  return info.code === 0 && info.stdout.includes("name=apparmor");
}

/** Runs the Docker command line, with no shell. */
function docker(args: readonly string[], output: Output = "capture"): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: output === "show" ? "inherit" : ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => reject(new Error("can't run docker: install Docker with Linux containers and put it on the PATH", { cause: error })));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function dockerOk(args: readonly string[], output: Output = "capture"): Promise<string> {
  const run = await docker(args, output);
  if (run.code !== 0) {
    throw new Error(`docker ${args[0]} failed (exit ${run.code})${run.stderr === "" ? "" : `: ${run.stderr.trim()}`}`);
  }
  return run.stdout;
}

/** The crypto core's release module, which the image carries for the box's filler: built in the checkout before the image is. */
export const CRYPTO_MODULE = join(IMAGE_CONTEXT, "crypto", "wasm", "dist", "wasm", "sylo_crypto.wasm");

/**
 * Builds the image from IMAGE_CONTEXT, showing Docker's progress unless `quiet`. BuildKit builds it: the classic builder ignores
 * Dockerfile.dockerignore (so it sends the whole checkout) and fails on the containerd image store with "failed to get destination image".
 */
export async function buildImage(options: { readonly image?: string; readonly quiet?: boolean } = {}): Promise<void> {
  const quiet = options.quiet === true;
  if (!existsSync(CRYPTO_MODULE)) {
    throw new Error("The crypto core's module isn't built (crypto/wasm/dist/wasm/sylo_crypto.wasm): run pnpm gates:rust, then pnpm build:wasm.");
  }

  await dockerOk(
    ["buildx", "build", "--load", ...(quiet ? ["--quiet"] : []), "--file", DOCKERFILE, "--tag", options.image ?? DEFAULT_IMAGE, IMAGE_CONTEXT],
    quiet ? "capture" : "show",
  );
}

/** The folder holding one box's password and start. */
export function boxStateDir(name: string): string {
  return join(LOCAL_STATE, name);
}

/**
 * Starts a box from the built image, replacing any box of the same name, with a new password and the start given or a new one, and waits
 * until the broker, which listens only once Chrome answered on its pipe, and neko's page answer. The password and the start are written to the box's gitignored folder;
 * the env file that carried them into Docker is deleted.
 */
export async function startBox(options: BoxOptions = {}): Promise<StartedBox> {
  const box = resolveBox(options);
  await removeContainer(box.name);
  const dir = boxStateDir(box.name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const passwords = newPasswords();
  const start = startOf(options);
  const passwordFile = join(dir, "password.txt");
  await writeFile(passwordFile, `${passwords.admin}\n`, { mode: 0o600 });
  const startFile = join(dir, "start.json");
  await writeFile(startFile, `${JSON.stringify({ ...start, brokerPort: box.brokerPort })}\n`, { mode: 0o600 });
  const envFile = join(dir, "box.env");
  await writeFile(envFile, envFileText(boxEnv(box, passwords, start)), { mode: 0o600 });
  try {
    await dockerOk(runArgs(box, envFile, await hostHasAppArmor()));
  } finally {
    await rm(envFile, { force: true });
  }
  const chrome = await waitUntilReady(box, start.secret);
  return {
    name: box.name,
    url: `http://localhost:${box.port}`,
    lanUrl: box.lanAddress === undefined ? undefined : `http://${box.lanAddress}:${box.port}`,
    password: passwords.admin,
    passwordFile,
    brokerUrl: `ws://127.0.0.1:${box.brokerPort}${BOX_PATH}`,
    start: start.start,
    secret: start.secret,
    startFile,
    chrome,
    sandbox: box.sandbox,
  };
}

/** Stops and removes a box and its password; false when there was none. */
export async function stopBox(name = DEFAULT_NAME): Promise<boolean> {
  checkName(name);
  const removed = await removeContainer(name);
  await rm(boxStateDir(name), { recursive: true, force: true });
  return removed;
}

/** The box's state, health and whether Chrome runs without its sandbox, without reading the rest of its environment (its passwords). */
export const STATUS_FORMAT = [
  "{{.State.Status}}",
  "{{if .State.Health}}{{.State.Health.Status}}{{end}}",
  // biome-ignore lint/security/noSecrets: a Go template for docker inspect, whose braces read as entropy; it holds no secret.
  '{{range .Config.Env}}{{if eq . "CHROME_SANDBOX=0"}}off{{end}}{{end}}',
].join("|");

/** The container's STATUS_FORMAT line, or undefined when there's no container of that name. */
async function inspectLine(name: string): Promise<string | undefined> {
  const inspected = await docker(["container", "inspect", "--format", STATUS_FORMAT, name]);
  if (inspected.code !== 0 && /no such (container|object)/i.test(inspected.stderr)) {
    return undefined;
  }
  if (inspected.code !== 0) {
    throw new Error(`docker container inspect failed (exit ${inspected.code}): ${inspected.stderr.trim()}`);
  }
  return inspected.stdout;
}

export async function boxStatus(name = DEFAULT_NAME): Promise<BoxStatus> {
  checkName(name);
  const line = await inspectLine(name);
  if (line === undefined) {
    return { name, state: "absent", health: undefined, url: undefined, chrome: undefined, sandbox: undefined };
  }
  const { state, health, sandbox } = parseStatusLine(line);
  const running = state === "running";
  return {
    name,
    state,
    health,
    url: running ? await publishedUrl(name) : undefined,
    chrome: running ? await chromeVersion(name) : undefined,
    sandbox,
  };
}

const STATES: readonly BoxState[] = ["created", "running", "paused", "restarting", "removing", "exited", "dead"];

export function parseStatusLine(line: string): { readonly state: BoxState; readonly health: string | undefined; readonly sandbox: boolean } {
  const [status = "", health = "", sandbox = ""] = line.trim().split("|");
  const state = STATES.find((known) => known === status);
  if (state === undefined) {
    throw new Error(`docker reported the box as ${status || "nothing"}`);
  }
  return { state, health: health === "" ? undefined : health, sandbox: sandbox !== "off" };
}

/** neko's page as `docker port` reports it: published on loopback, or on every interface with lanAddress. */
async function publishedUrl(name: string): Promise<string | undefined> {
  const run = await docker(["port", name, `${NEKO_PORT}/tcp`]);
  const port = run.stdout.match(/:(\d+)\s*$/m)?.[1];
  return run.code === 0 && port !== undefined ? `http://localhost:${port}` : undefined;
}

/** Chrome's version, as its program in the box prints it ("Google Chrome 141.0.7390.54"). */
async function chromeVersion(name: string): Promise<string | undefined> {
  const run = await docker(["exec", "--user", "neko", name, "/usr/bin/google-chrome", "--version"]);
  return run.code === 0 ? parseChromeVersion(run.stdout) : undefined;
}

export function parseChromeVersion(printed: string): string | undefined {
  return printed.match(/(\d+\.\d+\.\d+\.\d+)/)?.[1];
}

async function nekoAnswers(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Whether the broker answers with the start's secret: a plain request to its connection's path that holds the secret is refused only for not
 * being an upgrade (the browser-box spec, rule 7), which says the broker runs and took this start.
 */
export async function brokerAnswers(port: number, secret: string): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${BOX_PATH}`, {
      headers: { authorization: `Bearer ${secret}`, "sec-websocket-protocol": BOX_SUBPROTOCOL },
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    return response.status === 400;
  } catch {
    return false;
  }
}

async function waitUntilReady(box: Box, secret: string): Promise<string> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const line = await inspectLine(box.name);
    const state = line === undefined ? "gone" : parseStatusLine(line).state;
    if (state !== "running") {
      throw new Error(`the box ${box.name} is ${state}, not running: \`docker logs ${box.name}\` says why`);
    }
    const up = (await brokerAnswers(box.brokerPort, secret)) && (await nekoAnswers(box.port));
    const chrome = up ? await chromeVersion(box.name) : undefined;
    if (chrome !== undefined) {
      return chrome;
    }
    await delay(1000);
  }
  throw new Error(`the box ${box.name} didn't answer within ${READY_TIMEOUT_MS / 1000} s: \`docker logs ${box.name}\` says why`);
}

/** Removes the container, running or not; false when there was none (`docker rm --force` succeeds either way). */
async function removeContainer(name: string): Promise<boolean> {
  if ((await inspectLine(name)) === undefined) {
    return false;
  }
  await forceRemove(name);
  return true;
}

/** How often, and how far apart, `docker rm --force` is tried before its failure stands. */
export const REMOVE_ATTEMPTS = 4;
export const REMOVE_RETRY_MS = 3000;

/**
 * `docker rm --force`, tried again while the container is still there: on a loaded host dockerd can give up waiting for the kill's exit event
 * ("did not receive an exit event") although the container does exit moments later, which failed the staging deploy's box check.
 */
export async function forceRemove(name: string, run: typeof docker = docker, wait: (ms: number) => Promise<unknown> = delay): Promise<void> {
  const args = ["container", "rm", "--force", name];
  for (let attempt = 1; ; attempt++) {
    const removed = await run(args);
    if (removed.code === 0) {
      return;
    }
    const gone = await run(["container", "inspect", "--format", "{{.Id}}", name]);
    if (gone.code !== 0 && /no such (container|object)/i.test(gone.stderr)) {
      return;
    }
    if (attempt >= REMOVE_ATTEMPTS) {
      throw new Error(`docker container failed (exit ${removed.code})${removed.stderr === "" ? "" : `: ${removed.stderr.trim()}`}`);
    }
    await wait(REMOVE_RETRY_MS);
  }
}

/** Interfaces that aren't the machine's own network: Docker's, WSL's and hypervisors' bridges, VPN tunnels. */
const VIRTUAL = /vEthernet|WSL|docker|br-|veth|virbr|vmnet|VirtualBox|VMware|Hyper-V|tun|tap|utun|Loopback|Bluetooth/i;
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** This machine's address on its local network, for a phone to reach a box: a private IPv4 address on a physical interface. */
export function findLanAddress(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string | undefined {
  const candidates = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter((address) => address.family === "IPv4" && !address.internal);
  return (candidates.find((address) => PRIVATE.test(address.address)) ?? candidates[0])?.address;
}
