// The copies of "On its own" logins this device keeps in step with its Vault (client protocol, rules 1091 and 1092): a login that says `own` is made and put (the
// `logins` epoch added to the chain first when it lists none), a switch to "Ask me first", a delete or an edit is followed by a drop or the new version, a reconcile on each session
// puts what is missing or old and drops what is no live `own` login, a drop that was lost goes again, a refusal never loops, and a store build, a companion or a Sylo that keeps
// no copies is sent nothing. The sub-intent for `logins` is held only while the Vault has an `own` login. The stand-in keys make the copy opaque: the real core's is in pod-copy.real.test.ts.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { holdsOwnLogin, PodCopy } from "./pod-copy.ts";
import { vaultRecords } from "./records.ts";
import { FakeChat, flush } from "./test-pod-chat.ts";
import { type FakeVaultKeys, fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };

interface Rig {
  readonly backend: ReturnType<typeof fakeVaultBackend>;
  readonly account: ReturnType<typeof fakeAccount>;
  readonly keys: FakeVaultKeys;
  readonly vault: VaultCore;
  readonly chat: FakeChat;
  start(): PodCopy;
}

const live: PodCopy[] = [];
afterEach(() => {
  for (const copy of live.splice(0)) {
    copy.dispose();
  }
});

async function rig(options: { loginsEpoch?: number } = {}): Promise<Rig> {
  const account = fakeAccount(1);
  account.loginsEpoch = options.loginsEpoch ?? 0;
  const backend = fakeVaultBackend(account);
  const keys = fakeVaultKeys(account);
  let next = 0;
  const vault = new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => NOW,
    newId: () => {
      next += 1;
      return encodeBase64url(new Uint8Array(16).fill(next));
    },
  });
  await vault.refresh();
  const chat = new FakeChat();
  return {
    backend,
    account,
    keys,
    vault,
    chat,
    start: (more = {}) => {
      const copy = new PodCopy({ chat, vault, ...more, later: () => () => undefined });
      live.push(copy);
      return copy;
    },
  };
}

const idOf = (added: Awaited<ReturnType<VaultCore["addLogin"]>>): string => (added.ok ? added.login.id : "");
const puts = (chat: FakeChat) => chat.frames.filter((frame) => frame.op === "put");
const drops = (chat: FakeChat) => chat.frames.filter((frame) => frame.op === "drop");

describe("putting the copy of an `own` login", () => {
  it("makes it in one call of the core and puts its item, version, epoch, domains and seal, adding the `logins` epoch first when the chain lists none", async () => {
    const { vault, chat, keys, account, start } = await rig();
    start();
    const id = idOf(await vault.addLogin({ site: "login.example.com" }, LOGIN, "own"));
    await flush();
    expect(account.loginsEpoch).toBe(1);
    expect(keys.loginsHeads).toHaveLength(1);
    expect(keys.podSealed).toHaveLength(1);
    expect(puts(chat)).toEqual([
      { op: "put", put: { item: id, version: 1, epoch: 1, domains: ["example.com"], sealed: encodeBase64url(keys.podSealed[0]?.sealed ?? new Uint8Array()) } },
    ]);
    expect(chat.kept.get(id)).toEqual({ version: 1, epoch: 1 });
    // nothing else was asked of the core: no password reached the app
    expect(keys.openedWhole).toEqual([]);
  });

  it("adds the epoch once, and none when the chain lists it already", async () => {
    const first = await rig();
    first.start();
    await first.vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await first.vault.addLogin({ site: "b.example.org" }, LOGIN, "own");
    await flush();
    expect(first.keys.loginsHeads).toHaveLength(1);
    expect(puts(first.chat)).toHaveLength(2);
    const second = await rig({ loginsEpoch: 3 });
    second.start();
    await second.vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    expect(second.keys.loginsHeads).toHaveLength(0);
    expect(puts(second.chat)).toMatchObject([{ put: { epoch: 3 } }]);
  });

  it("puts nothing for a login that says `ask` or says nothing", async () => {
    const { vault, chat, keys, start } = await rig({ loginsEpoch: 1 });
    start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "ask");
    await vault.addLogin({ site: "b.example.org" }, LOGIN);
    await flush();
    expect(chat.frames).toEqual([]);
    expect(keys.podSealed).toEqual([]);
  });

  it("puts the new version when the password or the site is edited, and again on a switch to `own`", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "ask"));
    await flush();
    expect(chat.frames).toEqual([]);
    await vault.setFills(id, "own");
    await flush();
    expect(puts(chat).map((frame) => frame.op === "put" && frame.put.version)).toEqual([2]);
    await vault.editLogin(id, { password: "another long passphrase" });
    await flush();
    expect(puts(chat).map((frame) => frame.op === "put" && frame.put.version)).toEqual([2, 3]);
    await vault.editLogin(id, { site: "b.example.org" });
    await flush();
    expect(puts(chat).map((frame) => frame.op === "put" && frame.put.version)).toEqual([2, 3, 4]);
    expect(puts(chat).at(-1)).toMatchObject({ put: { domains: ["example.org"] } });
    expect(chat.kept.get(id)?.version).toBe(4);
  });

  it("puts every new version of a login edited again and again in one connection, each with attempts of its own", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    await flush();
    for (const password of ["one long passphrase", "two long passphrase", "three long passphrase", "four long passphrase", "five long passphrase"]) {
      await vault.editLogin(id, { password });
      await flush();
    }
    expect(puts(chat).map((frame) => frame.op === "put" && frame.put.version)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(chat.kept.get(id)?.version).toBe(6);
  });
});

describe("how often a copy is made (the core's call is the costly step of a pass)", () => {
  it("makes and puts a copy no more than `MOST_PER_ITEM` times on one connection when the Sylo never answers, however often the list changes", async () => {
    const { vault, chat, keys } = await rig({ loginsEpoch: 1 });
    // a Sylo that keeps the put and says nothing, so each wait for its answer ends at its time
    chat.podLoginPut = (put) => {
      chat.frames.push({ op: "put", put });
      return true;
    };
    const copy = new PodCopy({
      chat,
      vault,
      later: (_ms, run) => {
        queueMicrotask(run);
        return () => undefined;
      },
    });
    live.push(copy);
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    for (let turn = 0; turn < 12; turn += 1) {
      chat.tell();
      await flush();
    }
    expect(puts(chat).length).toBeLessThanOrEqual(3);
    // the copy itself is made no more often than it is put: the pass that is refused its attempt makes none
    expect(keys.podSealed.length).toBeLessThanOrEqual(3);
  });
});

describe("a copy made before a never-fill site was added or removed (crypto objects spec, rule 299)", () => {
  it("is made and put again at the same version, with the hosts the person never fills as they are now", async () => {
    const { vault, chat, keys, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "login.example.com" }, LOGIN, "own"));
    await flush();
    expect(keys.podSealed.map((made) => made.neverFill)).toEqual([[]]);
    await vault.addNeverFill("login.example.com");
    await flush();
    expect(keys.podSealed.map((made) => made.neverFill)).toEqual([[], ["login.example.com"]]);
    expect(puts(chat).map((frame) => frame.op === "put" && [frame.put.item, frame.put.version])).toEqual([
      [id, 1],
      [id, 1],
    ]);
    // the site goes off the list: the copy is made again without it
    const listed = vault.getSnapshot().neverFill[0];
    await vault.remove(listed?.id ?? "");
    await flush();
    expect(keys.podSealed.at(-1)?.neverFill).toEqual([]);
    expect(puts(chat)).toHaveLength(3);
  });

  it("is made again for every `own` login, each time the set changes, however many times in one connection", async () => {
    const { vault, chat, keys, start } = await rig({ loginsEpoch: 1 });
    start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await vault.addLogin({ site: "b.example.org" }, LOGIN, "own");
    await flush();
    for (const host of ["one.example.net", "two.example.net", "three.example.net", "four.example.net", "five.example.net"]) {
      await vault.addNeverFill(host);
      await flush();
    }
    expect(puts(chat)).toHaveLength(2 + 5 * 2);
    expect(keys.podSealed.at(-1)?.neverFill).toHaveLength(5);
    // nothing changed: nothing is put
    chat.tell();
    await flush();
    expect(puts(chat)).toHaveLength(12);
  });

  it("is put again on each connection, since a copy another device made may carry another set", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    chat.takesVaultPod = false;
    chat.connectionChanged();
    await flush();
    chat.takesVaultPod = true;
    chat.tell();
    await flush();
    expect(puts(chat)).toHaveLength(2);
  });

  it("is not put until the vault has read every never-fill record", async () => {
    const account = fakeAccount(1);
    account.loginsEpoch = 1;
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    const vault = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
    });
    expect(vault.neverSet()).toBeUndefined();
    await vault.refresh();
    expect(vault.neverSet()).toBe("");
  });
});

describe("taking the copy away", () => {
  it("sends the drop as the write of the vault record is told when the login is switched to `ask`", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    await flush();
    expect(chat.kept.has(id)).toBe(true);
    await vault.setFills(id, "ask");
    // the drop is sent in the same turn the write resolves, before anything else happens
    await Promise.resolve();
    expect(drops(chat)).toEqual([{ op: "drop", item: id }]);
    await flush();
    expect(chat.kept.has(id)).toBe(false);
  });

  it("sends the drop when the login is deleted", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    await flush();
    await vault.remove(id);
    await Promise.resolve();
    expect(drops(chat)).toEqual([{ op: "drop", item: id }]);
    await flush();
    expect(chat.kept.size).toBe(0);
  });

  it("drops the last copy when the last `own` login goes, and keeps the others", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const one = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    const two = idOf(await vault.addLogin({ site: "b.example.org" }, LOGIN, "own"));
    await flush();
    await vault.setFills(one, "ask");
    await flush();
    expect([...chat.kept.keys()]).toEqual([two]);
    await vault.remove(two);
    await flush();
    expect(chat.kept.size).toBe(0);
    expect(drops(chat).map((frame) => frame.op === "drop" && frame.item)).toEqual([one, two]);
  });

  it("sends a drop again at the next change when the first was lost", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    await flush();
    chat.lose = true;
    await vault.setFills(id, "ask");
    await flush();
    expect(chat.kept.has(id)).toBe(true);
    chat.lose = false;
    await vault.addLogin({ site: "other.example.net" }, LOGIN, "ask");
    await flush();
    expect(chat.kept.has(id)).toBe(false);
    expect(drops(chat)).toHaveLength(2);
  });
});

describe("reconciling on a session", () => {
  it("puts what the pod lacks, a lower version and an older epoch, and drops every copy that is no live `own` login", async () => {
    const { vault, chat, account, start } = await rig({ loginsEpoch: 1 });
    const missing = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    const behind = idOf(await vault.addLogin({ site: "b.example.org" }, LOGIN, "own"));
    const old = idOf(await vault.addLogin({ site: "c.example.net" }, LOGIN, "own"));
    const current = idOf(await vault.addLogin({ site: "d.example.io" }, LOGIN, "own"));
    const ask = idOf(await vault.addLogin({ site: "e.example.dev" }, LOGIN, "ask"));
    await vault.setFills(behind, "own");
    // the chain turned `logins` to epoch 2 since some copies were made
    account.loginsEpoch = 2;
    const gone = encodeBase64url(new Uint8Array(16).fill(99));
    chat.kept.set(behind, { version: 1, epoch: 2 });
    chat.kept.set(old, { version: 1, epoch: 1 });
    chat.kept.set(current, { version: 1, epoch: 2 });
    chat.kept.set(ask, { version: 1, epoch: 2 });
    chat.kept.set(gone, { version: 3, epoch: 2 });
    chat.tell();
    start();
    await flush();
    expect(new Set(drops(chat).map((frame) => frame.op === "drop" && frame.item))).toEqual(new Set([ask, gone]));
    const put = new Map(puts(chat).map((frame) => (frame.op === "put" ? [frame.put.item, frame.put] : ["", undefined])));
    // every `own` login is put once on a connection, since a copy another device made may carry another never-fill set; one already at the right version and
    // epoch is replaced all the same (a put at the version kept replaces it)
    expect(new Set(put.keys())).toEqual(new Set([missing, behind, old, current]));
    expect(put.get(old)).toMatchObject({ version: 1, epoch: 2 });
    expect(put.get(behind)).toMatchObject({ version: 2, epoch: 2 });
    expect([...chat.kept.keys()].sort()).toEqual([missing, behind, old, current].sort());
    // a second pass finds nothing to do
    const before = chat.frames.length;
    chat.tell();
    await flush();
    expect(chat.frames).toHaveLength(before);
  });

  it("reconciles nothing before the vault is read, and drops nothing then", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    const vault = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
    });
    const chat = new FakeChat();
    chat.kept.set("x".repeat(22), { version: 1, epoch: 1 });
    chat.tell();
    live.push(new PodCopy({ chat, vault, later: () => () => undefined }));
    await flush();
    expect(chat.frames).toEqual([]);
    await vault.refresh();
    await flush();
    expect(drops(chat)).toHaveLength(1);
  });
});

describe("who puts, and when", () => {
  it("a connection that does not speak `vault_pod` (a companion's, or an older Sylo's) is sent nothing and holds no lease", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    chat.takesVaultPod = false;
    chat.podLoginsHeard = undefined;
    start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    expect(chat.frames).toEqual([]);
    expect(chat.leases).toEqual([]);
  });

  it("a Sylo that keeps no copies (`on: false`) is sent nothing", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    chat.off = true;
    chat.tell();
    start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    expect(chat.frames).toEqual([]);
    expect(chat.leases).toEqual([]);
  });

  it("`pod_off` on a put stops the puts for the connection, with no retry, and lets the lease go", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    // the Sylo's mode changed after the sync said it keeps copies: the put is refused
    chat.off = true;
    chat.podLoginsHeard = { type: "pod_logins", on: true, logins: [] };
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    expect(puts(chat)).toHaveLength(1);
    await vault.addLogin({ site: "b.example.org" }, LOGIN, "own");
    await vault.editLogin(idOf(await vault.addLogin({ site: "c.example.net" }, LOGIN, "own")), { password: "another long passphrase" });
    await flush();
    expect(puts(chat)).toHaveLength(1);
    expect(chat.leases.at(-1)).toBe(false);
  });

  it("a connection that goes away takes `pod_off` with it: the next one puts again", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    chat.off = true;
    chat.podLoginsHeard = { type: "pod_logins", on: true, logins: [] };
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    expect(puts(chat)).toHaveLength(1);
    // the connection ends, and the next one's Sylo keeps copies
    chat.takesVaultPod = false;
    chat.connectionChanged();
    await flush();
    chat.off = false;
    chat.takesVaultPod = true;
    chat.tell();
    await flush();
    expect(puts(chat)).toHaveLength(2);
    expect(chat.kept.size).toBe(1);
  });

  it("`too_many` stops the puts of that item for the connection, with no retry, and leaves the others", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    chat.full = true;
    const full = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    await flush();
    expect(puts(chat)).toHaveLength(1);
    chat.full = false;
    chat.kept.set("y".repeat(22), { version: 1, epoch: 1 });
    await vault.editLogin(full, { password: "another long passphrase" });
    await vault.addLogin({ site: "b.example.org" }, LOGIN, "own");
    await flush();
    // the refused item is not put again; the other login is
    expect(puts(chat).map((frame) => frame.op === "put" && frame.put.item === full)).toEqual([true, false]);
  });

  it("`stale_item` is not put again until the vault holds a newer version", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "ask"));
    chat.kept.set(id, { version: 9, epoch: 1 });
    chat.tell();
    await vault.setFills(id, "own");
    await flush();
    expect(puts(chat)).toHaveLength(1);
    chat.tell();
    await flush();
    await vault.addLogin({ site: "b.example.org" }, LOGIN, "ask");
    await flush();
    expect(puts(chat)).toHaveLength(1);
  });
});

describe("the sub-intent for `logins`", () => {
  it("is held while the vault has an `own` login and the Sylo keeps copies, and let go after the last", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    await flush();
    expect(chat.leases).toEqual([]);
    const id = idOf(await vault.addLogin({ site: "a.example.com" }, LOGIN, "own"));
    await flush();
    expect(chat.leases).toEqual([true]);
    await vault.setFills(id, "ask");
    await flush();
    expect(chat.leases).toEqual([true, false]);
  });

  it("is not held for a vault with only `ask` logins", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "ask");
    await flush();
    expect(chat.leases).toEqual([]);
  });

  it("is let go when the copies are disposed", async () => {
    const { vault, chat, start } = await rig({ loginsEpoch: 1 });
    const copy = start();
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    await flush();
    copy.dispose();
    expect(chat.leases.at(-1)).toBe(false);
  });
});

describe("whether a task key may name `logins`", () => {
  it("says yes once the vault is read and has an `own` login, no for one with none, and waits for a vault that is still being read", async () => {
    const { vault, backend, account } = await rig({ loginsEpoch: 1 });
    expect(await holdsOwnLogin(vault)).toBe(false);
    await vault.addLogin({ site: "a.example.com" }, LOGIN, "own");
    expect(await holdsOwnLogin(vault)).toBe(true);
    // another device of the account, still reading: the answer comes when its read ends
    const other = new VaultCore({
      keys: async () => fakeVaultKeys(account),
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
    });
    const waiting = holdsOwnLogin(other);
    await other.refresh();
    expect(await waiting).toBe(true);
  });

  it("says no when the vault is not read in time", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    const reading = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
    });
    expect(
      await holdsOwnLogin(reading, (_ms, run) => {
        run();
        return () => undefined;
      }),
    ).toBe(false);
  });
});
