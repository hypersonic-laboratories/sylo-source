import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BIOME_KINDS,
  type BiomeRun,
  biomeArgs,
  biomeEntry,
  biomeTargets,
  changesOtherVerdicts,
  checkWithBiome,
  fileIn,
  LINT_EVERYTHING,
} from "./biome-changed.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const exists =
  (...files: string[]) =>
  (path: string) =>
    files.includes(path);

describe("what a lane's pull request into dev runs Biome on", () => {
  it("checks the changed files of the kinds Biome reads that still exist, and nothing else", () => {
    const targets = biomeTargets(
      ["apps/edge/src/a.ts", "apps/app/src/b.tsx", "README.md", "crypto/core/src/lib.rs", "apps/edge/src/gone.ts", "packages/protocol/src/c.json"],
      exists("apps/edge/src/a.ts", "apps/app/src/b.tsx", "README.md", "crypto/core/src/lib.rs", "packages/protocol/src/c.json"),
    );
    expect(targets).toMatchObject({ kind: "files", files: ["apps/edge/src/a.ts", "apps/app/src/b.tsx", "packages/protocol/src/c.json"] });
    expect(targets.why).toContain("Biome checks the 3 changed files it reads:\n  apps/edge/src/a.ts\n");
    expect(biomeArgs(targets)).toEqual([
      "ci",
      "--error-on-warnings",
      "--no-errors-on-unmatched",
      "--files-ignore-unknown=true",
      "--",
      "apps/edge/src/a.ts",
      "apps/app/src/b.tsx",
      "packages/protocol/src/c.json",
    ]);
  });

  it("runs nothing for a change Biome reads none of", () => {
    const targets = biomeTargets(["README.md", "crypto/core/src/lib.rs"], () => true);
    expect(targets).toEqual({ kind: "files", files: [], why: "No file Biome reads changed." });
    expect(biomeArgs(targets)).toBeUndefined();
  });

  it("checks the whole repository, as package.json's lint does, with no commit to compare with", () => {
    const targets = biomeTargets(undefined, () => true);
    expect(targets.kind).toBe("everything");
    expect(biomeArgs(targets)).toEqual(["ci", "--error-on-warnings", "."]);
  });

  it("checks the whole repository when a change touches what Biome judges other files by, at any depth, deleted or not", () => {
    for (const path of [
      "biome.json",
      "apps/edge/biome.jsonc",
      "tools/biome/module-state.grit",
      "tools/biome/new-rule.grit",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".gitignore",
      "apps/app/.gitignore",
      "apps/app/.ignore",
      ".gitattributes",
      ".editorconfig",
      "package.json",
      "packages/protocol/package.json",
      "tsconfig.base.json",
      "apps/app/tsconfig.json",
      "apps/app/tsconfig.ui.json",
    ]) {
      expect(changesOtherVerdicts(path), path).toBe(true);
      const targets = biomeTargets(["apps/edge/src/a.ts", path], exists("apps/edge/src/a.ts"));
      expect(targets.kind, path).toBe("everything");
      expect(targets.why, path).toContain(path);
    }
    const others = [
      "apps/edge/src/biome.ts",
      "tools/biomes.json",
      "docs/biome.json.md",
      "apps/app/package.json.bak",
      "tools/src/ci/biome-changed.ts",
      "pnpm-lock.yml",
    ];
    for (const path of others) {
      expect(changesOtherVerdicts(path), path).toBe(false);
    }
  });
});

describe("the Biome step's run", () => {
  const runner = (...results: BiomeRun[]) => {
    const calls: (readonly string[])[] = [];
    const run = (args: readonly string[]): BiomeRun => {
      calls.push(args);
      return results[calls.length - 1] ?? { status: 0 };
    };
    return { calls, run };
  };
  const files = biomeTargets(["apps/edge/src/a.ts"], () => true);

  it("exits as Biome did, and 1 when it was killed or never started", () => {
    const lines: string[] = [];
    for (const [result, status] of [
      [{ status: 0 }, 0],
      [{ status: 1 }, 1],
      [{ status: null }, 1],
      [{ status: null, error: Object.assign(new Error("spawn EACCES"), { code: "EACCES" }) }, 1],
    ] as const) {
      const { calls, run } = runner(result);
      expect(checkWithBiome(files, run, (line) => lines.push(line))).toBe(status);
      expect(calls).toEqual([biomeArgs(files)]);
    }
    expect(lines).toContain("Biome didn't run: spawn EACCES");
  });

  it("starts no Biome when there's nothing to check, and says so", () => {
    const lines: string[] = [];
    const { calls, run } = runner({ status: 1 });
    expect(
      checkWithBiome(
        biomeTargets(["README.md"], () => true),
        run,
        (line) => lines.push(line),
      ),
    ).toBe(0);
    expect(calls).toEqual([]);
    expect(lines).toEqual(["No file Biome reads changed."]);
  });

  it("checks the whole repository when the files don't fit on one command line, on Linux and on Windows", () => {
    for (const code of ["E2BIG", "ENAMETOOLONG"]) {
      const { calls, run } = runner({ status: null, error: Object.assign(new Error(code), { code }) }, { status: 1 });
      expect(
        checkWithBiome(files, run, () => undefined),
        code,
      ).toBe(1);
      expect(calls, code).toEqual([biomeArgs(files), [...LINT_EVERYTHING]]);
    }
  });

  it("runs the whole repository's check once, with no second try, when that is the target", () => {
    const { calls, run } = runner({ status: null, error: Object.assign(new Error("E2BIG"), { code: "E2BIG" }) });
    expect(
      checkWithBiome(
        biomeTargets(undefined, () => true),
        run,
        () => undefined,
      ),
    ).toBe(1);
    expect(calls).toEqual([[...LINT_EVERYTHING]]);
  });

  it("reads a path as a file only when the checkout holds one there", () => {
    const isFile = fileIn(ROOT);
    expect(isFile("biome.json")).toBe(true);
    expect(isFile("tools/biome")).toBe(false);
    expect(isFile("tools/src/ci/no-such-file.ts")).toBe(false);
  });
});

// What the list and the whole check stand for lives in other files: each is read here, so a change there that the step doesn't follow fails.
describe("the Biome step agrees with the repository", () => {
  it("runs exactly package.json's lint script for the whole repository", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts.lint).toBe(["biome", ...LINT_EVERYTHING].join(" "));
  });

  it("reads the kinds of file prepush.sh's Biome step reads", () => {
    const line = read("scripts/prepush.sh")
      .split("\n")
      .find((text) => text.includes("biome_list+="));
    const kinds = [...(line?.match(/case \$\{f\} in ([^)]+)\)/)?.[1] ?? "").matchAll(/\*(\.\w+)/g)].map((match) => match[1]);
    expect(kinds).toEqual(BIOME_KINDS);
  });

  it("treats every plugin and nested configuration biome.json can load, and where Biome's version is pinned, as a whole-repository change", () => {
    const biome = JSON.parse(read("biome.json")) as { plugins: (string | { path: string })[]; vcs: { useIgnoreFile: boolean } };
    const plugins = biome.plugins.map((plugin) => (typeof plugin === "string" ? plugin : plugin.path).replace(/^\.\//, ""));
    expect(plugins.length).toBeGreaterThan(0);
    for (const plugin of plugins) {
      expect(existsSync(join(ROOT, plugin)), plugin).toBe(true);
      expect(changesOtherVerdicts(plugin), plugin).toBe(true);
    }
    expect(biome.vcs.useIgnoreFile).toBe(true);
    const { devDependencies } = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };
    expect(devDependencies["@biomejs/biome"]).toBe("catalog:");
    expect(read("pnpm-workspace.yaml")).toMatch(/^ {2}"@biomejs\/biome": \S+$/m);
  });

  it("finds Biome's own entry in the install", () => {
    expect(existsSync(biomeEntry(ROOT))).toBe(true);
  });
});
