/**
 * Whether this build met its own account's chain with a head its crypto core refuses as `unknown_critical_extension` (the crypto objects spec):
 * another device of the account wrote something an older core can't verify (multiplayer phase 0, design 2.10: a rotation, or `!strict`). The
 * app then shows the update-required screen over everything (features/update/UpdateRequired.tsx) and does nothing else. Nothing is removed,
 * reset or signed for it: the device and its keys are still the person's, the head it refused was never kept, and a build whose core verifies
 * the head carries on from here. Held for this run of the app only, so the next launch meets the head again when it next reads the chain. The
 * same in lab and default: it is a refusal of the core's, which no mode turns off.
 */

/** The crypto core's refusal of a critical extension it predates (crypto/core/src/error.rs). */
export const UPDATE_REQUIRED_CODE = "unknown_critical_extension";

let required = false;
const listeners = new Set<() => void>();

/** Notes a refusal of this device's own chain: the update-required screen shows from now on when `code` is the core's for a critical extension it predates. */
export function noteChainRefusal(code: string): void {
  if (code !== UPDATE_REQUIRED_CODE || required) {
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
