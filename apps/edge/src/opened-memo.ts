// What `SyloKeys.open` gave for the records it opened since the keys last changed, so a sync read again on every reconnect (the side threads,
// receipts, to-dos, reminders and sources, each opened whole each time) opens in the crypto core only what changed since. One per `SyloKeys`,
// in an instance field: never module scope, never written anywhere, dropped whole whenever keys come or go, and never answered from without
// the keys (`SyloKeys.open` checks the scope is held before it looks here).

/** A record's plaintext is kept only up to this size; a bigger one (a long page, a file's piece) is opened each time, as before. */
export const MEMO_ENTRY_BYTES = 64 * 1024;

/** All kept plaintexts and envelopes together: about the whole sync of a heavy account (1.35 MB of envelopes measured), with room. */
export const MEMO_TOTAL_BYTES = 8 * 1024 * 1024;

interface Entry {
  readonly envelope: Uint8Array;
  readonly plaintext: Uint8Array;
}

/**
 * Plaintexts by record address (scope, kind, id, version), each standing for exactly the envelope it was opened from: a hit compares every
 * byte of the envelope, so a record sealed again at the same address (a rolled-back write, a history read back) is opened again, never
 * answered with what the address held before. Least recently used goes first past `MEMO_TOTAL_BYTES`.
 */
export class OpenedMemo {
  readonly #entries = new Map<string, Entry>();
  #bytes = 0;

  /** The plaintext `envelope` opened to at `address`, as a copy the caller may change, or undefined. */
  get(address: string, envelope: Uint8Array): Uint8Array | undefined {
    const entry = this.#entries.get(address);
    if (entry === undefined || !sameBytes(entry.envelope, envelope)) {
      return undefined;
    }
    this.#entries.delete(address);
    this.#entries.set(address, entry);
    return entry.plaintext.slice();
  }

  /** Keeps what `envelope` opened to, both copied: a row's bytes may be a view the next read reuses. */
  put(address: string, envelope: Uint8Array, plaintext: Uint8Array): void {
    const size = envelope.byteLength + plaintext.byteLength;
    this.#drop(address);
    if (size > MEMO_ENTRY_BYTES) {
      return;
    }
    this.#entries.set(address, { envelope: envelope.slice(), plaintext: plaintext.slice() });
    this.#bytes += size;
    for (const [oldest] of this.#entries) {
      if (this.#bytes <= MEMO_TOTAL_BYTES) {
        break;
      }
      this.#drop(oldest);
    }
  }

  /** Drops everything: the keys it was opened under changed. */
  clear(): void {
    this.#entries.clear();
    this.#bytes = 0;
  }

  get size(): number {
    return this.#entries.size;
  }

  #drop(address: string): void {
    const entry = this.#entries.get(address);
    if (entry !== undefined) {
      this.#entries.delete(address);
      this.#bytes -= entry.envelope.byteLength + entry.plaintext.byteLength;
    }
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let index = 0; index < a.byteLength; index += 1) {
    if (a[index] !== b[index]) {
      return false;
    }
  }
  return true;
}
