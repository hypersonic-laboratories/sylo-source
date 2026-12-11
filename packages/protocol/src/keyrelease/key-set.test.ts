import { describe, expect, test } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { BUILT_IN_KEY_SETS, KeySetError, keySetFor, newest, parseKeySet, receiptKey } from "./key-set.ts";

const key = (fill: number) => encodeBase64url(new Uint8Array(32).fill(fill));
const generation = (number: number, fill: number) => ({ generation: number, sign: key(fill), recipient: key(fill + 1), kem: 32 });
const local = JSON.stringify({ env: "local", generations: [generation(1, 1), generation(2, 3)] });
// A stand-in for the core's key id: what matters here is which generation's key is picked by it.
const kidOf = (sign: Uint8Array) => new Uint8Array(32).fill((sign[0] ?? 0) + 100);

describe("the key set a build carries", () => {
  test("staging and production each carry their own set, and neither takes one from configuration", () => {
    expect(keySetFor("staging")?.generations.map((entry) => entry.generation)).toEqual([1]);
    const production = keySetFor("production");
    expect(production?.env).toBe("production");
    expect(production?.generations.map((entry) => entry.generation)).toEqual([1]);
    // Production's first generation was made with the lock key the Locked folder's password is sealed to (rule 73).
    expect(production?.generations[0]?.lock).toHaveLength(32);
    expect(parseKeySet(BUILT_IN_KEY_SETS.production ?? "", "production")).toEqual(production);
    // No key of one environment is another's: a build sealing to the wrong Worker would make deposits nobody opens.
    const keys = [keySetFor("staging"), production].flatMap((set) => set?.generations ?? []).flatMap((entry) => [entry.sign, entry.recipient, entry.lock]);
    const texts = keys.filter((entry) => entry !== undefined).map((entry) => encodeBase64url(entry));
    expect(new Set(texts).size).toBe(texts.length);
    expect(() => keySetFor("staging", local)).toThrow(KeySetError);
    expect(() => keySetFor("production", local)).toThrow(KeySetError);
    expect(() => keySetFor("preview")).toThrow(KeySetError);
  });

  // Another valid key in place of one still parses and passes every check above, and production's releases would then never verify: the text is
  // what its Worker printed, and only a new generation beside generation 1 changes it.
  test("production carries exactly the key set its Worker printed", () => {
    expect(BUILT_IN_KEY_SETS.production).toBe(
      JSON.stringify({
        env: "production",
        generations: [
          {
            generation: 1,
            // biome-ignore lint/security/noSecrets: production's public signing key, as key-set.ts carries it; no secret.
            sign: "w1ZonN2V0BySF4gAxW4rHP4_7etKst3olXRjWs2i4c4",
            // biome-ignore lint/security/noSecrets: production's public recipient key; no secret.
            recipient: "HVKfMagDuKEZN5vpCgaLESZscBN0NnVa8o0xHxsxnxI",
            kem: 32,
            // biome-ignore lint/security/noSecrets: production's public lock key; no secret.
            lock: "TuW5tNV6K7w8CpjtQgBls3o1bLXQ2bs8YtnEunOPCEU",
          },
        ],
      }),
    );
  });

  test("local takes its set from the build's configuration, and none without one", () => {
    expect(keySetFor("local", local)?.generations.map((entry) => entry.generation)).toEqual([1, 2]);
    expect(keySetFor("local")).toBeUndefined();
    expect(keySetFor("local", "")).toBeUndefined();
  });

  test("a set that breaks rule 4 or names another environment stops the build", () => {
    expect(() => parseKeySet(local, "staging")).toThrow("the key set is local's, not staging's");
    expect(() => parseKeySet("{", "local")).toThrow(KeySetError);
    expect(() => parseKeySet(JSON.stringify({ env: "local", generations: [] }), "local")).toThrow(KeySetError);
    expect(() => keySetFor("local", JSON.stringify({ env: "local", generations: [generation(2, 1), generation(1, 3)] }))).toThrow(KeySetError);
  });

  test("deposits go to the newest generation, and a receipt is checked with the generation its by names, else the newest", () => {
    const set = parseKeySet(local, "local");
    expect(newest(set).recipient).toEqual(new Uint8Array(32).fill(4));
    expect(receiptKey(set, new Uint8Array(32).fill(101), kidOf)).toEqual(new Uint8Array(32).fill(1));
    expect(receiptKey(set, new Uint8Array(32).fill(103), kidOf)).toEqual(new Uint8Array(32).fill(3));
    expect(receiptKey(set, new Uint8Array(32).fill(7), kidOf)).toEqual(new Uint8Array(32).fill(3));
  });
});
