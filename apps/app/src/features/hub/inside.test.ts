// What an item's page says is inside it: a sentence or two for each kind, never its text or its code.
import { describe, expect, test } from "vitest";

import type { AppPageEntry, SkillEntry, SoulEntry } from "./catalogue";
import { insideLines } from "./inside";

const base = {
  version: 1,
  subtitle: "A line.",
  description: "Text",
  reviewed: "2026-10-21",
  rank: 1,
  picture: "data:image/webp;base64,AA",
  pictureHash: "p",
  source: "https://example.com/x",
};
const app = (more: Partial<AppPageEntry> = {}): AppPageEntry => ({
  ...base,
  id: "a",
  kind: "app",
  title: "A",
  app: "a",
  abilities: ["Turn notes into decisions"],
  reaches: [],
  never: [],
  works: ["phone"],
  pictures: [],
  icons: [],
  ...more,
});
const skill = (more: Partial<SkillEntry> = {}): SkillEntry => ({
  ...base,
  id: "s",
  kind: "skill",
  title: "S",
  asks: [],
  uses: [],
  sites: [],
  needs: [],
  hash: "h",
  body: "Step one.\n\nStep two.",
  files: [],
  ...more,
});
const soul = (): SoulEntry => ({ ...base, id: "c", kind: "soul", title: "C", tone: "warm", sample: [], body: "Be kind.", hash: "h" });

describe("what's inside", () => {
  test("a community app without a sandbox says who made it and how it was checked, never that it is part of Sylo", () => {
    expect(insideLines(app({ author: "octocat", review: "checked" }))).toEqual([
      "Made by octocat and checked automatically. What it can reach, and what it never does, are in Safety.",
    ]);
    expect(insideLines(app({ author: "octocat", review: "maintainer" }))[0]).toMatch(/^Made by octocat and reviewed by a maintainer/u);
  });

  test("an app built into Sylo says so, and one that runs in a sandbox says what it does and what it runs in", () => {
    expect(insideLines(app())).toEqual(["This app is part of Sylo itself. What it can reach, and what it never does, are in Safety."]);
    const isolate = {
      bytes: 3072,
      code: "export {}",
      codeHash: "c",
      manifestHash: "m",
      manifest: { tools: [] },
      past: [],
    } as unknown as AppPageEntry["isolate"];
    expect(insideLines(app({ isolate }))).toEqual(["Turn notes into decisions.", "It runs in a sandbox with no network. Its code is 3 KB."]);
    expect(insideLines(app({ isolate, abilities: [] }))[0]).toBe("A line.");
  });

  test("a skill and a soul say what they are, and a skill counts its reference files", () => {
    expect(insideLines(skill())).toEqual(["Written instructions your Sylo follows when it uses this skill."]);
    const file = { name: "a.md", about: "x", hash: "f", text: "t" };
    expect(insideLines(skill({ files: [file] }))[1]).toBe("It comes with 1 reference file it can open for more detail.");
    expect(insideLines(skill({ files: [file, { ...file, hash: "g" }] }))[1]).toBe("It comes with 2 reference files it can open for more detail.");
    expect(insideLines(soul())).toEqual(["Plain words that describe how your Sylo talks and what it cares about."]);
  });

  test("never says the item's own text, and keeps the words plain", () => {
    for (const entry of [skill({ body: "SECRET-BODY" }), soul(), app()]) {
      const text = insideLines(entry).join(" ");
      expect(text).not.toContain("SECRET-BODY");
      expect(text).not.toMatch(/\b(agent|assistant|bot)\b/i);
      expect(text).not.toContain("\u2014");
    }
  });
});
