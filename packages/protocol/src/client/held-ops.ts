// The ops a held list sent and not yet had answered, for those whose Sylo dozed: an op answered `no_keys` is kept, and sent once more when keys may
// have come, so the person never sees an error for a Sylo that only needed a session. Each op ends as asked however often it is sent (rule 333).

/** How long an op waits for keys before it is told as refused: a session comes in moments or not at all, and the screen has let go by then. */
const KEYS_WAIT_MS = 30_000;

interface Held {
  readonly wire: string;
  /** How many sessions the connection had sent when this op went: one signed after it is ahead of a second send in the server's order. */
  readonly sessions: number;
  /** When it was answered `no_keys` and began to wait, or undefined while it is not waiting. */
  waitingSince: number | undefined;
  again: boolean;
}

/** What an answer made of an op: it is over (`told`), it waits for keys (`wait`), or it goes again at once (`again`, with the wire). */
export type Answered = { readonly kind: "unknown" | "told" | "wait" } | { readonly kind: "again"; readonly wire: string };

/** What a screen's ops are held as: the wire each went as, and whether it waits for keys, or has gone again for want of them. */
export class HeldOps {
  readonly #ops = new Map<string, Held>();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  get ids(): ReadonlySet<string> {
    return new Set(this.#ops.keys());
  }

  has(opId: string): boolean {
    return this.#ops.has(opId);
  }

  /** `sessions` is how many the connection has sent, counted after any it signed for this op. */
  add(opId: string, wire: string, sessions: number): void {
    this.#ops.set(opId, { wire, sessions, waitingSince: undefined, again: false });
  }

  /**
   * The op's answer came. One answered `no_keys` that has not gone again is kept: it goes again at once when a session was signed after it was
   * sent (the server's `rekey` came first, and its keys are by now opened or on their way), else it waits for the next session or wake.
   */
  answered(opId: string, code: string | undefined, sessions: number): Answered {
    const op = this.#ops.get(opId);
    if (op === undefined) {
      return { kind: "unknown" };
    }
    if (code !== "no_keys" || op.again) {
      this.#ops.delete(opId);
      return { kind: "told" };
    }
    if (sessions > op.sessions) {
      op.again = true;
      return { kind: "again", wire: op.wire };
    }
    op.waitingSince = this.#now();
    return { kind: "wait" };
  }

  /** Keys may have come: the wires of the ops that waited for them, each now sent its once more. */
  resend(): string[] {
    const wires: string[] = [];
    for (const op of this.#ops.values()) {
      if (op.waitingSince !== undefined) {
        op.waitingSince = undefined;
        op.again = true;
        wires.push(op.wire);
      }
    }
    return wires;
  }

  /** The ids of the ops that have waited for keys too long, no longer held: told as refused, so none goes later that the screen let go of. */
  lapsed(): string[] {
    const now = this.#now();
    const ids: string[] = [];
    for (const [opId, op] of this.#ops) {
      if (op.waitingSince !== undefined && now - op.waitingSince >= KEYS_WAIT_MS) {
        this.#ops.delete(opId);
        ids.push(opId);
      }
    }
    return ids;
  }

  /** The ids of the ops held, for the caller to tell them over, and none held after. */
  drain(): string[] {
    const ids = [...this.#ops.keys()];
    this.#ops.clear();
    return ids;
  }
}
