// What this device keeps once "Remove and lock out" on another device signed it out (crypto objects spec, rule 343; client protocol, rule
// 258): when it saw its chain move to an identity it doesn't hold, whose account it was, and whether what it kept of that account is
// erased yet. Its keys and what it kept are erased at once, since the root key it held opens nothing the account writes from then on, and
// it pairs again with new ones; an erase that didn't finish is tried again at the next look, and the way on stays shut until it has. This
// note is all that stays, so the person is told why they were signed out, at this launch and the next, until they go on. Never set on a
// server's word: only a chain this device verified sets it. It holds no key and names no person.
import type { DeviceStore } from "../platform/device-store.ts";

export const LOCKED_OUT_KEY = "sylo.rotation.locked-out";

export interface LockedOutNotice {
  /** When this device saw the rotation that removed it. */
  readonly at: number;
  /** The account it was on (base64url): what is left to erase when `erased` is false. */
  readonly account?: string;
  /** Whether what this device kept of the account, its keys among it, is erased. */
  readonly erased: boolean;
}

let notice: LockedOutNotice | undefined;
const listeners = new Set<() => void>();

function tell(next: LockedOutNotice | undefined): void {
  notice = next;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

/** The notice `text` holds, as this module wrote it, or undefined for anything else. */
export function readLockedOut(text: string | undefined): LockedOutNotice | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "null");
  } catch {
    return undefined;
  }
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const [at, account] = [member("at"), member("account")];
  if (typeof at !== "number") {
    return undefined;
  }
  // a note kept before it said whether the erase finished was written once the erase was asked for, and is taken as not finished
  return { at, erased: member("erased") === true, ...(typeof account === "string" ? { account } : {}) };
}

/** What the notice is kept as. */
export function writeLockedOut(kept: LockedOutNotice): string {
  return JSON.stringify(kept);
}

/** Takes a notice read ahead of the store (the app's own synchronous copy), so a launch shows it from its first frame. */
export function seedLockedOut(kept: LockedOutNotice | undefined): void {
  if (notice === undefined && kept !== undefined) {
    tell(kept);
  }
}

/** Reads what the device kept: a device signed out that way says so again until the person goes on. */
export async function loadLockedOut(store: DeviceStore): Promise<void> {
  const kept = readLockedOut(await store.get(LOCKED_OUT_KEY).catch(() => undefined));
  // The store's copy is the whole one. A notice seeded from the app's quick copy says only when and whether the erase finished: while it
  // hasn't, the store's names the account still to erase, and takes its place, so the erase is tried again at this launch.
  if (kept !== undefined && (notice === undefined || (!notice.erased && notice.account === undefined))) {
    tell(kept);
  }
}

/** Keeps that a rotation removed this device of `account`, seen at `at`, with nothing erased yet, and shows it from now on; the first stays. */
export async function noteLockedOut(store: DeviceStore, at: number, account: string): Promise<void> {
  if (notice !== undefined) {
    return;
  }
  const kept: LockedOutNotice = { at, account, erased: false };
  tell(kept);
  await store.set(LOCKED_OUT_KEY, writeLockedOut(kept)).catch(() => undefined);
}

/** What this device kept of the account is erased: the way on opens. */
export async function noteErased(store: DeviceStore): Promise<void> {
  if (notice === undefined || notice.erased) {
    return;
  }
  const kept: LockedOutNotice = { at: notice.at, erased: true };
  tell(kept);
  await store.set(LOCKED_OUT_KEY, writeLockedOut(kept)).catch(() => undefined);
}

/** The person went on from the notice (to pair this device again): it isn't shown again. Only once the erase finished. */
export async function clearLockedOut(store: DeviceStore): Promise<boolean> {
  if (notice?.erased === false) {
    return false;
  }
  tell(undefined);
  await store.delete(LOCKED_OUT_KEY).catch(() => undefined);
  return true;
}

/** The notice to show, or undefined when this device wasn't signed out that way. */
export function lockedOutNotice(): LockedOutNotice | undefined {
  return notice;
}

/** Calls `listener` whenever the notice comes, changes or goes; returns how to stop. */
export function onLockedOut(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only: back to a run that has met nothing. */
export function resetLockedOutForTests(): void {
  notice = undefined;
  listeners.clear();
}
