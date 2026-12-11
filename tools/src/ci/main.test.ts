import { describe, expect, it } from "vitest";
import { HELP, parseCiArgs, rangeLine, UsageError } from "./main.ts";

describe("the ci command's last-green verbs", () => {
  const head = "a".repeat(40);

  it("parses last-green and certified, each with one commit", () => {
    expect(parseCiArgs(["last-green", head])).toEqual({ kind: "last-green", head });
    expect(parseCiArgs(["certified", head])).toEqual({ kind: "certified", commit: head, production: false });
    expect(parseCiArgs(["certified", head, "--production"])).toEqual({ kind: "certified", commit: head, production: true });
    expect(() => parseCiArgs(["certified", "--production"])).toThrow(UsageError);
    expect(() => parseCiArgs(["certified", "--production", head])).toThrow(UsageError);
    expect(() => parseCiArgs(["last-green"])).toThrow(UsageError);
    expect(() => parseCiArgs(["certified", head, head])).toThrow(UsageError);
  });

  it("parses biome-changed with the two commits gate.yml's Biome step gives it", () => {
    const before = "b".repeat(40);
    expect(parseCiArgs(["biome-changed", before, head])).toEqual({ kind: "biome-changed", before, after: head });
    expect(() => parseCiArgs(["biome-changed", head])).toThrow(UsageError);
    expect(() => parseCiArgs(["biome-changed", before, head, head])).toThrow(UsageError);
    expect(HELP).toContain("node tools/src/ci/main.ts biome-changed <before> <after>");
  });

  it("no longer has main-base, which compared with a deploy run's passed ci and the desktop jobs it owed", () => {
    expect(() => parseCiArgs(["main-base", head])).toThrow(/unknown command/);
    expect(HELP).not.toContain("main-base");
    expect(HELP).not.toContain("deploy.yml");
  });
});

describe("the range a red main's issue names", () => {
  it("lists the commits after the last green run, newest first, and says when it can't", () => {
    const log = (args: readonly string[]) => (args[0] === "log" && args[2] === "g..r" ? "bbbbbbb second\naaaaaaa first\n" : "");
    expect(rangeLine("g", "r", log)).toBe("Commits since the last green full run (`g`), 2 in all:\n  - bbbbbbb second\n  - aaaaaaa first");
    expect(
      rangeLine("g", "r", () => {
        throw new Error("no history");
      }),
    ).toContain("couldn't be listed");
  });
});
