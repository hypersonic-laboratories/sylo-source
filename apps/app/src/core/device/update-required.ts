/**
 * Whether this build met its own account's chain with a head its crypto core refuses as `unknown_critical_extension` (the crypto objects spec):
 * another device of the account wrote something an older core can't verify (multiplayer phase 0, design 2.10: a rotation, or `!strict`). The
 * app then shows the update-required screen over everything (features/update/UpdateRequired.tsx) and does nothing else. Nothing is removed,
 * reset or signed for it: the device and its keys are still the person's, the head it refused was never kept, and a build whose core verifies
 * the head carries on from here. Held for this run of the app only, so the next launch meets the head again when it next reads the chain. The
 * same in lab and default: it is a refusal of the core's, which no mode turns off.
 *
 * One more refusal is this too, and only this one: a core that predates the scope `peers` (its version is below 3, or it says none) refuses
 * a head that lists a `peers` epoch as `invalid_object`, since it doesn't know the scope's name. That is a phone's older binary under an
 * app update that came over the air. It is taken only when all three hold: the code, the core's version, and a head of the refused chain
 * that names the scope. Any other refusal code is not this: a chain that doesn't verify for another reason keeps its own handling.
 */

import { PEERS_CORE } from "../people/peers-core.ts";

/** The crypto core's refusal of a critical extension it predates (crypto/core/src/error.rs). */
export const UPDATE_REQUIRED_CODE = "unknown_critical_extension";
/** How an older core refuses a head that lists a scope it doesn't know. */
const UNKNOWN_SCOPE_CODE = "invalid_object";
/** An epoch entry's `scope` member naming `peers`, as a head's canonical CBOR holds it: the text `scope`, then the text `peers`. */
const NAMES_PEERS = Uint8Array.of(0x65, 0x73, 0x63, 0x6f, 0x70, 0x65, 0x65, 0x70, 0x65, 0x65, 0x72, 0x73);

let required = false;
const listeners = new Set<() => void>();

function namesPeers(head: Uint8Array): boolean {
  for (let at = 0; at + NAMES_PEERS.length <= head.length; at += 1) {
    if (NAMES_PEERS.every((byte, index) => head[at + index] === byte)) {
      return true;
    }
  }
  return false;
}

/** What a refused chain was met with: the version this device's core says, and the heads it refused. */
export interface RefusedChain {
  readonly core: number | undefined;
  readonly heads: readonly Uint8Array[];
}

/** Whether the refusal is an older core's of a head that lists `peers`. */
function predatesPeers(code: string, met: RefusedChain | undefined): boolean {
  return code === UNKNOWN_SCOPE_CODE && met !== undefined && (met.core ?? 0) < PEERS_CORE && met.heads.some(namesPeers);
}

/**
 * Notes a refusal of this device's own chain: the update-required screen shows from now on when `code` is the core's for a critical
 * extension it predates, or, with `met`, an older core's refusal of a head that lists `peers`.
 */
export function noteChainRefusal(code: string, met?: RefusedChain): void {
  if ((code !== UPDATE_REQUIRED_CODE && !predatesPeers(code, met)) || required) {
    return;
  }
  required = true;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

/** Whether this run of the app has met its chain refused that way. */
export function isUpdateRequired(): boolean {
  return required;
}

/** Calls `listener` once the state turns; returns how to stop. */
export function onUpdateRequired(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only: back to a run that has met nothing. */
export function resetUpdateRequiredForTests(): void {
  required = false;
}
