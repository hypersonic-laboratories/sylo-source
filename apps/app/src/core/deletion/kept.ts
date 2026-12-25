// The deletions this phone checked, one kept per account until it ends (backend API spec, rule 124), and what the phone does with one once its
// wait is over: it asks the backend whether the account was purged, by its record, and erases what it keeps of the account only on a yes. The
// account a session is on is its deletion core's (deletion-core.ts); one the phone left before the purge is looked at here, at a launch.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { type Deletion, readPurged } from "./backend.ts";
import { noteDeleted } from "./deleted-notice.ts";

const KEPT_PREFIX = "sylo.deletion.";

/** Where a kept deletion is, and the backend that says whether it came to the purge. */
export interface KeptSource {
  readonly store: DeviceStore;
  readonly target: Pick<BackendTarget, "origin" | "fetch">;
  readonly now?: () => number;
}

/** Keeps a deletion of `account` (base64url) whose proof this device checked. */
export async function keepDeletion(store: DeviceStore, account: string, { requested, due, proof }: Deletion): Promise<void> {
  await store.set(`${KEPT_PREFIX}${account}`, JSON.stringify({ requested, due, proof: encodeBase64url(proof) })).catch(() => undefined);
}

export async function forgetKept(store: DeviceStore, account: string): Promise<void> {
  await store.delete(`${KEPT_PREFIX}${account}`).catch(() => undefined);
}

/** When the wait of the deletion kept for `account` ends, or undefined with none kept. */
async function dueOf(store: DeviceStore, account: string): Promise<number | undefined> {
  const text = await store.get(`${KEPT_PREFIX}${account}`).catch(() => undefined);
  try {
    const value: unknown = text === undefined ? undefined : JSON.parse(text);
    const due = typeof value === "object" && value !== null ? Reflect.get(value, "due") : undefined;
    return typeof due === "number" ? due : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether what this phone keeps of `account` is to be erased: a deletion it checked is past its wait, and the backend says the account was purged.
 * False without the first, whatever the backend says; undefined when the backend didn't say.
 */
export async function wasPurged({ store, target, now = Date.now }: KeptSource, account: string): Promise<boolean | undefined> {
  const due = await dueOf(store, account);
  return due === undefined || now() < due ? false : readPurged(target, account);
}

/** What a launch looks through: the accounts this phone keeps devices of, and `current`, the one its standing names when no session is. */
export interface SweepSource extends KeptSource {
  readonly accounts: readonly string[];
  readonly current?: string | undefined;
  /** Erases what this phone keeps of `account`: whether it was still on it. */
  erase(account: string): Promise<boolean>;
}

/** Erases each account whose purge is done. True when the phone was still on one, which the person is then to be told (deleted-notice.ts). */
export async function sweepKept(source: SweepSource): Promise<boolean> {
  let told = false;
  for (const account of new Set([...source.accounts, ...(source.current === undefined ? [] : [source.current])])) {
    if ((await wasPurged(source, account)) !== true) {
      continue;
    }
    if (await source.erase(account)) {
      await noteDeleted(source.store);
      told = true;
    }
    await forgetKept(source.store, account);
  }
  return told;
}
