import { describe, expect, it } from "vitest";
import {
  EXTENSION_ID,
  EXTENSION_STORE_ENVIRONMENTS,
  EXTENSION_STORE_ITEMS,
  extensionStoreId,
  extensionStoreOrigin,
  extensionStoreUrl,
} from "./extension-store.ts";

// Staging's own item, written out: staging's and a local build's values are pinned to it.
const STAGING_ITEM = "ibjjkpklpgadghnpbgffdbbhclipigfl";
// The public item, "Sylo", which carried staging's builds up to 0.1.12 and is production's now.
const PUBLIC_ITEM = "jlbpfmfleabadilfbkchjbcnpmpmikco";

describe("the extension's store item for each environment", () => {
  it("names an entry for every environment a build is made for, and no other", () => {
    expect(Object.keys(EXTENSION_STORE_ITEMS).sort()).toEqual([...EXTENSION_STORE_ENVIRONMENTS].sort());
  });

  it("is staging's own item for staging and a local build: its id, its store page and its origin", () => {
    for (const environment of ["staging", "local", "", undefined]) {
      expect(extensionStoreId(environment), String(environment)).toBe(STAGING_ITEM);
      expect(extensionStoreUrl(environment), String(environment)).toBe(`https://chromewebstore.google.com/detail/${STAGING_ITEM}`);
      expect(extensionStoreOrigin(environment), String(environment)).toBe(`chrome-extension://${STAGING_ITEM}`);
    }
  });

  // A store build of staging's is named "Sylo Staging" and answers staging's web app alone: it never goes to the public item.
  it("never names the public item for staging or a local build", () => {
    for (const environment of ["staging", "local", "", undefined]) {
      expect(extensionStoreId(environment), String(environment)).not.toBe(PUBLIC_ITEM);
    }
  });

  it("is the public item for production: its id, its store page and its origin, and never staging's", () => {
    expect(extensionStoreId("production")).toBe(PUBLIC_ITEM);
    expect(extensionStoreUrl("production")).toBe(`https://chromewebstore.google.com/detail/${PUBLIC_ITEM}`);
    expect(extensionStoreOrigin("production")).toBe(`chrome-extension://${PUBLIC_ITEM}`);
    expect(extensionStoreId("production")).not.toBe(STAGING_ITEM);
  });

  it("is none for a name no environment has, an object's own members included", () => {
    for (const environment of ["Staging", "PRODUCTION", "preview", "dev", "constructor", "toString", "__proto__", " staging"]) {
      expect(extensionStoreId(environment), environment).toBeUndefined();
      expect(extensionStoreUrl(environment), environment).toBeUndefined();
      expect(extensionStoreOrigin(environment), environment).toBeUndefined();
    }
  });

  it("writes each id as Chrome does", () => {
    for (const [environment, id] of Object.entries(EXTENSION_STORE_ITEMS)) {
      if (id !== undefined) {
        expect(id, environment).toMatch(EXTENSION_ID);
      }
    }
  });

  // An item's build pairs with one environment: once production has an item, it is not staging's.
  it("never gives production the item staging has", () => {
    expect(EXTENSION_STORE_ITEMS.staging).toBeDefined();
    expect(EXTENSION_STORE_ITEMS.production).not.toBe(EXTENSION_STORE_ITEMS.staging);
    expect(EXTENSION_STORE_ITEMS.production).not.toBe(EXTENSION_STORE_ITEMS.local);
  });
});
