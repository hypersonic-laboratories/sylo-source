/**
 * The keys the build trusts (./pinned-keys.ts) are the publisher's, and only they: this file is what ties the two copies together, so a key is changed in one reviewed
 * change to both, and a seed is read by the pin and never by its own words.
 */
import { describe, expect, test } from "vitest";

import { PINNED_KEYS, type PinnedKey } from "./pinned-keys";
import { seedFile as readSeedFile } from "./seed.testing";

const productionSeed = readSeedFile("production");
const seedFile = readSeedFile("staging");

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (path: string): string => fs.readFileSync(new URL(path, import.meta.url), "utf8");

describe("the keys this build pins", () => {
  test("are the publisher's keys for each environment (apps/hub/keys), and the seed carries the same", () => {
    const seeds = { production: productionSeed, staging: seedFile } as const;
    for (const env of ["production", "staging"] as const) {
      const published = JSON.parse(read(`../../../../hub/keys/${env}.json`)) as { keys: { generation: number; publicKey: string }[] };
      expect(PINNED_KEYS[env], env).toEqual(published.keys);
      expect(PINNED_KEYS[env], env).toEqual((seeds[env] as { keys: unknown }).keys);
      expect(PINNED_KEYS[env].length, env).toBeGreaterThan(0);
      for (const key of PINNED_KEYS[env]) expect(key.publicKey).toMatch(/^[0-9a-f]{64}$/u);
    }
    // each environment's key is its own: a head signed for one is never signed by the other's key
    const stagingKeys = new Set(PINNED_KEYS.staging.map((key) => key.publicKey));
    for (const key of PINNED_KEYS.production) expect(stagingKeys.has(key.publicKey)).toBe(false);
  });

  test("are frozen, so nothing that runs in the app can add a key, replace a list or change a key", () => {
    expect(Object.isFrozen(PINNED_KEYS)).toBe(true);
    for (const env of ["production", "staging"] as const) {
      expect(Object.isFrozen(PINNED_KEYS[env]), env).toBe(true);
      for (const key of PINNED_KEYS[env]) expect(Object.isFrozen(key), env).toBe(true);
    }
    const attacker = { generation: 1, publicKey: "ab".repeat(32) };
    // the review's "preview a local seed" file: `(PINNED_KEYS.staging as PinnedKey[]).push(...)`
    expect(() => (PINNED_KEYS.staging as PinnedKey[]).push(attacker)).toThrow(TypeError);
    expect(() => (PINNED_KEYS.production as PinnedKey[]).push(attacker)).toThrow(TypeError);
    expect(() => (PINNED_KEYS.staging as PinnedKey[]).splice(0, 1, attacker)).toThrow(TypeError);
    expect(() => {
      (PINNED_KEYS as Record<string, readonly PinnedKey[]>).staging = [attacker];
    }).toThrow(TypeError);
    expect(() => {
      (PINNED_KEYS.staging[0] as { publicKey: string }).publicKey = attacker.publicKey;
    }).toThrow(TypeError);
    expect(() => Object.defineProperty(PINNED_KEYS.production, "0", { value: attacker })).toThrow(TypeError);
    expect(() => Object.assign(PINNED_KEYS, { production: [attacker] })).toThrow(TypeError);
    // and the pin is what it was
    expect(PINNED_KEYS.staging).toEqual((seedFile as { keys: unknown }).keys);
    expect(PINNED_KEYS.production).toEqual((productionSeed as { keys: unknown }).keys);
  });
});
