// A sealer for tests that counts what it opens: one open stands for one decrypt of the crypto core, about 150 µs of a Durable Object's CPU
// each, so a test can hold a hot path of the sealed store to a budget of opens at a realistic size without paying for real crypto. Each seal
// appends 16 random bytes, as an AEAD's tag differs for every seal, so no two envelopes end alike and what tells one apart from another
// (`SealedPages`' marks, `SealedNotes`' memory) is tried as it is with real keys. Not a cipher: the bytes before the tail are the plaintext.

import { type RecordContext, type Resealed, SealedStoreLocked, type Sealer } from "./sealed-store.ts";

const TAIL = 16;

/** A sealer that counts its opens and seals, can be locked and unlocked, and tells its listeners when its keys change, as `SyloKeys` does. */
export class CountingSealer implements Sealer {
  /** Every open since the start, or since the last `reset`. */
  opens = 0;
  seals = 0;
  /** Whether keys are held now: one place, so every path reads what `lock` and `unlock` last set. */
  readonly #keys: { held: boolean } = { held: true };
  readonly #listeners = new Set<() => void>();

  get unlocked(): boolean {
    return this.#keys.held;
  }

  /** The keys go: nothing opens or seals until `unlock`, and every listener hears of it. */
  lock(): void {
    this.#keys.held = false;
    this.#changed();
  }

  /** Keys come again, and every listener hears of it. */
  unlock(): void {
    this.#keys.held = true;
    this.#changed();
  }

  onKeysChanged(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** How many opens `work` made. */
  counted(work: () => void): number {
    const before = this.opens;
    work();
    return this.opens - before;
  }

  /** How many opens `work` made, once it settles. */
  async countedAsync(work: () => Promise<unknown>): Promise<number> {
    const before = this.opens;
    await work();
    return this.opens - before;
  }

  seal(_ctx: RecordContext, plaintext: Uint8Array): Uint8Array {
    if (!this.#keys.held) {
      throw new SealedStoreLocked();
    }
    this.seals += 1;
    const envelope = new Uint8Array(plaintext.length + TAIL);
    envelope.set(plaintext);
    envelope.set(crypto.getRandomValues(new Uint8Array(TAIL)), plaintext.length);
    return envelope;
  }

  sealToWait(_ctx: RecordContext, plaintext: Uint8Array): Uint8Array {
    const envelope = new Uint8Array(plaintext.length + TAIL);
    envelope.set(plaintext);
    envelope.set(crypto.getRandomValues(new Uint8Array(TAIL)), plaintext.length);
    return envelope;
  }

  sealWaiting(_ctx: RecordContext, envelope: Uint8Array): Resealed {
    return this.#keys.held ? { ok: true, envelope } : { ok: false, code: "scope_not_granted" };
  }

  open(_ctx: RecordContext, envelope: Uint8Array): Uint8Array {
    if (!this.#keys.held) {
      throw new SealedStoreLocked();
    }
    this.opens += 1;
    return envelope.slice(0, envelope.length - TAIL);
  }

  #changed(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
