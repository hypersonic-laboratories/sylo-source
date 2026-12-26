// A phone's vault written again (./rotation-keep.ts), against the real crypto core: after a lock-out it is the account's only root key on the phone, and the
// key store's writes aren't atomic (an iPhone deletes before it adds, Android empties before it writes). So whatever stops, and however often a write is
// refused, one record that opens is kept, and the device opens at every start.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { type Ending, Life, lockOutInput, look, newPhone, type Phone, start } from "../people/test-talk.ts";
import { lockOut } from "../rotation/lock-out.ts";
import { againName, vaultName } from "./rotation-keep.ts";
import { noPhoneCore } from "./test-core.ts";
import type { FakeKeys } from "./test-keys.ts";

const ENDINGS: readonly Ending[] = ["before", "after", "torn", "cut"];

/** What a refused write leaves under its name: an iPhone's nothing, an Android phone's part of it. */
type Leaves = "nothing" | "part";
const LEAVES: readonly Leaves[] = ["nothing", "part"];

const id = (phone: Phone): string => encodeBase64url(phone.device.id);

async function names(phone: Phone): Promise<{ readonly vault: string; readonly again: string }> {
  const { platform } = JSON.parse((await phone.store.get("sylo.device")) ?? "{}") as { platform: string };
  return { vault: vaultName(platform), again: againName(platform) };
}

/** What is kept under `name`, as text a failure can show. */
function held(phone: Phone, name: string): string | undefined {
  const bytes = phone.keys.load(name);
  return bytes === undefined ? undefined : encodeBase64url(bytes);
}

/** The key store with its writes refused while `isRefused` says so, each leaving what such a write leaves. */
function refusing(keys: FakeKeys, leaves: Leaves, isRefused: (name: string) => boolean): FakeKeys {
  return {
    ...keys,
    store: (name, bytes) => {
      if (!isRefused(name)) {
        keys.store(name, bytes);
        return;
      }
      keys.erase(name);
      if (leaves === "part") {
        keys.store(name, bytes.subarray(0, bytes.length / 2));
      }
      throw new Error("the disk is full");
    },
  };
}

/** A phone whose vault was torn while it was written again: only the copy beside it opens. */
async function torn(leaves: Leaves = "nothing"): Promise<Phone> {
  const phone = await newPhone();
  const { vault, again } = await names(phone);
  const good = phone.keys.load(vault) ?? new Uint8Array();
  phone.keys.store(again, good);
  phone.keys.erase(vault);
  if (leaves === "part") {
    phone.keys.store(vault, good.subarray(0, good.length / 2));
  }
  return phone;
}

const mark = (phone: Phone): Promise<unknown> => phone.device.serverCore().kept?.() ?? Promise.reject(new Error("nothing keeps the mark"));

/** The phone opens as the same device with no stop and nothing refused, and is left with its vault alone. */
async function expectWhole(phone: Phone, device: string, where?: string): Promise<void> {
  const { vault, again } = await names(phone);
  expect(id(await start(phone)), where).toBe(device);
  expect(held(phone, again), where).toBeUndefined();
  expect(held(phone, vault), where).toBeDefined();
  // from the vault now, with no copy to help it
  expect(id(await start(phone)), where).toBe(device);
}

describe.skipIf(noPhoneCore)("a vault torn at its write, mended from its copy at the next open", () => {
  test("a second stop at any step of the mending, however it ends, loses neither", async () => {
    const counted = await torn();
    const { steps } = (await start(counted)).life;
    expect(steps).toBeGreaterThan(1);
    await expectWhole(counted, id(counted));
    for (const ending of ENDINGS) {
      for (let last = 1; last <= steps; last += 1) {
        const phone = await torn();
        const life = new Life(last, ending);
        await start(phone, life).catch(() => "ended");
        const where = `${ending} step ${last}`;
        expect(life.ended, where).toBe(true);
        await expectWhole(phone, id(phone), where);
      }
    }
  });

  test("a store that refuses every write costs nothing at any start: the device opens from the copy, which stays", async () => {
    for (const leaves of LEAVES) {
      const phone = await torn(leaves);
      const { again } = await names(phone);
      const copy = held(phone, again);
      const keys = refusing(phone.keys, leaves, () => true);
      for (const run of [1, 2, 3]) {
        const started = await start({ ...phone, keys });
        expect(id(started), `${leaves}, start ${run}`).toBe(id(phone));
        // and what would seal the record again in that run doesn't touch the copy
        await expect(mark(started), `${leaves}, start ${run}`).rejects.toBeDefined();
        expect(held(phone, again), `${leaves}, start ${run}`).toBe(copy);
      }
      await expectWhole(phone, id(phone), leaves);
    }
  });

  test("a copy that can't be erased doesn't keep the device from opening", async () => {
    const phone = await torn();
    const keys = {
      ...phone.keys,
      erase: () => {
        throw new Error("the keychain is busy");
      },
    };
    expect(id(await start({ ...phone, keys }))).toBe(id(phone));
    expect(id(await start({ ...phone, keys }))).toBe(id(phone));
    await expectWhole(phone, id(phone));
  });

  test("a key store that doesn't answer for the copy now is no reason to say the vault is gone", async () => {
    const phone = await torn();
    const keys = { ...phone.keys, agree: () => Promise.reject(new Error("not now")) };
    await expect(start({ ...phone, keys })).rejects.toThrow("this phone's vault didn't open");
    await expectWhole(phone, id(phone));
  });
});

describe.skipIf(noPhoneCore)("a vault written again in a run whose writes are refused", () => {
  test("a write refused twice, the second time from the first one on, leaves a record that opens", async () => {
    for (const leaves of LEAVES) {
      const phone = await newPhone();
      const { vault, again } = await names(phone);
      let isFull = false;
      const keys = refusing(phone.keys, leaves, (name) => {
        // full from the vault's own write on, with the copy just written
        isFull ||= name === vault;
        return isFull;
      });
      const run = await start({ ...phone, keys });
      await expect(mark(run), leaves).rejects.toThrow("the disk is full");
      const copy = held(phone, again);
      expect(copy, leaves).toBeDefined();
      await expect(mark(run), leaves).rejects.toBeDefined();
      await expect(mark(run), leaves).rejects.toBeDefined();
      expect(held(phone, again), leaves).toBe(copy);
      expect(id(await start({ ...phone, keys })), leaves).toBe(id(phone));
      // room again: the same run writes both
      isFull = false;
      const room = await start({ ...phone, keys: refusing(phone.keys, leaves, () => false) });
      await mark(room);
      await expectWhole(phone, id(phone), leaves);
    }
  });

  test("once there is room again the same run mends the vault and writes it", async () => {
    const phone = await newPhone();
    const { vault, again } = await names(phone);
    let left = 2;
    const run = await start({ ...phone, keys: refusing(phone.keys, "nothing", (name) => name === vault && left-- > 0) });
    await expect(mark(run)).rejects.toThrow("the disk is full");
    await expect(mark(run)).rejects.toBeDefined();
    await mark(run);
    expect(held(phone, again)).toBeUndefined();
    await expectWhole(phone, id(phone));
  });

  test("after a lock-out: the keys it left are stored, then the mark is kept, each refused, and the new root key stays", async () => {
    for (const leaves of LEAVES) {
      const phone = await newPhone();
      expect(await look(phone)).toMatchObject({ state: "ready" });
      expect(await lockOut(lockOutInput(phone), { way: "biometric", newWords: true }, "prompt")).toMatchObject({ ok: true });
      const { vault, again } = await names(phone);
      let isFull = false;
      const keys = refusing(phone.keys, leaves, (name) => {
        isFull ||= name === vault;
        return isFull;
      });
      const run = await start({ ...phone, keys });
      expect(await look(run), leaves).toMatchObject({ state: "ready", number: { rotations: 1, n: 1 } });
      expect(isFull, leaves).toBe(true);
      const copy = held(phone, again);
      expect(copy, leaves).toBeDefined();
      await expect(mark(run), leaves).rejects.toBeDefined();
      expect(held(phone, again), leaves).toBe(copy);
      const next = await start({ ...phone, keys });
      expect(id(next), leaves).toBe(id(run));
      // the copy is the record without the keys that were stored
      expect(next.device.talkDevice()?.rotated(), leaves).toEqual({ ok: true, made: null });
      await expectWhole(phone, id(run), leaves);
    }
  }, 60_000);

  test("a copy that was itself torn never takes the place of a vault that opens", async () => {
    const phone = await newPhone();
    const { vault, again } = await names(phone);
    let isFull = true;
    const run = await start({ ...phone, keys: refusing(phone.keys, "part", (name) => name === again && isFull) });
    const before = held(phone, vault);
    await expect(mark(run)).rejects.toThrow("the disk is full");
    await expect(mark(run)).rejects.toThrow("the disk is full");
    expect(held(phone, vault)).toBe(before);
    isFull = false;
    await mark(run);
    await expectWhole(phone, id(phone));
  });

  test("where neither record opens any more, the running device writes a whole one", async () => {
    const phone = await newPhone();
    const { vault, again } = await names(phone);
    const run = await start(phone);
    const good = phone.keys.load(vault) ?? new Uint8Array();
    const zeroed = good.slice();
    zeroed.fill(0, good.length - 40);
    phone.keys.store(vault, zeroed);
    phone.keys.store(again, good.subarray(0, 20));
    await mark(run);
    await expectWhole(phone, id(phone));
  });

  test("a device forgotten while its record is written again stays forgotten", async () => {
    const phone = await newPhone();
    const { vault } = await names(phone);
    let isRefused = true;
    const run = await start({ ...phone, keys: refusing(phone.keys, "nothing", (name) => name === vault && isRefused) });
    await expect(mark(run)).rejects.toThrow("the disk is full");
    isRefused = false;
    const marking = mark(run).catch(() => "ended");
    await run.device.forget();
    await marking;
    expect([...phone.keys.blobs.keys()]).toEqual([]);
  });
});

describe.skipIf(noPhoneCore)("a second instance of the device, as a notice opens one while the app runs", () => {
  /** The key store of an instance that waits for its vault key while `meanwhile` happens, once. */
  function slow(keys: FakeKeys, meanwhile: () => Promise<void>): FakeKeys {
    let hasRun = false;
    return {
      ...keys,
      agree: async (alias, point) => {
        const shared = await keys.agree(alias, point);
        if (!hasRun) {
          hasRun = true;
          await meanwhile();
        }
        return shared;
      },
    };
  }

  test("leaves the copy where the vault it opened was written again meanwhile, and that write was refused", async () => {
    for (const leaves of LEAVES) {
      const phone = await newPhone();
      const { vault, again } = await names(phone);
      const app = await start({ ...phone, keys: refusing(phone.keys, leaves, (name) => name === vault) });
      const notice = slow(phone.keys, () => expect(mark(app), leaves).rejects.toThrow("the disk is full"));
      expect(id(await start({ ...phone, keys: notice })), leaves).toBe(id(phone));
      expect(held(phone, again), leaves).toBeDefined();
      await expectWhole(phone, id(phone), leaves);
    }
  });

  test("doesn't write the vault itself then: the copy is the one record that opens", async () => {
    const phone = await newPhone();
    const { vault, again } = await names(phone);
    const other = await start({ ...phone, keys: refusing(phone.keys, "nothing", (name) => name === vault) });
    let answers: FakeKeys = phone.keys;
    const run = await start({ ...phone, keys: { ...phone.keys, agree: (alias, point) => answers.agree(alias, point) } });
    phone.keys.store(again, phone.keys.load(vault) ?? new Uint8Array());
    answers = slow(phone.keys, () => expect(mark(other)).rejects.toThrow("the disk is full"));
    await expect(mark(run)).rejects.toMatchObject({ code: "mark:copy_only" });
    expect(held(phone, again)).toBeDefined();
    await expectWhole(phone, id(phone));
  });
});

describe.skipIf(noPhoneCore)("a copy from before a lock-out, which holds the old root key", () => {
  test("never takes the place of a vault that only fails to open now", async () => {
    const phone = await newPhone();
    const { vault, again } = await names(phone);
    const old = phone.keys.load(vault) ?? new Uint8Array();
    expect(await lockOut(lockOutInput(phone), { way: "biometric", newWords: true }, "prompt")).toMatchObject({ ok: true });
    const rotated = id(phone);
    phone.keys.store(again, old);
    const [newVault, copy] = [held(phone, vault), held(phone, again)];
    let asked = 0;
    const agree: FakeKeys["agree"] = (alias, point) => {
      asked += 1;
      return asked === 1 ? Promise.reject(new Error("not now")) : phone.keys.agree(alias, point);
    };
    await expect(start({ ...phone, keys: { ...phone.keys, agree } })).rejects.toThrow("this phone's vault didn't open");
    expect([held(phone, vault), held(phone, again)]).toEqual([newVault, copy]);
    await expectWhole(phone, rotated);
  });

  test("goes before the new root key is written: while it can't be erased, the lock-out waits", async () => {
    const phone = await newPhone();
    const { vault, again } = await names(phone);
    const before = held(phone, vault);
    let isStuck = true;
    // as both platforms do: an erase that failed says nothing
    const erase = (name: string): void => {
      if (name !== again || !isStuck) {
        phone.keys.erase(name);
      }
    };
    const run = await start({ ...phone, keys: { ...phone.keys, erase } });
    phone.keys.store(again, phone.keys.load(vault) ?? new Uint8Array());
    await expect(lockOut(lockOutInput(run), { way: "biometric", newWords: true }, "prompt")).rejects.toThrow("the copy of the old root key is still there");
    expect([held(phone, vault), held(phone, again)]).toEqual([before, before]);
    isStuck = false;
    const next = await start(phone);
    expect(id(next)).not.toBe(id(run));
    await expectWhole(phone, id(next));
  });
});

describe.skipIf(noPhoneCore)("a device forgotten with a copy still beside its vault", () => {
  test("a stop at any step never leaves the copy alone, which the next open would bring the device back from", async () => {
    for (const ending of ENDINGS) {
      for (const last of [1, 2]) {
        const phone = await newPhone();
        const { vault, again } = await names(phone);
        const life = new Life(last, ending);
        const run = await start(phone, life);
        phone.keys.store(again, phone.keys.load(vault) ?? new Uint8Array());
        const where = `${ending} step ${last}`;
        await expect(run.device.forget(), where).rejects.toThrow("this run of the app ended");
        expect(held(phone, again) !== undefined && held(phone, vault) === undefined, where).toBe(false);
      }
    }
  });
});
