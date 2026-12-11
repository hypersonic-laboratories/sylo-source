// The manuals one run has been given (docs/specs/commands/v1.md, rules 26 to 28). It belongs to one run and lives only in its memory: the loop
// makes one per run, never shares it with another run or person, and on resume either restores the run's checkpoint or starts a new one.

export class ManualsRead {
  readonly #read: Set<string>;

  /** `checkpoint` is what `checkpoint()` gave before a restart. */
  constructor(checkpoint: Iterable<string> = []) {
    this.#read = new Set(checkpoint);
  }

  has(namespace: string, action: string): boolean {
    return this.#read.has(key(namespace, action));
  }

  add(namespace: string, action: string): void {
    this.#read.add(key(namespace, action));
  }

  /** Whether this run was given the list of `namespace`'s actions with their usage, by `sylo help <namespace>` or an `unknown_action` refusal. */
  hasList(namespace: string): boolean {
    return this.#read.has(key(namespace, ""));
  }

  addList(namespace: string): void {
    this.#read.add(key(namespace, ""));
  }

  /**
   * Notes that a command found `provider` (an app's id, or `email`) not connected when the person asked for its data, so the reply that answers them
   * ends with that app's Connect card, written by the loop itself (client protocol, rule 291). Kept with the manuals, so it lasts as long as the run
   * does and is saved with it: the id of an app, never a word of the person's.
   */
  owe(provider: string): void {
    this.#read.add(key(OWED, provider));
  }

  /** The apps the run owes the person a Connect card for, in the order they were found. */
  owed(): string[] {
    return [...this.#read].filter((entry) => entry.startsWith(`${OWED} `)).map((entry) => entry.slice(OWED.length + 1));
  }

  /** The actions read so far, as `<namespace> <action>`, sorted (a namespace's list as `<namespace> `): catalogue names only, nothing about the person. */
  checkpoint(): string[] {
    return [...this.#read].sort();
  }
}

/** The namespace the cards the run owes are kept under: not a command's, so no manual is ever read as it. */
const OWED = "connect-owed";

function key(namespace: string, action: string): string {
  return `${namespace} ${action}`;
}
