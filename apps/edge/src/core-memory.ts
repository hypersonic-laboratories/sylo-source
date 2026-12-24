// The crypto core's memory at the edge. Objects of one class share an isolate's 128 MB, and an instance's memory grows to about four times its
// largest call and never shrinks, so an instance that grew is replaced by a new one of the same module and options (`SyloCrypto.renew`), which
// starts small. One that holds keys is replaced at the idle tail (`SyloKeys.giveBackMemory`); one that holds nothing, right after the call.
import type { SyloCrypto } from "@sylo/crypto";

/** The memory past which an instance is replaced: what a call of about 1 MiB leaves it with. */
export const RENEW_ABOVE_BYTES = 4 * 1024 * 1024;

/** An instance for work that leaves nothing in it between calls, made at the first one. No handle may leave `call`: the next has a new instance. */
export class KeylessCore {
  readonly #make: () => SyloCrypto;
  #crypto: SyloCrypto | undefined;

  constructor(make: () => SyloCrypto) {
    this.#make = make;
  }

  /** The instance's memory now, 0 before the first call. */
  get memoryBytes(): number {
    return this.#crypto?.memoryBytes ?? 0;
  }

  call<T>(run: (crypto: SyloCrypto) => T): T {
    this.#crypto ??= this.#make();
    const crypto = this.#crypto;
    try {
      return run(crypto);
    } finally {
      if (crypto.memoryBytes > RENEW_ABOVE_BYTES) {
        this.#crypto = crypto.renew();
      }
    }
  }
}
