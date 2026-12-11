// AI & your data must say what the Privacy Policy says: providers are asked (not promised) to keep nothing, chats are not end-to-end encrypted,
// and a linked account's service may keep call content for up to a year. The old claims below were false and must not come back.
// Read as source, like the Model page test: the screen pulls in React Native, the words do not need it.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const source = ts.sys.readFile(filePathOf(new URL("./AiDataScreen.tsx", import.meta.url))) ?? "";
const lines = [...source.matchAll(/\bline: t`([^`]+)`/g)].map((m) => m[1] ?? "");
const find = (start: string) => lines.filter((l) => l.startsWith(start));
const rest = [...find("Stored encrypted"), ...find("Accounts like")];
// the two readings of the page: Sylo's own model answers, and the person's own key does
const bodies = [[...find("AI providers get"), ...rest].join(" "), [...find("What Sylo’s own model"), ...rest].join(" ")];

describe("AI & your data words", () => {
  it("has the two bodies: the default and the one for the person's own key", () => {
    expect(source.length).toBeGreaterThan(500);
    expect(bodies.every((b) => b.split(" ").length > 20)).toBe(true);
    expect(find("AI providers get")).toHaveLength(1);
    expect(find("What Sylo’s own model")).toHaveLength(1);
  });
  for (const [i, body] of bodies.entries()) {
    it(`body ${i + 1}: no false promise, and the policy's three facts`, () => {
      expect(body).not.toMatch(/keep nothing|zero data retention|only your devices hold the keys/i);
      expect(body).toMatch(/not to keep it or train on it/);
      expect(body).toMatch(/not end-to-end/);
      expect(body).toMatch(/may keep what passes through for up to a year/);
    });
    it(`body ${i + 1}: plain words, no dashes`, () => {
      expect(body).not.toMatch(/\b(?:agents?|assistants?|bots?)\b/i);
      expect(body).not.toMatch(/[—–]/);
    });
  }
  it("the screen never says the old claims anywhere, comments included", () => {
    expect(source).not.toMatch(/so they keep nothing|only your devices hold the keys,? ?\.?["`]/);
  });
});
