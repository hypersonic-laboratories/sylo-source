import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { HELP, parseCiArgs } from "./main.ts";
import {
  ageSeed,
  expandSeedPath,
  readSeedInputs,
  SEED_AGE,
  SEED_PATHS,
  SEED_PREFIX,
  type SeedInputs,
  seedKey,
  seedOutput,
  seedPathMatches,
} from "./typecheck-seed.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const AT = new Date("2026-12-04T15:42:07.123Z");

const workspace = (typescript = "6.0.3"): string => `packages:\n  - apps/*\ncatalog:\n  vitest: 4.1.12\n  typescript: ${typescript}\n  zod: 4.0.0\n`;
const inputs = (changes: Partial<SeedInputs> = {}): SeedInputs => ({
  tsconfigs: new Map([
    ["tsconfig.json", '{ "files": [], "references": [{ "path": "apps/a" }] }\n'],
    ["tsconfig.base.json", '{ "compilerOptions": { "strict": true } }\n'],
    ["apps/a/tsconfig.json", '{ "extends": "../../tsconfig.base.json", "compilerOptions": { "composite": true } }\n'],
  ]),
  workspace: workspace(),
  node: "26.10.0\n",
  ...changes,
});
const withTsconfig = (path: string, text: string): SeedInputs => inputs({ tsconfigs: new Map([...inputs().tsconfigs, [path, text]]) });

/** $GITHUB_OUTPUT's two forms, as the runner reads the file: `name=value` lines and `name<<delimiter` blocks. */
function readOutputs(text: string): Record<string, string> {
  const outputs: Record<string, string> = {};
  const lines = text.split("\n");
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const block = line.match(/^([\w-]+)<<(.+)$/);
    if (block?.[1] !== undefined && block[2] !== undefined) {
      const end = lines.indexOf(block[2], at + 1);
      expect(end, `${block[1]} has its closing delimiter`).toBeGreaterThan(at);
      outputs[block[1]] = lines.slice(at + 1, end).join("\n");
      at = end;
    } else if (line !== "") {
      const [, name, value] = line.match(/^([\w-]+)=(.*)$/) ?? [];
      expect(name, line).toBeDefined();
      outputs[name ?? ""] = value ?? "";
    }
  }
  return outputs;
}

describe("the typecheck seed's key", () => {
  it("is the prefix, a hash of what makes a seed unusable, and the UTC hour; a job restores by any hour's prefix or this day's", () => {
    const seed = seedKey(inputs(), AT);
    expect(seed.key).toMatch(/^sylo-typecheck-seed-[0-9a-f]{64}-2026-12-04T15$/);
    expect(seed.key.startsWith(SEED_PREFIX)).toBe(true);
    expect(seed.prefix).toBe(seed.key.slice(0, -"2026-12-04T15".length));
    expect(seed.dayPrefix).toBe(`${seed.prefix}2026-12-04T`);
    expect(seed.key.startsWith(seed.dayPrefix)).toBe(true);
    // A cache key holds no comma and is at most 512 characters.
    expect(seed.key).not.toContain(",");
    expect(seed.key.length).toBeLessThanOrEqual(512);
  });

  it("saves at most one seed an hour: the same inputs give one key within the hour, and the next hour's shares the prefix and not the day's after midnight", () => {
    const seed = seedKey(inputs(), AT);
    expect(seedKey(inputs(), new Date("2026-12-04T15:00:00.000Z"))).toEqual(seed);
    expect(seedKey(inputs(), new Date("2026-12-04T15:59:59.999Z"))).toEqual(seed);
    const later = seedKey(inputs(), new Date("2026-12-04T16:00:00.000Z"));
    expect(later.key).not.toBe(seed.key);
    expect(later.prefix).toBe(seed.prefix);
    expect(later.dayPrefix).toBe(seed.dayPrefix);
    const tomorrow = seedKey(inputs(), new Date("2026-12-05T00:10:00.000Z"));
    expect(tomorrow.prefix).toBe(seed.prefix);
    expect(tomorrow.dayPrefix).toBe(`${seed.prefix}2026-12-05T`);
    // UTC, whatever the clock's zone: an offset written in the date is the same instant.
    expect(seedKey(inputs(), new Date("2026-12-04T09:42:07-06:00")).key).toBe(seed.key);
  });

  it("changes with the compiler's version, a tsconfig's text, a tsconfig added or removed, and the Node version", () => {
    const prefix = seedKey(inputs(), AT).prefix;
    const changed: [string, SeedInputs][] = [
      ["typescript", inputs({ workspace: workspace("6.0.4") })],
      ["a tsconfig's text", withTsconfig("apps/a/tsconfig.json", '{ "compilerOptions": { "composite": false } }\n')],
      ["the base", withTsconfig("tsconfig.base.json", '{ "compilerOptions": { "strict": false } }\n')],
      ["a new test project", withTsconfig("apps/a/tsconfig.test.json", "{}\n")],
      ["a project gone", inputs({ tsconfigs: new Map([...inputs().tsconfigs].filter(([path]) => path !== "apps/a/tsconfig.json")) })],
      ["the Node version", inputs({ node: "26.11.0\n" })],
    ];
    for (const [what, given] of changed) {
      expect(seedKey(given, AT).prefix, what).not.toBe(prefix);
    }
  });

  it("stays when what changed can't make a seed unusable: another package's pin, the order files were listed in, a trailing newline of .nvmrc", () => {
    const prefix = seedKey(inputs(), AT).prefix;
    expect(seedKey(inputs({ workspace: workspace().replace("zod: 4.0.0", "zod: 4.1.0") }), AT).prefix).toBe(prefix);
    expect(seedKey(inputs({ tsconfigs: new Map([...inputs().tsconfigs].reverse()) }), AT).prefix).toBe(prefix);
    expect(seedKey(inputs({ node: "26.10.0" }), AT).prefix).toBe(prefix);
  });

  it("refuses inputs it can't key: no typescript in the catalogue, no tsconfig.json at the root", () => {
    expect(() => seedKey(inputs({ workspace: "catalog:\n  vitest: 4.1.12\n" }), AT)).toThrow("pins no typescript");
    expect(() => seedKey(inputs({ tsconfigs: new Map([["apps/a/tsconfig.json", "{}"]]) }), AT)).toThrow("no tsconfig.json at its root");
  });
});

describe("the typecheck seed's output", () => {
  it("gives the key, both prefixes and the paths as $GITHUB_OUTPUT reads them", () => {
    const seed = seedKey(inputs(), AT);
    const outputs = readOutputs(seedOutput(seed));
    expect(outputs).toEqual({ key: seed.key, prefix: seed.prefix, "day-prefix": seed.dayPrefix, paths: SEED_PATHS.join("\n") });
  });

  // A pattern the cache's globber walks with `**` would descend into node_modules; one segment per `*`, under a folder named in full, stops at the folder
  // it names. A folder the cache takes, it takes whole, so none may hold the WebAssembly module, whose own cache the tests restore.
  it("names folders and build info files by plain paths and one-segment `*` alone, never node_modules or the WebAssembly module", () => {
    expect(SEED_PATHS.length).toBeGreaterThan(0);
    expect(new Set(SEED_PATHS).size).toBe(SEED_PATHS.length);
    for (const path of SEED_PATHS) {
      expect(path, path).toMatch(/^[\w.-]+(?:\/[\w.*-]+)*$/);
      expect(path, path).not.toMatch(/\*\*|\.\.|node_modules|SYLO_TYPECHECK_SEED_PATHS/);
      expect(path.endsWith(".tsbuildinfo") || path.endsWith("/dist") || path.endsWith("/dist/ts"), path).toBe(true);
      for (const holding of ["crypto", "crypto/wasm", "crypto/wasm/dist", "crypto/wasm/dist/wasm", "crypto/wasm/dist/wasm/sylo_crypto.wasm"]) {
        expect(seedPathMatches(path, holding), `${path} takes ${holding}`).toBe(false);
      }
    }
  });

  it("matches a `*` within one name and never across a folder", () => {
    expect(seedPathMatches("packages/*/dist", "packages/protocol/dist")).toBe(true);
    expect(seedPathMatches("packages/*/dist", "packages/protocol/src/dist")).toBe(false);
    expect(seedPathMatches("apps/*/*.tsbuildinfo", "apps/app/tsconfig.ui.tsbuildinfo")).toBe(true);
    expect(seedPathMatches("apps/*/*.tsbuildinfo", "apps/app/tsconfig.ui.tsbuildinfoX")).toBe(false);
    expect(seedPathMatches("tools/*.tsbuildinfo", "tools/chat/tsconfig.tsbuildinfo")).toBe(false);
    expect(seedPathMatches("tools/dist", "tools/distX")).toBe(false);
    expect(seedPathMatches("a.b", "aXb")).toBe(false);
  });
});

describe("setting a restored seed's build info back", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const tree = (files: readonly string[]): string => {
    const root = mkdtempSync(join(tmpdir(), "typecheck-seed-age-"));
    made.push(root);
    for (const file of files) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      writeFileSync(join(root, file), "{}\n");
    }
    return root;
  };

  it("expands a pattern one `*` segment at a time, through folders alone", () => {
    const listing: Record<string, readonly string[]> = {
      "": ["apps", "packages"],
      apps: ["app", "api", "README.md"],
      "apps/app": ["tsconfig.tsbuildinfo", "x.ts"],
    };
    const list = (dir: string): readonly string[] => listing[dir] ?? [];
    expect(expandSeedPath("apps/*/*.tsbuildinfo", list)).toEqual(["apps/app/tsconfig.tsbuildinfo"]);
    expect(expandSeedPath("apps/api/dist", list)).toEqual(["apps/api/dist"]);
    expect(expandSeedPath("tools/*.tsbuildinfo", list)).toEqual([]);
  });

  // A build info newer than the checkout's files makes tsc -b pass them unread; set back, every project's files are compared with it by content.
  it("sets every build info file the seed's paths name to SEED_AGE, and nothing else", () => {
    const root = tree([
      "apps/app/tsconfig.tsbuildinfo",
      "apps/app/tsconfig.ui.tsbuildinfo",
      "crypto/wasm/dist/tsconfig.tsbuildinfo",
      "crypto/wasm/tsconfig.test.tsbuildinfo",
      "crypto/Cargo.lock",
      "packages/protocol/tsconfig.tsbuildinfo",
      "packages/protocol/dist/index.d.ts",
      "tools/tsconfig.provision.tsbuildinfo",
      "tools/chat/tsconfig.tsbuildinfo",
      "apps/app/src/stray.tsbuildinfo",
    ]);
    const now = new Date();
    expect(ageSeed(root).sort()).toEqual([
      "apps/app/tsconfig.tsbuildinfo",
      "apps/app/tsconfig.ui.tsbuildinfo",
      "crypto/wasm/dist/tsconfig.tsbuildinfo",
      "crypto/wasm/tsconfig.test.tsbuildinfo",
      "packages/protocol/tsconfig.tsbuildinfo",
      "tools/chat/tsconfig.tsbuildinfo",
      "tools/tsconfig.provision.tsbuildinfo",
    ]);
    expect(statSync(join(root, "packages/protocol/tsconfig.tsbuildinfo")).mtime).toEqual(SEED_AGE);
    expect(statSync(join(root, "crypto/wasm/dist/tsconfig.tsbuildinfo")).mtime).toEqual(SEED_AGE);
    // Outputs keep their own times, and a file no seed path names is left alone.
    for (const untouched of ["packages/protocol/dist/index.d.ts", "apps/app/src/stray.tsbuildinfo"]) {
      expect(statSync(join(root, untouched)).mtime.getTime(), untouched).toBeGreaterThan(now.getTime() - 60_000);
    }
    expect(SEED_AGE.getTime()).toBeGreaterThan(0);
  });

  it("sets nothing back when nothing was restored", () => {
    expect(ageSeed(tree(["apps/app/src/a.ts"]))).toEqual([]);
  });
});

describe("the typecheck seed's inputs", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the tsconfig files git tracks at any depth, the workspace and .nvmrc from the checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "typecheck-seed-"));
    made.push(root);
    mkdirSync(join(root, "apps/a"), { recursive: true });
    writeFileSync(join(root, "tsconfig.json"), "{}\n");
    writeFileSync(join(root, "apps/a/tsconfig.test.json"), '{ "a": 1 }\n');
    writeFileSync(join(root, "pnpm-workspace.yaml"), workspace());
    writeFileSync(join(root, ".nvmrc"), "26.10.0\n");
    const asked: (readonly string[])[] = [];
    const git = (args: readonly string[]): string => {
      asked.push(args);
      return "tsconfig.json\0apps/a/tsconfig.test.json\0";
    };
    expect(readSeedInputs(root, git)).toEqual({
      tsconfigs: new Map([
        ["tsconfig.json", "{}\n"],
        ["apps/a/tsconfig.test.json", '{ "a": 1 }\n'],
      ]),
      workspace: workspace(),
      node: "26.10.0\n",
    });
    expect(asked).toEqual([["-C", root, "ls-files", "-z", "--", ":(glob)**/tsconfig*.json"]]);
  });

  // The guard on drift: the repository's own files still give a key, with the root's tsconfig files among those git lists.
  it("keys this checkout", () => {
    const real = readSeedInputs(ROOT);
    expect([...real.tsconfigs.keys()]).toEqual(expect.arrayContaining(["tsconfig.json", "tsconfig.base.json", "tools/tsconfig.json"]));
    expect(seedKey(real, AT).key).toMatch(/^sylo-typecheck-seed-[0-9a-f]{64}-2026-12-04T15$/);
  });

  it("is a command of the ci tool, with no arguments, as is setting a restored seed back", () => {
    for (const verb of ["typecheck-seed", "typecheck-seed-age"] as const) {
      expect(parseCiArgs([verb])).toEqual({ kind: verb });
      expect(() => parseCiArgs([verb, "HEAD"])).toThrow("takes no arguments");
      expect(HELP).toContain(`node tools/src/ci/main.ts ${verb}\n`);
    }
  });
});
