// A person's backgrounds kept in a browser and in the desktop window: a shelf of its own in IndexedDB beside the cache's (core/cache/cache.ts
// `webShelfBeside`). These hold what must be true of it on both kinds of web page: a device's (the seal is the device's) and a web login's (the seal
// seals nothing, and the shelf encrypts under the login's key). A reload brings the background back; nothing of it is readable in the browser's
// storage; signing out leaves nothing, on a page that opened the shelf and on one that never did.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, openCacheSealedAtRest, prepareShelf, startPageForTests, webShelfBeside, wipeKeptShelf } from "@/core/cache/cache";
import { deviceCacheSealer } from "@/core/cache/device-sealer";
import { type IdbShelf, loadIdbShelf } from "@/core/cache/idb-shelf";
import type { CacheSealer } from "@/core/cache/sealed-cache";
import { BACKGROUNDS_SHELF } from "@/core/cache/shelf";
import { type FakeIdb, fakeIdb } from "@/core/cache/test-idb";
import { atRestUnder } from "@/core/companion/companion-cache";
import { AppDevice } from "@/core/device/app-device";
import { fakeKeys } from "@/core/device/test-keys";
import { memoryStore } from "@/core/platform/device-store";
import { Keeper, type PictureShelf } from "@/design/backdrop/keeper";
import type { Kept } from "@/design/backdrop/kept";
import { fixturePhoto } from "@/dev/backdrop-scenes";

import { MOST_BYTES, openShelf } from "./shelf";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names

const subtle = globalThis.crypto.subtle;
// biome-ignore-start lint/security/noSecrets: made-up markers that only look random to the check
const DEVICE = "account-a.device-1.7e3c91d5a20b84f6";
const OTHER_DEVICE = "account-b.device-2.c18f4a60e9d273b5";
const LOGIN = "web.account-a.grant-1.7e3c91d5a20b84f6";
const PICTURE = "picture bytes 4b7d0e92c5a1f368";
const SOFT = "softened copy a93e61f0d4c7285b";
// biome-ignore-end lint/security/noSecrets: made-up markers that only look random to the check

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const text = new TextEncoder();
/** A JPEG's first bytes, then a marker: what must never be read on the disk. */
const picture = (marker: string) => new Uint8Array([0xff, 0xd8, 0xff, ...text.encode(marker)]);

/** A device's seal as the tests of the cache stand in for it: the owner and the slot, then the bytes turned over. Only its owner opens it. */
const deviceSeal = (owner: string): CacheSealer => {
  const head = (slot: string) => text.encode(`${owner}|${slot}|`);
  return {
    owner,
    seal: (slot, plain) => new Uint8Array([...head(slot), ...plain.map((b) => b ^ 0x5a)]),
    open: (slot, envelope) => {
      const h = head(slot);
      return envelope.length < h.length || h.some((b, i) => envelope[i] !== b) ? undefined : envelope.slice(h.length).map((b) => b ^ 0x5a);
    },
  };
};

const aKey = () => subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

/** Everything in the backgrounds' database as text, whatever it is: what someone reading the browser's profile folder would see. */
const diskText = (idb: FakeIdb) =>
  idb
    .values(BACKGROUNDS_SHELF)
    .map((value) => (typeof value === "string" ? value : new TextDecoder("latin1").decode(value as Uint8Array)))
    .join("\n");

function record(scene = "sunset"): Omit<Kept, "id" | "at" | "soft"> {
  const photo = fixturePhoto(scene);
  if (photo === null) throw new Error("no scene");
  const { uri: _uri, original: _original, id: _id, ...rest } = photo;
  return rest;
}

/** A launch of a device's page over `idb`: the cache open under the device's seal, and the keeper over the shelf that seal was handed. */
async function devicePage(idb: FakeIdb, seal: CacheSealer) {
  closeCache({ wipe: false });
  await later(5);
  startPageForTests(() => idb);
  await prepareShelf();
  expect(openCache(seal)).toBe(true);
  const opened = await openShelf(seal);
  return { ...opened, keeper: new Keeper(opened.shelf, seal) };
}

/** A launch of a web login's page: the cache open over a shelf that encrypts under `key`, and the keeper under the seal that seals nothing. */
async function loginPage(idb: FakeIdb, key: CryptoKey) {
  closeCache({ wipe: false });
  await later(5);
  startPageForTests(() => idb);
  expect(await openCacheSealedAtRest({ owner: LOGIN, atRest: atRestUnder(subtle, key) })).toBe(true);
  const beside = await webShelfBeside(BACKGROUNDS_SHELF);
  if (beside === undefined) throw new Error("no shelf");
  const opened = await openShelf(beside.sealer);
  return { ...opened, keeper: new Keeper(opened.shelf, beside.sealer) };
}

beforeEach(() => {
  vi.stubGlobal("document", {});
});
afterEach(async () => {
  closeCache({ wipe: true });
  await later(5);
  startPageForTests(() => undefined);
  vi.unstubAllGlobals();
});

describe("backgrounds kept on a device's page in a browser", () => {
  it("come back after a reload, and nothing of them is readable in the browser's storage", async () => {
    const idb = fakeIdb();
    const seal = deviceSeal(DEVICE);
    const first = await devicePage(idb, seal);
    expect(first.lasting).toBe(true);
    const kept = first.keeper.add(record(), { original: picture(PICTURE), shown: picture(SOFT) }, 1_000);
    expect(kept).not.toBeNull();
    if (kept === null) return;
    await later(20);

    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(3);
    const disk = diskText(idb);
    for (const clear of [PICTURE, SOFT, kept.ground, "surround", "focal"]) expect(disk.includes(clear)).toBe(false);

    const second = await devicePage(idb, seal);
    expect(second.keeper.list.current).toBe(kept.id);
    expect(second.keeper.shown(kept.id)).toEqual(picture(SOFT));
    expect(second.keeper.original(kept.id)).toEqual(picture(PICTURE));
  });

  it("are nothing to another account's device, and none of them stays", async () => {
    const idb = fakeIdb();
    const mine = await devicePage(idb, deviceSeal(DEVICE));
    mine.keeper.add(record(), { original: picture(PICTURE) }, 1_000);
    await later(20);
    // no wipe between (a page that died): the cache's own shelf is cleared by its owner check, this one by the list that does not open
    const theirs = await devicePage(idb, deviceSeal(OTHER_DEVICE));
    expect(theirs.keeper.list.items).toHaveLength(0);
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);
  });

  it("go when the person signs out: from the page that opened the shelf, and from one that never did", async () => {
    const idb = fakeIdb();
    const seal = deviceSeal(DEVICE);
    const page = await devicePage(idb, seal);
    page.keeper.add(record(), { original: picture(PICTURE), shown: picture(SOFT) }, 1_000);
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(3);
    closeCache({ wipe: true });
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);

    const again = await devicePage(idb, seal);
    again.keeper.add(record(), { original: picture(PICTURE) }, 2_000);
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(2);
    // the next launch has nobody signed in: it wipes without ever having loaded the shelf
    closeCache({ wipe: false });
    await later(5);
    startPageForTests(() => idb);
    closeCache({ wipe: true });
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);
  });

  it("keep to four on the disk as well: the files of the one that fell off are gone", async () => {
    const idb = fakeIdb();
    const page = await devicePage(idb, deviceSeal(DEVICE));
    for (let n = 0; n < 6; n += 1) page.keeper.add(record(), { original: picture(`${PICTURE} ${n}`) }, 1_000 + n);
    await later(20);
    expect(page.keeper.list.items).toHaveLength(4);
    // four pictures and the list
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(5);
  });

  it("refuse an envelope past the bound: nothing of it is kept", async () => {
    const idb = fakeIdb();
    const page = await devicePage(idb, deviceSeal(DEVICE));
    expect(page.keeper.add(record(), { original: new Uint8Array(MOST_BYTES + 1) }, 1_000)).toBeNull();
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);
  });
});

describe("backgrounds kept on a web login's page", () => {
  it("come back under the login's key, encrypted by the shelf: the seal there seals nothing", async () => {
    const idb = fakeIdb();
    const key = await aKey();
    const first = await loginPage(idb, key);
    expect(first.lasting).toBe(true);
    const kept = first.keeper.add(record(), { original: picture(PICTURE), shown: picture(SOFT) }, 1_000);
    expect(kept).not.toBeNull();
    if (kept === null) return;
    await later(40);

    const values = idb.values(BACKGROUNDS_SHELF);
    expect(values).toHaveLength(3);
    expect(values.every((value) => value instanceof Uint8Array)).toBe(true);
    const disk = diskText(idb);
    for (const clear of [PICTURE, SOFT, kept.ground, "surround", "focal", LOGIN]) expect(disk.includes(clear)).toBe(false);

    const second = await loginPage(idb, key);
    expect(second.keeper.list.current).toBe(kept.id);
    expect(second.keeper.shown(kept.id)).toEqual(picture(SOFT));
  });

  it("open nothing under another login's key", async () => {
    const idb = fakeIdb();
    const first = await loginPage(idb, await aKey());
    first.keeper.add(record(), { original: picture(PICTURE) }, 1_000);
    await later(40);
    const other = await loginPage(idb, await aKey());
    expect(other.keeper.list.items).toHaveLength(0);
  });

  it("leave nothing behind when the login keeps no cache this time", async () => {
    const idb = fakeIdb();
    const first = await loginPage(idb, await aKey());
    first.keeper.add(record(), { original: picture(PICTURE) }, 1_000);
    await later(40);
    closeCache({ wipe: false });
    await later(5);
    startPageForTests(() => idb);
    wipeKeptShelf();
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);
  });
});

describe("the shelf beside the cache", () => {
  it("is handed out only while the cache is open, and only with the seal it opened under", async () => {
    const idb = fakeIdb();
    startPageForTests(() => idb);
    await prepareShelf();
    expect(await webShelfBeside(BACKGROUNDS_SHELF)).toBeUndefined();

    const seal = deviceSeal(DEVICE);
    expect(openCache(seal)).toBe(true);
    const beside = await webShelfBeside(BACKGROUNDS_SHELF);
    expect(beside?.sealer).toBe(seal);

    // closed while it loaded: nobody's to have
    closeCache({ wipe: false });
    await later(5);
    startPageForTests(() => idb);
    await prepareShelf();
    expect(openCache(seal)).toBe(true);
    const asked = webShelfBeside(BACKGROUNDS_SHELF);
    closeCache({ wipe: true });
    expect(await asked).toBeUndefined();
  });

  it("keeps a background for the page only under any other seal, and where the browser has no storage", async () => {
    const idb = fakeIdb();
    startPageForTests(() => idb);
    await prepareShelf();
    expect(openCache(deviceSeal(DEVICE))).toBe(true);
    // not the seal the cache opened under (a development build's stand-in)
    const stranger = deviceSeal(OTHER_DEVICE);
    const apart = await openShelf(stranger);
    expect(apart.lasting).toBe(false);
    new Keeper(apart.shelf, stranger).add(record(), { original: picture(PICTURE) }, 1_000);
    await later(20);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);

    closeCache({ wipe: false });
    await later(5);
    startPageForTests(() => undefined);
    const none = await openShelf(deviceSeal(DEVICE));
    expect(none.lasting).toBe(false);
    const keeper = new Keeper(none.shelf, deviceSeal(DEVICE));
    const kept = keeper.add(record(), { original: picture(PICTURE) }, 1_000);
    expect(kept === null ? undefined : keeper.shown(kept.id)).toEqual(picture(PICTURE));
  });
});

// Every test above seals with a stand-in (the owner's name, then the bytes turned over). This one is the real thing: a device made by the crypto
// core itself (its account, its epoch keys), and the cache's own seal over it (core/cache/device-sealer.ts: an authenticated envelope to the `core`
// scope under a context that names the device and the slot). A picture is sealed here with real keys.
describe("backgrounds sealed with a real device's keys", () => {
  const AT = 1_795_000_000_000;
  const realDevice = async () => {
    const module = await loadModule();
    return AppDevice.open(memoryStore(), "staging", {
      now: () => AT,
      crypto: async () => SyloCrypto.instantiate(module, { environment: "staging" }),
      keys: fakeKeys(),
    });
  };
  /** A picture's worth of bytes: a JPEG's first bytes, the marker, then 300 KB that are not all alike. */
  const large = (marker: string) => {
    const head = picture(marker);
    const bytes = new Uint8Array(300_000);
    bytes.set(head);
    for (let i = head.length; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
    return bytes;
  };

  it("a picture and its record are kept as envelopes only this device opens: back after a reload, unreadable on the disk and to another device", async () => {
    const device = await realDevice();
    const other = await realDevice();
    const seal = deviceCacheSealer(device);
    const idb = fakeIdb();
    const first = await devicePage(idb, seal);
    expect(first.lasting).toBe(true);
    const day = first.keeper.add(record(), { original: large(PICTURE), shown: large(SOFT) }, 1_000);
    const night = first.keeper.add(record("night"), { original: picture(PICTURE) }, 2_000, "dark");
    if (day === null || night === null) throw new Error("the real seal kept nothing");
    await later(40);

    // on the disk: the list and three pictures, every one an envelope larger than what it holds, and nothing of them to read
    const disk = diskText(idb);
    for (const clear of [PICTURE, SOFT, day.ground, "surround", "focal", "thumb", "data:image"]) expect(disk.includes(clear), clear).toBe(false);
    // (what an envelope does say in the clear is its own context, the device and the slot it is for, as every envelope of the crypto core's does:
    // a slot's name is the record's id, which says when a picture was added and nothing of it)
    expect(disk.includes(`background:${day.id}:original`)).toBe(true);
    const envelopes = idb.values(BACKGROUNDS_SHELF).filter((value): value is Uint8Array => value instanceof Uint8Array);
    expect(envelopes).toHaveLength(4);
    expect(Math.max(...envelopes.map((e) => e.length))).toBeGreaterThan(300_000);

    // the next launch, the same device: everything is there to the byte, the pair too
    const second = await devicePage(idb, seal);
    expect(second.keeper.list.current).toBe(day.id);
    expect(second.keeper.list.dark).toBe(night.id);
    expect(second.keeper.shown(day.id)).toEqual(large(SOFT));
    expect(second.keeper.original(day.id)).toEqual(large(PICTURE));
    expect(second.keeper.shown(night.id)).toEqual(picture(PICTURE));

    // an envelope opens only as the slot it was sealed for (the context names the slot): the softened copy's is not the original's, nor the list's
    for (const envelope of envelopes) {
      const opens = ["background-list", `background:${day.id}:original`, `background:${day.id}:shown`, `background:${night.id}:original`].filter(
        (slot) => seal.open(slot, envelope) !== undefined,
      );
      expect(opens).toHaveLength(1);
      // and never with another account's device's keys, whatever slot is named
      const theirs = deviceCacheSealer(other);
      for (const slot of ["background-list", `background:${day.id}:original`, `background:${day.id}:shown`, `background:${night.id}:original`]) {
        expect(theirs.open(slot, envelope)).toBeUndefined();
      }
    }

    // one changed byte and the envelope is refused whole (it is authenticated): the picture's record goes, and the app never draws a damaged picture
    const third = await devicePage(idb, seal);
    const shownKey = `${day.id}.shown`;
    const sealed = third.shelf.read(shownKey);
    if (sealed === undefined) throw new Error("no envelope");
    const damaged = sealed.slice();
    damaged[damaged.length >> 1] = (damaged[damaged.length >> 1] ?? 0) ^ 1;
    third.shelf.write(shownKey, damaged);
    expect(third.keeper.shown(day.id)).toBeUndefined();
    expect(third.keeper.list.items.map((it) => it.id)).toEqual([night.id]);
  }, 60_000);

  it("another account's device on the same browser opens none of it, and none of it stays", async () => {
    const mine = await realDevice();
    const theirs = await realDevice();
    const idb = fakeIdb();
    const first = await devicePage(idb, deviceCacheSealer(mine));
    expect(first.keeper.add(record(), { original: large(PICTURE) }, 1_000)).not.toBeNull();
    await later(40);
    // no wipe between (a page that died): the next account's device finds a list its keys do not open
    const next = await devicePage(idb, deviceCacheSealer(theirs));
    expect(next.keeper.list).toEqual({ current: null, items: [] });
    await later(40);
    expect(idb.values(BACKGROUNDS_SHELF)).toHaveLength(0);
  }, 60_000);
});

describe("two tabs of the app over the same shelf", () => {
  const over = (shelf: IdbShelf): PictureShelf => ({
    read: (name) => shelf.getBytes(name),
    write: (name, bytes) => {
      shelf.setBytes(name, bytes);
      return true;
    },
    remove: (name) => shelf.remove(name),
    list: () => shelf.keys(),
    clear: () => shelf.clear(),
  });
  const tab = async (idb: FakeIdb): Promise<IdbShelf> => {
    const shelf = await loadIdbShelf(BACKGROUNDS_SHELF, idb);
    if (shelf === undefined) throw new Error("no shelf");
    return shelf;
  };

  it("each reads the shelf again when the other changed it: a picture added in one is not lost when the other adds its own", async () => {
    const idb = fakeIdb();
    const seal = deviceSeal(DEVICE);
    const one = await tab(idb);
    const two = await tab(idb);
    const first = new Keeper(over(one), seal);
    const a = first.add(record(), { original: picture(PICTURE) }, 1_000);
    await one.settled();
    // what the other tab does on hearing of it (./shelf.ts `elsewhere`, then ./keep.ts): the shelf again from the disk, and the list from the shelf
    expect(await two.reload()).toBe(true);
    const second = new Keeper(over(two), seal);
    expect(second.list.items.map((it) => it.id)).toEqual([a?.id]);
    const b = second.add(record("night"), { original: picture(SOFT) }, 2_000);
    await two.settled();
    expect(await one.reload()).toBe(true);
    const again = new Keeper(over(one), seal);
    expect(again.list.items.map((it) => it.id)).toEqual([b?.id, a?.id]);
    // and a page loaded afterwards has both, each with its file
    const later_ = new Keeper(over(await tab(idb)), seal);
    expect(later_.list.items.map((it) => it.id)).toEqual([b?.id, a?.id]);
    expect(a && later_.shown(a.id)).toEqual(picture(PICTURE));
    expect(b && later_.shown(b.id)).toEqual(picture(SOFT));
  });

  it("reading again never puts a page behind what it has itself just changed", async () => {
    const idb = fakeIdb();
    const one = await tab(idb);
    one.setBytes("a", new Uint8Array([1]));
    const reading = one.reload();
    // changed while the disk is being read
    one.setBytes("b", new Uint8Array([2]));
    expect(await reading).toBe(true);
    expect(one.getBytes("a")).toEqual(new Uint8Array([1]));
    expect(one.getBytes("b")).toEqual(new Uint8Array([2]));
  });
});
