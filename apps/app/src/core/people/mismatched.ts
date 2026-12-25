// The contacts whose keys this device itself found not to be the ones it knew: a walk of their line from the pin it keeps ended at `contact_mismatch`
// (the people spec, rule 35.5; client protocol, rule 1112). The pin keeper says who they are, and their page says it to the person, whatever their Sylo
// holds of them so far. Nothing mends it but removing them and linking again, which gives a new pin.

export class Mismatched {
  #accounts: ReadonlySet<string> = new Set();
  readonly #listeners = new Set<() => void>();

  has(account: string): boolean {
    return this.#accounts.has(account);
  }

  /** All of them as they stand now, by account (b64u). */
  set(accounts: ReadonlySet<string>): void {
    const isSame = accounts.size === this.#accounts.size && [...accounts].every((account) => this.#accounts.has(account));
    this.#accounts = accounts;
    if (!isSame) {
      for (const listener of [...this.#listeners]) {
        listener();
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
