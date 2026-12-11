/**
 * The pod's side of the Vault, as this preview can act it out: where the secrets are, and the only
 * way one comes back to the phone (after Face ID, for a moment). The real pod keeps them encrypted
 * and fills them into sites itself; here they sit in memory, and the Vault's footer says so
 * ("Prototype: nothing is encrypted yet.").
 *
 *   await fetchSecret('hydro')        // the sample password, after the pod's round trip
 *   keepSecret(id, password)          // a login or card you added (never written to disk)
 *   forgetSecret(id)                  // a delete, once its Undo window has closed
 *
 * Hygiene: nothing here logs, persists or exports a secret. Callers hold a secret in a
 * component's state only while it's on screen, and pass it to the clipboard or nowhere.
 */

/** The samples' secrets (made up: test card numbers that pass the Luhn check, invented passwords). */
const SAMPLE: Record<string, string> = {
  hydro: "copper-lantern-58",
  aircanada: "harbour-sketch-31",
  clearly: "maple-quartz-77",
  homestars: "tidal-orchard-12",
  dropbox: "violet-anchor-46",
  "visa-4242": "4242424242424242",
  "mc-5100": "5105105105105100",
  "amex-1005": "378282246391005",
  // one card with a billing address, one without: the Wallet shows both
  "visa-4242:billing": "123 Main St\nSpringfield, IL 62701\nUnited States",
};

/** Secrets for what you add in this session (memory only: a relaunch starts the sample story again). */
const added = new Map<string, string>();
/** Deleted for good (their Undo window closed): the pod has nothing to give back for them. */
const gone = new Set<string>();

/** The pod's round trip for a secret (honest timing: the reveal waits for it). */
const FETCH_MS = 280;

export function keepSecret(id: string, secret: string) {
  gone.delete(id);
  added.set(id, secret);
}

export function forgetSecret(id: string) {
  added.delete(id);
  gone.add(id);
}

/** Dev: the sample story again (the Vault's `?state=` seeds). */
export function resetPod() {
  added.clear();
  gone.clear();
}

/** The secret for an entry, or null when the pod has none (an entry from before a relaunch, or deleted). */
export function fetchSecret(id: string): Promise<string | null> {
  return new Promise((resolve) => setTimeout(() => resolve(gone.has(id) ? null : (added.get(id) ?? SAMPLE[id] ?? null)), FETCH_MS));
}
