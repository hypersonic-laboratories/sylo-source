// For tests only: a store of chats over a shelf in memory, sealed by nothing, whose disk can be made to refuse a write.
import type { CacheShelf } from "../cache/sealed-cache.ts";
import type { ChatsDevice } from "./chat-shelf.ts";
import { KeptChats } from "./kept-chats.ts";
import { type ChatsSealer, indexOn, SealedChats, slotsIn } from "./sealed-chats.ts";

export class MemoryShelf implements CacheShelf {
  readonly values = new Map<string, Uint8Array | string>();
  /** How many writes the disk takes before it refuses every one. */
  room = Number.POSITIVE_INFINITY;
  /** The one write it refuses while it takes the others. */
  refused = 0;
  /** How many writes it was asked for. */
  writes = 0;

  getBytes(key: string): Uint8Array | undefined {
    const value = this.values.get(key);
    return value instanceof Uint8Array ? value.slice() : undefined;
  }

  setBytes(key: string, value: Uint8Array): void {
    this.writes += 1;
    if (this.writes > this.room || this.writes === this.refused) {
      throw new Error("the disk is full");
    }
    this.values.set(key, value.slice());
  }

  getText(key: string): string | undefined {
    const value = this.values.get(key);
    return typeof value === "string" ? value : undefined;
  }

  setText(key: string, value: string): void {
    this.values.set(key, value);
  }

  remove(key: string): void {
    this.values.delete(key);
  }

  clear(): void {
    this.values.clear();
  }
}

const plain: ChatsSealer = {
  owner: "an account.a device",
  seal: async (_slot, plaintext) => plaintext.slice(),
  open: async (_slot, envelope) => envelope.slice(),
};

/**
 * The store as a launch opens it on this shelf, by the steps `SealedChats.open` takes. Its seal answers at once, so the tests' phones open it where they are
 * made.
 */
export function storeOn(shelf: CacheShelf): KeptChats {
  const sealed = indexOn(shelf, plain.owner);
  const read = slotsIn(shelf, sealed === undefined ? undefined : { json: sealed.slice() });
  const cache = SealedChats.from(
    shelf,
    plain,
    read,
    read.named.map(({ slot, envelope }) => ({ slot, json: envelope?.slice() })),
  );
  cache.settle();
  return new KeptChats(cache);
}

/** A device of `account` that seals nothing, for what only asks whose store it is. */
export const plainDevice = (account: Uint8Array, id: Uint8Array): ChatsDevice => ({
  id,
  account: () => account,
  sealChats: async (_name, _slot, plaintext) => plaintext.slice(),
  openChats: async (_name, _slot, envelope) => envelope.slice(),
});

/** A device whose core answers at once, as its chats are given it: by promise (core/device/app-device.ts `phoneChats`). */
export const chatsOf = (device: {
  readonly id: Uint8Array;
  account(): Uint8Array;
  sealChats(name: string, slot: string, plaintext: Uint8Array): Uint8Array | undefined;
  openChats(name: string, slot: string, envelope: Uint8Array): Uint8Array | undefined;
}): ChatsDevice => ({
  id: device.id,
  account: () => device.account(),
  sealChats: async (name, slot, plaintext) => device.sealChats(name, slot, plaintext),
  openChats: async (name, slot, envelope) => device.openChats(name, slot, envelope),
});
