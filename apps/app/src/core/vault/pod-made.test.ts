// The login your Sylo made on a sign-up, and a device that takes it into the Vault (client protocol, rules 1165 and 1166; crypto objects spec, rule 362): a device names `logins`
// when the Sylo makes logins whether or not the person has an `own` login of their own, asks for the copy of each made login its Vault holds no record of, has the core write the
// vault record from it (create-if-absent: a record already there is another device's adoption, not an error), and the copy it then puts replaces the made one. A made login is never
// dropped for the Vault not holding it, and a core made before the operation is asked for nothing. The stand-in core makes the record opaque: the real core's is in pod-copy.real.test.ts.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { randomBytes } from "../platform/random.ts";
import { ANSWER_WAIT_MS, mayNameLogins, PodCopy } from "./pod-copy.ts";
import { type VaultChange, type VaultRecords, vaultRecords } from "./records.ts";
import { FakeChat, flush } from "./test-pod-chat.ts";
import { type FakeVaultKeys, fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { type PodAdopted, VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const live: PodCopy[] = [];
afterEach(() => {
  for (const copy of live.splice(0)) {
    copy.dispose();
  }
});

/** One device of the person: its Vault over the account's backend, with the writes it made counted. */
function device(account: ReturnType<typeof fakeAccount>, backend: ReturnType<typeof fakeVaultBackend>) {
  const keys = fakeVaultKeys(account);
  const changes: VaultChange[] = [];
  const base = vaultRecords(backend.target);
  const records: VaultRecords = {
    ...base,
    change: (change, prove, id) => {
      changes.push(...(Array.isArray(change) ? change : [change]));
      return base.change(change, prove, id);
    },
  };
  let next = 0;
  const vault = new VaultCore({
    keys: async () => keys,
    records,
    target: backend.target,
    store: memoryStore(),
    now: () => NOW,
    newId: () => {
      next += 1;
      return encodeBase64url(new Uint8Array(16).fill(next));
    },
  });
  return { keys, vault, changes };
}

async function rig(options: { loginsEpoch?: number } = {}) {
  const account = fakeAccount(1);
  account.loginsEpoch = options.loginsEpoch ?? 0;
  const backend = fakeVaultBackend(account);
  const mine = device(account, backend);
  await mine.vault.refresh();
  const chat = new FakeChat();
  chat.makes = true;
  chat.tell();
  const waits: (() => void)[] = [];
  return {
    account,
    backend,
    chat,
    waits,
    ...mine,
    /** A login your Sylo made as the pod keeps it: its item and the seal the stand-in core opens. */
    made(site = "login.example.com", item = encodeBase64url(new Uint8Array(16).fill(77))) {
      const sealed = randomBytes(1024);
      account.made.set(hex(sealed), { item, version: 1, origins: [`https://${site}`], username: "ana@example.com", password: "made-password-for-the-test-1" });
      chat.make(item, { version: 1, sealed: encodeBase64url(sealed) });
      chat.tell();
      return { item, sealed };
    },
    start(how: { manualWait?: boolean } = {}) {
      const copy = new PodCopy({
        chat,
        vault: mine.vault,
        later: (_ms, run) => {
          if (how.manualWait === true) {
            waits.push(run);
          }
          return () => undefined;
        },
      });
      live.push(copy);
      return copy;
    },
  };
}

const ops = (chat: FakeChat) => chat.frames.map((frame) => frame.op);

describe("who may name `logins`", () => {
  const speaks = (podLoginsHeard: { on: boolean } | undefined, takesVaultPod = true) => ({ takesVaultPod, podLoginsHeard });
  const no = async () => false;
  const yes = async () => true;

  it("is true for a login that says `own`", async () => {
    expect(await mayNameLogins(speaks({ on: true }), yes)).toBe(true);
  });

  it("is false with no login of their own, whether or not the Sylo makes: a make asks for its own confirmation", async () => {
    expect(await mayNameLogins(speaks({ on: true }), no)).toBe(false);
    expect(await mayNameLogins({ takesVaultPod: true, podLoginsHeard: { on: true, makes: true } as { on: boolean } }, no)).toBe(false);
  });

  it("is false for a device with no Vault, a store build's among them", async () => {
    expect(await mayNameLogins(speaks({ on: true }), undefined)).toBe(false);
    expect(await mayNameLogins(speaks({ on: true }), async () => Promise.reject(new Error("offline")))).toBe(false);
  });

  it("is false for a Sylo that keeps no copies, and for a connection that does not speak `vault_pod`", async () => {
    expect(await mayNameLogins(speaks({ on: false }), yes)).toBe(false);
    expect(await mayNameLogins(speaks({ on: true }, false), yes)).toBe(false);
    expect(await mayNameLogins(speaks(undefined), yes)).toBe(false);
  });
});

describe("the sub-intent for `logins` where the Sylo makes", () => {
  it("is not held with no login of the person's own, and no head adding an epoch of `logins` is signed on the side", async () => {
    const { chat, account, keys, start } = await rig();
    start();
    await flush();
    for (let turn = 0; turn < 3; turn += 1) {
      chat.tell();
      await flush();
    }
    expect(chat.leases).toEqual([]);
    expect(account.loginsEpoch).toBe(0);
    expect(keys.loginsHeads).toHaveLength(0);
  });

  it("gives the chat the Vault's way to list the epoch, for a confirmed make, and takes it back at the end", async () => {
    const { chat, account, start } = await rig();
    const copy = start();
    await flush();
    expect(chat.loginsEpoch).toBeDefined();
    expect(await chat.loginsEpoch?.()).toBe(true);
    expect(account.loginsEpoch).toBe(1);
    copy.dispose();
    expect(chat.loginsEpoch).toBeUndefined();
  });
});

describe("adopting a login your Sylo made", () => {
  it("asks for its copy, has the core write the record at its item, version 1, and puts this device's own copy in place of the made one", async () => {
    const { chat, vault, keys, changes, made, start } = await rig({ loginsEpoch: 1 });
    const { item, sealed } = made();
    start();
    await flush();
    expect(ops(chat)).toEqual(["get", "put"]);
    expect(keys.adopted).toEqual([{ item, version: 1, sealed }]);
    expect(changes).toMatchObject([{ op: "put", kind: "login", id: item, version: 1 }]);
    // the Vault holds it as an ordinary login set to "On its own", and the made copy is replaced by the put's
    expect(vault.holds(item)).toBe(true);
    expect(vault.ownLogins()).toEqual([{ id: item, version: 1 }]);
    expect(chat.kept.get(item)).toEqual({ version: 1, epoch: 1 });
    expect(chat.madeCopies.has(item)).toBe(false);
    // a second pass finds nothing to do
    const before = chat.frames.length;
    chat.tell();
    await flush();
    expect(chat.frames).toHaveLength(before);
  });

  it("never drops a made login the Vault does not hold, and the copies it has no `own` login for are dropped as before", async () => {
    const { chat, keys, made, start } = await rig({ loginsEpoch: 1 });
    keys.adopts = false;
    const { item } = made();
    const gone = encodeBase64url(new Uint8Array(16).fill(99));
    chat.kept.set(gone, { version: 1, epoch: 1 });
    chat.tell();
    start();
    await flush();
    expect(chat.frames).toEqual([{ op: "drop", item: gone }]);
    expect(chat.kept.has(item)).toBe(true);
  });

  it("asks for nothing and drops nothing on a core made before the operation", async () => {
    const { chat, keys, vault, changes, made, start } = await rig({ loginsEpoch: 1 });
    keys.adopts = false;
    const { item } = made();
    start();
    await flush();
    expect(chat.frames).toEqual([]);
    expect(keys.adopted).toEqual([]);
    expect(changes).toEqual([]);
    expect(vault.holds(item)).toBe(false);
    expect(chat.kept.get(item)).toMatchObject({ made: true });
    expect(vault.canAdoptPod()).toBe(false);
  });

  it("asks for nothing on a connection that does not speak `pod_made`, and drops nothing", async () => {
    const { chat, made, start } = await rig({ loginsEpoch: 1 });
    made();
    chat.takesPodMade = false;
    start();
    await flush();
    expect(chat.frames).toEqual([]);
  });

  it("is not an error when another device wrote the record first: nothing more is written and this device's own copy goes", async () => {
    const { account, backend, chat, vault, changes, made, start } = await rig({ loginsEpoch: 1 });
    const { item, sealed } = made();
    // another device of the person adopts it while this one has not yet read the Vault again
    const other = device(account, backend);
    await other.vault.refresh();
    expect(await other.vault.adoptPod(item, 1, encodeBase64url(sealed))).toEqual({ ok: true, item });
    expect(other.changes).toHaveLength(1);
    start();
    await flush();
    // this device asked for the copy and sent its record, the backend answered one was there already: that is the login adopted, not a failure, and the Vault read it in
    expect(changes).toHaveLength(1);
    expect(backend.envelopes()).toHaveLength(1);
    expect(vault.holds(item)).toBe(true);
    expect(chat.kept.get(item)).toEqual({ version: 1, epoch: 1 });
    expect(ops(chat)).toEqual(["get", "put"]);
  });

  it("holds a login this device already holds: no second get, no second write", async () => {
    const { chat, vault, changes, made, start } = await rig({ loginsEpoch: 1 });
    const { item, sealed } = made();
    expect(await vault.adoptPod(item, 1, encodeBase64url(sealed))).toEqual({ ok: true, item });
    expect(await vault.adoptPod(item, 1, encodeBase64url(sealed))).toEqual({ ok: true, item });
    expect(changes).toHaveLength(1);
    start();
    await flush();
    // the Vault holds it already: nothing is asked of your Sylo for it, and the own copy is put
    expect(ops(chat)).toEqual(["put"]);
    expect(changes).toHaveLength(1);
  });

  it("asks for one made login at a time and no more than three times for one on a connection, however often the list comes", async () => {
    const { chat, waits, made, start } = await rig({ loginsEpoch: 1 });
    const first = made("a.example.com", encodeBase64url(new Uint8Array(16).fill(71)));
    const second = made("b.example.org", encodeBase64url(new Uint8Array(16).fill(72)));
    // the Sylo never answers a get: the frame was lost
    chat.silent = true;
    start({ manualWait: true });
    await flush();
    expect(ops(chat)).toEqual(["get"]);
    expect(chat.frames[0]).toEqual({ op: "get", item: first.item });
    // the wait ends, and the next made login is asked for
    waits.shift()?.();
    await flush();
    expect(chat.frames.map((frame) => (frame.op === "get" ? frame.item : frame.op))).toEqual([first.item, second.item]);
    for (let turn = 0; turn < 8; turn += 1) {
      while (waits.length > 0) {
        waits.shift()?.();
        await flush();
      }
      chat.tell();
      await flush();
    }
    const gets = chat.frames.flatMap((frame) => (frame.op === "get" ? [frame.item] : []));
    expect(gets.filter((item) => item === first.item)).toHaveLength(3);
    expect(gets.filter((item) => item === second.item)).toHaveLength(3);
    expect(ANSWER_WAIT_MS).toBeGreaterThan(0);
    expect(chat.kept.has(first.item) && chat.kept.has(second.item)).toBe(true);
  });

  it("moves on when the Sylo says the copy is not made (another device put its own first), and blocks nothing", async () => {
    const { chat, made, start } = await rig({ loginsEpoch: 1 });
    const { item } = made();
    // the copy is gone from the Sylo's side by the time of the get
    chat.madeCopies.delete(item);
    start();
    await flush();
    expect(ops(chat)).toEqual(["get"]);
    expect(chat.podLoginsHeard?.refused).toEqual({ item, code: "not_made" });
  });

  it("keeps the made login when the core refuses its copy, and writes nothing", async () => {
    const { account, chat, changes, made, start } = await rig({ loginsEpoch: 1 });
    const { sealed } = made();
    account.made.delete(hex(sealed));
    start();
    await flush();
    expect(ops(chat)).toEqual(["get"]);
    expect(changes).toEqual([]);
    expect(chat.kept.size).toBe(1);
  });
});

describe("what the adopting gives back", () => {
  it("has no member that could hold a password or a username", () => {
    type Members = keyof Extract<PodAdopted, { ok: true }> | keyof Extract<PodAdopted, { ok: false }>;
    type Others = Exclude<Members, "ok" | "item" | "code">;
    // fails to compile if a member is added: `Others` is then not `never`
    const none: [Others] extends [never] ? true : false = true;
    type KeysAnswer = Awaited<ReturnType<FakeVaultKeys["adoptPodLogin"]>>;
    type KeyMembers = Exclude<keyof Extract<KeysAnswer, { ok: true }>, "ok" | "envelope">;
    const onlyEnvelope: [KeyMembers] extends [never] ? true : false = true;
    expect([none, onlyEnvelope]).toEqual([true, true]);
  });

  it("is the item alone when it went, and the core's code when it did not", async () => {
    const { chat, vault, made } = await rig({ loginsEpoch: 1 });
    const { item, sealed } = made();
    const adopted = await vault.adoptPod(item, 1, encodeBase64url(sealed));
    expect(Object.keys(adopted).sort()).toEqual(["item", "ok"]);
    const bad = await vault.adoptPod(encodeBase64url(new Uint8Array(16).fill(5)), 1, encodeBase64url(randomBytes(1024)));
    expect(bad).toEqual({ ok: false, code: "invalid_object" });
    expect(await vault.adoptPod(item, 1, "not base64url!")).toEqual({ ok: true, item });
    expect(chat.frames).toEqual([]);
  });
});
