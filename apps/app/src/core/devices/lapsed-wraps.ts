// The scope wraps a lapse head owes (crypto objects spec, rules 251 and 257): the head that drops a web entry past its `until` adds an epoch of
// each of the six scopes, and every web device that stays needs a wrap of each (rule 256). A device that signs one does not always hold the
// routes that put wraps (an approval, a vault being added, a recovery that is not yet registered), so it keeps the head here and the next one
// that does, the device list's look or a removal, puts them. A head kept that this device no longer holds, or that adds nothing for a web device
// that stays, is let go.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import type { DevicesRoutes } from "./backend.ts";
import type { DevicesDevice } from "./device.ts";
import { putScopeWraps } from "./scope-wraps.ts";

const OWED_KEY = "sylo.lapsed.wraps";
/** Heads whose wraps are owed at most this many at once: older ones are let go, a web device that stays is wrapped again by its next rotation. */
const MOST_OWED = 8;

async function readOwed(store: DeviceStore): Promise<Uint8Array[]> {
  const text = await store.get(OWED_KEY);
  if (text === undefined) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(text);
    return (Array.isArray(value) ? value : []).flatMap((each) => {
      const bytes = typeof each === "string" ? decodeBase64url(each) : undefined;
      return bytes === undefined ? [] : [bytes];
    });
  } catch {
    return [];
  }
}

async function keepOwed(store: DeviceStore, owed: readonly Uint8Array[]): Promise<void> {
  await (owed.length === 0 ? store.delete(OWED_KEY) : store.set(OWED_KEY, JSON.stringify(owed.slice(-MOST_OWED).map((each) => encodeBase64url(each)))));
}

/** Notes that the wraps of `head`'s epochs are owed, before the head goes to the backend: a head never stored has no entry to wrap and is let go. */
export async function oweWraps(store: DeviceStore, head: Uint8Array): Promise<void> {
  const owed = await readOwed(store);
  await keepOwed(store, [...owed.filter((each) => encodeBase64url(each) !== encodeBase64url(head)), head]);
}

/** Puts the wraps owed, each head's once; the ones the backend didn't take stay owed. Whether none is left. */
export async function payWraps(device: DevicesDevice, routes: DevicesRoutes, store: DeviceStore): Promise<boolean> {
  const owed = await readOwed(store);
  if (owed.length === 0) {
    return true;
  }
  const stays: Uint8Array[] = [];
  for (const head of owed) {
    const put = await putScopeWraps(device, routes, head).catch(() => undefined);
    if (put?.ok !== true) {
      stays.push(head);
    }
  }
  await keepOwed(store, stays);
  return stays.length === 0;
}
