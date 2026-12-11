// The person's messages while their computer is away (client protocol, rules 953 and 954): each one the computer hasn't acknowledged stays
// in the session's outbox and is resent through the next channel, and is also left once at the relay as a sealed mailbox item. This keeps,
// across connections, what became of each: put and waiting for the relay's answer; held by the relay, which clears it from the outbox of
// messages to leave there, and shows it as waiting for the computer; delivered, the computer took it, which clears that waiting line; or
// refused, with the code, after which it waits in the outbox for the next channel. Only ids and codes: the messages are the session's.
import type { Pending } from "@sylo/protocol/client/session";

/** What became of one message left at the relay. */
export type MailboxMark = "put" | "held" | "delivered" | { readonly refused: string };

export class Mailbox {
  readonly #marks = new Map<string, MailboxMark>();
  readonly #changed: () => void;

  constructor(changed: () => void = () => undefined) {
    this.#changed = changed;
  }

  /**
   * The messages of `pending` to leave at the relay now: the person's plain messages (a `send` with no attachments, which wait in the outbox
   * whole) that weren't left there before, in the order they were written.
   */
  outbox(pending: readonly Pending[]): readonly Pending[] {
    return pending.filter(({ frame }) => frame.type === "send" && frame.attachments === undefined && !this.#marks.has(frame.clientMessageId));
  }

  /** `clientMessageId` went to the relay as `mailbox_put`. */
  put(clientMessageId: string): void {
    this.#mark(clientMessageId, "put");
  }

  /** The relay holds it (`mailbox_held`): no longer sent to the relay, waiting for the computer. */
  held(clientMessageId: string): void {
    if (this.#marks.get(clientMessageId) !== "delivered") {
      this.#mark(clientMessageId, "held");
    }
  }

  /** The computer took it (`delivered`): the waiting line goes. */
  delivered(clientMessageId: string): void {
    this.#mark(clientMessageId, "delivered");
  }

  /** The relay or the computer refused it (`mailbox_refused`): it waits in the outbox for the next channel and isn't left at the relay again. */
  refused(clientMessageId: string, code: string): void {
    this.#mark(clientMessageId, { refused: code });
  }

  /** A connection ended before the relay answered: what was put and unanswered may be put again on the next. */
  unanswered(): void {
    let changed = false;
    for (const [id, mark] of this.#marks) {
      if (mark === "put") {
        this.#marks.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.#changed();
    }
  }

  /** Forgets every message no longer in `pending`: acknowledged through a channel, its place in the thread known. */
  settle(pending: readonly Pending[]): void {
    const ids = new Set(pending.map(({ frame }) => frame.clientMessageId));
    let changed = false;
    for (const id of this.#marks.keys()) {
      if (!ids.has(id)) {
        this.#marks.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.#changed();
    }
  }

  /** The messages shown as waiting for the computer ("Waiting for <the computer's name>"). */
  get waiting(): readonly string[] {
    return [...this.#marks].flatMap(([id, mark]) => (mark === "held" ? [id] : []));
  }

  /** The messages refused, with the code. */
  get refusals(): ReadonlyMap<string, string> {
    return new Map([...this.#marks].flatMap(([id, mark]) => (typeof mark === "object" ? [[id, mark.refused] as const] : [])));
  }

  mark(clientMessageId: string): MailboxMark | undefined {
    return this.#marks.get(clientMessageId);
  }

  #mark(clientMessageId: string, mark: MailboxMark): void {
    this.#marks.set(clientMessageId, mark);
    this.#changed();
  }
}
