/**
 * The lock's vault item (spec 2.3.1, crypto objects rule 303): the lock's id, key id and secret sealed in the person's `vault` scope as a record of kind `lock`, so a second full
 * device can read it and make its own copy behind its own check. The vault's own screens never list the kind (`AppDevice.openVault` refuses it); only this module opens it, and the
 * secret is wiped as soon as the caller has kept or used it. The backend holds the sealed record alone.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AppDevice } from "@/core/device/app-device";
import type { VaultRecords } from "@/core/vault/records";
import type { HeldLock } from "./lock-device";

export type LockVaultDevice = Pick<AppDevice, "sealLockItem" | "openLockItem" | "lockRequestProof">;

export interface LockVault {
  /** Writes (or finds already written) the item for `held`; false when the vault can't be written. */
  keep(held: HeldLock): Promise<boolean>;
  /** The lock `named` (id and key id, base64url) the vault holds, for a device that has no copy; undefined when there is none; it throws when the vault can't be read. Other items are wiped unread. */
  read(named: { readonly lock: string; readonly kid: string }): Promise<HeldLock | undefined>;
  /** Removes every lock item (Locked deleted or made again), or only the one for `only.lock` (a set-up that did not go through). */
  forget(only?: { readonly lock: Uint8Array }): Promise<void>;
}

export function lockVault(input: {
  readonly device: LockVaultDevice;
  readonly records: Pick<VaultRecords, "list" | "change">;
  readonly now: () => number;
}): LockVault {
  const { device, records } = input;
  const prove = (request: { method: string; target: string; body: Uint8Array }) => device.lockRequestProof(request);
  return {
    keep: async (held) => {
      const id = encodeBase64url(held.lock);
      const sealed = device.sealLockItem({ id, version: 1, lock: held.lock, kid: held.kid, ls: held.ls, now: input.now() });
      if (!sealed.ok) return false;
      try {
        const applied = await records.change({ op: "put", kind: "lock", id, version: 1, envelope: sealed.envelope }, prove);
        // The same lock id already there is this lock written once before (a retry): nothing more to write.
        return applied.ok || applied.code === "version_conflict";
      } catch {
        return false;
      }
    },
    read: async (named) => {
      for (const stored of await records.list("lock")) {
        const opened = device.openLockItem(stored, stored.envelope);
        if (opened === undefined) continue;
        if (encodeBase64url(opened.lock) === named.lock && encodeBase64url(opened.kid) === named.kid) return opened;
        opened.ls.fill(0);
      }
      return undefined;
    },
    forget: async (only) => {
      try {
        const id = only === undefined ? undefined : encodeBase64url(only.lock);
        for (const stored of await records.list("lock")) {
          if (id !== undefined && stored.id !== id) continue;
          await records.change({ op: "delete", kind: "lock", id: stored.id, version: stored.version + 1 }, prove);
        }
      } catch {
        // a record left is read again by the next set-up, which replaces the lock
      }
    },
  };
}
