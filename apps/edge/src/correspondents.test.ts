// The people the person has written to before: compared as handles, kept sealed in one record, bounded to the newest, and unreadable without a key.
import { describe, expect, it } from "vitest";
import { CORRESPONDENTS_KEY, Correspondents, handleOf, MOST_CORRESPONDENTS, unnamedIn } from "./correspondents.ts";
import type { RecordContext } from "./sealed-store.ts";

/** A sealer that is not the real one but hides its plaintext all the same, and refuses to open under another context. */
function rig(unlocked = true) {
  const kv = new Map<string, unknown>();
  const state = { unlocked };
  const keys = {
    get unlocked() {
      return state.unlocked;
    },
    seal: (ctx: RecordContext, plaintext: Uint8Array) => new TextEncoder().encode(`${ctx.scope}:${ctx.kind}:${Array.from(plaintext).reverse().join(",")}`),
    open: (ctx: RecordContext, sealed: Uint8Array) => {
      const [scope, kind, bytes] = new TextDecoder().decode(sealed).split(":");
      if (scope !== ctx.scope || kind !== ctx.kind) {
        throw new Error("wrong context");
      }
      return Uint8Array.from((bytes ?? "").split(",").map(Number).reverse());
    },
  };
  const people = new Correspondents({ kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) }, keys: () => keys });
  return { people, kv, state, keys };
}

describe("handleOf", () => {
  it.for<[string, string]>([
    ["ana@example.com", "ana@example.com"],
    ["  Ana@Example.COM ", "ana@example.com"],
    ["Ana Silva <Ana@Example.com>", "ana@example.com"],
    ["Ana", "ana"],
    [" The Team ", "the team"],
  ])("%s is %s", ([from, to]) => {
    expect(handleOf(from)).toBe(to);
  });
});

describe("unnamedIn", () => {
  it("finds an address in the person's words, whatever its case and whatever punctuation follows it", () => {
    expect(unnamedIn(["ana@example.com", "Eve@Example.com"], ["Mail Ana@example.com, and EVE@example.COM."])).toEqual([]);
  });
  it("does not find an address that only ends or starts the same", () => {
    expect(unnamedIn(["ana@example.com"], ["banana@example.com", "ana@example.com.au"])).toEqual(["ana@example.com"]);
  });
  it("finds a name as a whole word only", () => {
    expect(unnamedIn(["Ana"], ["share with ana please"])).toEqual([]);
    expect(unnamedIn(["Ana"], ["share with Anabel", "banana"])).toEqual(["Ana"]);
  });
  it("names nothing found when the person said nothing", () => {
    expect(unnamedIn(["ana@example.com"], [])).toEqual(["ana@example.com"]);
  });
});

describe("Correspondents", () => {
  it("knows the people a send went to, by handle, and keeps them across instances over the same storage", () => {
    const { people, kv, keys } = rig();
    people.remember(["Ana <ana@example.com>", "eve@example.com"]);
    expect(people.unknown(["ANA@example.com", "eve@example.com", "mallory@example.org"])).toEqual(["mallory@example.org"]);
    const again = new Correspondents({
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      keys: () => keys,
    });
    expect(again.unknown(["ana@example.com"])).toEqual([]);
  });

  it("keeps nothing in the clear", () => {
    const { people, kv } = rig();
    people.remember(["ana@example.com"]);
    const kept = kv.get(CORRESPONDENTS_KEY) as Uint8Array;
    expect(new TextDecoder().decode(kept)).not.toContain("example");
  });

  it("keeps the newest of at most MOST_CORRESPONDENTS, and a send to someone again makes them the newest", () => {
    const { people } = rig();
    const all = Array.from({ length: MOST_CORRESPONDENTS + 5 }, (_, at) => `p${at}@example.com`);
    for (let at = 0; at < all.length; at += 100) {
      people.remember(all.slice(at, at + 100));
    }
    expect(people.unknown(all.slice(0, 5))).toEqual(all.slice(0, 5));
    expect(people.unknown(all.slice(5))).toEqual([]);
    people.remember([all[5] ?? ""]);
    people.remember(["new@example.com"]);
    expect(people.unknown([all[5] ?? "", "new@example.com"])).toEqual([]);
    // The one written to longest ago goes past the bound.
    expect(people.unknown([all[6] ?? ""])).toEqual([all[6]]);
    expect(people.unknown([all[MOST_CORRESPONDENTS + 4] ?? ""])).toEqual([]);
  });

  it("knows no one without a key, and keeps nothing it cannot seal", () => {
    const { people, state } = rig(false);
    people.remember(["ana@example.com"]);
    state.unlocked = true;
    expect(people.unknown(["ana@example.com"])).toEqual(["ana@example.com"]);
    people.remember(["ana@example.com"]);
    state.unlocked = false;
    expect(people.unknown(["ana@example.com"])).toEqual(["ana@example.com"]);
  });
});
