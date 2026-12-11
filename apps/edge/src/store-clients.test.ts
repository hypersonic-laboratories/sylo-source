import type { KeptValues } from "@sylo/loop/reaction-turns";
import { describe, expect, it } from "vitest";
import { StoreClients } from "./store-clients.ts";

function kept(): KeptValues & { readonly map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return { map, get: (key: string) => map.get(key), put: (key: string, value: unknown) => void map.set(key, value) } as KeptValues & {
    readonly map: Map<string, unknown>;
  };
}

describe("StoreClients", () => {
  it("knows nothing of an account whose clients have said nothing", () => {
    const clients = new StoreClients(kept());
    expect([clients.turn(), clients.background(), clients.storeOnly()]).toEqual([false, false, false]);
  });

  it("is a store's for turns and background work while a store build is the account's only client", () => {
    const clients = new StoreClients(kept());
    clients.hello(true);
    expect([clients.turn(), clients.background()]).toEqual([true, true]);
  });

  it("never gives a client that is no store build a store's turn", () => {
    const clients = new StoreClients(kept());
    clients.hello(false);
    expect([clients.turn(), clients.background()]).toEqual([false, false]);
  });

  it("follows the device that started a turn once the account has both, and gives background work the full line", () => {
    const clients = new StoreClients(kept());
    clients.hello(true);
    clients.hello(false);
    expect(clients.background()).toBe(false);
    clients.startedBy(true);
    expect(clients.turn()).toBe(true);
    clients.startedBy(false);
    expect(clients.turn()).toBe(false);
  });

  it("gives a turn the device of the message that started it, whatever is said after", () => {
    const clients = new StoreClients(kept());
    clients.hello(true);
    clients.hello(false);
    clients.inputFrom(10, false);
    clients.inputFrom(11, true);
    clients.startedBy(true);
    // A turn the laptop's message started keeps the laptop's line, with a store build's message after it or in its batch.
    expect(clients.turnOf([10])).toBe(false);
    expect(clients.turnOf([10, 11])).toBe(false);
    expect(clients.turnOf([11, 12])).toBe(true);
    // An input with no device kept falls back to the latest work that was no message.
    expect(clients.turnOf([99])).toBe(true);
  });

  it("keeps the devices of the latest inputs across a restart, and drops the oldest", () => {
    const store = kept();
    const before = new StoreClients(store);
    for (let seq = 1; seq <= 70; seq++) {
      before.inputFrom(seq, seq % 2 === 0);
    }
    const after = new StoreClients(store);
    expect(after.turnOf([70])).toBe(true);
    expect(after.turnOf([69])).toBe(false);
    expect(after.turnOf([2])).toBe(false);
  });

  it("remembers across a restart, and writes only a change", () => {
    const store = kept();
    const puts: unknown[] = [];
    const watched = {
      get: store.get,
      put: (key: string, value: unknown) => {
        puts.push(value);
        store.put(key, value);
      },
    } as KeptValues;
    const before = new StoreClients(watched);
    before.hello(true);
    before.hello(true);
    before.startedBy(true);
    before.startedBy(true);
    expect(puts).toEqual([
      [true, false, false],
      [true, false, true],
    ]);
    const after = new StoreClients(store);
    expect([after.turn(), after.storeOnly()]).toEqual([true, true]);
  });

  it("reads an unreadable keep as nothing known", () => {
    const store = kept();
    store.put("storeClients", "garbage");
    expect(new StoreClients(store).turn()).toBe(false);
  });
});
