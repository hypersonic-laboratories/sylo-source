// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist/source/organizeImports: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// The real edge under `wrangler dev` (local workerd, apps/edge/wrangler.jsonc, persisted Durable Object state), started and stopped by the pid the rig
// recorded. Stopping it and starting it again is a real reset of the account's object: every socket on it drops at once, and the storage stays.
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive, forgetPid, liveDescendants, log, readStack, recordPid, scrub, sleep, type Stack, until } from "./util.ts";

export class Edge {
  readonly stack: Stack;
  readonly logFile: string;
  #child: ChildProcess | undefined;
  #family: number[] = [];
  resets = 0;

  constructor(stack: Stack, out: string) {
    this.stack = stack;
    mkdirSync(out, { recursive: true });
    this.logFile = join(out, "edge.log");
    writeFileSync(this.logFile, "");
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  #env(): Record<string, string> {
    const secrets = JSON.parse(readFileSync(this.stack.secrets, "utf8")) as { sks: string; esk: string; krs: string };
    const run = this.stack.run;
    return {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      XDG_CONFIG_HOME: join(run, "xdg"),
      XDG_CACHE_HOME: join(run, "xdg"),
      WRANGLER_SEND_METRICS: "false",
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      DEV_TOKENS: "{}",
      SESSION_TOKEN_KEYS: secrets.sks,
      BACKEND_URL: `http://127.0.0.1:${this.stack.ports.api}`,
      EDGE_SERVICE_KEY: secrets.esk,
      KEYRELEASE_KEY_SET: secrets.krs,
      SSL_CERT_FILE: join(run, "ca-bundle.pem"),
      // the model is a stub on this machine: its key is a dummy, and its certificate is the one SSL_CERT_FILE adds. With a real model (case 32, run-local.sh) the key is in
      // the mode 600 file `RIG_EDGE_ENV_FILE`, which wrangler reads: it never passes through this process's environment.
      ...(process.env.RIG_EDGE_ENV_FILE === undefined || process.env.RIG_MODEL_BASE_URL === undefined ? { OPENROUTER_API_KEY: "rig-stub-key" } : {}),
      // the sign-in cases (handover-cases.ts) shorten the time a person has to answer a task that handed them its page; an edge before the change ignores it
      ...(process.env.RIG_ANSWER_MS === undefined ? {} : { HANDOVER_ANSWER_MS: process.env.RIG_ANSWER_MS }),
    };
  }

  async start(): Promise<void> {
    const { ports, run, src } = this.stack;
    const child = spawn(
      "./node_modules/.bin/wrangler",
      [
        "dev",
        // the edge and the key-release Worker (its service binding KEYRELEASE finds it by name) in one dev session, as a developer runs them side by side
        "-c",
        "wrangler.jsonc",
        "-c",
        "../keyrelease/wrangler.jsonc",
        "--port",
        String(ports.edge),
        "--inspector-port",
        String(ports.insp),
        "--ip",
        "127.0.0.1",
        "--persist-to",
        join(run, "state"),
        "--env-file",
        process.env.RIG_EDGE_ENV_FILE ?? join(run, "empty.env"),
        "--var",
        `MODEL_BASE_URL:${process.env.RIG_MODEL_BASE_URL ?? `https://127.0.0.1:${ports.stub}/v1`}`,
        "--show-interactive-dev-session=false",
        "--log-level",
        "log",
      ],
      { cwd: join(src, "apps", "edge"), env: this.#env(), stdio: ["ignore", "pipe", "pipe"], detached: true },
    );
    if (child.pid === undefined) {
      throw new Error("wrangler did not start");
    }
    this.#child = child;
    recordPid(child.pid);
    // each line is stamped with the wall clock (ms) of the moment the rig read it, so a case can place the edge's own lines on the rig's clock
    const carry = { out: "", err: "" };
    const keeper = (which: "out" | "err") => (chunk: Buffer): void => {
      const text = carry[which] + chunk.toString();
      const cut = text.lastIndexOf("\n");
      carry[which] = cut < 0 ? text : text.slice(cut + 1);
      if (cut >= 0) {
        const at = Date.now();
        appendFileSync(this.logFile, `${scrub(text.slice(0, cut).split("\n").map((line) => `@${at} ${line}`).join("\n"))}\n`);
      }
    };
    child.stdout?.on("data", keeper("out"));
    child.stderr?.on("data", keeper("err"));
    appendFileSync(this.logFile, `\n=== edge start ${new Date().toISOString()} pid ${child.pid} ===\n`);
    await until(
      "the edge's health",
      async () => fetch(`http://127.0.0.1:${ports.edge}/health`).then((answer) => (answer.ok ? true : undefined)).catch(() => undefined),
      120_000,
      500,
    );
    // workerd and its helpers are children of wrangler: kept by pid so that the stop ends exactly them
    await sleep(500);
    this.#family = liveDescendants(child.pid);
    for (const pid of this.#family) {
      recordPid(pid);
    }
    log(`edge up (pid ${child.pid}, ${this.#family.length} children)`);
  }

  /** Ends the wrangler process the rig started, its group and the children recorded at its start, and waits for its port to answer no more. */
  async stop(): Promise<void> {
    const child = this.#child;
    if (child?.pid === undefined) {
      return;
    }
    const pid = child.pid;
    const kids = [...new Set([...this.#family, ...liveDescendants(pid)])];
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // gone already
    }
    for (const kid of kids) {
      try {
        process.kill(kid, "SIGTERM");
      } catch {
        // gone already
      }
    }
    for (let tries = 0; tries < 60 && (alive(pid) || (await fetch(`http://127.0.0.1:${this.stack.ports.edge}/health`).then(() => true).catch(() => false))); tries += 1) {
      await sleep(250);
    }
    for (const each of [pid, ...kids]) {
      if (alive(each)) {
        try {
          process.kill(each, "SIGKILL");
        } catch {
          // gone already
        }
      }
      forgetPid(each);
    }
    this.#child = undefined;
    this.#family = [];
    appendFileSync(this.logFile, `\n=== edge stop ${new Date().toISOString()} ===\n`);
  }

  /** A real reset of the account's Durable Object: the process goes, the storage stays, a new process starts over it. */
  async reset(): Promise<number> {
    const began = Date.now();
    log("edge reset: stopping");
    await this.stop();
    this.resets += 1;
    await this.start();
    return Date.now() - began;
  }

  /** The edge's log lines from `from` (a byte offset), for what a case checks of the edge's own words. */
  logSince(from: number): string {
    return readFileSync(this.logFile, "utf8").slice(from);
  }

  logSize(): number {
    return readFileSync(this.logFile, "utf8").length;
  }
}

export { readStack };
