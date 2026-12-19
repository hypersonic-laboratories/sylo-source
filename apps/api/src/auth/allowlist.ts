// Who may sign in to a standalone server: the addresses its configuration lists (`ALLOWED_EMAILS`), and nobody else (backend API spec, rule 228).
// It decides who the person is, once, at sign-in, where identity is decided, and limits nothing their Sylo does. An address not on the list is
// answered as a listed one is: its ask is counted as any ask is, nothing is kept or sent for it, and its challenge ends and burns as a row does.
import { createCipheriv, createDecipheriv, type KeyObject, randomInt } from "node:crypto";
import type pg from "pg";
import type { Standalone } from "../config.ts";
import type { Logger } from "../log.ts";
import { CODE_MINUTES } from "../mail/templates.ts";
import { MAX_ATTEMPTS } from "./email-codes.ts";
import { OPEN_SEND_LIMITS, SOURCES_HELD } from "./open-send-limits.ts";
import { endUnlistedSessions } from "./sessions.ts";

const CODE_MS = CODE_MINUTES * 60_000;
/** A challenge's length, a real one's (`email-codes.ts`). */
const CHALLENGE_BYTES = 16;
const COUNTER_SPAN = 0x1_0000;

// An unlisted address's challenge is one AES-256 block, the block cipher alone (ECB over one block is the pseudorandom permutation itself), so to
// anyone without the key it reads as the 16 random bytes a real challenge is. Its plaintext: bytes 0 to 5 the millisecond it was made, big-endian
// (good to the year 10889); 6 and 7 this list's count of the challenges it made, from a random start, so two made in one millisecond differ; 8 to 15
// zero. Only a block that decrypts to those 8 zero bytes is one: a real challenge, or any other 16 bytes, does with odds of 1 in 2^64.
const ZERO_FROM = 8;

/**
 * The unlisted challenges whose wrong tries are held at once, until each one's code would have expired. Past it the one first tried is dropped and
 * reads as untried: to push one out an asker must make and try this many others within its 10 minutes, as many asks as `SOURCES_HELD` sources have in
 * an hour, past which the source count no longer holds them anyway.
 */
export const UNLISTED_TRIES_HELD = SOURCES_HELD * OPEN_SEND_LIMITS.sourceHour;

/**
 * The listed addresses as the start, the renewal and a pairing's approval and claim check them (`sessions.ts`), or undefined where the deployment has no
 * list: every deployment but a standalone server.
 */
export function listedAddresses(standalone: Pick<Standalone, "allowedEmails"> | undefined): readonly string[] | undefined {
  return standalone === undefined ? undefined : [...standalone.allowedEmails];
}

/**
 * A backend's start, before it serves, where its deployment has a list: every live session of a user the list doesn't hold ends as a renewal ends one, and
 * one content-free line counts them. The list changes only at a start, so this is where a person taken off it is shut out: every app request after it asks
 * for a live session (rule 18). Where there is no list the database is asked nothing.
 */
export async function endUnlistedAtStart(
  db: Pick<pg.Pool, "query">,
  standalone: Pick<Standalone, "allowedEmails"> | undefined,
  now: number,
  log: Pick<Logger, "event">,
): Promise<void> {
  const allowed = listedAddresses(standalone);
  if (allowed !== undefined) {
    log.event("auth.unlisted_ended", { sessions: await endUnlistedSessions(db, now, allowed) });
  }
}

/** One unlisted challenge's wrong tries, and when a row made with it would expire. */
interface Tries {
  readonly expires: number;
  wrong: number;
}

export class SignInList {
  readonly #addresses: ReadonlySet<string>;
  readonly #key: KeyObject;
  #made = randomInt(0, COUNTER_SPAN);
  // In memory alone, as nothing is kept for an unlisted address: a restart forgets the tries, though not the challenge, which its key outlives.
  readonly #tries = new Map<string, Tries>();

  constructor(standalone: Pick<Standalone, "allowedEmails" | "unlistedKey">) {
    this.#addresses = standalone.allowedEmails;
    this.#key = standalone.unlistedKey;
  }

  /** Whether `email`, as sign-in normalizes it, may sign in. */
  allows(email: string): boolean {
    return this.#addresses.has(email);
  }

  /** A challenge for an address not on the list, made at `now` (a whole millisecond): 16 bytes no reader tells from a real one, kept nowhere. */
  unlistedChallenge(now: number): Uint8Array {
    const block = Buffer.alloc(CHALLENGE_BYTES);
    block.writeUIntBE(now, 0, 6);
    block.writeUInt16BE(this.#made, 6);
    this.#made = (this.#made + 1) % COUNTER_SPAN;
    const cipher = createCipheriv("aes-256-ecb", this.#key, null).setAutoPadding(false);
    return Buffer.concat([cipher.update(block), cipher.final()]);
  }

  /**
   * The answer to a wrong code for `challenge` when it is one `unlistedChallenge` made, under this key at any start; undefined for any other 16 bytes.
   * It answers as a row does (`email-codes.ts`): `wrong_code` until the millisecond its row would expire (`expires <= now` ends both, whichever way the
   * clock moved), its `MAX_ATTEMPTS`th wrong code burning it, then `code_expired`. Decided with no wait in it, so two tries at once count as two.
   */
  unlistedTry(challenge: Uint8Array, now: number): "wrong_code" | "code_expired" | undefined {
    const made = this.#madeAt(challenge);
    if (made === undefined) {
      return undefined;
    }
    const id = Buffer.from(challenge).toString("base64url");
    const expires = made + CODE_MS;
    if (expires <= now) {
      this.#tries.delete(id);
      return "code_expired";
    }
    const tries = this.#tries.get(id) ?? this.#hold(id, expires, now);
    if (tries.wrong >= MAX_ATTEMPTS) {
      return "code_expired";
    }
    tries.wrong += 1;
    return "wrong_code";
  }

  /** How many unlisted challenges' tries are held now. */
  get triesHeld(): number {
    return this.#tries.size;
  }

  #madeAt(challenge: Uint8Array): number | undefined {
    if (challenge.length !== CHALLENGE_BYTES) {
      return undefined;
    }
    const decipher = createDecipheriv("aes-256-ecb", this.#key, null).setAutoPadding(false);
    const block = Buffer.concat([decipher.update(challenge), decipher.final()]);
    return block.subarray(ZERO_FROM).every((byte) => byte === 0) ? block.readUIntBE(0, 6) : undefined;
  }

  // From the front, which a Map keeps in the order first tried: expired ones go, and the first live one too while the map is full.
  #hold(id: string, expires: number, now: number): Tries {
    for (const [first, held] of this.#tries) {
      if (held.expires > now && this.#tries.size < UNLISTED_TRIES_HELD) {
        break;
      }
      this.#tries.delete(first);
    }
    const tries: Tries = { expires, wrong: 0 };
    this.#tries.set(id, tries);
    return tries;
  }
}
