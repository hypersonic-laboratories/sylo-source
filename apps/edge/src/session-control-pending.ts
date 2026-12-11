// The messages the desk took as a stop or an interrupt (`RemoteDesk.controlFromChat`) and has not yet answered, kept in the object's own storage so that a restart or a throw
// never leaves a taken message acked and never answered (the commands spec, rule 176). Written in the step that keeps the message, before its acknowledgement; changed as each
// step finishes; deleted when the reply is said. Nothing here is content: ids and counts, the run's folder is read from the run when the reply is built.

import type { ControlOutcome, ControlPlan } from "./remote.ts";
import type { ControlStep } from "./session-control.ts";

/** What storage holds for a taken message. */
export interface PendingControl extends ControlPlan {
  /** The message's `seq`: the keys of its calls are made from it, so the same message is the same calls. */
  readonly seq: number;
  /** What the steps already made came to, in order. */
  readonly did: readonly ControlOutcome[];
  /** When the message was taken (ms): a host remembers a call's key for ten minutes, so past that an unfinished step is not called again but said not to have gone. */
  readonly at: number;
  /** How many times saying the reply failed: the entry is given up after a few, so one that can never be said does not stay for ever. */
  readonly tries: number;
}

/** The plan a kept message carries out again: what `RemoteDesk.controlFromChat` took, without the bookkeeping. */
export function planOf(pending: PendingControl): ControlPlan {
  return { chat: pending.chat, runs: pending.runs, steps: pending.steps, ...(pending.others === undefined ? {} : { others: pending.others }) };
}

const KEY = "pendingControls";
/** Far more than a person can have unanswered; the oldest go if something keeps them, since a reply that never comes is worse than one that is late. */
const MAX_PENDING = 32;
const OUTCOMES: readonly string[] = Object.freeze(["interrupted", "idle", "stopped", "ended", "unreached"]);
const STEPS: readonly string[] = Object.freeze(["interrupt", "stop"]);

/** The object's synchronous key-value storage, as `ctx.storage.kv` is. */
export interface PendingStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

export class PendingControls {
  readonly #kv: PendingStorage;

  constructor(kv: PendingStorage) {
    this.#kv = kv;
  }

  /** Keeps a taken message, in one synchronous step with whatever the caller does next. */
  keep(seq: number, plan: ControlPlan, at: number): void {
    const rest = this.all().filter((each) => each.seq !== seq);
    this.#kv.put(
      KEY,
      [
        ...rest,
        {
          seq,
          chat: plan.chat,
          runs: [...plan.runs],
          steps: [...plan.steps],
          ...(plan.others === undefined ? {} : { others: [...plan.others] }),
          did: [],
          at,
          tries: 0,
        },
      ].slice(-MAX_PENDING),
    );
  }

  /** Saying the reply failed: counted, and the count returned. */
  failed(seq: number): number {
    const tries = (this.of(seq)?.tries ?? 0) + 1;
    this.#kv.put(
      KEY,
      this.all().map((each) => (each.seq === seq ? { ...each, tries } : each)),
    );
    return tries;
  }

  /** Every message taken and not yet answered, oldest first. */
  all(): readonly PendingControl[] {
    const stored: unknown = this.#kv.get(KEY);
    return Array.isArray(stored) ? stored.flatMap((each) => readPending(each) ?? []) : [];
  }

  of(seq: number): PendingControl | undefined {
    return this.all().find((each) => each.seq === seq);
  }

  /** What the steps made so far came to, kept as each finishes. */
  did(seq: number, did: readonly ControlOutcome[]): void {
    this.#kv.put(
      KEY,
      this.all().map((each) => (each.seq === seq ? { ...each, did: [...did] } : each)),
    );
  }

  /** The reply is said (or given up): the message is no longer owed one. */
  clear(seq: number): void {
    this.#kv.put(
      KEY,
      this.all().filter((each) => each.seq !== seq),
    );
  }
}

function readPending(value: unknown): PendingControl | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { seq, chat, runs, steps, others, did, at, tries } = value as Record<string, unknown>;
  const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every((each) => typeof each === "string");
  if (typeof seq !== "number" || typeof chat !== "string" || !strings(runs) || !strings(steps) || !strings(did)) {
    return undefined;
  }
  if (!steps.every((step) => STEPS.includes(step)) || !did.every((outcome) => OUTCOMES.includes(outcome)) || runs.length < 1) {
    return undefined;
  }
  return {
    seq,
    chat,
    runs,
    steps: steps as ControlStep[],
    ...(strings(others) ? { others } : {}),
    did: did as ControlOutcome[],
    at: typeof at === "number" ? at : 0,
    tries: typeof tries === "number" ? tries : 0,
  };
}
