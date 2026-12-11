// The devices this phone keeps besides the current one: one per account it was signed in to, set aside when another account takes the phone,
// and one that didn't open at a launch, kept rather than written over so a later sign-in to its account tries it again. Each record (as the
// current device's, a tag or a dev device's file and the account's heads) has a slot of its own; an index names each slot's account.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { randomBytes } from "../platform/random.ts";

/** Where the current device is kept. */
export const DEVICE_KEY = "sylo.device";
/** Where a device that can start a new account waits, made when a sign-in on a phone already on an account might be a new person's. */
export const SPARE_KEY = "sylo.device.spare";

const INDEX_KEY = "sylo.devices";
const SLOT_BYTES = 9;

/** A device kept aside: its slot, and its account's id (base64url) when its heads say it. */
export interface Shelved {
  readonly slot: string;
  readonly account?: string;
}

/** The devices kept aside, oldest first. */
export async function shelved(store: DeviceStore): Promise<readonly Shelved[]> {
  let value: unknown;
  try {
    value = JSON.parse((await store.get(INDEX_KEY)) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry: unknown): Shelved[] => {
    const slot = typeof entry === "object" && entry !== null ? Reflect.get(entry, "slot") : undefined;
    const account = typeof entry === "object" && entry !== null ? Reflect.get(entry, "account") : undefined;
    if (typeof slot !== "string" || !slot.startsWith(`${DEVICE_KEY}.`) || slot === SPARE_KEY) {
      return [];
    }
    return [typeof account === "string" ? { slot, account } : { slot }];
  });
}

/**
 * Every change to the index is a read, then a write of the whole list: two at once would each write from the same read and lose the other's entry,
 * and a device whose entry is lost keeps its keys but is never found by its account's sign-in again. So each store's changes run one after the other.
 */
const queues = new WeakMap<DeviceStore, Promise<unknown>>();
// Keyed by the store object: every writer of the index must share the one the app builds (`deviceStore()`, SessionBridge's), as the shelf and the device do.

function inTurn<T>(store: DeviceStore, change: () => Promise<T>): Promise<T> {
  const done = (queues.get(store) ?? Promise.resolve()).then(change, change);
  queues.set(
    store,
    done.catch(() => undefined),
  );
  return done;
}

/** The slots of `account`'s devices, newest first. */
export async function slotsOf(store: DeviceStore, account: string): Promise<readonly string[]> {
  return (await shelved(store))
    .filter((entry) => entry.account === account)
    .map((entry) => entry.slot)
    .reverse();
}

/** Keeps a device aside for `account`: `write` puts its record in the slot given, which the index then names. */
export async function shelve(store: DeviceStore, account: string | undefined, write: (slot: string) => Promise<void>): Promise<string> {
  const slot = `${DEVICE_KEY}.${encodeBase64url(randomBytes(SLOT_BYTES))}`;
  await write(slot);
  const entry: Shelved = account === undefined ? { slot } : { slot, account };
  await inTurn(store, async () => store.set(INDEX_KEY, JSON.stringify([...(await shelved(store)), entry])));
  return slot;
}

/**
 * Deletes every device record this store keeps: the current one, the spare and each one set aside, then the index. Whether there was any.
 * A record names its keys (a dev device's is its file, its keys in the clear), so deleting the record is all a browser's keys need.
 */
export async function dropKeptDevices(store: DeviceStore): Promise<boolean> {
  const slots = [DEVICE_KEY, SPARE_KEY, ...(await shelved(store)).map((entry) => entry.slot)];
  const kept = await Promise.all(slots.map(async (slot) => (await store.get(slot)) !== undefined));
  const hadIndex = (await store.get(INDEX_KEY)) !== undefined;
  for (const slot of slots) {
    await store.delete(slot);
  }
  await store.delete(INDEX_KEY);
  return hadIndex || kept.some((isKept) => isKept);
}

/** Takes `slot` off the index, once its device is the current one again. */
export async function unshelve(store: DeviceStore, slot: string): Promise<void> {
  await inTurn(store, async () => store.set(INDEX_KEY, JSON.stringify((await shelved(store)).filter((entry) => entry.slot !== slot))));
}
