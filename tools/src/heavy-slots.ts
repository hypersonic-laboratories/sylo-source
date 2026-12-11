// The machine-wide slots for heavy local jobs (tsc -b, vitest, cargo, expo export, a rig build). Many agents run these at once on one Mac and the load climbs past 200,
// so each goes through `tools/heavy.sh <label> -- <command...>` (or `heavySlot()` in a Node script): it waits for one of N slots, runs, and gives it back.
// A slot is a folder under ~/.sylo/heavy made with mkdir (atomic) that names its holders by pid and start time; a holder that is gone is reclaimed by the next waiter.
// The wait polls slowly with backoff and only touches the slot folders, so it does not churn the file-event daemon the way a fast poll would.
import { type SpawnOptions, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const HELD_ENV = "SYLO_HEAVY_HELD";

type Holder = { pid: number; started: string };
type Held = { label: string; since: string; holders: Holder[] };

export type Options = {
  dir?: string;
  slots?: number;
  label?: string;
  say?: (line: string) => void;
  /** Milliseconds between looks at the slots (first, and the most it backs off to). */
  pollMs?: [number, number];
};

/** About a quarter of the cores, at least one; `SYLO_HEAVY_SLOTS` overrides it. */
export function defaultSlots(env: NodeJS.ProcessEnv = process.env, cores = cpus().length): number {
  const set = Number(env.SYLO_HEAVY_SLOTS);
  return Number.isInteger(set) && set > 0 ? set : Math.max(1, Math.floor(cores / 4));
}

export const defaultDir = (env: NodeJS.ProcessEnv = process.env): string => env.SYLO_HEAVY_DIR || join(homedir(), ".sylo", "heavy");

/** The start time `ps` reports for a pid ("" when there is none), which tells a pid that was reused from the one that took the slot. */
export function startOf(pid: number, ps = "/bin/ps"): string {
  if (!Number.isInteger(pid) || pid <= 1) {
    return "";
  }
  const ran = spawnSync(ps, ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
  // Windows has no /bin/ps: there a start is none and no holder counts as alive. Any other failure still throws, so a live holder never reads as gone.
  if ((ran.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return "";
  }
  if (ran.error !== undefined) {
    throw ran.error;
  }
  return ran.stdout.trim();
}

const holderAlive = (holder: Holder): boolean => holder.started !== "" && startOf(holder.pid) === holder.started;

function readHeld(slot: string): Held | undefined {
  try {
    return JSON.parse(readFileSync(join(slot, "held.json"), "utf8")) as Held;
  } catch {
    return undefined;
  }
}

/** True while the slot's holders are not all gone; a folder nobody has written yet counts as held for 10 s. */
function occupied(slot: string): { held: boolean; by?: Held } {
  const by = readHeld(slot);
  if (by === undefined) {
    let age = 0;
    try {
      age = Date.now() - statSync(slot).mtimeMs;
    } catch {
      return { held: false };
    }
    return { held: age < 10_000 };
  }
  return { held: by.holders.some(holderAlive), by };
}

/** Moves a dead holder's slot aside under a name only this process picked, so of several waiters one reclaims it. */
function reclaim(slot: string): void {
  const aside = `${slot}.dead.${process.pid}`;
  try {
    renameSync(slot, aside);
    rmSync(aside, { recursive: true, force: true });
  } catch {
    // another waiter got there first
  }
}

export type Slot = { index: number; release(): void; addHolder(pid: number): void };

/** Tries to make one slot folder ours. Returns the slot, or the holder to wait for ("busy" with nothing to name when its holder is not written yet). */
function takeOne(dir: string, index: number, options: Options): { slot: Slot } | { busy?: Held | undefined } {
  const path = join(dir, `slot-${index}`);
  for (let again = 0; again < 2; again++) {
    try {
      mkdirSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const state = occupied(path);
      if (state.held) {
        return { busy: state.by };
      }
      reclaim(path);
      continue;
    }
    const held: Held = { label: options.label ?? "", since: new Date().toISOString(), holders: [{ pid: process.pid, started: startOf(process.pid) }] };
    const file = join(path, "held.json");
    writeFileSync(file, JSON.stringify(held));
    const addHolder = (pid: number) => {
      held.holders.push({ pid, started: startOf(pid) });
      writeFileSync(file, JSON.stringify(held));
    };
    return { slot: { index, release: () => rmSync(path, { recursive: true, force: true }), addHolder } };
  }
  return {};
}

/** Takes a free slot (mkdir is the lock), reclaiming those whose holders are dead. Returns no slot when all are held, and who holds them. */
export function tryAcquire(options: Options = {}): { slot?: Slot; blockers: Held[] } {
  const dir = options.dir ?? defaultDir();
  const total = options.slots ?? defaultSlots();
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    if (/^slot-\d+\.dead\./.test(name)) {
      rmSync(join(dir, name), { recursive: true, force: true });
    }
  }
  const blockers: Held[] = [];
  for (let index = 0; index < total; index++) {
    const got = takeOne(dir, index, options);
    if ("slot" in got) {
      return { slot: got.slot, blockers };
    }
    if (got.busy !== undefined) {
      blockers.push(got.busy);
    }
  }
  return { blockers };
}

const describe = (held: Held | undefined): string =>
  held === undefined ? "another job" : `${held.label || "a job"}, pid ${held.holders[0]?.pid}, since ${held.since.slice(11, 19)}Z`;

const waitingLine = (blockers: Held[]): string =>
  `heavy: waiting for a build slot (held by ${blockers.slice(0, 3).map(describe).join("; ")}${blockers.length > 3 ? "; ..." : ""})`;

/** Waits for a slot (no limit unless `timeoutMs`) and returns it. Prints "waiting for a build slot (held by ...)" once, then once a minute. */
export async function acquire(options: Options & { timeoutMs?: number } = {}): Promise<Slot> {
  const say = options.say ?? ((line: string) => console.error(line));
  const [first, most] = options.pollMs ?? [500, 5000];
  const start = Date.now();
  let delay = first;
  let told = -Infinity;
  for (;;) {
    const got = tryAcquire(options);
    if (got.slot !== undefined) {
      if (told > 0) {
        say(`heavy: got build slot ${got.slot.index} after ${Math.round((Date.now() - start) / 1000)}s`);
      }
      return got.slot;
    }
    if (options.timeoutMs !== undefined && Date.now() - start > options.timeoutMs) {
      throw new Error("no build slot came free in time");
    }
    if (Date.now() - told > 60_000) {
      told = Date.now();
      say(waitingLine(got.blockers));
    }
    await new Promise((done) => setTimeout(done, delay));
    delay = Math.min(most, Math.round(delay * 1.5));
  }
}

/** Runs `work` while holding a slot; inside a command that already holds one (`SYLO_HEAVY_HELD`), it just runs, so nesting cannot deadlock. */
export async function heavySlot<T>(label: string, work: () => Promise<T> | T, options: Options = {}): Promise<T> {
  if (process.env[HELD_ENV]) {
    return work();
  }
  const slot = await acquire({ ...options, label });
  process.env[HELD_ENV] = "1";
  try {
    return await work();
  } finally {
    delete process.env[HELD_ENV];
    slot.release();
  }
}

/** Runs a command under a slot with its terminal; resolves to its exit code. The command's pid is added to the slot's holders, so it keeps the slot if this wrapper is killed. */
export async function runHeavy(label: string, command: string[], options: Options = {}, spawnOptions: SpawnOptions = {}): Promise<number> {
  if (process.env[HELD_ENV]) {
    return await new Promise((done) =>
      spawn(command[0] as string, command.slice(1), { stdio: "inherit", ...spawnOptions }).on("close", (code) => done(code ?? 1)),
    );
  }
  const slot = await acquire({ ...options, label });
  return await new Promise<number>((done) => {
    const child = spawn(command[0] as string, command.slice(1), {
      stdio: "inherit",
      ...spawnOptions,
      env: { ...(spawnOptions.env ?? process.env), [HELD_ENV]: "1" },
    });
    if (child.pid !== undefined) {
      slot.addHolder(child.pid);
    }
    const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, forward(signal));
    }
    child.on("error", (error) => {
      console.error(`heavy: ${error.message}`);
      slot.release();
      done(127);
    });
    child.on("close", (code, signal) => {
      slot.release();
      done(code ?? (signal === undefined || signal === null ? 1 : 128));
    });
  });
}

/** `node tools/src/heavy-slots.ts run <label> -- <command...>` and `... status`. */
async function main(argv: string[]): Promise<number> {
  const [verb, ...rest] = argv;
  if (verb === "status") {
    const dir = defaultDir();
    const total = defaultSlots();
    let used = 0;
    for (let index = 0; index < total; index++) {
      const state = occupied(join(dir, `slot-${index}`));
      used += state.held ? 1 : 0;
      console.log(`slot ${index}: ${state.held ? describe(state.by) : "free"}`);
    }
    console.log(`${used} of ${total} in use`);
    return 0;
  }
  const split = rest.indexOf("--");
  if (verb !== "run" || split < 1 || split === rest.length - 1) {
    console.error("usage: heavy.sh run <label> -- <command...>   |   heavy.sh status");
    return 2;
  }
  return await runHeavy(rest.slice(0, split).join(" "), rest.slice(split + 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
