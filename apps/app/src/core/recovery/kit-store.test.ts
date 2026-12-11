// The Emergency Kit's credential store as the app takes it: the native module behind a typed face, bound to one account. Against a JS stand-in
// for the module, which keeps one item per account, as the real stores do.
import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { describe, expect, it } from "vitest";

import { platformKitStore, savedKit } from "./kit-store.ts";
import { fakeNativeKitStore } from "./test-kit-store.ts";

const WORDS = ENGLISH_WORDS.slice(200, 224).join(" ");
const NEWER = ENGLISH_WORDS.slice(500, 524).join(" ");
const ACCOUNT = "account_one";
const OTHER = "account_two";

function kitOf(native = fakeNativeKitStore(), account: string | null = ACCOUNT) {
  const store = platformKitStore(native);
  if (store === undefined) {
    throw new Error("no store");
  }
  return { native, kit: savedKit(store, async () => account ?? undefined) };
}

describe("the module behind its typed face", () => {
  it("is no store where the module isn't (the web, a binary built before it)", () => {
    expect(platformKitStore(null)).toBeUndefined();
  });

  it("reads a word the app doesn't know as no store, and a store that kept nothing as a failure", async () => {
    const native = fakeNativeKitStore("cloud");
    const store = platformKitStore(native);
    expect(await store?.availability()).toBe("none");
    await expect(store?.save(ACCOUNT, WORDS)).rejects.toThrow();
  });

  it("carries the screen's secure flag to the module", () => {
    const native = fakeNativeKitStore();
    const store = platformKitStore(native);
    store?.setSecure(true);
    expect(native.secure).toBe(true);
    store?.setSecure(false);
    expect(native.secure).toBe(false);
  });
});

describe("a Kit saved for one account", () => {
  it("is saved under the account's id, never the email, and found again as the words", async () => {
    const { native, kit } = kitOf();
    expect(await kit.availability()).toBe("synced");
    expect(await kit.save(WORDS)).toEqual({ ok: true, keeping: "synced" });
    expect([...native.items]).toEqual([[ACCOUNT, WORDS]]);
    expect(await kit.find()).toBe(WORDS);
  });

  it("says where it went: a phone that can only keep it here says local", async () => {
    const { kit } = kitOf(fakeNativeKitStore("local"));
    expect(await kit.availability()).toBe("local");
    expect(await kit.save(WORDS)).toEqual({ ok: true, keeping: "local" });
  });

  it("is never found for another account", async () => {
    const native = fakeNativeKitStore();
    await kitOf(native, ACCOUNT).kit.save(WORDS);
    expect(await kitOf(native, OTHER).kit.find()).toBeUndefined();
    expect(native.calls).toEqual([`save:${ACCOUNT}`, `find:${OTHER}`]);
  });

  it("is found only if it is 24 words of the list: anything else in the item is not a Kit", async () => {
    const { native, kit } = kitOf();
    native.items.set(ACCOUNT, "not a kit at all");
    expect(await kit.find()).toBeUndefined();
    native.items.set(ACCOUNT, ENGLISH_WORDS.slice(0, 23).join(" "));
    expect(await kit.find()).toBeUndefined();
  });

  it("is forgotten for the account alone", async () => {
    const native = fakeNativeKitStore();
    await kitOf(native, ACCOUNT).kit.save(WORDS);
    await kitOf(native, OTHER).kit.save(NEWER);
    expect(await kitOf(native, ACCOUNT).kit.remove()).toBe(true);
    expect([...native.items.keys()]).toEqual([OTHER]);
  });

  it("is nothing saved, found or forgotten where the session names no account", async () => {
    const { native, kit } = kitOf(fakeNativeKitStore(), null);
    expect(await kit.save(WORDS)).toEqual({ ok: false });
    expect(await kit.find()).toBeUndefined();
    expect(await kit.presence()).toBe("none");
    expect(await kit.remove()).toBe(true);
    expect(native.calls).toEqual([]);
  });

  it("is a failure to save, a Kit not found and no store when the store fails, and none of it throws", async () => {
    const { native, kit } = kitOf();
    await kit.save(WORDS);
    native.failing.add("save").add("find").add("forget").add("availability");
    expect(await kit.save(NEWER)).toEqual({ ok: false });
    expect(await kit.find()).toBeUndefined();
    expect(await kit.remove()).toBe(false);
    expect(await kit.presence()).toBe("unknown");
    expect(await kit.availability()).toBe("none");
  });
});

describe("a screen being recorded or mirrored (iOS)", () => {
  const nativeWatching = (initial: boolean) => {
    const native = fakeNativeKitStore();
    const listeners = new Set<(change: { captured: boolean }) => void>();
    const watching = {
      ...native,
      isCaptured: async () => initial,
      addListener: (_event: "onCaptureChange", listener: (change: { captured: boolean }) => void) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    };
    return { watching, listeners };
  };

  it("is told now and whenever it changes, and stops when the screen goes", async () => {
    const { watching, listeners } = nativeWatching(true);
    const seen: boolean[] = [];
    const stop = platformKitStore(watching)?.watchCapture?.((captured) => seen.push(captured));
    await Promise.resolve();
    expect(seen).toEqual([true]);
    for (const listener of listeners) {
      listener({ captured: false });
    }
    expect(seen).toEqual([true, false]);
    stop?.();
    expect(listeners.size).toBe(0);
  });

  it("is not watched where the module can't say (Android, the web)", () => {
    expect(platformKitStore(fakeNativeKitStore())?.watchCapture).toBeUndefined();
  });
});

describe("whether a Kit is saved, and removing it", () => {
  it("presence() tells a saved Kit apart from none, from an unreadable store and from another account's", async () => {
    const { native, kit } = kitOf();
    expect(await kit.presence()).toBe("none");
    native.items.set(ACCOUNT, WORDS);
    expect(await kit.presence()).toBe("saved");
    // an item that is not a Kit is still an item: it is there, and removing it is right
    native.items.set(ACCOUNT, "not a kit");
    expect(await kit.presence()).toBe("saved");
    native.items.set(ACCOUNT, WORDS);
    expect(await kitOf(native, OTHER).kit.presence()).toBe("none");
  });

  it("presence() is 'unknown', never 'none', when the store can't be read", async () => {
    const { native, kit } = kitOf();
    native.items.set(ACCOUNT, WORDS);
    native.failing.add("find");
    expect(await kit.presence()).toBe("unknown");
  });

  it("remove() deletes the account's Kit and nobody else's, and says it is gone", async () => {
    const { native, kit } = kitOf();
    native.items.set(ACCOUNT, WORDS);
    native.items.set(OTHER, NEWER);
    expect(await kit.remove()).toBe(true);
    expect(native.items.has(ACCOUNT)).toBe(false);
    expect(native.items.get(OTHER)).toBe(NEWER);
  });

  it("remove() says it was not removed when the store refuses the delete, and when it still shows the Kit", async () => {
    const { native, kit } = kitOf();
    native.items.set(ACCOUNT, WORDS);
    native.failing.add("forget");
    expect(await kit.remove()).toBe(false);
    expect(native.items.get(ACCOUNT)).toBe(WORDS);
    // a delete that was accepted but the store still answers with the item: not gone
    native.failing.clear();
    native.forget = async () => undefined;
    expect(await kit.remove()).toBe(false);
  });

  it("a session that can't name its account is 'unknown' and removes nothing, not 'none' and 'removed'", async () => {
    const native = fakeNativeKitStore();
    native.items.set(ACCOUNT, WORDS);
    const store = platformKitStore(native);
    if (store === undefined) {
      throw new Error("no store");
    }
    const kit = savedKit(store, async () => {
      throw new Error("no session");
    });
    expect(await kit.presence()).toBe("unknown");
    expect(await kit.remove()).toBe(false);
    expect(await kit.find()).toBeUndefined();
    expect(native.calls).toEqual([]);
  });

  it("remove() does not call it removed when it could not check afterwards", async () => {
    const { native, kit } = kitOf();
    native.items.set(ACCOUNT, WORDS);
    native.forget = async () => {
      native.failing.add("find");
    };
    expect(await kit.remove()).toBe(false);
  });
});
