// What the bot remembers between polls, in one JSON file only it can read: per pull request the head it last looked at and what came of it, the audit it may reuse, and which
// merged pull requests already have their report on `main`. Content-free: numbers, SHAs, words and hashes. A lost file costs a re-check of the open pull requests, nothing more.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { AuditReport } from "../submit/audit.ts";

export type Status = "refused" | "unreadable" | "failed" | "needs-maintainer" | "clean" | "merged" | "queued" | "blocked" | "stale" | "capped" | "error";

export interface PrRecord {
  readonly head: string;
  readonly status: Status;
  /** Epoch milliseconds before which the head is not looked at again (queued and failed attempts). */
  readonly retryAt: number;
  readonly hashes?: Readonly<Record<string, string>>;
  readonly audit?: AuditReport | undefined;
  /** Errors in a row at this head. */
  readonly attempts?: number;
}

export interface State {
  prs: Record<string, PrRecord>;
  /** Merged pull requests whose report is on `main` (or that need none), the last 300. */
  finalised: number[];
  /** Merged pull requests waiting for the day's audit room: when to try again. */
  finalising: Record<string, number>;
  /** Failed attempts to write a merged pull request's report, for the backoff. */
  finaliseFailures: Record<string, number>;
}

export const emptyState = (): State => ({ prs: {}, finalised: [], finalising: {}, finaliseFailures: {} });

export interface Store {
  load(): State;
  save(state: State): void;
}

export const memoryStore = (): Store => {
  let held = emptyState();
  return {
    load: () => held,
    save: (state) => {
      held = structuredClone(state);
    },
  };
};

export const fileStore = (path: string): Store => ({
  load() {
    if (!existsSync(path)) {
      return emptyState();
    }
    const value = JSON.parse(readFileSync(path, "utf8")) as Partial<State>;
    return { prs: value.prs ?? {}, finalised: value.finalised ?? [], finalising: value.finalising ?? {}, finaliseFailures: value.finaliseFailures ?? {} };
  },
  save(state) {
    const trimmed = { ...state, finalised: state.finalised.slice(-300) };
    writeFileSync(`${path}.tmp`, JSON.stringify(trimmed), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  },
});
