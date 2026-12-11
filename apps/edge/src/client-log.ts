// The devices' own diagnostic log on the edge (client protocol, rules 809 to 814): what a device sends with `client_log` is kept in the
// person's own object, each entry sealed under their keys, as from the device whose connection sent it. Never answered; never in the outbox,
// a log line, an error report, a trace or a model's context. A Sylo holding no keys keeps up to 100 entries in memory until it has them.
import type { ClientLogStore, KeptClientLog } from "@sylo/loop/client-log-store";
import type { ClientLogFrame } from "@sylo/protocol/client/client-log";
import { AuditBudget, type BudgetKv } from "./audit-budget.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The most entries a Sylo holding no keys keeps in memory (rule 809). */
export const MAX_PENDING_CLIENT_LOG = 100;
/** The person's devices are heard for 600 entries at once and 600 more each hour (rule 813). */
const HEARD = { burst: 600, perPeriod: 600, periodMs: 60 * 60_000, key: "client-log.budget" } as const;
const DEVICE = /^[A-Za-z0-9_-]{1,64}$/;

export interface ClientLogHost {
  readonly store: () => ClientLogStore;
  /** Whether the store can seal now: a plaintext Sylo always, a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly kv: BudgetKv;
  readonly now: () => number;
  /** Runs `write` after every write before it, as the object's other writes run. */
  readonly inOrder: (write: () => Promise<unknown>) => Promise<unknown>;
  readonly waitUntil: (work: Promise<unknown>) => void;
  /** Content-free: a name and counts. */
  readonly log: (event: "client_log.limited" | "client_log.dropped", fields: Readonly<Record<string, number>>) => void;
  readonly failed: (error: unknown) => void;
}

export class ClientLogDesk {
  readonly #host: ClientLogHost;
  readonly #budget: AuditBudget;
  readonly #pending: KeptClientLog[] = [];

  constructor(host: ClientLogHost) {
    this.#host = host;
    this.#budget = new AuditBudget(host.kv, HEARD);
  }

  /** A device's entries (rule 810): stamped with the device its connection proved and a time no later than now, then kept. */
  receive(frame: ClientLogFrame, device: string | undefined): void {
    const now = this.#host.now();
    // The oldest of a frame are heard first, as far as the budget goes: one write to storage for the frame, however many it refuses.
    const heard = this.#budget.takeUpTo(frame.entries.length, now);
    const kept: KeptClientLog[] = frame.entries.slice(0, heard).map((entry) => ({
      ...entry,
      // A time in the future would outlive the log's three days: the server's clock is the latest an entry can be at (rule 810).
      at: Math.min(entry.at, now),
      ...(device !== undefined && DEVICE.test(device) ? { device } : {}),
      app: frame.app,
    }));
    if (heard < frame.entries.length) {
      this.#host.log("client_log.limited", { unheard: frame.entries.length - heard });
    }
    this.#keep(kept);
  }

  /** The keys came: what waited for them is kept now. */
  flush(): void {
    this.#keep(this.#pending.splice(0));
  }

  #keep(entries: readonly KeptClientLog[]): void {
    if (entries.length === 0) {
      return;
    }
    if (!this.#host.ready()) {
      this.#hold(entries);
      return;
    }
    this.#host.waitUntil(
      this.#host
        .inOrder(() => this.#host.store().append(entries, this.#host.now()))
        .catch((error: unknown) => {
          if (error instanceof SealedStoreLocked) {
            this.#hold(entries);
          } else {
            this.#host.failed(error);
          }
        }),
    );
  }

  #hold(entries: readonly KeptClientLog[]): void {
    const room = MAX_PENDING_CLIENT_LOG - this.#pending.length;
    if (room > 0) {
      this.#pending.push(...entries.slice(0, room));
    }
    if (entries.length > room) {
      this.#host.log("client_log.dropped", { dropped: entries.length - Math.max(0, room) });
    }
  }
}
