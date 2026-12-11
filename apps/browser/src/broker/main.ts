// The broker's entry in the box. supervisord starts it as root; it reads the start's id and secret from the file the box's entry wrote (and
// took out of everyone's environment), drops to the box's user, starts Chrome and neko, then takes your Sylo's connection on its port.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { BOX_PORT, COMPUTER_FOLDER, COMPUTER_HOME, LOGINS_COMING_ENV, SANDBOX_RECOGNISERS_ENV, SECRET_ENV, START_ENV } from "@sylo/protocol/box/ops";
import { recognisers, sandboxRecognisers } from "@sylo/protocol/box/recognisers";
import { type BrokerLog, Calls } from "./calls.ts";
import { ChromeProcess } from "./chrome.ts";
import { loadCore } from "./core.ts";
import { xdotool } from "./desktops.ts";
import { fillerOf } from "./filler-core.ts";
import { homeCoreOf } from "./home-core.ts";
import { NEKO_SECRET_NAMES, Neko, readNekoSecrets } from "./neko.ts";
import { BoxRuntime } from "./runtime.ts";
import { createBrokerServer } from "./server.ts";

/** Where the box's entry leaves the start's id and secret, readable by root alone (image/box-start.sh). */
export const START_FILE = "/run/sylo-box/start.env";
/** Where the broker keeps what must outlast its own restart in the container, in a folder the box's user owns (image/box-start.sh). */
/** Where it leaves neko's secrets, root's alone too: only neko is given them. */
export const NEKO_FILE = "/run/sylo-box/neko.env";
export const WINDOW_STATE = "/run/sylo-box-state/windows";
const BOX_USER = "neko";
const PROFILE = "/home/neko/profile";
/** The box's own folders for downloads and for the files of uploads, outside the profile, which no page or view reaches (rules 136 and 142). */
const DOWNLOADS = "/home/neko/box-downloads";
const UPLOADS = "/home/neko/box-uploads";
const NEKO_PORT = 8080;
const START = /^[A-Za-z0-9_-]{22}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

export interface StartSecret {
  readonly start: string;
  readonly secret: string;
}

/** The start's id and secret from the start file's `KEY=value` lines; undefined when either is missing or malformed. */
export function readStart(text: string): StartSecret | undefined {
  const values = new Map(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const),
  );
  const start = values.get(START_ENV);
  const secret = values.get(SECRET_ENV);
  return start !== undefined && secret !== undefined && START.test(start) && SECRET.test(secret) ? { start, secret } : undefined;
}

/** The environment Chrome and neko get: the box's own, never the start's id or secret (the browser-box spec, rule 5) or neko's secrets (neko alone is given those). */
export function childEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== START_ENV && entry[0] !== SECRET_ENV && !NEKO_SECRET_NAMES.includes(entry[0]),
    ),
  );
}

const log: BrokerLog = (event, fields) => {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
};

// Runs as the box's user from here: Chrome and neko are its children, and a page that took Chrome over still can't read the start file.
function dropPrivileges(): void {
  if (process.getuid?.() !== 0) {
    return;
  }
  const groups = spawnSync("id", ["-G", BOX_USER], { encoding: "utf8" }).stdout.trim().split(/\s+/).filter(Boolean).map(Number);
  process.setgroups?.(groups);
  process.setgid?.(BOX_USER);
  process.setuid?.(BOX_USER);
}

/**
 * Fails when the box's user, which this broker has become and which runs your Sylo's code, can read the environment, memory or descriptors of the process `pid`: what the kernel
 * refuses for a process started from a program its user cannot read (neko's binary is run-only). It reads as a run would.
 */
export async function sealedProcess(pid: number): Promise<void> {
  const reads = [readFile(`/proc/${pid}/environ`), open(`/proc/${pid}/mem`, "r").then((handle) => handle.close()), readdir(`/proc/${pid}/fd`)];
  const readable = (await Promise.allSettled(reads)).some((read) => read.status === "fulfilled");
  if (readable) {
    throw new Error("a process holding secrets is readable by the box's user");
  }
}

// What a broker that stopped without cleaning up left running, which would hold Chrome's profile and neko's port.
function clearLeftovers(): void {
  spawnSync("pkill", ["-KILL", "-f", `--user-data-dir=${PROFILE}`]);
  spawnSync("pkill", ["-KILL", "-x", "neko"]);
}

async function main(): Promise<void> {
  // biome-ignore lint/style/noProcessEnv: the broker's one read of the box's environment, which it hands its children without the secret.
  const env = process.env;
  const started = readStart(readFileSync(START_FILE, "utf8"));
  if (started === undefined) {
    log("box.connection", { result: "no_start" });
    process.exitCode = 1;
    return;
  }
  const nekoSecrets = readNekoSecrets(readFileSync(NEKO_FILE, "utf8").toString());
  dropPrivileges();
  clearLeftovers();
  const children = { ...childEnv(env), HOME: "/home/neko", USER: BOX_USER };
  const chrome = new ChromeProcess({
    launcher: "/usr/local/bin/chrome-launch",
    env: children,
    logFile: "/var/log/neko/google-chrome.log",
    log,
  });
  const neko = new Neko({
    binary: "/usr/bin/neko",
    args: ["serve", "--server.static", "/var/www"],
    env: children,
    secrets: nekoSecrets,
    // neko's binary can only be run, not read, so its process is not dumpable and /proc/<pid> is root's: the box's user, which runs your Sylo's code, reads none of it.
    sealed: sealedProcess,
    port: NEKO_PORT,
    logFile: "/var/log/neko/neko.log",
    log,
  });
  // A box whose module wouldn't load still browses: it fills nothing and keeps no home, lists none of their ops, and says so in its log.
  const core = await loadCore().catch(() => undefined);
  const filler = core === undefined ? undefined : fillerOf(core);
  const runtime = new BoxRuntime({
    chrome,
    neko,
    profile: PROFILE,
    start: started.start,
    windowState: WINDOW_STATE,
    downloads: DOWNLOADS,
    uploads: UPLOADS,
    // Code your Sylo wrote runs as the box's user in ~/Sylo, which the box's entry made (rule 161).
    computer: { folder: COMPUTER_FOLDER, home: COMPUTER_HOME },
    desktops: xdotool(children),
    ...(filler === undefined ? {} : { filler }),
    // The home is kept between starts through the edge's route, sealed and opened by the core (rules 171 to 180).
    ...(core === undefined ? {} : { home: { core: homeCoreOf(core), folder: COMPUTER_HOME, log } }),
    // A start whose logins your Sylo will load starts Chrome with them, once (rule 47).
    loginsComing: env[LOGINS_COMING_ENV] === "1",
    // A processor's recurring check alone starts a box with its test-mode twins, which take its frames first; no device sends a card under one.
    ...(env[SANDBOX_RECOGNISERS_ENV] === "1" ? { recognisers: [...sandboxRecognisers, ...recognisers] } : {}),
  });
  await runtime.start();
  // Content-free: the version and whether the renderers run sandboxed, which the box reports again in every health; none yet while the logins are awaited.
  log("box.chrome", {
    started: chrome.running,
    version: chrome.version ?? "unknown",
    sandbox: await chrome.sandboxed(),
    devtools: "pipe",
    fills: filler !== undefined,
    home: core !== undefined,
  });
  const calls = new Calls({ start: started.start, ops: runtime, log });
  const server = createBrokerServer({ secret: started.secret, calls, views: runtime.views, log });
  server.listen(BOX_PORT, "0.0.0.0");
  log("box.connection", { result: "listening", port: BOX_PORT });
  const stop = (): void => {
    server.close();
    void runtime.stop().finally(() => process.exit(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    log("box.connection", { result: "failed", error: error instanceof Error ? error.name : "unknown" });
    process.exitCode = 1;
  });
}
