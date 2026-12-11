import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { describe, expect, it } from "vitest";
import type { KeepResult } from "./kit-store.ts";
import { platformKitStore, savedKit } from "./kit-store.ts";
import { choiceFor, kitQuestion, saveNewWords } from "./new-words.ts";
import type { Recovery, SaveResult, ShownWords } from "./recovery.ts";
import { fakeNativeKitStore } from "./test-kit-store.ts";

const ACCOUNT = "account_one";
const OLD = ENGLISH_WORDS.slice(100, 124).join(" ");

function phone(saved?: string) {
  const native = fakeNativeKitStore();
  if (saved !== undefined) {
    native.items.set(ACCOUNT, saved);
  }
  const store = platformKitStore(native);
  if (store === undefined) {
    throw new Error("no store");
  }
  const kit = savedKit(store, async () => ACCOUNT);
  /** What reached the account and the store, in the order it did. */
  const order: string[] = [];
  const shown = (save: SaveResult = { ok: true }, withKeep = true): ShownWords => {
    let took = false;
    return {
      words: [],
      save: async () => {
        order.push("account");
        took = save.ok;
        return save;
      },
      ...(withKeep
        ? {
            keep: async (): Promise<KeepResult> => {
              order.push("kit");
              return took ? kit.save("new words here") : { ok: false };
            },
          }
        : {}),
    };
  };
  const recovery = { kit } as unknown as Recovery;
  const touched = () => native.calls.some((call) => call.startsWith("save:") || call.startsWith("forget:"));
  return { native, kit, shown, order, recovery, touched };
}

describe("what to ask about the Kit saved on this phone", () => {
  it("asks only where a Kit is saved on this phone and the new words can go there", async () => {
    const saved = phone(OLD);
    expect(await kitQuestion(saved.recovery, saved.shown())).toBe("saved");
    const none = phone();
    expect(await kitQuestion(none.recovery, none.shown())).toBe("none");
    expect(await kitQuestion(saved.recovery, saved.shown({ ok: true }, false))).toBe("none");
    expect(await kitQuestion(undefined, saved.shown())).toBe("none");
  });

  it("is 'unknown' when the store can't be read: a failed read is not 'none', and it is not 'saved' either", async () => {
    const saved = phone(OLD);
    saved.native.failing.add("find");
    expect(await kitQuestion(saved.recovery, saved.shown())).toBe("unknown");
  });

  it("asks nothing where the phone has no store to keep a Kit in (no Google Play services): it can't finish on an 'unknown' it can never settle", async () => {
    const saved = phone(OLD);
    saved.native.kind = "none";
    saved.native.failing.add("find");
    expect(await kitQuestion(saved.recovery, saved.shown())).toBe("none");
  });

  it("does not ask where the phone can no longer back a Kit up: the new words can't replace the saved one, which goes instead", async () => {
    const saved = phone(OLD);
    saved.native.kind = "local";
    expect(await kitQuestion(saved.recovery, saved.shown())).toBe("unbacked");
    const none = phone();
    none.native.kind = "local";
    expect(await kitQuestion(none.recovery, none.shown())).toBe("none");
  });

  it("means a replace only for a yes where a Kit is saved, a removal for a no, and a sweep wherever the phone can't say or can't replace", () => {
    expect(choiceFor("saved", true)).toBe("replace");
    expect(choiceFor("saved", false)).toBe("remove");
    expect(choiceFor("unknown", true)).toBe("purge");
    expect(choiceFor("unbacked", true)).toBe("purge");
    expect(choiceFor("none", true)).toBe("untouched");
  });
});

describe("saving new words", () => {
  it("saves to the account first and replaces the saved Kit after, when the person said so (the default)", async () => {
    const { native, shown, recovery, order } = phone(OLD);
    expect(await saveNewWords(recovery, shown(), "replace")).toEqual({ ok: true, kit: "replaced" });
    expect(native.items.get(ACCOUNT)).toBe("new words here");
    expect(order).toEqual(["account", "kit"]);
  });

  it("leaves the saved Kit as it was while the connection fails, so it never holds words the account may not have", async () => {
    const { native, shown, recovery, order, touched } = phone(OLD);
    expect(await saveNewWords(recovery, shown({ ok: false, problem: "network" }), "replace")).toEqual({ ok: false, problem: "network" });
    expect(native.items.get(ACCOUNT)).toBe(OLD);
    expect(touched()).toBe(false);
    expect(order).toEqual(["account"]);
  });

  it("leaves the saved Kit as it was when the account refuses the words", async () => {
    const { native, shown, recovery, touched } = phone(OLD);
    expect(await saveNewWords(recovery, shown({ ok: false, problem: "refused" }), "replace")).toEqual({ ok: false, problem: "refused" });
    expect(native.items.get(ACCOUNT)).toBe(OLD);
    expect(touched()).toBe(false);
  });

  it("says so when the account has the words and the saved Kit can't take them: it still holds the old ones", async () => {
    const { native, shown, recovery, order } = phone(OLD);
    native.failing.add("save");
    expect(await saveNewWords(recovery, shown(), "replace")).toEqual({ ok: true, kit: "replaceFailed" });
    expect(native.items.get(ACCOUNT)).toBe(OLD);
    expect(order).toEqual(["account", "kit"]);
  });

  it("removes the saved Kit once the new words are saved when the person said no: its old words no longer open the account", async () => {
    const { native, shown, recovery, order } = phone(OLD);
    expect(await saveNewWords(recovery, shown(), "remove")).toEqual({ ok: true, kit: "removed" });
    expect(native.items.has(ACCOUNT)).toBe(false);
    expect(order).toEqual(["account"]);
  });

  it("does not remove the saved Kit when the person said no and the account then did not take the new words", async () => {
    const { native, shown, recovery, touched } = phone(OLD);
    expect(await saveNewWords(recovery, shown({ ok: false, problem: "network" }), "remove")).toEqual({ ok: false, problem: "network" });
    expect(native.items.get(ACCOUNT)).toBe(OLD);
    expect(touched()).toBe(false);
  });

  it("says so when the person said no and the store would not delete the saved Kit", async () => {
    const { native, shown, recovery } = phone(OLD);
    native.failing.add("forget");
    expect(await saveNewWords(recovery, shown(), "remove")).toEqual({ ok: true, kit: "removeFailed" });
    expect(native.items.get(ACCOUNT)).toBe(OLD);
  });

  it("sweeps where the store couldn't say whether a Kit is saved: never writes one, removes any, and says only what it knows", async () => {
    const { native, shown, recovery, order } = phone(OLD);
    expect(await saveNewWords(recovery, shown(), "purge")).toEqual({ ok: true, kit: "swept" });
    expect(native.items.has(ACCOUNT)).toBe(false);
    expect(order).toEqual(["account"]);
    const none = phone();
    expect(await saveNewWords(none.recovery, none.shown(), "purge")).toEqual({ ok: true, kit: "swept" });
    expect(none.native.items.size).toBe(0);
    expect(none.native.calls.some((call) => call.startsWith("save:"))).toBe(false);
  });

  it("says a sweep failed when the store would not delete", async () => {
    const { native, shown, recovery } = phone(OLD);
    native.failing.add("forget");
    expect(await saveNewWords(recovery, shown(), "purge")).toEqual({ ok: true, kit: "sweepFailed" });
  });

  it("touches no Kit where none was asked about", async () => {
    const { shown, recovery, touched } = phone();
    expect(await saveNewWords(recovery, shown(), "untouched")).toEqual({ ok: true, kit: "untouched" });
    expect(touched()).toBe(false);
  });
});
