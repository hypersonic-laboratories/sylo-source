// The photo shelf opens with the app's cache, for that cache's account alone, and is wiped with it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache } from "../cache/cache.ts";
import { photoShelf } from "./photo-shelf.ts";

vi.mock("react-native-mmkv", () => ({
  // biome-ignore lint/style/useNamingConvention: the module's own name
  createMMKV: () => {
    const disk = new Map<string, ArrayBuffer | string>();
    return {
      getBuffer: (key: string) => disk.get(key),
      getString: (key: string) => disk.get(key),
      set: (key: string, value: ArrayBuffer | string) => void disk.set(key, value),
      remove: (key: string) => disk.delete(key),
      clearAll: () => disk.clear(),
    };
  },
}));

const [me, other] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
const sealerOf = (account: Uint8Array) => ({
  owner: `${encodeBase64url(account)}.device`,
  seal: (_slot: string, plaintext: Uint8Array) => plaintext.slice(),
  open: (_slot: string, envelope: Uint8Array) => envelope.slice(),
});
const box = { shown: { rev: 1, seq: 1, box: "AA", invite: "i" } };

afterEach(() => closeCache({ wipe: true }));

describe("the photo shelf", () => {
  it("is had by the account whose cache is open, and by no other", () => {
    expect(photoShelf.open(me)).toBeUndefined();
    openCache(sealerOf(me));
    expect(photoShelf.open(other)).toBeUndefined();
    expect(photoShelf.open(me)?.set("sam", box)).toBe(true);
    expect(photoShelf.open(me)?.get("sam")).toEqual(box);
  });

  it("keeps nothing more once wiped, whoever still has it", () => {
    openCache(sealerOf(me));
    const was = photoShelf.open(me);
    was?.set("sam", box);
    openCache(sealerOf(other));
    expect(was?.set("kim", box)).toBe(false);
    expect(was?.setState({ after: 9, held: {} })).toBe(false);
    expect(photoShelf.open(me)).toBeUndefined();
    expect(photoShelf.open(other)?.has("sam")).toBe(false);
    expect(photoShelf.open(other)?.state().after).toBe(0);
  });
});
