// The lock's vault item: written once, read by a device with no copy, removed with the lock. A stand-in for the records and the core's seal (the core's own round trip of the `lock`
// item kind is tested in crypto/wasm); what is tested here is what the module does with them.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { VaultChange } from "@/core/vault/records";
import type { HeldLock } from "./lock-device";
import { type LockVaultDevice, lockVault } from "./lock-vault";

const held = (byte: number): HeldLock => ({
  lock: new Uint8Array(16).fill(byte),
  kid: new Uint8Array(16).fill(byte + 1),
  ls: new Uint8Array(32).fill(byte + 2),
});

function rig(options: { conflict?: boolean; down?: boolean } = {}) {
  const stored = new Map<string, { id: string; version: number; envelope: Uint8Array }>();
  const changes: VaultChange[] = [];
  const device = {
    sealLockItem: (input: { id: string; version: number; lock: Uint8Array; kid: Uint8Array; ls: Uint8Array }) => ({
      ok: true as const,
      id: input.id,
      envelope: Uint8Array.from([...input.lock, ...input.kid, ...input.ls]),
    }),
    openLockItem: (_record: unknown, envelope: Uint8Array) =>
      envelope.length === 64 ? { lock: envelope.slice(0, 16), kid: envelope.slice(16, 32), ls: envelope.slice(32) } : undefined,
    lockRequestProof: () => new Uint8Array(1),
  } as unknown as LockVaultDevice;
  const records = {
    list: async () => {
      if (options.down) throw new Error("offline");
      return [...stored.values()];
    },
    change: async (change: VaultChange) => {
      changes.push(change);
      if (options.down) throw new Error("offline");
      if (change.op === "put") {
        if (options.conflict) return { ok: false as const, code: "version_conflict" };
        stored.set(change.id, { id: change.id, version: change.version, envelope: change.envelope });
      } else stored.delete(change.id);
      return { ok: true as const };
    },
  } as unknown as Parameters<typeof lockVault>[0]["records"];
  return { vault: lockVault({ device, records, now: () => 5 }), stored, changes };
}

describe("the lock's vault item", () => {
  it("is written under the lock's id as kind lock, and read back by a device with no copy", async () => {
    const { vault, changes } = rig();
    const one = held(1);
    expect(await vault.keep(one)).toBe(true);
    expect(changes[0]).toMatchObject({ op: "put", kind: "lock", id: encodeBase64url(one.lock), version: 1 });
    const named = { lock: encodeBase64url(one.lock), kid: encodeBase64url(one.kid) };
    expect(await vault.read(named)).toEqual(one);
    // a stale item beside it is not this lock's: the one named is found and the other's secret is not returned
    await vault.keep(held(7));
    expect(await vault.read(named)).toEqual(one);
    expect(await vault.read({ lock: encodeBase64url(held(9).lock), kid: named.kid })).toBeUndefined();
  });

  it("counts a version conflict on its own id as written already, and an unreachable vault as not written or read", async () => {
    expect(await rig({ conflict: true }).vault.keep(held(1))).toBe(true);
    const down = rig({ down: true }).vault;
    expect(await down.keep(held(1))).toBe(false);
    // "could not look" is not "nothing there": a read that fails says so, so the person is not told the vault has no copy
    await expect(down.read({ lock: "a", kid: "b" })).rejects.toThrow("offline");
    await expect(down.forget()).resolves.toBeUndefined();
  });

  it("removes every lock item when Locked is deleted", async () => {
    const { vault, stored } = rig();
    await vault.keep(held(1));
    await vault.forget();
    expect(stored.size).toBe(0);
    expect(await vault.read({ lock: encodeBase64url(held(1).lock), kid: encodeBase64url(held(1).kid) })).toBeUndefined();
  });

  it("removes only the item of the lock named, leaving another device's lock where it is", async () => {
    const { vault, stored } = rig();
    await vault.keep(held(1));
    await vault.keep(held(7));
    await vault.forget({ lock: held(7).lock });
    expect([...stored.keys()]).toEqual([encodeBase64url(held(1).lock)]);
  });
});
