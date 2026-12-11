import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ENGLISH_WORDS } from "./recovery-words.ts";

const coreList = new URL("../../../crypto/core/src/bip39-english.txt", import.meta.url);

test("the list is BIP-0039's English list the crypto objects spec names by its SHA-256, word for word the core's", () => {
  expect(ENGLISH_WORDS).toHaveLength(2048);
  const text = `${ENGLISH_WORDS.join("\n")}\n`;
  // biome-ignore lint/security/noSecrets: the list's published SHA-256, which the crypto objects spec's rule 30 names.
  expect(createHash("sha256").update(text).digest("hex")).toBe("2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda");
  expect(text).toBe(readFileSync(coreList, "utf8"));
});

test("every word is unique by its first four letters, which apps rely on to complete one", () => {
  expect(new Set(ENGLISH_WORDS.map((word) => word.slice(0, 4))).size).toBe(2048);
});
