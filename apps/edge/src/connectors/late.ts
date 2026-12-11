// What a command that needed the person's phone to open their connected accounts, and was told at once that it did, comes back to once the phone
// answers (the commands spec, rule 45): the conversation hears it as an outcome, as an approval card's is heard, and the model runs again what the
// person still wants. Kept in memory only, holding the names of the namespaces and nothing the person said or any account held: a restart forgets it.
import type { OutcomeInbox, TurnOutcome } from "@sylo/loop/turns";

/** The most namespaces one outcome names. */
const MOST_NAMED = 6;

/** How the conversation is told the phone answered, in our words. */
export function phoneBackText(namespaces: readonly string[]): string {
  const named = namespaces
    .slice(0, MOST_NAMED)
    .map((namespace) => `sylo ${namespace}`)
    .join(", ");
  return [
    "Their phone has answered, and their connected accounts are open now.",
    `These commands could not open them when you ran them, and did nothing: ${named}.`,
    "Run again what they still want, and tell them what you find in a line. If you have already answered it, or they have moved on, say nothing.",
  ].join("\n");
}

export class LateAccess {
  readonly #now: () => number;
  /** The namespaces whose commands were answered that the phone was needed, since the last time it answered. */
  readonly #waiting = new Set<string>();
  /** The namespaces the outcome waiting to be taken names. */
  readonly #named = new Set<string>();
  #told: TurnOutcome | undefined;
  #next = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** A command of `namespace` was answered that the phone is needed. */
  waited(namespace: string): void {
    this.#waiting.add(namespace);
  }

  /** Whether any command is waiting on the phone. */
  get waiting(): boolean {
    return this.#waiting.size > 0;
  }

  /** The phone answered: what waited on it is told to the conversation. True when there was something to tell. */
  opened(): boolean {
    if (this.#waiting.size === 0) {
      return false;
    }
    for (const namespace of this.#waiting) {
      this.#named.add(namespace);
    }
    this.#waiting.clear();
    this.#tell();
    return true;
  }

  /** A command of `namespace` opened the accounts itself, after it was answered that the phone was needed: there is nothing to tell of it. */
  served(namespace: string): void {
    this.#waiting.delete(namespace);
    if (this.#named.delete(namespace)) {
      this.#tell();
    }
  }

  /** Nothing is told: the person said no on their phone, or the wait lapsed. */
  drop(): void {
    this.#waiting.clear();
    this.#named.clear();
    this.#told = undefined;
  }

  /** The outcome as the namespaces it names say, or none when it names none. */
  #tell(): void {
    if (this.#named.size === 0) {
      this.#told = undefined;
      return;
    }
    this.#next += 1;
    this.#told = { id: this.#next, text: phoneBackText([...this.#named]), at: this.#now() };
  }

  /** The turns' inbox. */
  readonly outcomes: OutcomeInbox = {
    pending: async () => (this.#told === undefined ? [] : [this.#told]),
    consume: async (ids) => {
      if (this.#told !== undefined && ids.includes(this.#told.id)) {
        this.#told = undefined;
        this.#named.clear();
      }
    },
  };
}
