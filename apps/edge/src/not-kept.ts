// How many times your Sylo took a person's message and could not keep it, by its `clientMessageId`: what decides whether the connection is closed for the client
// to resend it at once or the message is answered `not_kept` (client protocol, rule 17, `notKeptAnswer`). An instance field of the person's object, holding ids only.

/** The most ids held: a message that fails is resent within a second or two of its close, long before that many others fail. */
export const NOT_KEPT_IDS = 32;

export class NotKept {
  readonly #times = new Map<string, number>();

  /** One more failure to keep `clientMessageId`; returns how many it has had, counting this one. The oldest ids go past `NOT_KEPT_IDS`. */
  failed(clientMessageId: string): number {
    const times = (this.#times.get(clientMessageId) ?? 0) + 1;
    this.#times.delete(clientMessageId);
    this.#times.set(clientMessageId, times);
    for (const oldest of this.#times.keys()) {
      if (this.#times.size <= NOT_KEPT_IDS) {
        break;
      }
      this.#times.delete(oldest);
    }
    return times;
  }
}
