// What this phone keeps of a device of its own that another device removed (client protocol, rule 258): its id and when it saw the head
// without it. A device kept so sends nothing more to the account (core/device/this-device.ts gives it to nothing that signs or proves), and
// tells the person; its keys stay until the person says to erase them, since the one holding it may be the person, and needs to know why.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";

const REMOVED_KEY = "sylo.devices.removed";
/** The devices kept as removed: a phone keeps a device for each account it was on (core/device/shelf.ts). */
const MAX_REMOVED = 16;

async function readRemoved(store: DeviceStore): Promise<Record<string, number>> {
  const text = await store.get(REMOVED_KEY);
  if (text === undefined) {
    return {};
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return {};
    }
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
  } catch {
    return {};
  }
}

/** Keeps that the device `id` was removed, seen at `at`; a device kept so already keeps its first time. */
export async function markRemoved(store: DeviceStore, id: Uint8Array, at: number): Promise<void> {
  const removed = await readRemoved(store);
  const key = encodeBase64url(id);
  if (removed[key] !== undefined) {
    return;
  }
  const entries = [...Object.entries(removed), [key, at] as const].slice(-MAX_REMOVED);
  await store.set(REMOVED_KEY, JSON.stringify(Object.fromEntries(entries)));
}

/** When this phone saw that the device `id` was removed, or undefined when it hasn't. */
export async function removedAt(store: DeviceStore, id: Uint8Array): Promise<number | undefined> {
  const removed = await readRemoved(store);
  const key = encodeBase64url(id);
  return Object.hasOwn(removed, key) ? removed[key] : undefined;
}

/** Forgets the device `id`, once its keys are erased. */
export async function forgetRemoved(store: DeviceStore, id: Uint8Array): Promise<void> {
  const removed = await readRemoved(store);
  const key = encodeBase64url(id);
  if (Object.hasOwn(removed, key)) {
    const { [key]: _gone, ...rest } = removed;
    await store.set(REMOVED_KEY, JSON.stringify(rest));
  }
}
