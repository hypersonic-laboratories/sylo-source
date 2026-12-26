/**
 * The cache's seal (./sealed-cache.ts) with this device's keys: each slot an authenticated envelope to the `core` scope's current epoch with the
 * device-cache context (crypto objects spec, rule 199), which names this device and the slot, so one slot's envelope never opens as another's
 * or on another device. The keys stay in the crypto core; JavaScript hands it bytes and gets bytes back.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";

import type { CacheSealer } from "./sealed-cache.ts";

/** Every account's genesis lists it, and this device holds its epochs' keys whenever it is open. */
export const CACHE_SCOPE = "core";

/** What this device keeps of chats is sealed under the scope that no intent names, so no Sylo is given its keys, and never under `core` (rule 199). Opening it asks the person nothing. */
export const CHATS_SCOPE = "vault";

export interface CachingDevice {
  readonly id: Uint8Array;
  account(): Uint8Array;
  sealCache(slot: string, plaintext: Uint8Array): Uint8Array | undefined;
  openCache(slot: string, envelope: Uint8Array): Uint8Array | undefined;
}

/** The device-cache context of `slot` on device `device` (base64url). */
export function cacheContext(device: string, slot: string): Readonly<Record<string, string>> {
  return { use: "device-cache", device, slot };
}

export function deviceCacheSealer(device: CachingDevice): CacheSealer {
  const id = encodeBase64url(device.id);
  return {
    owner: `${encodeBase64url(device.account())}.${id}`,
    seal: (slot, plaintext) => {
      try {
        return device.sealCache(slot, plaintext);
      } catch {
        return undefined;
      }
    },
    open: (slot, envelope) => {
      try {
        return device.openCache(slot, envelope);
      } catch {
        return undefined;
      }
    },
  };
}
