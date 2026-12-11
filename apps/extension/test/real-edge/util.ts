// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// What every part of the rig shares: a clock, waiting for a fact (never a bare sleep for a result), a log that is also a file, and the pids the rig started.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const T0 = Date.now();
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const now = (): number => Date.now();
export const since = (at: number): number => Date.now() - at;

export interface Stack {
  readonly run: string;
  readonly src: string;
  readonly wasm: string;
  readonly esbuild: string;
  readonly chrome: string;
  readonly ports: { readonly pg: number; readonly api: number; readonly edge: number; readonly insp: number; readonly stub: number; readonly site: number; readonly debug: number; readonly proxyA: number; readonly proxyB: number };
  readonly secrets: string;
}

export function readStack(): Stack {
  const file = process.env.RIG_STACK;
  if (file === undefined) {
    throw new Error("RIG_STACK names the stack's file (job.sh writes it)");
  }
  return JSON.parse(readFileSync(file, "utf8")) as Stack;
}

let logFile: string | undefined;
export function openLog(out: string): void {
  mkdirSync(out, { recursive: true });
  logFile = join(out, "rig-events.log");
}

/** Replaces what must never be saved: a token-like run of characters. Whatever the rig prints or writes goes through it. */
export function scrub(text: string): string {
  return text.replace(/[A-Za-z0-9_-]{40,}/g, "<scrubbed>").replace(/sylo\.bearer\.[^\s",]+/g, "sylo.bearer.<scrubbed>");
}

export function log(line: string): void {
  const text = scrub(`[rig +${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s] ${line}`);
  console.log(text);
  if (logFile !== undefined) {
    appendFileSync(logFile, `${text}\n`);
  }
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, scrub(JSON.stringify(value, null, 2)));
}

export class Timeout extends Error {
  override readonly name = "Timeout";
}

/** Thrown by `until` when the scripted model was sent a request it could not answer: the rig is out of step with the loop, and waiting longer would only be a timeout. */
export class StubDidNotMatch extends Error {
  override readonly name = "NoMatch";
}

/** The requests the scripted model could not answer so far (the stub appends one line each to RIG_MODEL_MISSES); empty when the rig runs without one. */
export function modelMisses(): string[] {
  const file = process.env.RIG_MODEL_MISSES;
  if (file === undefined) {
    return [];
  }
  try {
    return readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => String((JSON.parse(line) as { miss?: unknown }).miss ?? line));
  } catch {
    return [];
  }
}

/** Polls `ready` until it holds, every 50 ms, up to `ms`; its value is returned. A fact is waited for, never slept for. It stops at once, saying "stub did not match", when the scripted model meets a request it has no answer for while it waits. */
export async function until<T>(what: string, ready: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 20_000, every = 50): Promise<T> {
  const end = Date.now() + ms;
  const missesBefore = modelMisses().length;
  for (;;) {
    const value = await ready();
    if (value !== undefined && value !== false && value !== null) {
      return value;
    }
    const missed = modelMisses();
    if (missed.length > missesBefore) {
      throw new StubDidNotMatch(`stub did not match (waiting for ${what}): ${missed[missesBefore]}`);
    }
    if (Date.now() > end) {
      throw new Timeout(`${what}: not within ${ms} ms`);
    }
    await sleep(every);
  }
}

/** The pids the rig started, written where job.sh's teardown reads them (the rig stops each by its own pid). */
const pids = new Set<number>();
let pidFile: string | undefined;
export function recordPids(run: string): void {
  pidFile = join(run, "rig-pids.txt");
}
export function recordPid(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  pids.add(pid);
  flushPids();
}
export function forgetPid(pid: number | undefined): void {
  if (pid !== undefined) {
    pids.delete(pid);
    flushPids();
  }
}
function flushPids(): void {
  if (pidFile !== undefined) {
    writeFileSync(pidFile, `${[...pids].join("\n")}\n`);
  }
}
export function liveDescendants(root: number): number[] {
  // the children of `root`, deeply: /proc on a Linux worker, `pgrep -P` on this Mac (run-local.sh).
  const out: number[] = [];
  const walk = (parent: number): void => {
    let kids: string;
    try {
      kids = process.platform === "linux" ? readFileSync(`/proc/${parent}/task/${parent}/children`, "utf8") : execFileSync("pgrep", ["-P", String(parent)], { encoding: "utf8" });
    } catch {
      return;
    }
    for (const text of kids.split(/\s+/).filter(Boolean)) {
      const kid = Number(text);
      out.push(kid);
      walk(kid);
    }
  };
  walk(root);
  return out;
}
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
