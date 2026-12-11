// A browser's session key (IndexedDB) and the login that names it (localStorage) are "best-effort" site data: under disk pressure the browser
// may evict them, and the login then ends as `lost`. Asking once, after a login is kept, for persistent storage exempts the origin from that.
// Chrome decides silently; Firefox may ask, which is why this runs only once a login exists and never on first paint. It never throws.
import { appLog } from "../diagnostics/app-log.ts";

/** The part of `navigator.storage` this uses. */
export interface StorageManagerLike {
  persist?(): Promise<boolean>;
  persisted?(): Promise<boolean>;
}

/** This browser's storage manager, or undefined where it has none (an older browser, an insecure page, a phone). */
export function browserStorageManager(): StorageManagerLike | undefined {
  try {
    return globalThis.navigator?.storage;
  } catch {
    return undefined;
  }
}

/** How the browser answered: `granted` and `kept` (already) are persistent; `denied`, `failed` (a rejection or a wait that ran out) and `unsupported` are not. */
export type PersistOutcome = "granted" | "kept" | "denied" | "failed" | "unsupported";

/** Whether the outcome leaves the origin's site data out of the browser's eviction. */
export function isPersistent(outcome: PersistOutcome): boolean {
  return outcome === "granted" || outcome === "kept";
}

/** The longest a login waits for the browser's answer: Firefox asks the person, and a login never hangs on a question left open. */
export const PERSIST_WAIT_MS = 20_000;

/**
 * Asks the browser to keep this origin's site data through low disk, logs whether it is kept, and says which it was. A refusal or a missing API changes
 * nothing for the login: this resolves either way, never throws, and waits at most `waitMs` for the browser.
 */
export async function requestPersistentStorage(
  manager: StorageManagerLike | undefined = browserStorageManager(),
  waitMs: number = PERSIST_WAIT_MS,
): Promise<PersistOutcome> {
  const outcome = await settled(manager, waitMs);
  appLog.record("storage.persist", { outcome });
  return outcome;
}

async function settled(manager: StorageManagerLike | undefined, waitMs: number): Promise<PersistOutcome> {
  if (typeof manager?.persist !== "function") {
    return "unsupported";
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const asking = (async (): Promise<PersistOutcome> => {
    if (typeof manager.persisted === "function" && (await manager.persisted())) {
      return "kept";
    }
    return (await manager.persist?.()) ? "granted" : "denied";
  })().catch((): PersistOutcome => "failed");
  const waited = new Promise<PersistOutcome>((resolve) => {
    timer = setTimeout(() => resolve("failed"), waitMs);
  });
  try {
    return await Promise.race([asking, waited]);
  } finally {
    clearTimeout(timer);
  }
}
