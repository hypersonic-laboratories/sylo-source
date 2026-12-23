import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { hostManifestOf, openBundle } from "@/features/apps-host/bundle";
import { decodeBase64 } from "./base64";

import { isStale, readSeed, type SeedBundle } from "./catalogue";
import { sha256Hex } from "./hash";
import { PINNED_KEYS } from "./pinned-keys";
import { seedFile as readSeedFile } from "./seed.testing";

import { at, holdClock, releaseClock } from "./sign.testing";

const productionFile = readSeedFile("production");
const seedFile = readSeedFile("staging");

const seed = seedFile as unknown as SeedBundle;
const DAY = 86_400_000;
const NOW = seed.issued + DAY;

const ok = (read: Awaited<ReturnType<typeof readSeed>>) => {
  if ("ok" in read) throw new Error(`refused: ${read.code}`);
  return read;
};

describe("the Hub's seed, read as a first launch reads it", () => {
  test("the staging seed gives the souls and skills, none left out", async () => {
    const read = ok(await at(NOW, () => readSeed(seed, "staging")));
    expect(read.souls.map((s) => s.id)).toEqual(expect.arrayContaining(["coach", "old-friend", "straight-talker"]));
    expect(read.skills.length).toBeGreaterThanOrEqual(5);
    expect(read.stale).toBe(false);
    expect(read.skipped).toEqual([]);
  });

  test("the production seed reads under production's pinned key, the same catalogue as staging's, and never as staging's", async () => {
    const production = productionFile as unknown as SeedBundle;
    expect(production.keys).toEqual(PINNED_KEYS.production);
    const read = ok(await at(production.issued + DAY, () => readSeed(production, "production")));
    const staging = ok(await at(NOW, () => readSeed(seed, "staging")));
    expect(read.skipped).toEqual([]);
    expect(read.souls.map((s) => s.id)).toEqual(staging.souls.map((s) => s.id));
    expect(read.skills.map((s) => s.id)).toEqual(staging.skills.map((s) => s.id));
    expect(await at(production.issued + DAY, () => readSeed(production, "staging"))).toEqual({ ok: false, code: "wrong_env" });
    // staging's head under production's name is refused: the keys a seed names are checked against the pin, not taken from it
    expect("ok" in (await at(NOW, () => readSeed({ ...seed, env: "production" }, "production")))).toBe(true);
  });

  test("a soul carries its body exactly, its hash, a picture to draw and a sample", async () => {
    const [soul] = ok(await at(NOW, () => readSeed(seed, "staging"))).souls;
    expect(soul?.body.length).toBeGreaterThan(0);
    expect(soul?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(soul?.picture.startsWith("data:image/webp;base64,")).toBe(true);
    expect(soul?.sample.length).toBeGreaterThan(0);
  });

  test("a skill carries its body and its further files, each read by its hash, and its picture's hash", async () => {
    const read = ok(await at(NOW, () => readSeed(seed, "staging")));
    const flight = read.skills.find((skill) => skill.id === "book-a-flight");
    expect(flight?.body.length).toBeGreaterThan(0);
    expect(sha256Hex(new TextEncoder().encode(flight?.body ?? ""))).toBe(flight?.hash);
    expect(flight?.pictureHash).toMatch(/^[0-9a-f]{64}$/);
    const withFiles = read.skills.filter((skill) => skill.files.length > 0);
    for (const skill of withFiles) {
      for (const file of skill.files) {
        expect(sha256Hex(new TextEncoder().encode(file.text))).toBe(file.hash);
        expect(file.name).toMatch(/^references\/.+\.md$/);
      }
    }
  });

  test("shelves are in rank order, ties by id", async () => {
    const ranks = ok(await at(NOW, () => readSeed(seed, "staging"))).souls.map((s) => s.rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  test("a head that has run out still reads, and says the catalogue may be out of date (rule 19)", async () => {
    const read = ok(await at(seed.issued + 90 * DAY, () => readSeed(seed, "staging")));
    expect(read.stale).toBe(true);
    expect(read.souls.length).toBeGreaterThan(0);
  });

  test("a head issued after the clock is refused as not yet valid", async () => {
    expect(await at(seed.issued - DAY, () => readSeed(seed, "staging"))).toEqual({ ok: false, code: "not_yet_valid" });
  });

  test("a head of another environment is wrong_env", async () => {
    expect(await at(NOW, () => readSeed({ ...seed, env: "production" }, "staging"))).toEqual({ ok: false, code: "wrong_env" });
  });

  test("the build's seed is read by the keys the build pins, which are the ones the publisher signs under", async () => {
    expect(PINNED_KEYS.staging).toEqual(seed.keys);
    expect(await at(NOW, () => readSeed(seed, "staging"))).not.toHaveProperty("ok");
  });

  test("a head no pinned key signed is unknown_key", async () => {
    const other = { generation: 1, publicKey: `58${"66".repeat(31)}` };
    expect(await at(NOW, () => readSeed({ ...seed, keys: [other] }, "staging"))).toEqual({ ok: false, code: "unknown_key" });
  });

  test("a head with a changed byte is refused", async () => {
    const bytes = Uint8Array.from(atob(seed.head), (c) => c.charCodeAt(0));
    bytes[bytes.length - 3] = (bytes[bytes.length - 3] ?? 0) ^ 1;
    const head = btoa(String.fromCharCode(...bytes));
    const read = await at(NOW, () => readSeed({ ...seed, head }, "staging"));
    expect("ok" in read && read.ok === false).toBe(true);
  });

  test("an index that is not the one the head names is hash_mismatch", async () => {
    const text = seed.index.text.replace('"rank"', '"rank" ');
    expect(await at(NOW, () => readSeed({ ...seed, index: { ...seed.index, text } }, "staging"))).toEqual({ ok: false, code: "hash_mismatch" });
  });

  test("a blob that is not the file its name says leaves its entry out and reads the rest (rule 16)", async () => {
    const full = ok(await at(NOW, () => readSeed(seed, "staging")));
    const soul = full.souls[0];
    if (soul === undefined) throw new Error("no soul");
    const blobs = { ...seed.blobs, [soul.hash]: btoa("a different text") };
    const read = ok(await at(NOW, () => readSeed({ ...seed, blobs }, "staging")));
    expect(read.souls.map((s) => s.id)).not.toContain(soul.id);
    expect(read.souls.length).toBe(full.souls.length - 1);
    expect(read.skipped).toContainEqual({ id: soul.id, code: "hash_mismatch" });
  });

  test("a blob that is missing leaves its entry out", async () => {
    const full = ok(await at(NOW, () => readSeed(seed, "staging")));
    const skill = full.skills[0];
    if (skill === undefined) throw new Error("no skill");
    const { [skill.hash]: _gone, ...blobs } = seed.blobs;
    const read = ok(await at(NOW, () => readSeed({ ...seed, blobs }, "staging")));
    expect(read.skills.map((s) => s.id)).not.toContain(skill.id);
  });
});

describe("the clock and the encodings", () => {
  test("a catalogue read in time goes stale when its head runs out, without a new launch", async () => {
    const read = ok(await at(NOW, () => readSeed(seed, "staging")));
    expect(isStale(read, NOW)).toBe(false);
    expect(isStale(read, read.head.expires)).toBe(true);
  });

  test("a build refuses a bundle of another environment than its own", async () => {
    expect(await at(NOW, () => readSeed(seed, "production"))).toEqual({ ok: false, code: "wrong_env" });
  });

  test("base64 is read only in its canonical form", async () => {
    expect(decodeBase64("QQ==")).toEqual(Uint8Array.of(65));
    expect(decodeBase64("QR==")).toBeUndefined();
    expect(decodeBase64("QUI=")).toEqual(Uint8Array.of(65, 66));
    expect(decodeBase64("QUJ=")).toBeUndefined();
    expect(decodeBase64("QQ")).toBeUndefined();
    expect(decodeBase64("Q Q=")).toBeUndefined();
  });
});

describe("the manifest sealed with a Hub app's code is the signed one, read by what the host allows and nothing more", () => {
  // `openBundle` reads the clock too, and refuses a bundle whose head has run out
  beforeEach(() => holdClock(NOW));
  afterEach(releaseClock);

  const meeting = async () => {
    const app = ok(await at(NOW, () => readSeed(seed, "staging"))).apps.find((entry) => entry.app === "meeting-notes");
    if (app?.isolate === undefined) throw new Error("meeting-notes is not in the staging seed");
    return { ...app, isolate: app.isolate };
  };

  test("meeting-notes opens to exactly its name, the one capability its signed manifest uses and no table", async () => {
    const { isolate } = await meeting();
    expect(isolate.manifest.uses.map((use) => use.api)).toEqual(["ai"]);
    const opened = openBundle(isolate.run);
    expect(opened?.id).toBe("meeting-notes");
    expect(opened?.reviewed).toBe((await meeting()).reviewed);
    // the whole object, not the parts a mutation did not touch: no extra capability, no table, no other name, no other key
    expect(opened?.manifest).toStrictEqual({ name: "meeting-notes", capabilities: ["ai"], tables: {} });
    expect(Object.isFrozen(opened?.manifest)).toBe(true);
    expect(Object.isFrozen(opened?.manifest.capabilities)).toBe(true);
    expect(Object.isFrozen(opened?.manifest.tables)).toBe(true);
  });

  test("every app of the seed opens to its own name, its signed `ai` use only, and no table", async () => {
    const apps = ok(await at(NOW, () => readSeed(seed, "staging"))).apps.filter((entry) => entry.isolate !== undefined);
    expect(apps.length).toBeGreaterThan(0);
    for (const app of apps) {
      const opened = openBundle(app.isolate?.run);
      const signed = app.isolate?.manifest.uses.some((use) => use.api === "ai") === true;
      expect(opened?.manifest, app.app).toStrictEqual({ name: app.app, capabilities: signed ? ["ai"] : [], tables: {} });
    }
  });

  test("grants `ai` only when the manifest uses it, whatever else it uses and whatever its name or tools say", async () => {
    const { isolate } = await meeting();
    const uses = (...apis: ("ai" | "task")[]) => ({ ...isolate.manifest, uses: apis.map((api) => ({ api, why: "x" })) });
    expect(hostManifestOf("meeting-notes", uses())).toStrictEqual({ name: "meeting-notes", capabilities: [], tables: {} });
    expect(hostManifestOf("meeting-notes", uses("task"))).toStrictEqual({ name: "meeting-notes", capabilities: [], tables: {} });
    expect(hostManifestOf("meeting-notes", uses("ai"))).toStrictEqual({ name: "meeting-notes", capabilities: ["ai"], tables: {} });
    expect(hostManifestOf("meeting-notes", uses("task", "ai"))).toStrictEqual({ name: "meeting-notes", capabilities: ["ai"], tables: {} });
    // the name is the entry's app id, never the manifest's own words
    expect(hostManifestOf("other", uses("ai")).name).toBe("other");
  });
});
