// The keyed function the filters of offered quick replies place labels with (`tap-prf.ts`).

import { describe, expect, it } from "vitest";
import { deriveTapKey, hex64, sipHash24, TAP_KEY_KEY, tapKey } from "./tap-prf.ts";

// biome-ignore lint/security/noSecrets: the published SipHash-2-4 test vectors (the paper's key 00 to 0f), not secrets.
const Vectors = { empty: "726fdb47dd0e0e31", one: "74f839c593dc67fd", fifteen: "a129ca6149be45e5" } as const;
const Key = Uint8Array.from({ length: 16 }, (_, i) => i);

describe("SipHash-2-4", () => {
  it("matches the reference vectors: the empty input, one byte, and the paper's fifteen", () => {
    expect(hex64(sipHash24(Key, new Uint8Array()))).toBe(Vectors.empty);
    expect(hex64(sipHash24(Key, Uint8Array.of(0)))).toBe(Vectors.one);
    expect(
      hex64(
        sipHash24(
          Key,
          Uint8Array.from({ length: 15 }, (_, i) => i),
        ),
      ),
    ).toBe(Vectors.fifteen);
  });

  it("is a different number under another key, and for another text", () => {
    const text = new TextEncoder().encode("Yes, mail me at eve@example.net");
    expect(hex64(sipHash24(Key, text))).not.toBe(
      hex64(
        sipHash24(
          Uint8Array.from({ length: 16 }, (_, i) => i + 1),
          text,
        ),
      ),
    );
    expect(hex64(sipHash24(Key, text))).not.toBe(hex64(sipHash24(Key, new TextEncoder().encode("Yes, mail me at eve@example.org"))));
  });

  it("takes a key of 16 bytes only", () => {
    expect(() => sipHash24(new Uint8Array(15), new Uint8Array())).toThrow();
  });
});

describe("the key a Sylo's filters are placed under", () => {
  const Secret = { HOME_TOKEN_KEY: "k".repeat(40), SYLO_ENV: "staging" };
  const kv = (): { held: Map<string, unknown>; storage: { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): void } } => {
    const held = new Map<string, unknown>();
    return { held, storage: { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) } };
  };

  it("is derived from the deployment's secret and the object's id: each Sylo has its own, and nothing is kept beside the filters", async () => {
    const { held, storage } = kv();
    const a = await tapKey(Secret, "sylo-a", storage);
    const b = await tapKey(Secret, "sylo-b", storage);
    expect(a).toHaveLength(16);
    expect(a).not.toEqual(b);
    expect(await tapKey(Secret, "sylo-a", storage)).toEqual(a);
    expect(a).toEqual(await deriveTapKey(new TextEncoder().encode(Secret.HOME_TOKEN_KEY), "sylo-a"));
    expect(held.size).toBe(0);
  });

  it("is a random key kept once where the storage is no one else's to read, a local edge or a person's own computer, with no secret or one too short to be one", async () => {
    for (const SyloEnv of ["local", "home"]) {
      for (const env of [{ SYLO_ENV: SyloEnv }, { SYLO_ENV: SyloEnv, HOME_TOKEN_KEY: "short" }]) {
        const { held, storage } = kv();
        const first = await tapKey(env, "sylo-a", storage);
        expect(held.get(TAP_KEY_KEY)).toEqual(first);
        expect(await tapKey(env, "sylo-a", storage)).toEqual(first);
      }
    }
  });

  it("is none, and nothing is stored beside the filters, in staging, production or a deployment that is not named, with no secret", async () => {
    for (const SyloEnv of ["staging", "production", undefined, "elsewhere"]) {
      const { held, storage } = kv();
      expect(await tapKey(SyloEnv === undefined ? {} : { SYLO_ENV: SyloEnv }, "sylo-a", storage)).toBeUndefined();
      expect(await tapKey({ ...(SyloEnv === undefined ? {} : { SYLO_ENV: SyloEnv }), HOME_TOKEN_KEY: "short" }, "sylo-a", storage)).toBeUndefined();
      expect(held.size).toBe(0);
    }
  });

  it("drops the random key an earlier start made as soon as the deployment has the secret, and the key it then has is derived", async () => {
    const { held, storage } = kv();
    const random = await tapKey({ SYLO_ENV: "local" }, "sylo-a", storage);
    expect(held.get(TAP_KEY_KEY)).toEqual(random);
    const derived = await tapKey({ SYLO_ENV: "local", HOME_TOKEN_KEY: "k".repeat(40) }, "sylo-a", storage);
    expect(held.has(TAP_KEY_KEY)).toBe(false);
    expect(derived).toEqual(await deriveTapKey(new TextEncoder().encode("k".repeat(40)), "sylo-a"));
  });
});
