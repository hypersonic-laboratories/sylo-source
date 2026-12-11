// The Vault's small guarantees: a site is named without its www., and a delete waiting out its Undo window survives a reload.
import { describe, expect, it } from "vitest";

import { memoryStore } from "../../core/platform/device-store.ts";
import { pendingDeletes } from "./pending.ts";
import { twinOf, withoutWww } from "./site.ts";

describe("withoutWww", () => {
  it("drops a leading www. and keeps the rest as typed", () => {
    expect(withoutWww("www.netflix.com")).toBe("netflix.com");
    expect(withoutWww("  WWW.Netflix.com ")).toBe("Netflix.com");
    expect(withoutWww("https://www.netflix.com/login")).toBe("https://netflix.com/login");
    expect(withoutWww("netflix.com")).toBe("netflix.com");
    expect(withoutWww("wwwx.example.com")).toBe("wwwx.example.com");
    expect(withoutWww("shop.www.example.com")).toBe("shop.www.example.com");
  });
});

describe("pendingDeletes", () => {
  it("keeps the ids waiting, reads them back in a later run, and forgets a dropped one", async () => {
    const store = memoryStore();
    const first = pendingDeletes("logins", store);
    await first.load();
    first.add("a");
    first.add("b");
    first.drop("b");
    // a relaunch: a fresh run reads what the first left
    await new Promise((r) => setTimeout(r, 0));
    const second = pendingDeletes("logins", store);
    expect([...(await second.load())]).toEqual(["a"]);
    second.drop("a");
    await new Promise((r) => setTimeout(r, 0));
    expect(await store.get("sylo.vault.pending-delete.logins")).toBeUndefined();
  });

  it("keeps logins and cards apart, and reads a broken note as nothing", async () => {
    const store = memoryStore();
    pendingDeletes("cards", store).add("c");
    await new Promise((r) => setTimeout(r, 0));
    expect([...(await pendingDeletes("logins", store).load())]).toEqual([]);
    await store.set("sylo.vault.pending-delete.logins", "{not json");
    expect([...(await pendingDeletes("logins", store).load())]).toEqual([]);
  });
});

describe("twinOf", () => {
  const logins = [{ site: "netflix.com", username: "Mira@example.com" }, { site: "www.hulu.com" }];
  it("finds the login for the same site and username, whatever the www. or the capitals or the page", () => {
    expect(twinOf(logins, "www.netflix.com", "mira@example.com ")).toBe(logins[0]);
    expect(twinOf(logins, "https://NETFLIX.com/login", "MIRA@example.com")).toBe(logins[0]);
    expect(twinOf(logins, "hulu.com", "")).toBe(logins[1]);
  });
  it("is not fooled by another username or another site", () => {
    expect(twinOf(logins, "netflix.com", "other@example.com")).toBeUndefined();
    expect(twinOf(logins, "netflix.org", "mira@example.com")).toBeUndefined();
    expect(twinOf(logins, "hulu.com", "someone")).toBeUndefined();
  });
});
