import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Git } from "../deploy/changes.ts";
import { parseCiArgs, UsageError } from "./main.ts";
import { checkMigrations, migrationProblems, migrationTags, WRANGLER_PATH } from "./migrations.ts";

const file = (...tags: string[]): string =>
  `{ "name": "x", // note: "tag": "nope"\n  "migrations": [\n${tags.map((tag) => `    { "tag": "${tag}", "new_sqlite_classes": ["A"] }`).join(",\n")}\n  ] }`;

describe("migration tags only append", () => {
  it("reads the real file's tags, in order and unique", () => {
    const [tags] = migrationTags(readFileSync(new URL(`../../../${WRANGLER_PATH}`, import.meta.url), "utf8"));
    expect(tags?.length).toBeGreaterThan(0);
    expect(new Set(tags).size).toBe(tags?.length);
  });

  it("accepts an unchanged list and an appended tag", () => {
    expect(migrationProblems(file("v1", "v2"), file("v1", "v2"))).toEqual([]);
    expect(migrationProblems(file("v1", "v2"), file("v1", "v2", "v3"))).toEqual([]);
    expect(migrationProblems("", file("v1"))).toEqual([]);
  });

  it("refuses a duplicate tag, which two branches adding the next one produce", () => {
    expect(migrationProblems(file("v1"), file("v1", "v2", "v2")).join("\n")).toContain("v2 twice");
  });

  it("refuses a removed, renamed or reordered tag", () => {
    expect(migrationProblems(file("v1", "v2"), file("v1"))).not.toEqual([]);
    expect(migrationProblems(file("v1", "v2"), file("v1", "v3"))).not.toEqual([]);
    expect(migrationProblems(file("v1", "v2"), file("v2", "v1"))).not.toEqual([]);
    expect(migrationProblems(file("v1"), "{}")).not.toEqual([]);
  });

  it("reads the file at both commits, and treats a file the base lacks as empty", () => {
    const git: Git = (args) => {
      const rev = args[1] ?? "";
      if (rev.startsWith("old:")) {
        throw new Error("missing");
      }
      return file("v1");
    };
    expect(checkMigrations("old", "new", git)).toEqual([]);
    expect(checkMigrations("base", "new", (args) => (args[1]?.startsWith("base") ? file("v1", "v2") : file("v1")))).not.toEqual([]);
  });

  it("parses as a command", () => {
    expect(parseCiArgs(["migrations-appended", "origin/dev", "HEAD"])).toEqual({ kind: "migrations-appended", base: "origin/dev", head: "HEAD" });
    expect(() => parseCiArgs(["migrations-appended", "origin/dev"])).toThrow(UsageError);
  });
});
