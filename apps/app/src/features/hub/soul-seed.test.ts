import { expect, test } from "vitest";

import { readSeed, type SeedBundle } from "./catalogue";
import { seedFile as readSeedFile } from "./seed.testing";

import { at } from "./sign.testing";
import { isSoulText } from "./soul-use";

const seedFile = readSeedFile("staging");

const seed = seedFile as unknown as SeedBundle;

test("a soul's hash is the hash of its body as a personality text reads back, and no other text", async () => {
  const read = await at(seed.issued + 86_400_000, () => readSeed(seed, "staging"));
  if ("ok" in read) throw new Error(`refused: ${read.code}`);
  expect(read.souls.length).toBeGreaterThan(0);
  for (const soul of read.souls) {
    expect(isSoulText({ entry: soul.id, hash: soul.hash }, soul.body)).toBe(true);
    expect(isSoulText({ entry: soul.id, hash: soul.hash }, `${soul.body} `)).toBe(false);
  }
});
