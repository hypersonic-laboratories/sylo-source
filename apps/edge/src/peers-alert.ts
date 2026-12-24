// The alert for another person's item (the people spec, rule 46; the backend API spec, rule 111): "Someone sent you something", asked of the backend by its kind
// alone. It is asked at the end of a window, never within a put, so neither the answer to the sender nor its timing says whether there is one, and it is
// not the notifier's (./notifier.ts): an open connection, the gap between asks and the hour's limit don't hold it back, and it counts toward none of them.
import { errorName, type Log } from "./log.ts";

/** What came within this long of the first item asks once. */
export const ALERT_WINDOW_MS = 2000;

export interface PeopleAlertHost {
  /** Asks the backend for one notification of the kind `people`. */
  ask(): Promise<{ readonly ok: boolean; readonly code?: string }>;
  /** Keeps the object awake until `work` ends. */
  keepAlive(work: Promise<void>): void;
  readonly log: Log;
  readonly wait: (ms: number) => Promise<void>;
}

export class PeopleAlert {
  readonly #host: PeopleAlertHost;
  /** The windows open now: one for the items that ask for an alert, and one for those that don't. */
  readonly #open = new Set<boolean>();

  constructor(host: PeopleAlertHost) {
    this.#host = host;
  }

  /** A new item was taken from a sender. One that asks for no alert opens a window too, so that the same work follows every put. */
  taken(due: boolean): void {
    if (this.#open.has(due)) {
      return;
    }
    this.#open.add(due);
    this.#host.keepAlive(this.#ends(due));
  }

  async #ends(due: boolean): Promise<void> {
    await this.#host.wait(ALERT_WINDOW_MS);
    this.#open.delete(due);
    if (!due) {
      return;
    }
    // An ask the backend didn't take is not made again.
    const answer = await this.#host.ask().catch((error: unknown) => ({ ok: false, code: errorName(error) }));
    this.#host.log("peers.alert", answer.ok ? { ok: true } : { ok: false, code: answer.code });
  }
}
