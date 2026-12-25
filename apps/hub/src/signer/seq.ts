// What makes two signers never sign one `seq` (the hub spec, rule 18): the number is one above the higher of the signer's own counter and the live head's, one process per
// environment holds a lock while it signs, and no more than 12 heads an hour are signed for an environment.

import { existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

export const MAX_HEADS_PER_HOUR = 12;
const HOUR_MS = 3_600_000;

/** The `seq` the next head takes: above the signer's own counter and above the live head's, so a counter lost with the host never goes back under the live one. */
export const nextSeq = (input: { readonly recorded: number; readonly live: number }): number => Math.max(input.recorded, input.live) + 1;

export interface SignerState {
  readonly seq: number;
  /** When the heads of the last hour were signed (ms). */
  readonly signed: readonly number[];
}

export function readState(file: string): SignerState {
  if (!existsSync(file)) {
    return { seq: 0, signed: [] };
  }
  const value = JSON.parse(readFileSync(file, "utf8")) as { seq?: unknown; signed?: unknown };
  return { seq: Number(value.seq) || 0, signed: Array.isArray(value.signed) ? value.signed.map(Number) : [] };
}

/** Written in one step (mode 600) before the head leaves the process, so a stop after signing never lets the number be taken twice. */
export function writeState(file: string, state: SignerState): void {
  writeFileSync(`${file}.new`, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

/** Whether another head may be signed now, and the state with this signing added. */
export function admit(state: SignerState, now: number): { ok: boolean; kept: number[] } {
  const kept = state.signed.filter((at) => now - at < HOUR_MS);
  return { ok: kept.length < MAX_HEADS_PER_HOUR, kept };
}

export interface Lock {
  release(): void;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The lock files this process gave back and could not mark so (a full disk): they still name it, and it is alive. */
const givenBack = new Set<string>();

/**
 * The one lock of an environment: numbered files, `<file>` then `<file>.1`, `<file>.2` and on, each appearing whole with its owner's pid in it. The newest number is the
 * lock. It is taken by making the next number, which only one process can, once the newest is given back or its owner is gone; it is never removed, so a process that slept
 * between reading and taking finds a number above its own and gives way. Removing a stale file and making it again would let two in: the second removes the first one's.
 */
export function acquire(file: string, pid: number = process.pid, isAlive: (pid: number) => boolean = alive): Lock | undefined {
  const newest = newestOf(file);
  if (newest >= 0) {
    const last = numbered(file, newest);
    const holder = readHolder(last);
    if (holder === undefined || holder === "held" || (holder !== "free" && !(holder === pid && givenBack.has(last)) && isAlive(holder))) {
      return undefined;
    }
  }
  const taken = newest + 1;
  const own = numbered(file, taken);
  if (!place(file, own, pid)) {
    return undefined;
  }
  if (newestOf(file) !== taken) {
    rmSync(own, { force: true }); // whoever holds the newer number may have removed it already
    return undefined;
  }
  for (const number of numbersOf(file)) {
    if (number < taken) {
      rmSync(numbered(file, number), { force: true });
    }
  }
  return {
    release: () => {
      givenBack.add(own);
      const free = temporary(file, pid);
      writeFileSync(free, `${FREE}\n`, { mode: 0o600 });
      renameSync(free, own);
      givenBack.delete(own);
    },
  };
}

/** What a lock given back holds: a word, where an owner's is a number. */
const FREE = "free";

const numbered = (file: string, number: number): string => (number === 0 ? file : `${file}.${number}`);
const temporary = (file: string, pid: number): string => `${file}.${pid}.${process.hrtime.bigint()}`;

/** The numbers of the lock files there now. A temporary file has two parts after the name, so it is none of them. */
function numbersOf(file: string): number[] {
  const name = basename(file);
  return readdirSync(dirname(file)).flatMap((each) => {
    if (each === name) {
      return [0];
    }
    const rest = each.startsWith(`${name}.`) ? each.slice(name.length + 1) : "";
    return /^\d+$/u.test(rest) ? [Number(rest)] : [];
  });
}

const newestOf = (file: string): number => Math.max(-1, ...numbersOf(file));

/** Makes the lock file `own` with `pid` already in it, in one step; false when it is there already. */
function place(file: string, own: string, pid: number): boolean {
  const mine = temporary(file, pid);
  writeFileSync(mine, `${pid}\n`, { mode: 0o600 });
  try {
    linkSync(mine, own);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    return false;
  } finally {
    unlinkSync(mine);
  }
}

/** The pid in a lock file, or that it was given back; "held" for one that is empty or unreadable, which is treated as someone else's, never as stale. */
function readHolder(file: string): number | "free" | "held" | undefined {
  try {
    const text = readFileSync(file, "utf8").trim();
    const holder = Number(text);
    if (text === FREE) {
      return FREE;
    }
    return Number.isInteger(holder) && holder > 0 ? holder : "held";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "held";
  }
}
