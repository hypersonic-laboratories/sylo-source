// Who may sign in to a standalone server: the addresses its configuration lists (`ALLOWED_EMAILS`), and nobody else (backend API spec, rule 228).
// It decides who the person is, once, at sign-in, where identity is decided, and limits nothing their Sylo does. An address not on the list is
// answered as a listed one is, with nothing kept, sent or counted for it, so an answer never tells a stranger who is listed.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Standalone } from "../config.ts";
import { CODE_MINUTES } from "../mail/templates.ts";

const MINUTE_MS = 60_000;
/** A challenge's length, a real one's (`email-codes.ts`): its random part, then the tag that marks an unlisted address's. */
const CHALLENGE_BYTES = 16;
const RANDOM_BYTES = 10;

export class SignInList {
  readonly #addresses: ReadonlySet<string>;
  // This process's alone and gone at its next start, so an unlisted address's challenge made before a restart reads as an expired one.
  readonly #key = randomBytes(32);

  constructor(standalone: Standalone) {
    this.#addresses = standalone.allowedEmails;
  }

  /** Whether `email`, as sign-in normalizes it, may sign in. */
  allows(email: string): boolean {
    return this.#addresses.has(email);
  }

  /** The listed addresses, for the renewal's check. */
  get addresses(): readonly string[] {
    return [...this.#addresses];
  }

  /**
   * A challenge for an address not on the list: 16 bytes no reader tells from a real one, kept nowhere. The last 6 tag the first 10 with the
   * minute it was made, under this process's key, so `isUnlisted` knows it for the code's lifetime after.
   */
  unlistedChallenge(now: number): Uint8Array {
    const random = randomBytes(RANDOM_BYTES);
    return Buffer.concat([random, this.#tag(random, Math.floor(now / MINUTE_MS))]);
  }

  /** Whether `challenge` is one `unlistedChallenge` made within the code's lifetime, to the minute: a code tried for it is refused as a wrong one is. */
  isUnlisted(challenge: Uint8Array, now: number): boolean {
    if (challenge.length !== CHALLENGE_BYTES) {
      return false;
    }
    const random = challenge.subarray(0, RANDOM_BYTES);
    const tag = challenge.subarray(RANDOM_BYTES);
    const minute = Math.floor(now / MINUTE_MS);
    let found = false;
    for (let made = minute - CODE_MINUTES; made <= minute; made += 1) {
      found = timingSafeEqual(this.#tag(random, made), tag) || found;
    }
    return found;
  }

  #tag(random: Uint8Array, minute: number): Buffer {
    return createHmac("sha256", this.#key)
      .update(random)
      .update(String(minute))
      .digest()
      .subarray(0, CHALLENGE_BYTES - RANDOM_BYTES);
  }
}
