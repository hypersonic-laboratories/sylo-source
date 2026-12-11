/** What the data tests share: a shelf that lies in memory, a seal that hides what it is given, and a Remote cache opened over them. */
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

export function memoryShelf(): CacheShelf & { raw(): Uint8Array[]; rawText(): string[] } {
  const bytes = new Map<string, Uint8Array>();
  const text = new Map<string, string>();
  return {
    getBytes: (k) => bytes.get(k),
    setBytes: (k, v) => void bytes.set(k, v.slice()),
    getText: (k) => text.get(k),
    setText: (k, v) => void text.set(k, v),
    remove: (k) => {
      bytes.delete(k);
      text.delete(k);
    },
    clear: () => {
      bytes.clear();
      text.clear();
    },
    raw: () => [...bytes.values()],
    rawText: () => [...text.values()],
  };
}

/** A seal that is not the identity: each byte is changed and the slot name is mixed in, so only `open` with the same slot reads it back. */
export function fakeSealer(owner = "acct.dev"): CacheSealer {
  const mix = (slot: string) => [...slot].reduce((n, c) => (n + c.charCodeAt(0)) & 0xff, 0x5a);
  return {
    owner,
    seal: (slot, plain) => Uint8Array.from([0xe1, ...plain.map((b) => b ^ mix(slot))]),
    open: (slot, env) => (env[0] === 0xe1 ? Uint8Array.from(env.subarray(1).map((b) => b ^ mix(slot))) : undefined),
  };
}

export const text = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);
