// For tests only: a store of chats over a shelf in memory, sealed by nothing, whose disk can be made to refuse a write.
import { type CacheSealer, type CacheShelf, SealedCache } from "../cache/sealed-cache.ts";
import { CHAT_LIMITS, type ChatsDevice } from "./chat-shelf.ts";
import { KeptChats } from "./kept-chats.ts";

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

const plain: CacheSealer = {
  owner: "an account.a device",
  seal: (_slot, plaintext) => plaintext.slice(),
  open: (_slot, envelope) => envelope.slice(),
};

/** The store as a launch opens it on this shelf. */
export const storeOn = (shelf: CacheShelf): KeptChats => new KeptChats(new SealedCache(shelf, plain, CHAT_LIMITS));

/** A device of `account` that seals nothing, for what only asks whose store it is. */
export const plainDevice = (account: Uint8Array, id: Uint8Array): ChatsDevice => ({
  id,
  account: () => account,
  sealChats: (_name, _slot, plaintext) => plaintext.slice(),
  openChats: (_name, _slot, envelope) => envelope.slice(),
});
