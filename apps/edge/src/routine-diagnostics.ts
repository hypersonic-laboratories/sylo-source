// What a routine's occurrences came to, kept as codes and times alone so the team can read why one did not run (client protocol, rules 649 to 654, the
// diagnostic read). Nothing a person wrote or read is here: a routine's opaque id, a code, a count and a time.

/** Where each routine's record is kept: `routine.diag.<routine>`. */
export const DIAG_PREFIX = "routine.diag.";
/** How many of a routine's latest outcomes are kept. */
export const DIAG_OUTCOMES = 5;
/** Where the runs a person has not read are counted: `routine.unseen.<routine>`. */
export const UNSEEN_PREFIX = "routine.unseen.";
const unseenCount = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0);
/** The most routines one read lists. */
const DIAG_ROUTINES = 32;

interface KvLike {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
  list(options?: { prefix?: string; limit?: number }): Iterable<[string, unknown]>;
}

export interface RoutineOutcome {
  readonly code: string;
  readonly at: number;
}

interface Held {
  readonly outcomes: readonly RoutineOutcome[];
  readonly retry?: { readonly why: string; readonly tries: number; readonly at: number };
  readonly edgeFailures?: number;
}

/** One routine as the diagnostic read tells it. */
export interface RoutineDiagnostic {
  readonly routine: string;
  /** The last outcome code (`ran`, `unseen`, `failed`, ...) and when. */
  readonly lastCode?: string;
  readonly lastAt?: number;
  /** The row's `last_retry` and `tries` as last written, and when; and the edge failures counted for the occurrence. */
  readonly lastRetry?: string;
  readonly tries?: number;
  readonly retryAt?: number;
  readonly edgeFailures: number;
  /** Runs that said something nobody read, which hold a routine at `ROUTINE_UNSEEN_LIMIT` outside the lab mode. */
  readonly unseen: number;
  readonly outcomes: readonly RoutineOutcome[];
}

function recordOf(value: unknown): Held {
  if (typeof value !== "object" || value === null) {
    return { outcomes: [] };
  }
  const held = value as Partial<Held>;
  return {
    outcomes: Array.isArray(held.outcomes)
      ? held.outcomes.filter((each): each is RoutineOutcome => typeof each?.code === "string" && typeof each.at === "number")
      : [],
    ...(held.retry === undefined ? {} : { retry: held.retry }),
    ...(typeof held.edgeFailures === "number" ? { edgeFailures: held.edgeFailures } : {}),
  };
}

/** An occurrence ended, or a run did: its code and time join the routine's latest five. */
export function noteOutcome(kv: KvLike, routine: string, code: string, at: number): void {
  const held = recordOf(kv.get(`${DIAG_PREFIX}${routine}`));
  kv.put(`${DIAG_PREFIX}${routine}`, { ...held, outcomes: [...held.outcomes, { code, at }].slice(-DIAG_OUTCOMES) });
}

/** An occurrence waits to be asked again: why, the tries so far and when. */
export function noteRetry(kv: KvLike, routine: string, why: string, tries: number, at: number): void {
  const held = recordOf(kv.get(`${DIAG_PREFIX}${routine}`));
  kv.put(`${DIAG_PREFIX}${routine}`, { ...held, retry: { why, tries, at } });
}

/** Failures of ours counted against the occurrence in hand. */
export function noteEdgeFailures(kv: KvLike, routine: string, failures: number): void {
  const held = recordOf(kv.get(`${DIAG_PREFIX}${routine}`));
  kv.put(`${DIAG_PREFIX}${routine}`, { ...held, edgeFailures: failures });
}

/** A routine was forgotten. */
export function forgetDiagnostic(kv: KvLike, routine: string): void {
  kv.delete(`${DIAG_PREFIX}${routine}`);
}

/**
 * The routines' diagnostics for a read: the record kept, beside the live row's `last_retry`, `tries` and `edge_failures` where an occurrence is waiting
 * (a row is gone once its occurrence ends), and the unseen count. `rows` is empty where the object has no routine table.
 */
export function readDiagnostics(
  kv: KvLike,
  rows: readonly { readonly routine: string; readonly tries: number; readonly last_retry: string | null; readonly edge_failures: number }[],
): RoutineDiagnostic[] {
  const ids = new Set<string>(rows.map((row) => row.routine));
  // A routine with nothing recorded yet is still listed by what is counted against it, so a read never answers empty for a routine that has been silent.
  for (const prefix of [DIAG_PREFIX, UNSEEN_PREFIX]) {
    for (const [key] of kv.list({ prefix, limit: DIAG_ROUTINES })) {
      ids.add(key.slice(prefix.length));
    }
  }
  return [...ids].slice(0, DIAG_ROUTINES).map((routine) => {
    const held = recordOf(kv.get(`${DIAG_PREFIX}${routine}`));
    const row = rows.find((each) => each.routine === routine);
    const last = held.outcomes.at(-1);
    const tries = row?.tries ?? held.retry?.tries;
    const lastRetry = row?.last_retry ?? held.retry?.why;
    return {
      routine,
      ...(last === undefined ? {} : { lastCode: last.code, lastAt: last.at }),
      ...(lastRetry === undefined || lastRetry === null ? {} : { lastRetry }),
      ...(tries === undefined ? {} : { tries }),
      ...(held.retry === undefined ? {} : { retryAt: held.retry.at }),
      edgeFailures: row?.edge_failures ?? held.edgeFailures ?? 0,
      unseen: unseenCount(kv.get(`${UNSEEN_PREFIX}${routine}`)),
      outcomes: held.outcomes,
    };
  });
}
