// The key-release Worker's recipient this build seals deposits to (key release spec, rules 4 and 5): the newest generation of the key set
// `@sylo/protocol/keyrelease/key-set` gives the build's environment, staging's and production's built in and local's from this build's own
// configuration. Builds carry the set; nothing fetches it.
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import { keySetFor, newest } from "@sylo/protocol/keyrelease/key-set";
import type { Environment } from "../config/endpoints.ts";

/**
 * The recipient deposits are sealed to, or undefined where the build carries no key set yet, or one it can't start with (rule 4): routines
 * are then signed without a deposit. `local` is a local build's key set, rule 4's text form.
 */
export function depositRecipient(env: Environment, local: string | undefined): Uint8Array | undefined {
  try {
    const set = keySetFor(env, env === "local" ? local : undefined);
    return set === undefined ? undefined : newest(set).recipient;
  } catch {
    return undefined;
  }
}

/**
 * The key-release Worker's lock key, which a Locked password request is sealed to (key release spec, rule 73): the newest generation's, or undefined where the
 * build's key set has none (staging's until an operator makes a generation with one), when Locked offers no password.
 */
export function lockRecipient(env: Environment, local: string | undefined): Uint8Array | undefined {
  try {
    const set = keySetFor(env, env === "local" ? local : undefined);
    return set === undefined ? undefined : newest(set).lock;
  } catch {
    return undefined;
  }
}

/** The key set receipts are checked with (rule 5), or undefined where the build carries none, or one it can't start with. */
export function receiptKeySet(env: Environment, local: string | undefined): KeySet | undefined {
  try {
    return keySetFor(env, env === "local" ? local : undefined);
  } catch {
    return undefined;
  }
}
