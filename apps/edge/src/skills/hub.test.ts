// The Hub's index as the edge reads it (the hub spec, rules 1 to 9 and 19), against the real crypto core and the seed this build carries.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { describe, expect, it } from "vitest";
import podSeeds from "../pod-bundles/pod-seeds.fixture.json" with { type: "json" };
import { freshness, type HubSeed, readHubSkills } from "./hub.ts";
import { HUB_SEED_TEXT } from "./seed-staging.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const SEED = JSON.parse(HUB_SEED_TEXT) as HubSeed;
const DAY = 86_400_000;

describe("the seed this build carries", () => {
  it("reads every skill it holds, each checked, with its body and the commands it uses", async () => {
    const read = await readHubSkills(core, SEED, SEED.issued + DAY, "staging");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(read.skipped).toEqual([]);
    expect(read.skills.length).toBeGreaterThanOrEqual(8);
    const trip = read.skills.find((skill) => skill.id === "book-a-table");
    expect(trip?.body.length).toBeGreaterThan(100);
    expect(trip?.uses).toContain("web search");
    expect(trip?.asks.length).toBeGreaterThan(0);
    expect(read.skills.map((skill) => skill.rank)).toEqual([...read.skills.map((skill) => skill.rank)].sort((a, b) => a - b));
  });

  it("is read as of the day it was issued when the head has run out, and the clock decides what that allows", async () => {
    const read = await readHubSkills(core, SEED, SEED.issued + 400 * DAY, "staging");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(freshness(read.head, SEED.issued + DAY)).toBe("fresh");
    expect(freshness(read.head, read.head.expires + DAY)).toBe("kept_only");
    expect(freshness(read.head, read.head.expires + 8 * DAY)).toBe("none");
  });
});

describe("a seed that fails a check leaves no skills, or leaves out the skill that failed", () => {
  const now = SEED.issued + DAY;
  const refused = async (seed: HubSeed, env: HubSeed["env"] = "staging"): Promise<string> => {
    const read = await readHubSkills(core, seed, now, env);
    return "ok" in read ? read.code : "read";
  };

  it("for another environment", async () => {
    expect(await refused(SEED, "production")).toBe("wrong_env");
  });

  it("for keys that are not the build's: none, too many, or not a key", async () => {
    expect(await refused({ ...SEED, keys: [] })).toBe("unknown_key");
    expect(await refused({ ...SEED, keys: [...SEED.keys, ...SEED.keys, ...SEED.keys] })).toBe("unknown_key");
    expect(await refused({ ...SEED, keys: [{ generation: 1, publicKey: "zz" }] })).toBe("unknown_key");
  });

  it("for a key that did not sign the head", async () => {
    const other = { generation: 1, publicKey: `${"0".repeat(63)}1` };
    expect(await refused({ ...SEED, keys: [other] })).not.toBe("read");
  });

  it("for a head that is not base64, or was changed", async () => {
    expect(await refused({ ...SEED, head: "***" })).toBe("invalid_object");
    const bytes = Uint8Array.from(atob(SEED.head), (char) => char.charCodeAt(0));
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(await refused({ ...SEED, head: btoa(String.fromCharCode(...bytes)) })).not.toBe("read");
  });

  it("for an index whose text was changed", async () => {
    expect(await refused({ ...SEED, index: { ...SEED.index, text: `${SEED.index.text} ` } })).toBe("hash_mismatch");
  });

  it("leaves out a skill whose body is not the one the index names, and reads the rest", async () => {
    const index = JSON.parse(SEED.index.text) as { entries: { kind: string; id: string; body: string }[] };
    const victim = index.entries.find((entry) => entry.kind === "skill" && entry.id === "book-a-table");
    expect(victim).toBeDefined();
    const blobs = { ...SEED.blobs, [String(victim?.body)]: btoa("not the body") };
    const read = await readHubSkills(core, { ...SEED, blobs }, now, "staging");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(read.skills.some((skill) => skill.id === "book-a-table")).toBe(false);
    expect(read.skipped).toContainEqual({ id: "book-a-table", code: "hash_mismatch" });
    expect(read.skills.length).toBeGreaterThanOrEqual(7);
  });

  it("leaves out a skill whose body the seed does not carry", async () => {
    const index = JSON.parse(SEED.index.text) as { entries: { kind: string; id: string; body: string }[] };
    const victim = index.entries.find((entry) => entry.kind === "skill" && entry.id === "book-a-table");
    const { [String(victim?.body)]: _gone, ...blobs } = SEED.blobs;
    const read = await readHubSkills(core, { ...SEED, blobs }, now, "staging");
    if ("ok" in read) {
      throw new Error(read.code);
    }
    expect(read.skills.some((skill) => skill.id === "book-a-table")).toBe(false);
  });
});

describe("a pod app in the Hub (the hub spec, rule 29)", () => {
  const seed = (name: keyof typeof podSeeds) => podSeeds[name] as unknown as HubSeed;
  const read = async (name: keyof typeof podSeeds, change: (seed: HubSeed) => HubSeed = (each) => each) => {
    const got = await readHubSkills(core, change(seed(name)), seed(name).issued + DAY, "staging");
    if ("ok" in got) {
      throw new Error(got.code);
    }
    return got;
  };

  it("is read with its files and manifest after the zip's hash and the standard's check, listed false, and the index it came from", async () => {
    const got = await read("v1");
    const entry = got.others.find((each) => each.id === "pod-demo-k7q2m9x4p3");
    expect(entry).toMatchObject({ kind: "app", version: 1, listed: false, pod: { manifest: { id: "pod-demo", version: 1 } } });
    expect(Object.keys(entry?.pod?.files ?? {}).sort()).toEqual(["server/index.js", "sylo.json", "view/index.html"]);
    expect(got.index).toBe(seed("v1").index.hash);
  });

  it("leaves the entry out when its zip is withdrawn, or does not hash to its name", async () => {
    expect((await read("withdrawn")).skipped).toEqual([{ id: "pod-demo-k7q2m9x4p3", code: "withdrawn" }]);
    const tampered = await read("v2", (each) => {
      const hash = (JSON.parse(each.index.text) as { entries: { pod: string }[] }).entries[0]?.pod as string;
      return { ...each, blobs: { ...each.blobs, [hash]: (each.blobs[hash] as string).replace(/.{4}$/u, "AAAA") } };
    });
    expect(tampered.others).toEqual([]);
    expect(tampered.skipped).toEqual([{ id: "pod-demo-k7q2m9x4p3", code: "hash_mismatch" }]);
  });
});
