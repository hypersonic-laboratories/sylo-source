// The cache key as the paint stage reads it (./companion-cache.ts `get`): the kept key for this login only, and reading never makes, replaces or deletes one.
// Also the zod-free login: DEV_NAME lives in its own protocol module, and the sign-in schemas still export the same one.
import { DEV_NAME as FROM_AUTH } from "@sylo/protocol/api/auth";
import { DEV_NAME } from "@sylo/protocol/api/dev-name";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { isPaintSlot, PAINT_SHELF, PAINT_SLOT, widthClassOf } from "../cache/paint-slot.ts";
import { isSlotName } from "../cache/sealed-cache.ts";
import { indexedDbCacheKeys, isCacheKey } from "./companion-cache.ts";
import { loginOfText } from "./login.ts";
import { keyStoreOf } from "./session-key.ts";
import { fakeKeyDb } from "./test-keys.ts";

const subtle = globalThis.crypto.subtle;
const mine = { account: encodeBase64url(new Uint8Array(32).fill(1)), grant: encodeBase64url(new Uint8Array(32).fill(2)) };

describe("reading the cache key", () => {
  it("answers none when no key is kept, and makes none", async () => {
    const db = fakeKeyDb();
    expect(await indexedDbCacheKeys(db.factory).get(mine)).toBeUndefined();
    expect(db.records()).toEqual([]);
  });

  it("answers the kept key for this login, and only this login", async () => {
    const db = fakeKeyDb();
    const keys = indexedDbCacheKeys(db.factory);
    const made = await keys.ensure(mine, subtle, 1);
    const read = await keys.get(mine);
    expect(isCacheKey(read)).toBe(true);
    expect(read?.algorithm).toEqual(made.algorithm);
    expect(await keys.get({ ...mine, account: encodeBase64url(new Uint8Array(32).fill(9)) })).toBeUndefined();
    expect(await keys.get({ ...mine, grant: encodeBase64url(new Uint8Array(32).fill(9)) })).toBeUndefined();
  });

  it("changes nothing: another login's read leaves this login's key kept, and a key that is not ours is not answered", async () => {
    const db = fakeKeyDb();
    const keys = indexedDbCacheKeys(db.factory);
    await keys.ensure(mine, subtle, 1);
    const before = db.records();
    await keys.get({ ...mine, grant: encodeBase64url(new Uint8Array(32).fill(9)) });
    await keys.get(mine);
    expect(db.records()).toHaveLength(before.length);
    expect(await keys.get(mine)).toBeDefined();
  });

  it("does not answer a stored key that is not the one `ensure` makes", async () => {
    const db = fakeKeyDb();
    const extractable = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    await keyStoreOf(db.factory).run("readwrite", (store) => store.put({ key: extractable, account: mine.account, grant: mine.grant, made: 1 }, "cache"));
    expect(await indexedDbCacheKeys(db.factory).get(mine)).toBeUndefined();
  });

  it("reads through a shape that has no make, replace or delete", () => {
    const keys = indexedDbCacheKeys(fakeKeyDb().factory);
    expect(Object.keys(keys).sort()).toEqual(["delete", "ensure", "get"]);
  });
});

describe("the login the stage reads", () => {
  const login = { account: mine.account, grant: encodeBase64url(new Uint8Array(10).fill(3)), id: mine.grant, exp: 5, session: mine.account, user: "user-1" };

  it("is the login the core keeps, read from its text", () => {
    expect(loginOfText(JSON.stringify(login))).toEqual(login);
    expect(loginOfText(null)).toBeUndefined();
    expect(loginOfText(undefined)).toBeUndefined();
    expect(loginOfText("[1]")).toBeUndefined();
    expect(loginOfText(JSON.stringify({ ...login, user: "not valid!" }))).toBeUndefined();
  });

  it("takes DEV_NAME from a module with no zod, and the sign-in schemas still export it", () => {
    expect(FROM_AUTH).toBe(DEV_NAME);
    expect(DEV_NAME.test("dev_user-1")).toBe(true);
    expect(DEV_NAME.test("a b")).toBe(false);
  });
});

describe("the paint slot's names and shape", () => {
  it("is a slot name the cache keeps, on the web cache's shelf", () => {
    expect(isSlotName(PAINT_SLOT)).toBe(true);
    expect(PAINT_SHELF).toBe("sylo-cache");
  });

  it("splits the window by the app's breakpoints", () => {
    expect([0, 390, 599].map(widthClassOf)).toEqual(["compact", "compact", "compact"]);
    expect([600, 800, 1023].map(widthClassOf)).toEqual(["medium", "medium", "medium"]);
    expect([1024, 1440, 3000].map(widthClassOf)).toEqual(["wide", "wide", "wide"]);
  });

  it("takes only its own shape", () => {
    const good = { v: 1, at: 1, minor: 1, width: "wide", scheme: "light", style: "", tree: [] };
    expect(isPaintSlot(good)).toBe(true);
    for (const bad of [
      null,
      5,
      {},
      { ...good, v: 2 },
      { ...good, width: "huge" },
      { ...good, scheme: "sepia" },
      { ...good, tree: "x" },
      { ...good, at: Number.NaN },
    ]) {
      expect(isPaintSlot(bad)).toBe(false);
    }
  });
});
