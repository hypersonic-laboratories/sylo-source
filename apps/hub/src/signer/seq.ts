// What makes two signers never sign one `seq` (the hub spec, rule 18): the number is one above the higher of the signer's own counter and the live head's, one process per
// environment holds a lock while it signs, and no more than 12 heads an hour are signed for an environment.

import { existsSync, linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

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

/** The one lock of an environment: a file that appears whole (its owner's pid already in it, linked into place) only if it does not exist. A lock of a process that is gone is taken over; a live one is refused. */
export function acquire(file: string, pid: number = process.pid, isAlive: (pid: number) => boolean = alive): Lock | undefined {
  const mine = `${file}.${pid}.${process.hrtime.bigint()}`;
  writeFileSync(mine, `${pid}\n`, { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        linkSync(mine, file);
        return { release: () => void unlinkSync(file) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
        const seen = readHolder(file);
        if (seen === undefined || seen === "held" || isAlive(seen)) {
          return undefined;
        }
        // Gone holder: take over only if the file still names it, so a lock another process has just taken is not removed from under it.
        if (readHolder(file) === seen) {
          unlinkSync(file);
        }
      }
    }
    return undefined;
  } finally {
    unlinkSync(mine);
  }
}

/** The pid in a lock file; "held" for a file that is empty or unreadable, which is treated as someone else's, never as stale. */
function readHolder(file: string): number | "held" | undefined {
  try {
    const holder = Number(readFileSync(file, "utf8").trim());
    return Number.isInteger(holder) && holder > 0 ? holder : "held";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "held";
  }
}
