// The shelf's index is read, changed and written back: two changes at once must both stay. A lost entry keeps its keys but no sign-in finds them again.
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { shelve, shelved, unshelve } from "./shelf.ts";

describe("the shelf index under concurrent changes", () => {
  it("keeps both entries when two devices are set aside at once", async () => {
    const store = memoryStore();
    const [one, two] = await Promise.all([
      shelve(store, "account-one", (slot) => store.set(slot, "one")),
      shelve(store, "account-two", (slot) => store.set(slot, "two")),
    ]);
    expect((await shelved(store)).map((entry) => entry.slot).sort()).toEqual([one, two].sort());
  });

  it("keeps every entry when many are set aside at once, whatever each write takes", async () => {
    const store = memoryStore();
    const slots = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        shelve(store, `account-${index}`, async (slot) => {
          await new Promise((resolve) => setTimeout(resolve, (8 - index) * 2));
          await store.set(slot, String(index));
        }),
      ),
    );
    expect((await shelved(store)).map((entry) => entry.slot).sort()).toEqual([...slots].sort());
  });

  it("never drops another slot's entry when one is taken up while another is set aside", async () => {
    const store = memoryStore();
    const first = await shelve(store, "account-one", (slot) => store.set(slot, "one"));
    const [, second] = await Promise.all([unshelve(store, first), shelve(store, "account-two", (slot) => store.set(slot, "two"))]);
    expect((await shelved(store)).map((entry) => entry.slot)).toEqual([second]);
  });

  it("takes only its own slot off the index", async () => {
    const store = memoryStore();
    const first = await shelve(store, "account-one", (slot) => store.set(slot, "one"));
    const second = await shelve(store, "account-two", (slot) => store.set(slot, "two"));
    await Promise.all([unshelve(store, first), unshelve(store, "sylo.device.not-there")]);
    expect((await shelved(store)).map((entry) => entry.slot)).toEqual([second]);
  });
});
