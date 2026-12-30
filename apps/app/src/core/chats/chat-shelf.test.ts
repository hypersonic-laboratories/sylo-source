// Where this phone keeps its chats: on a store of its own that no backup holds, sealed by its own keys under a scope nothing else is given, and gone when the
// account's device is gone from here. A lock-out made on this phone changes that device's id and its keys, and takes nothing away.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache } from "../cache/cache.ts";
import { deviceCacheSealer } from "../cache/device-sealer.ts";
import { privateShelfNamed, startWebShelvesForTests } from "../cache/shelf.ts";
import { fakeIdb } from "../cache/test-idb.ts";
import { noPhoneCore } from "../device/test-core.ts";
import { lockOutInput, newPhone, start } from "../people/test-talk.ts";
import { lockOut } from "../rotation/lock-out.ts";
import { ChatsShut, openKeptChats, SETTLE_MOST_MS, wipeChats, wipeChatsOf } from "./chat-shelf.ts";
import { chatsOf, plainDevice } from "./test-store.ts";
import { made } from "./test-world.ts";

const phone = vi.hoisted(() => ({
  folder: "/private/sylo-chats" as string | undefined,
  made: [] as { readonly id: string; readonly path?: string }[],
  disks: new Map<string, Map<string, unknown>>(),
  /** What the phone's disk refuses now, by `<store> <act>`. */
  refused: new Set<string>(),
}));

vi.mock("../cache/private-folder", () => ({ privateFolder: () => phone.folder }));
vi.mock("react-native-mmkv", () => ({
  // biome-ignore lint/style/useNamingConvention: the module's own name
  createMMKV: (options: { readonly id: string; readonly path?: string }) => {
    phone.made.push(options);
    const disk = phone.disks.get(options.id) ?? new Map<string, unknown>();
    phone.disks.set(options.id, disk);
    const take = (act: string): void => {
      if (phone.refused.has(`${options.id} ${act}`)) {
        throw new Error("the disk refuses");
      }
    };
    return {
      getBuffer: (key: string) => disk.get(key),
      getString: (key: string) => {
        take("read");
        return disk.get(key);
      },
      set: (key: string, value: unknown) => {
        take("set");
        disk.set(key, value);
      },
      remove: (key: string) => {
        take("remove");
        disk.delete(key);
      },
      clearAll: () => {
        take("clear");
        disk.clear();
      },
    };
  },
}));

const CHAT = "d.8Tvc0rD2Hl3hWjyaprAw5-GgTY1Tk5-h1lP0Bd-bRn8";
const [ann, kim] = [made("Ann's account", 32), made("Kim's account", 32)];
const [first, second] = [made("a device", 16), made("another device", 16)];
const waiting = [{ id: made("One", 16), words: "Are you coming on Friday?", at: 5, with: "QmVu" }];
const disk = (): Map<string, unknown> => phone.disks.get("sylo-chats") ?? new Map();
/** Everything on the shelf as text, as whoever has the phone's files would see it. */
const seen = (): string =>
  [...disk().entries()]
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : new TextDecoder("latin1").decode(value as ArrayBuffer)}`)
    .join("\n");

/** The module as a new start of the app has it, over the same disk. */
async function restarted(): Promise<typeof import("./chat-shelf.ts") & { readonly closeCache: typeof closeCache }> {
  vi.resetModules();
  const shelf = await import("./chat-shelf.ts");
  return { ...shelf, closeCache: (await import("../cache/cache.ts")).closeCache };
}

beforeEach(() => {
  phone.folder = "/private/sylo-chats";
  phone.refused.clear();
});
afterEach(() => {
  closeCache({ wipe: true });
  wipeChats();
});

describe("the shelf of chats", async () => {
  it("lies in the folder that no backup holds, and in no other", async () => {
    expect(await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting)).toBe(true);
    expect(phone.made.filter((each) => each.id === "sylo-chats")).toEqual([{ id: "sylo-chats", path: "/private/sylo-chats" }]);
  });

  it("is not made at all where there is no such folder", async () => {
    phone.folder = undefined;
    const before = phone.made.length;
    expect(privateShelfNamed("sylo-no-folder")).toBeUndefined();
    expect(phone.made).toHaveLength(before);
    vi.stubGlobal("document", {});
    phone.folder = "/private/sylo-chats";
    expect(await openKeptChats(plainDevice(ann, first))).toBeUndefined();
    expect(privateShelfNamed("sylo-on-the-web")).toBeUndefined();
    vi.unstubAllGlobals();
    expect(phone.made).toHaveLength(before);
  });

  it("is wiped at sign-out, whoever still holds the store", async () => {
    openCache(sealerFor(ann, first));
    const store = await openKeptChats(plainDevice(ann, first));
    await store?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: true });
    expect(disk().size).toBe(0);
    expect(store?.isOpen).toBe(false);
    expect(store?.waiting(CHAT)).toEqual([]);
    expect(await store?.keepWaiting(CHAT, waiting)).toBe(false);
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual([]);
  });

  it("stays when the cache is only closed", async () => {
    openCache(sealerFor(ann, first));
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: false });
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
  });

  it("is wiped when another account comes, by the cache's opening or by its own", async () => {
    openCache(sealerFor(ann, first));
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    openCache(sealerFor(kim, second));
    expect(disk().size).toBe(0);
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    expect((await openKeptChats(plainDevice(kim, second)))?.waiting(CHAT)).toEqual([]);
    expect(seen()).not.toContain("Friday");
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual([]);
    // each is sealed under the id of the device that has it now
    expect(disk().get("owner")).toBe(`${encodeBase64url(ann)}.${encodeBase64url(first)}`);
    await openKeptChats(plainDevice(kim, second));
    expect(disk().get("owner")).toBe(`${encodeBase64url(kim)}.${encodeBase64url(second)}`);
  });

  it("stays when the cache is wiped and it isn't known that the person is gone, and goes when somebody else comes", async () => {
    openCache(sealerFor(ann, first));
    const store = await openKeptChats(plainDevice(ann, first));
    await store?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: true, isUnsure: true });
    expect(store?.waiting(CHAT)).toEqual(waiting);
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
    closeCache({ wipe: true, isUnsure: true });
    expect((await openKeptChats(plainDevice(kim, second)))?.waiting(CHAT)).toEqual([]);
    expect(seen()).not.toContain("Friday");
  });

  it("goes when somebody else signs in, who never opens a chat", async () => {
    openCache(sealerFor(ann, first));
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: true, isUnsure: true });
    // the same person first: what waits is still there
    openCache(sealerFor(ann, second));
    expect(seen()).toContain("Friday");
    closeCache({ wipe: true, isUnsure: true });
    openCache(sealerFor(kim, second));
    expect(disk().size).toBe(0);
    // and after a restart that found nobody signed in
    closeCache({ wipe: true });
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    const next = await restarted();
    next.closeCache({ wipe: true, isUnsure: true });
    expect(seen()).toContain("Friday");
    (await import("../cache/cache.ts")).openCache(sealerFor(kim, second));
    expect(disk().size).toBe(0);
  });

  it("is wiped at the next start when the phone refused the wipe, and gives nothing before that is done", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    // the wipe of the rest goes on
    expect(() => closeCache({ wipe: true })).not.toThrow();
    expect(seen()).toContain("Friday");
    // what says so lies outside the seal, and tells nothing else
    expect([...(phone.disks.get("sylo-chats-owed") ?? [])]).toEqual([["wipe", "1"]]);
    // the same person signs in again, in this run and after a restart
    await expect(openKeptChats(plainDevice(ann, first))).rejects.toThrow(ChatsShut);
    const next = await restarted();
    await expect(next.openKeptChats(plainDevice(ann, first))).rejects.toThrow(next.ChatsShut);
    phone.refused.clear();
    const store = await next.openKeptChats(plainDevice(ann, first));
    expect(store?.waiting(CHAT)).toEqual([]);
    // it was owed once: what is kept from now on stays
    await store?.keepWaiting(CHAT, waiting);
    expect((await (await restarted()).openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
  });

  it("is wiped at the next start that finds nobody signed in, when the wipe at the sign-out was refused", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    closeCache({ wipe: true });
    phone.refused.clear();
    expect(seen()).toContain("Friday");
    (await restarted()).closeCache({ wipe: true, isUnsure: true });
    expect(disk().size).toBe(0);
  });

  it("is wiped at the next start when it couldn't even be reached for the wipe", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    const signedOut = await restarted();
    phone.folder = undefined;
    signedOut.closeCache({ wipe: true });
    phone.folder = "/private/sylo-chats";
    expect((await (await restarted()).openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual([]);
  });

  it("keeps nothing while the phone won't let go of the word that a wipe is owed: the next start would wipe it", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    closeCache({ wipe: true });
    phone.refused.clear();
    phone.refused.add("sylo-chats-owed remove");
    await expect(openKeptChats(plainDevice(ann, first))).rejects.toThrow(ChatsShut);
    phone.refused.clear();
    expect(await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting)).toBe(true);
    expect((await (await restarted()).openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
  });

  it("gives nothing in this run when the phone refused the wipe and the word of it too", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear").add("sylo-chats-owed set");
    closeCache({ wipe: true });
    await expect(openKeptChats(plainDevice(ann, first))).rejects.toThrow(ChatsShut);
    phone.refused.clear();
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual([]);
  });

  it("isn't had, and stays, while the phone won't read it or say whether a wipe is owed", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    for (const refused of ["sylo-chats read", "sylo-chats-owed read"]) {
      phone.refused.add(refused);
      await expect(openKeptChats(plainDevice(ann, first))).rejects.toThrow(ChatsShut);
      expect(() => closeCache({ wipe: true, isUnsure: true })).not.toThrow();
      phone.refused.clear();
      expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
    }
  });

  it("gives another account nothing while the last one's store can't be cleared", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    await expect(openKeptChats(plainDevice(kim, second))).rejects.toThrow(ChatsShut);
    phone.refused.clear();
    expect((await openKeptChats(plainDevice(kim, second)))?.waiting(CHAT)).toEqual([]);
  });

  it("stays when the cache opens for this account's device under a new id", async () => {
    openCache(sealerFor(ann, first));
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    openCache(sealerFor(ann, second));
    expect((await openKeptChats(plainDevice(ann, second)))?.waiting(CHAT)).toEqual(waiting);
    // and when the phone won't say just then whose the store is
    phone.refused.add("sylo-chats read");
    openCache(sealerFor(ann, first));
    phone.refused.clear();
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
  });

  it("is wiped with its own account's device, and not with another's", async () => {
    const store = await openKeptChats(plainDevice(ann, first));
    await store?.keepWaiting(CHAT, waiting);
    wipeChatsOf(encodeBase64url(kim));
    expect(store?.waiting(CHAT)).toEqual(waiting);
    wipeChatsOf(encodeBase64url(ann));
    expect(disk().size).toBe(0);
    expect(store?.isOpen).toBe(false);
  });

  it("is left as it is while the device's keys don't open, and is there once they do", async () => {
    const device = plainDevice(ann, first);
    await (await openKeptChats(device))?.keepWaiting(CHAT, waiting);
    const shut = { ...device, sealChats: async () => undefined, openChats: async () => undefined };
    const thrown = {
      ...device,
      openChats: () => Promise.reject(new Error("the keys don't open")),
    };
    await expect(openKeptChats(shut)).rejects.toThrow(ChatsShut);
    await expect(openKeptChats(thrown)).rejects.toThrow(ChatsShut);
    expect((await openKeptChats(device))?.waiting(CHAT)).toEqual(waiting);
  });

  it("lets go of a slot that is damaged, and of nothing else", async () => {
    const device = plainDevice(ann, first);
    const other = CHAT.replace("8", "9");
    const store = await openKeptChats(device);
    await store?.keepWaiting(CHAT, waiting);
    await store?.keepWaiting(other, waiting);
    const damaged = {
      ...device,
      openChats: async (_: string, slot: string, envelope: Uint8Array) => (slot === "waiting:0" ? undefined : envelope.slice()),
    };
    const again = await openKeptChats(damaged);
    expect(again?.waiting(CHAT)).toEqual([]);
    expect(again?.waiting(other)).toEqual(waiting);
  });
});

describe("the shelf of chats, read by a device that answers later", () => {
  /** A device of Ann's whose opens wait until the test lets them go, as a browser's key page answers by `postMessage`. */
  const slowDevice = () => {
    const held: (() => void)[] = [];
    const device = {
      ...plainDevice(ann, first),
      openChats: (_name: string, _slot: string, envelope: Uint8Array) =>
        new Promise<Uint8Array>((resolve) => {
          held.push(() => resolve(envelope.slice()));
        }),
    };
    const giveAll = async (): Promise<void> => {
      for (let turns = 0; turns < 100; turns += 1) {
        held.shift()?.();
        await Promise.resolve();
      }
    };
    return { device, giveAll };
  };

  it("gives nothing of what it read when it was wiped meanwhile, and puts nothing back", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    const { device, giveAll } = slowDevice();
    const opening = openKeptChats(device);
    wipeChats();
    await giveAll();
    await expect(opening).rejects.toThrow(ChatsShut);
    expect(disk().size).toBe(0);
    expect((await openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual([]);
  });

  it("touches nothing on the shelf from an open a wipe left behind, though a slot of it didn't open, while the next store writes there", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    // the list of chats, the first slot on the shelf (`s:1`), doesn't open for the slow device: it would be let go of
    const held: (() => void)[] = [];
    const damaged = {
      ...plainDevice(ann, first),
      openChats: (_name: string, slot: string, envelope: Uint8Array) =>
        new Promise<Uint8Array | undefined>((resolve) => {
          held.push(() => resolve(slot === "chats" ? undefined : envelope.slice()));
        }),
    };
    const opening = openKeptChats(damaged);
    for (let turns = 0; turns < 10 && held.length === 0; turns += 1) {
      await Promise.resolve();
    }
    // the index is open; then a wipe, and the next store writes its own list of chats at `s:1`
    held.shift()?.();
    for (let turns = 0; turns < 10; turns += 1) {
      await Promise.resolve();
    }
    wipeChats();
    const next = await openKeptChats(plainDevice(ann, first));
    expect(await next?.keepWaiting(CHAT, waiting)).toBe(true);
    for (let turns = 0; turns < 100; turns += 1) {
      held.shift()?.();
      await Promise.resolve();
    }
    await expect(opening).rejects.toThrow(ChatsShut);
    expect(next?.waiting(CHAT)).toEqual(waiting);
    expect((await (await restarted()).openKeptChats(plainDevice(ann, first)))?.waiting(CHAT)).toEqual(waiting);
  });

  it("writes what it already took before a store opened again on the same shelf reads it, though the seal answers later", async () => {
    const held: (() => void)[] = [];
    const device = {
      ...plainDevice(ann, first),
      sealChats: (_name: string, _slot: string, plaintext: Uint8Array) =>
        new Promise<Uint8Array>((resolve) => {
          held.push(() => resolve(plaintext.slice()));
        }),
    };
    const giveAll = async (): Promise<void> => {
      for (let turns = 0; turns < 200; turns += 1) {
        held.shift()?.();
        await Promise.resolve();
      }
    };
    const store = await openKeptChats(device);
    // `send` took it, and returned true: the seal hasn't answered yet when the store is opened again
    const kept = store?.keepWaiting(CHAT, waiting);
    const again = openKeptChats(device);
    await giveAll();
    expect(await kept).toBe(true);
    expect((await again)?.waiting(CHAT)).toEqual(waiting);
    // a wipe still lets go of what waits to be sealed
    const before = (await openKeptChats(device))?.keepWaiting(CHAT, [...waiting, ...waiting]);
    wipeChats();
    await giveAll();
    expect(await before).toBe(false);
    expect(disk().size).toBe(0);
  });

  it("gives nothing when another open came while it read, and the later one gives the store", async () => {
    await (await openKeptChats(plainDevice(ann, first)))?.keepWaiting(CHAT, waiting);
    const { device, giveAll } = slowDevice();
    const earlier = openKeptChats(device);
    const later = openKeptChats(plainDevice(ann, first));
    await giveAll();
    await expect(earlier).rejects.toThrow(ChatsShut);
    const store = await later;
    expect([store?.isOpen, store?.waiting(CHAT)]).toEqual([true, waiting]);
  });
});

describe("the shelf of chats, sealed by a browser's key page that doesn't answer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets the store before it go after its limit, so the next open isn't held up, and a store let go of is settled at once", async () => {
    vi.useFakeTimers();
    // the key page is gone or stuck: its seals never answer
    const silent = { ...plainDevice(ann, first), sealChats: () => new Promise<Uint8Array | undefined>(() => undefined) };
    const store = await openKeptChats(silent);
    let isKept: boolean | undefined;
    void store?.keepWaiting(CHAT, waiting).then((kept) => {
      isKept = kept;
    });
    let next: Awaited<ReturnType<typeof openKeptChats>> | "waiting" = "waiting";
    void openKeptChats(plainDevice(ann, first)).then((opened) => {
      next = opened;
    });
    await vi.advanceTimersByTimeAsync(SETTLE_MOST_MS - 1);
    expect(next).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(next).not.toBe("waiting");
    expect((next as unknown as Awaited<ReturnType<typeof openKeptChats>>)?.isOpen).toBe(true);
    // what the silent page never sealed went nowhere, and the store it was taken by waits for nothing now
    expect((next as unknown as Awaited<ReturnType<typeof openKeptChats>>)?.waiting(CHAT)).toEqual([]);
    expect(isKept).toBeUndefined();
    let isSettled = false;
    void store?.settled().then(() => {
      isSettled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(isSettled).toBe(true);
  });
});

describe("in a browser, the shelf of chats", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lies in a database of its own in the app origin's IndexedDB, the key page's envelopes alone, opens again from there, and is wiped at sign-out", async () => {
    const idb = fakeIdb();
    vi.stubGlobal("document", {});
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("indexedDB", idb);
    startWebShelvesForTests(() => idb);
    // a key page's seal: what lies on disk is never the plaintext
    const sealed = (plaintext: Uint8Array) => Uint8Array.from([0x73, ...plaintext.map((byte) => byte ^ 0x5a)]);
    const browser = {
      ...plainDevice(ann, first),
      sealChats: async (_name: string, _slot: string, plaintext: Uint8Array) => sealed(plaintext),
      openChats: async (_name: string, _slot: string, envelope: Uint8Array) =>
        envelope[0] === 0x73 ? envelope.slice(1).map((byte) => byte ^ 0x5a) : undefined,
    };
    const store = await openKeptChats(browser);
    expect(store?.isOpen).toBe(true);
    expect(await store?.keepWaiting(CHAT, waiting)).toBe(true);
    for (let turns = 0; turns < 20; turns += 1) {
      await Promise.resolve();
    }
    const onDisk = idb.values("sylo-chats");
    expect(onDisk.length).toBeGreaterThan(1);
    expect(onDisk.map((value) => (value instanceof Uint8Array ? new TextDecoder("latin1").decode(value) : String(value))).join("\n")).not.toContain("Friday");
    // nothing of it lies on a phone's store, nor on the page's other shelves
    expect([...(phone.disks.get("sylo-chats")?.values() ?? [])]).toEqual([]);
    // the page loads again: the store is read from IndexedDB, as the key page opens it
    const again = await restarted();
    expect((await again.openKeptChats(browser))?.waiting(CHAT)).toEqual(waiting);
    again.wipeChats();
    for (let turns = 0; turns < 20; turns += 1) {
      await Promise.resolve();
    }
    expect(idb.values("sylo-chats")).toEqual([]);
  });
});

/** The cache's seal for a device, sealing nothing. */
function sealerFor(account: Uint8Array, id: Uint8Array) {
  return deviceCacheSealer({
    id,
    account: () => account,
    sealCache: (_slot, plaintext) => plaintext.slice(),
    openCache: (_slot, envelope) => envelope.slice(),
  });
}

describe.skipIf(noPhoneCore)("a phone's own seal of its chats", async () => {
  it("shows whoever has the files neither the words nor what is kept, and opens for this device alone", async () => {
    const mine = await newPhone();
    await (await openKeptChats(chatsOf(mine.device)))?.keepWaiting(CHAT, waiting);
    expect(disk().size).toBeGreaterThan(2);
    for (const hidden of ["Friday", CHAT]) {
      expect(seen()).not.toContain(hidden);
    }
    const again = await start(mine);
    expect((await openKeptChats(chatsOf(again.device)))?.waiting(CHAT)).toEqual(waiting);
    // its chats don't open as its cache does, nor its cache as its chats
    const name = encodeBase64url(mine.device.id);
    const sealed = mine.device.sealChats(name, "list", made("One", 16)) ?? new Uint8Array();
    expect(mine.device.openChats(name, "list", sealed)).toEqual(made("One", 16));
    expect(mine.device.openCache("list", sealed)).toBeUndefined();
    expect(mine.device.openChats(name, "reads", sealed)).toBeUndefined();
    const other = await newPhone();
    expect(other.device.openChats(name, "list", sealed)).toBeUndefined();
  });

  it("opens after this phone locked another device out, with what waited to be sent and what is kept after", async () => {
    const mine = await newPhone();
    const id = encodeBase64url(mine.device.id);
    await (await openKeptChats(chatsOf(mine.device)))?.keepWaiting(CHAT, waiting);
    expect(await lockOut(lockOutInput(mine), { way: "biometric", newWords: true }, "prompt")).toMatchObject({ ok: true });
    expect(encodeBase64url(mine.device.id)).not.toBe(id);
    const store = await openKeptChats(chatsOf(mine.device));
    expect(store?.waiting(CHAT)).toEqual(waiting);
    expect(await store?.keepReads({ [CHAT]: { seq: 4, count: 2 } })).toBe(true);
    const again = await openKeptChats(chatsOf((await start(mine)).device));
    expect(again?.waiting(CHAT)).toEqual(waiting);
    expect(again?.reads()).toEqual({ [CHAT]: { seq: 4, count: 2 } });
  });
});
