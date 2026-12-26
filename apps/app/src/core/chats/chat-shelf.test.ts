// Where this phone keeps its chats: on a store of its own that no backup holds, sealed by its own keys under a scope nothing else is given, and gone when the
// account's device is gone from here. A lock-out made on this phone changes that device's id and its keys, and takes nothing away.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache } from "../cache/cache.ts";
import { deviceCacheSealer } from "../cache/device-sealer.ts";
import { privateShelfNamed } from "../cache/shelf.ts";
import { noPhoneCore } from "../device/test-core.ts";
import { lockOutInput, newPhone, start } from "../people/test-talk.ts";
import { lockOut } from "../rotation/lock-out.ts";
import { ChatsShut, openKeptChats, wipeChats, wipeChatsOf } from "./chat-shelf.ts";
import { plainDevice } from "./test-store.ts";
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

describe("the shelf of chats", () => {
  it("lies in the folder that no backup holds, and in no other", () => {
    expect(openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting)).toBe(true);
    expect(phone.made.filter((each) => each.id === "sylo-chats")).toEqual([{ id: "sylo-chats", path: "/private/sylo-chats" }]);
  });

  it("is not made at all where there is no such folder", () => {
    phone.folder = undefined;
    const before = phone.made.length;
    expect(privateShelfNamed("sylo-no-folder")).toBeUndefined();
    expect(phone.made).toHaveLength(before);
    vi.stubGlobal("document", {});
    phone.folder = "/private/sylo-chats";
    expect(openKeptChats(plainDevice(ann, first))).toBeUndefined();
    expect(privateShelfNamed("sylo-on-the-web")).toBeUndefined();
    vi.unstubAllGlobals();
    expect(phone.made).toHaveLength(before);
  });

  it("is wiped at sign-out, whoever still holds the store", () => {
    openCache(sealerFor(ann, first));
    const store = openKeptChats(plainDevice(ann, first));
    store?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: true });
    expect(disk().size).toBe(0);
    expect(store?.isOpen).toBe(false);
    expect(store?.waiting(CHAT)).toEqual([]);
    expect(store?.keepWaiting(CHAT, waiting)).toBe(false);
    expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual([]);
  });

  it("stays when the cache is only closed", () => {
    openCache(sealerFor(ann, first));
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: false });
    expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual(waiting);
  });

  it("is wiped when another account comes, by the cache's opening or by its own", () => {
    openCache(sealerFor(ann, first));
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    openCache(sealerFor(kim, second));
    expect(disk().size).toBe(0);
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    expect(openKeptChats(plainDevice(kim, second))?.waiting(CHAT)).toEqual([]);
    expect(seen()).not.toContain("Friday");
    expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual([]);
    // each is sealed under the id of the device that has it now
    expect(disk().get("owner")).toBe(`${encodeBase64url(ann)}.${encodeBase64url(first)}`);
    openKeptChats(plainDevice(kim, second));
    expect(disk().get("owner")).toBe(`${encodeBase64url(kim)}.${encodeBase64url(second)}`);
  });

  it("stays when the cache is wiped and it isn't known that the person is gone, and goes when somebody else comes", () => {
    openCache(sealerFor(ann, first));
    const store = openKeptChats(plainDevice(ann, first));
    store?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: true, isUnsure: true });
    expect(store?.waiting(CHAT)).toEqual(waiting);
    expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual(waiting);
    closeCache({ wipe: true, isUnsure: true });
    expect(openKeptChats(plainDevice(kim, second))?.waiting(CHAT)).toEqual([]);
    expect(seen()).not.toContain("Friday");
  });

  it("goes when somebody else signs in, who never opens a chat", async () => {
    openCache(sealerFor(ann, first));
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    closeCache({ wipe: true, isUnsure: true });
    // the same person first: what waits is still there
    openCache(sealerFor(ann, second));
    expect(seen()).toContain("Friday");
    closeCache({ wipe: true, isUnsure: true });
    openCache(sealerFor(kim, second));
    expect(disk().size).toBe(0);
    // and after a restart that found nobody signed in
    closeCache({ wipe: true });
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    const next = await restarted();
    next.closeCache({ wipe: true, isUnsure: true });
    expect(seen()).toContain("Friday");
    (await import("../cache/cache.ts")).openCache(sealerFor(kim, second));
    expect(disk().size).toBe(0);
  });

  it("is wiped at the next start when the phone refused the wipe, and gives nothing before that is done", async () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    // the wipe of the rest goes on
    expect(() => closeCache({ wipe: true })).not.toThrow();
    expect(seen()).toContain("Friday");
    // what says so lies outside the seal, and tells nothing else
    expect([...(phone.disks.get("sylo-chats-owed") ?? [])]).toEqual([["wipe", "1"]]);
    // the same person signs in again, in this run and after a restart
    expect(() => openKeptChats(plainDevice(ann, first))).toThrow(ChatsShut);
    const next = await restarted();
    expect(() => next.openKeptChats(plainDevice(ann, first))).toThrow(next.ChatsShut);
    phone.refused.clear();
    const store = next.openKeptChats(plainDevice(ann, first));
    expect(store?.waiting(CHAT)).toEqual([]);
    // it was owed once: what is kept from now on stays
    store?.keepWaiting(CHAT, waiting);
    expect((await restarted()).openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual(waiting);
  });

  it("is wiped at the next start that finds nobody signed in, when the wipe at the sign-out was refused", async () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    closeCache({ wipe: true });
    phone.refused.clear();
    expect(seen()).toContain("Friday");
    (await restarted()).closeCache({ wipe: true, isUnsure: true });
    expect(disk().size).toBe(0);
  });

  it("is wiped at the next start when it couldn't even be reached for the wipe", async () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    const signedOut = await restarted();
    phone.folder = undefined;
    signedOut.closeCache({ wipe: true });
    phone.folder = "/private/sylo-chats";
    expect((await restarted()).openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual([]);
  });

  it("keeps nothing while the phone won't let go of the word that a wipe is owed: the next start would wipe it", async () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    closeCache({ wipe: true });
    phone.refused.clear();
    phone.refused.add("sylo-chats-owed remove");
    expect(() => openKeptChats(plainDevice(ann, first))).toThrow(ChatsShut);
    phone.refused.clear();
    expect(openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting)).toBe(true);
    expect((await restarted()).openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual(waiting);
  });

  it("gives nothing in this run when the phone refused the wipe and the word of it too", () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear").add("sylo-chats-owed set");
    closeCache({ wipe: true });
    expect(() => openKeptChats(plainDevice(ann, first))).toThrow(ChatsShut);
    phone.refused.clear();
    expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual([]);
  });

  it("isn't had, and stays, while the phone won't read it or say whether a wipe is owed", () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    for (const refused of ["sylo-chats read", "sylo-chats-owed read"]) {
      phone.refused.add(refused);
      expect(() => openKeptChats(plainDevice(ann, first))).toThrow(ChatsShut);
      expect(() => closeCache({ wipe: true, isUnsure: true })).not.toThrow();
      phone.refused.clear();
      expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual(waiting);
    }
  });

  it("gives another account nothing while the last one's store can't be cleared", () => {
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    phone.refused.add("sylo-chats clear");
    expect(() => openKeptChats(plainDevice(kim, second))).toThrow(ChatsShut);
    phone.refused.clear();
    expect(openKeptChats(plainDevice(kim, second))?.waiting(CHAT)).toEqual([]);
  });

  it("stays when the cache opens for this account's device under a new id", () => {
    openCache(sealerFor(ann, first));
    openKeptChats(plainDevice(ann, first))?.keepWaiting(CHAT, waiting);
    openCache(sealerFor(ann, second));
    expect(openKeptChats(plainDevice(ann, second))?.waiting(CHAT)).toEqual(waiting);
    // and when the phone won't say just then whose the store is
    phone.refused.add("sylo-chats read");
    openCache(sealerFor(ann, first));
    phone.refused.clear();
    expect(openKeptChats(plainDevice(ann, first))?.waiting(CHAT)).toEqual(waiting);
  });

  it("is wiped with its own account's device, and not with another's", () => {
    const store = openKeptChats(plainDevice(ann, first));
    store?.keepWaiting(CHAT, waiting);
    wipeChatsOf(encodeBase64url(kim));
    expect(store?.waiting(CHAT)).toEqual(waiting);
    wipeChatsOf(encodeBase64url(ann));
    expect(disk().size).toBe(0);
    expect(store?.isOpen).toBe(false);
  });

  it("is left as it is while the device's keys don't open, and is there once they do", () => {
    const device = plainDevice(ann, first);
    openKeptChats(device)?.keepWaiting(CHAT, waiting);
    const shut = { ...device, sealChats: () => undefined, openChats: () => undefined };
    const thrown = {
      ...device,
      openChats: () => {
        throw new Error("the keys don't open");
      },
    };
    expect(() => openKeptChats(shut)).toThrow(ChatsShut);
    expect(() => openKeptChats(thrown)).toThrow(ChatsShut);
    expect(openKeptChats(device)?.waiting(CHAT)).toEqual(waiting);
  });

  it("lets go of a slot that is damaged, and of nothing else", () => {
    const device = plainDevice(ann, first);
    const other = CHAT.replace("8", "9");
    const store = openKeptChats(device);
    store?.keepWaiting(CHAT, waiting);
    store?.keepWaiting(other, waiting);
    const damaged = { ...device, openChats: (_: string, slot: string, envelope: Uint8Array) => (slot === "waiting:0" ? undefined : envelope.slice()) };
    const again = openKeptChats(damaged);
    expect(again?.waiting(CHAT)).toEqual([]);
    expect(again?.waiting(other)).toEqual(waiting);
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

describe.skipIf(noPhoneCore)("a phone's own seal of its chats", () => {
  it("shows whoever has the files neither the words nor what is kept, and opens for this device alone", async () => {
    const mine = await newPhone();
    openKeptChats(mine.device)?.keepWaiting(CHAT, waiting);
    expect(disk().size).toBeGreaterThan(2);
    for (const hidden of ["Friday", CHAT]) {
      expect(seen()).not.toContain(hidden);
    }
    const again = await start(mine);
    expect(openKeptChats(again.device)?.waiting(CHAT)).toEqual(waiting);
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
    openKeptChats(mine.device)?.keepWaiting(CHAT, waiting);
    expect(await lockOut(lockOutInput(mine), { way: "biometric", newWords: true }, "prompt")).toMatchObject({ ok: true });
    expect(encodeBase64url(mine.device.id)).not.toBe(id);
    const store = openKeptChats(mine.device);
    expect(store?.waiting(CHAT)).toEqual(waiting);
    expect(store?.keepReads({ [CHAT]: { seq: 4, count: 2 } })).toBe(true);
    const again = openKeptChats((await start(mine)).device);
    expect(again?.waiting(CHAT)).toEqual(waiting);
    expect(again?.reads()).toEqual({ [CHAT]: { seq: 4, count: 2 } });
  });
});
