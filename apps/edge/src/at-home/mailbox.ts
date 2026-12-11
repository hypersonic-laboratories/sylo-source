// What the relay's mailbox hands the runtime once its tunnel opens (docs/specs/home/v1.md, rules 21 to 23; client protocol, rules 953 to
// 955): a message a device left while the computer was away, sealed with no secret to the `conversation` scope, beside a one-turn intent for
// the activation of the ticket the device last saw and the scope keys that intent releases, sealed to that activation.
//
// The relay keeps each item until the runtime's receipt, and the runtime gives that receipt (`mailbox_ack`) only once it has stored the
// message as the device's, as rule 23 says. So nothing of an item is ever in the runtime's storage, and no package carries one: an item
// waiting here (for a device's session, or for the turn that answers it) lives in this instance's memory alone, and a restart, a restore or a
// move leaves it at the relay, which sends it again on the next tunnel. The one-turn intents spent are kept here too, for the activation
// they were for: a new start of the runtime has a new activation, which no earlier intent opens (crypto objects spec, rule 277).
//
// From the home spec's 1.11, an item no key opens and whose intent opens nothing for this activation goes back to the relay as `stale_intent`,
// which moves it aside: it comes again marked `aside`, and only then is it held here for a device's session, so it never holds back newer ones.

import type { SyloKeys } from "../sylo-keys.ts";

/** A held item's members, as `mailbox_item` carries them. */
export interface HeldItem {
  readonly clientMessageId: string;
  readonly at: number;
  readonly item: Uint8Array;
  readonly intent: Uint8Array;
  readonly keys: Uint8Array;
  /** Sent by the relay as an item moved aside (rule 23): held for a device's session, never sent back as `stale_intent`. */
  readonly aside?: true;
}

/** The most items held at once: the relay sends at most 16 without an answer in each of its two lines, so this holds what one tunnel can bring (rule 23). */
export const MAX_HELD = 64;

export class HeldMail {
  readonly #keys: SyloKeys;
  readonly #held = new Map<string, HeldItem>();
  readonly #spent: Uint8Array[] = [];

  constructor(keys: SyloKeys) {
    this.#keys = keys;
  }

  /** Takes an item to answer (rule 23), or the refusal's code for one the runtime won't take. The same message again changes nothing. */
  take(item: HeldItem): "taken" | "invalid_item" | "wrong_account" {
    const intent = this.#keys.intentMembers(item.intent);
    if (!intent.ok || item.item.length === 0 || item.keys.length === 0) {
      return "invalid_item";
    }
    const account = intent.object.account;
    if (!(account instanceof Uint8Array) || !sameBytes(account, this.#keys.account)) {
      return "wrong_account";
    }
    if (!this.#held.has(item.clientMessageId) && this.#held.size >= MAX_HELD) {
      return "invalid_item";
    }
    this.#held.set(item.clientMessageId, item);
    return "taken";
  }

  /** The items held, oldest first. */
  held(): HeldItem[] {
    return [...this.#held.values()].sort((a, b) => a.at - b.at || (a.clientMessageId < b.clientMessageId ? -1 : 1));
  }

  /** Forgets an item once its receipt went to the relay. */
  forget(clientMessageId: string): void {
    this.#held.delete(clientMessageId);
  }

  /** The tunnel closed: what waited stays at the relay, which sends it again. */
  clear(): void {
    this.#held.clear();
  }

  /** The one-turn intents spent in this activation, by id, which open nothing again (crypto objects spec, rule 277). */
  spent(): readonly Uint8Array[] {
    return this.#spent;
  }

  /** Marks a one-turn intent spent, before its keys are used: a second item under it opens nothing again. */
  spend(id: Uint8Array): void {
    this.#spent.push(id.slice());
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
