import { syloCommandLine } from "@sylo/cli/catalog";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { LAB_SKILLS } from "@sylo/loop/mode-skills";
import { describe, expect, it } from "vitest";
import { type HubSeed, readHubSkills } from "./hub.ts";
import { hubSeedText } from "./seed.ts";
import { HUB_SEED_TEXT as PRODUCTION } from "./seed-production.ts";
import { HUB_SEED_TEXT } from "./seed-staging.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });

describe("the Hub seed a deployment carries", () => {
  it("is staging's for staging and local, and production's for production", () => {
    expect(hubSeedText("staging", {})).toBe(HUB_SEED_TEXT);
    expect(hubSeedText("local", {})).toBe(HUB_SEED_TEXT);
    expect(hubSeedText("production", {})).toBe(PRODUCTION);
    expect(PRODUCTION).not.toBe(HUB_SEED_TEXT);
    expect(hubSeedText(undefined, {})).toBeUndefined();
  });

  it("is, at home, the one of the account's environment", () => {
    expect(hubSeedText("home", { HOME_ENVIRONMENT: "staging" })).toBe(HUB_SEED_TEXT);
    expect(hubSeedText("home", { HOME_ENVIRONMENT: "local" })).toBe(HUB_SEED_TEXT);
    expect(hubSeedText("home", { HOME_ENVIRONMENT: "production" })).toBe(PRODUCTION);
    expect(hubSeedText("home", {})).toBeUndefined();
    expect(hubSeedText("home", { HOME_ENVIRONMENT: "home" })).toBeUndefined();
  });

  it("is, on a standalone server, the one of the environment it signs under: production's unless it names staging", () => {
    expect(hubSeedText("standalone", {})).toBe(PRODUCTION);
    expect(hubSeedText("standalone", { STANDALONE_ENVIRONMENT: "production" })).toBe(PRODUCTION);
    expect(hubSeedText("standalone", { STANDALONE_ENVIRONMENT: "staging" })).toBe(HUB_SEED_TEXT);
    expect(hubSeedText("standalone", { STANDALONE_ENVIRONMENT: "local" })).toBeUndefined();
  });

  it("of staging holds, signed, every Hub skill the lab mode keeps, each with commands that are there once the apps it needs are added, and not before", async () => {
    const seed = JSON.parse(HUB_SEED_TEXT) as HubSeed;
    const read = await readHubSkills(core, seed, seed.issued + 86_400_000, "staging");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(read.skipped).toEqual([]);
    const held = new Map(read.skills.map((skill) => [skill.id, skill]));
    expect(LAB_SKILLS.hubSkills.filter((id) => !held.has(id))).toEqual([]);
    const actions = (apps: readonly string[]): ReadonlySet<string> =>
      new Set(syloCommandLine({ testActions: true, ledger: true, apps }).catalog.actions.map((each) => `${each.namespace} ${each.action}`));
    for (const id of LAB_SKILLS.hubSkills) {
      const skill = held.get(id);
      const reach = actions(skill?.needs ?? []);
      expect(
        skill?.uses.filter((command) => !reach.has(command)),
        id,
      ).toEqual([]);
    }
    const coordinate = held.get("coordinate-my-sessions");
    expect(coordinate?.needs).toEqual(["remote"]);
    // Without Remote its commands aren't there, so it is offered to nobody without it.
    expect(coordinate?.uses.every((command) => actions([]).has(command))).toBe(false);
  });

  it("of production is signed for production by production's key alone, and is refused as staging's", async () => {
    const seed = JSON.parse(PRODUCTION) as HubSeed;
    const staging = JSON.parse(HUB_SEED_TEXT) as HubSeed;
    expect(seed.env).toBe("production");
    expect(seed.keys.map((key) => key.publicKey)).not.toContain(staging.keys[0]?.publicKey);
    const read = await readHubSkills(core, seed, seed.issued + 86_400_000, "production");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(read.skipped).toEqual([]);
    expect(read.skills.length).toBeGreaterThanOrEqual(8);
    const wrong = await readHubSkills(core, seed, seed.issued + 86_400_000, "staging");
    expect("ok" in wrong ? wrong.code : "read").toBe("wrong_env");
    // Staging's key does not sign production's head.
    const swapped = await readHubSkills(core, { ...seed, keys: staging.keys }, seed.issued + 86_400_000, "production");
    expect("ok" in swapped ? swapped.code : "read").not.toBe("read");
  });
});
