// How many audit events (client protocol, rule 654) the person's devices may tell their Sylo: a person's own vault actions come a few at a time and a
// bulk import a few hundred at once, but a flood beyond that is not heard, so a device can't push the real history out of the activity log
// (rule 682) by sending, or by connecting again. The budget is the account's, kept in the object's own storage, so it outlives a connection
// and the object's sleep. The devices' own diagnostic log (rule 813) is heard under a budget of the same kind, with its own size and key.

/** The account starts with `BURST` events it may hear at once, and gets `PER_DAY` back each day: wiping the log's 5,000 takes days of flooding. */
const BURST = 500;
const PER_DAY = 500;
const DAY_MS = 24 * 60 * 60_000;
const KEY = "audit.budget";

export interface BudgetKv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** A budget's size: how many it hears at once, how many it gets back each `periodMs`, and where it is kept. */
export interface BudgetShape {
  readonly burst: number;
  readonly perPeriod: number;
  readonly periodMs: number;
  readonly key: string;
}

const AUDIT_SHAPE = { burst: BURST, perPeriod: PER_DAY, periodMs: DAY_MS, key: KEY } as const satisfies BudgetShape;

interface Budget {
  readonly tokens: number;
  readonly at: number;
}

function read(value: unknown, now: number, burst: number): Budget {
  if (typeof value === "object" && value !== null && "tokens" in value && "at" in value) {
    const { tokens, at } = value;
    if (typeof tokens === "number" && typeof at === "number" && Number.isFinite(tokens) && Number.isFinite(at)) {
      return { tokens: Math.min(burst, Math.max(0, tokens)), at };
    }
  }
  return { tokens: burst, at: now };
}

export class AuditBudget {
  readonly #kv: BudgetKv;
  readonly #shape: BudgetShape;

  constructor(kv: BudgetKv, shape: BudgetShape = AUDIT_SHAPE) {
    this.#kv = kv;
    this.#shape = shape;
  }

  /** Whether one more event may be heard now; it uses a token of the budget when it may. */
  take(now: number): boolean {
    return this.takeUpTo(1, now) === 1;
  }

  /** How many of `count` may be heard now, the tokens they use taken at once: one write to storage, however many are refused. */
  takeUpTo(count: number, now: number): number {
    if (!Number.isFinite(now) || !Number.isInteger(count) || count < 1) {
      return 0;
    }
    const { burst, perPeriod, periodMs, key } = this.#shape;
    const before = read(this.#kv.get(key), now, burst);
    // A clock that went back refills nothing, and the budget never looks back past its last use.
    const at = Math.max(before.at, now);
    const tokens = Math.min(burst, before.tokens + ((at - before.at) / periodMs) * perPeriod);
    const granted = Math.min(count, Math.floor(tokens));
    this.#kv.put(key, { tokens: tokens - granted, at });
    return granted;
  }
}
