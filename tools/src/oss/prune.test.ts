import { describe, expect, it } from "vitest";
import { formatTimings, parseTimings } from "../ci/balance.ts";
import { keyPath, type PruneContext, PruneShapeError, pruneFile, pruneListed, scriptTargets, workspaceFolders } from "./prune.ts";

// Every path here is made up: `gone/` stands for what the copy leaves out, so this file names nothing the copy really leaves out.
const context = (leftOut: readonly string[], packages: Readonly<Record<string, string>> = {}): PruneContext => ({
  leftOut: (path) => leftOut.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
  packageDir: (name) => packages[name],
});
const lines = (...each: readonly string[]): string => `${each.join("\n")}\n`;

describe("the workspace's packages list", () => {
  const yaml = lines("# a comment", "packages:", "  - apps/*", "  - tools", '  - "gone/b"', "", "catalog:", "  zod: 4.6.6");

  it("loses the folders the copy leaves out, and nothing else", () => {
    expect(pruneFile("pnpm-workspace.yaml", yaml, context(["gone"]))).toBe(
      lines("# a comment", "packages:", "  - apps/*", "  - tools", "", "catalog:", "  zod: 4.6.6"),
    );
    expect(pruneFile("pnpm-workspace.yaml", yaml, context([]))).toBe(yaml);
  });

  it("keeps a glob, which matches only what the copy holds", () => {
    expect(pruneFile("pnpm-workspace.yaml", lines("packages:", "  - gone/*", "  - tools"), context(["gone"]))).toBe(
      lines("packages:", "  - gone/*", "  - tools"),
    );
  });

  it("refuses a list it can't read line by line, or one that would be left empty", () => {
    for (const [text, message] of [
      [lines("catalog:", "  zod: 1"), /expected one top-level "packages:" list/],
      [lines("packages:", "  - a", "packages:", "  - b"), /expected one top-level/],
      [lines("packages:", "  - a # why"), /pnpm-workspace\.yaml:2: expected " {2}- <folder or glob>"/],
      [lines("packages:", "    - a"), /pnpm-workspace\.yaml:2:/],
      [lines("packages:", "  - gone/b"), /would be empty/],
      [lines("packages:", "  - a", "", "  - b"), /reads as \["a"\] here and as \["a","b"\] to the tests/],
    ] as const) {
      expect(() => pruneFile("pnpm-workspace.yaml", text, context(["gone"])), text).toThrow(message);
    }
  });
});

describe("project references", () => {
  const tsconfig = lines(
    "{",
    '  "files": [],',
    '  "references": [',
    '    { "path": "apps/a" },',
    '    { "path": "gone/b" },',
    '    { "path": "gone/c/tsconfig.test.json" },',
    '    { "path": "tools" }',
    "  ]",
    "}",
  );

  it("lose a reference whose tsconfig the copy leaves out, a folder's or a file's", () => {
    expect(pruneFile("tsconfig.json", tsconfig, context(["gone"]))).toBe(
      lines("{", '  "files": [],', '  "references": [', '    { "path": "apps/a" },', '    { "path": "tools" }', "  ]", "}"),
    );
  });

  it("are read from the tsconfig's own folder", () => {
    const tools = lines("{", '  "references": [', '    { "path": "../gone/b" },', '    { "path": "chat" }', "  ]", "}");
    expect(pruneFile("tools/tsconfig.json", tools, context(["gone"]))).toBe(lines("{", '  "references": [', '    { "path": "chat" }', "  ]", "}"));
    expect(pruneFile("tools/tsconfig.json", tools, context(["tools/chat"]))).toBe(lines("{", '  "references": [', '    { "path": "../gone/b" }', "  ]", "}"));
  });

  it("refuse a list they can't read line by line, one left empty, and a file that isn't JSON", () => {
    for (const [text, message] of [
      [lines("{", '  "files": []', "}"), /expected one line matching/],
      [lines("{", '  "references": [', '    { "path": "a" }, { "path": "b" }', "  ]", "}"), /tsconfig\.json:3: expected \{ "path": "<path>" \}, one a line/],
      [lines("{", '  "references": [', '    { "path": "a" }').trimEnd(), /tsconfig\.json:2: the list opened here never closes/],
      [lines("{", '  "references": [', "  ]", "}"), /found an empty one/],
      [lines("{", '  "references": [', '    { "path": "gone/b" }', "  ]", "}"), /every project reference would be pruned/],
      [lines("// a comment", "{", '  "references": [', '    { "path": "a" },', '    { "path": "gone/b" }', "  ]", "}"), /tsconfig\.json isn't JSON/],
      [
        lines("{", '  "x": {', '    "references": [', '      { "path": "gone/b" },', '      { "path": "a" }', "    ]", "  }", "}"),
        /reads as more than the file less its references/,
      ],
    ] as const) {
      expect(() => pruneFile("tsconfig.json", text, context(["gone"])), text).toThrow(message);
    }
  });
});

describe("the root Vitest config's projects", () => {
  const config = lines(
    "export default defineConfig({",
    "  test: {",
    "    projects: [",
    '      "apps/a",',
    '      "gone/b",',
    '      "tools",',
    "    ],",
    "  },",
    "});",
  );

  it("lose the projects whose config the copy leaves out", () => {
    expect(pruneFile("vitest.config.ts", config, context(["gone"]))).toBe(
      lines("export default defineConfig({", "  test: {", "    projects: [", '      "apps/a",', '      "tools",', "    ],", "  },", "});"),
    );
  });

  it("refuse a list they can't read line by line, one left empty, and one the test selection reads otherwise", () => {
    for (const [text, message] of [
      [lines("export default {};"), /expected one line matching/],
      [lines("    projects: [", '      "a", "b",', "    ],"), /vitest\.config\.ts:2: expected "<project folder>",/],
      [lines("    projects: [", '      "gone/b",', "    ],"), /every project would be pruned/],
      [lines("    projects: [", '      "a]b",', '      "gone/b",', "    ],"), /reads as something other than its lines/],
    ] as const) {
      expect(() => pruneFile("vitest.config.ts", text, context(["gone"])), text).toThrow(message);
    }
  });
});

describe("a package's manifest", () => {
  const manifest = lines(
    "{",
    '  "name": "@x/tools",',
    '  "scripts": {',
    '    "check": "node --conditions=@x/source src/check.ts",',
    '    "gone": "node --import ./src/hooks.mjs src/gone/main.ts"',
    "  },",
    '  "dependencies": {',
    '    "@x/gone": "workspace:*",',
    '    "@x/kept": "workspace:^",',
    '    "zod": "catalog:"',
    "  },",
    '  "devDependencies": {',
    '    "@x/elsewhere": "1.0.0"',
    "  }",
    "}",
  );
  const packages = { "@x/gone": "gone/pkg", "@x/kept": "packages/kept" };

  it("loses its workspace dependencies on packages the copy leaves out and the scripts whose files it leaves out, the comma with the last", () => {
    expect(pruneFile("tools/package.json", manifest, context(["gone", "tools/src/gone"], packages))).toBe(
      lines(
        "{",
        '  "name": "@x/tools",',
        '  "scripts": {',
        '    "check": "node --conditions=@x/source src/check.ts"',
        "  },",
        '  "dependencies": {',
        '    "@x/kept": "workspace:^",',
        '    "zod": "catalog:"',
        "  },",
        '  "devDependencies": {',
        '    "@x/elsewhere": "1.0.0"',
        "  }",
        "}",
      ),
    );
    expect(pruneFile("tools/package.json", manifest, context([], packages))).toBe(manifest);
  });

  it("reads a script's files from its own package's folder, the backend's as the tools'", () => {
    const backend = lines("{", '  "scripts": {', '    "dev": "node src/main.ts",', '    "gone": "node src/gone/setup.ts"', "  }", "}");
    expect(pruneFile("apps/api/package.json", backend, context(["apps/api/src/gone"]))).toBe(
      lines("{", '  "scripts": {', '    "dev": "node src/main.ts"', "  }", "}"),
    );
    expect(pruneFile("apps/api/package.json", backend, context(["tools/src/gone"]))).toBe(backend);
  });

  it("reads the root's scripts from the root and the app's from the app, and leaves a group that isn't one alone", () => {
    const root = lines(
      "{",
      '  "engines": {',
      '    "node": ">=1"',
      "  },",
      '  "scripts": {',
      '    "a": "node tools/src/a.ts",',
      '    "gone": "bash gone/run.sh && node gone/check.mjs gone/guards.json"',
      "  }",
      "}",
    );
    expect(pruneFile("package.json", root, context(["gone"]))).toBe(
      lines("{", '  "engines": {', '    "node": ">=1"', "  },", '  "scripts": {', '    "a": "node tools/src/a.ts"', "  }", "}"),
    );
    const app = lines(
      "{",
      '  "expo": {',
      '    "plugins": {',
      '      "x": true',
      "    }",
      "  },",
      '  "scripts": {',
      '    "hint": "node scripts/gone.mjs && expo run:android",',
      '    "web": "expo start --web"',
      "  }",
      "}",
    );
    expect(pruneFile("apps/app/package.json", app, context(["apps/app/scripts/gone.mjs"]))).toBe(
      lines("{", '  "expo": {', '    "plugins": {', '      "x": true', "    }", "  },", '  "scripts": {', '    "web": "expo start --web"', "  }", "}"),
    );
  });

  it("keeps a dependency of the same name that isn't the workspace's", () => {
    const registry = lines("{", '  "dependencies": {', '    "@x/gone": "1.0.0",', '    "zod": "catalog:"', "  }", "}");
    expect(pruneFile("tools/package.json", registry, context(["gone"], packages))).toBe(registry);
  });

  it("refuses an entry it can't read line by line, a workspace dependency on no package, a group left empty, and a file that isn't JSON", () => {
    for (const [text, message] of [
      [lines("{", '  "scripts": {', '    "a": 1', "  }", "}"), /tools\/package\.json:3: expected "<name>": "<string>" in "scripts"/],
      [lines("{", '  "dependencies": {', '    "@x/nobody": "workspace:*"', "  }", "}"), /@x\/nobody is a workspace: dependency on no package/],
      [lines("{", '  "dependencies": {', '    "@x/gone": "workspace:*"', "  }", "}"), /tools\/package\.json:2: every entry of "dependencies" would be pruned/],
      [lines("{", '  "scripts": {', '    "a": "node src/a.ts",', "  }", "}"), /tools\/package\.json isn't JSON/],
      [lines("{", '  "scripts": {', '    "a": "node ../gone/x.ts",', '    "a": "node src/b.ts"', "  }", "}"), /reads as more than the file less those entries/],
    ] as const) {
      expect(() => pruneFile("tools/package.json", text, context(["gone"], packages)), text).toThrow(message);
    }
  });

  it("finds the files a script runs or reads, relative to its package", () => {
    expect(scriptTargets("node --conditions=@x/source --import ./tools/hooks.mjs tools/run.ts")).toEqual(["tools/hooks.mjs", "tools/run.ts"]);
    expect(scriptTargets("bash scripts/a.sh && node b.json c.py")).toEqual(["scripts/a.sh", "b.json", "c.py"]);
    expect(scriptTargets("pnpm --filter @x/edge dev")).toEqual([]);
    expect(scriptTargets("tsc -p apps/extension && vitest run")).toEqual([]);
  });
});

/** A small version 9 lockfile: the root, an app, a package the copy leaves out, and what each installs. */
const LOCKFILE = lines(
  "lockfileVersion: '9.0'",
  "",
  "settings:",
  "  autoInstallPeers: true",
  "",
  "catalogs:",
  "  default:",
  "    kept:",
  "      specifier: 1.0.0",
  "      version: 1.0.0",
  "    only-gone:",
  "      specifier: 2.0.0",
  "      version: 2.0.0",
  "",
  "importers:",
  "",
  "  .:",
  "    devDependencies:",
  "      kept:",
  "        specifier: 'catalog:'",
  "        version: 1.0.0",
  "",
  "  apps/a:",
  "    dependencies:",
  "      '@x/empty':",
  "        specifier: workspace:*",
  "        version: link:../empty",
  "      '@x/gone':",
  "        specifier: workspace:*",
  "        version: link:../../gone/b",
  "      '@x/peer':",
  "        specifier: ^3.0.0",
  "        version: 3.0.0(kept@1.0.0)",
  "    devDependencies:",
  "      '@x/gone-dev':",
  "        specifier: workspace:*",
  "        version: link:../../gone/b",
  "",
  "  apps/empty: {}",
  "",
  "  gone/b:",
  "    dependencies:",
  "      only-gone:",
  "        specifier: 'catalog:'",
  "        version: 2.0.0",
  "",
  "packages:",
  "",
  "  '@x/peer@3.0.0':",
  "    resolution: {integrity: sha512-c}",
  "    peerDependencies:",
  "      kept: ^1.0.0",
  "",
  "  deep@4.0.0:",
  "    resolution: {integrity: sha512-d}",
  "",
  "  kept@1.0.0:",
  "    resolution: {integrity: sha512-a}",
  "",
  "  only-gone@2.0.0:",
  "    resolution: {integrity: sha512-b}",
  "",
  "snapshots:",
  "",
  "  '@x/peer@3.0.0(kept@1.0.0)':",
  "    dependencies:",
  "      kept: 1.0.0",
  "",
  "  ? deep@4.0.0",
  "  : {}",
  "",
  "  kept@1.0.0: {}",
  "",
  "  only-gone@2.0.0:",
  "    dependencies:",
  "      deep: 4.0.0",
);

describe("the lockfile", () => {
  it("loses the importers the copy leaves out, the links to them, what only they install and the catalog entries only they name", () => {
    expect(pruneFile("pnpm-lock.yaml", LOCKFILE, context(["gone"]))).toBe(
      lines(
        "lockfileVersion: '9.0'",
        "",
        "settings:",
        "  autoInstallPeers: true",
        "",
        "catalogs:",
        "  default:",
        "    kept:",
        "      specifier: 1.0.0",
        "      version: 1.0.0",
        "",
        "importers:",
        "",
        "  .:",
        "    devDependencies:",
        "      kept:",
        "        specifier: 'catalog:'",
        "        version: 1.0.0",
        "",
        "  apps/a:",
        "    dependencies:",
        "      '@x/empty':",
        "        specifier: workspace:*",
        "        version: link:../empty",
        "      '@x/peer':",
        "        specifier: ^3.0.0",
        "        version: 3.0.0(kept@1.0.0)",
        "",
        "  apps/empty: {}",
        "",
        "packages:",
        "",
        "  '@x/peer@3.0.0':",
        "    resolution: {integrity: sha512-c}",
        "    peerDependencies:",
        "      kept: ^1.0.0",
        "",
        "  kept@1.0.0:",
        "    resolution: {integrity: sha512-a}",
        "",
        "snapshots:",
        "",
        "  '@x/peer@3.0.0(kept@1.0.0)':",
        "    dependencies:",
        "      kept: 1.0.0",
        "",
        "  kept@1.0.0: {}",
      ),
    );
    expect(pruneFile("pnpm-lock.yaml", LOCKFILE, context([]))).toBe(LOCKFILE);
  });

  it("refuses a lockfile it can't read by indentation, and a prune that leaves it inconsistent or empty", () => {
    const edit = (from: string, to: string): string => {
      expect(LOCKFILE).toContain(from);
      return LOCKFILE.replace(from, to);
    };
    for (const [text, message] of [
      [edit("lockfileVersion: '9.0'", "lockfileVersion: '6.0'"), /pnpm-lock\.yaml:1: expected lockfileVersion: '9\.0'/],
      [edit("\n\n  apps/empty: {}", "\n  apps/empty: {}"), /pnpm-lock\.yaml:\d+: expected a blank line before the importers entry/],
      [edit("        version: 3.0.0(kept@1.0.0)\n", ""), /expected a dependency group, or a dependency with its specifier and version, in importer apps\/a/],
      [edit("  apps/empty: {}", "  apps/empty: {}\n   stray"), /expected a line of the importers entry above it/],
      [edit("  apps/empty: {}", "  apps/empty"), /expected " {2}<key>:" opening a importers entry/],
      [edit("  deep@4.0.0:\n    resolution", "  deep@4.0.0:\n\n    resolution"), /expected a line of the packages entry above it/],
      [edit("  kept@1.0.0:\n    resolution: {integrity: sha512-a}\n\n", ""), /a snapshot of kept@1\.0\.0 has no entry in packages/],
      [edit("      version: 2.0.0\n", "      version: 2.0.0\n  stray\n"), /expected a catalog, or a catalog entry/],
      [edit("\nsnapshots:\n", "\n"), /no snapshots section/],
      [edit("\nimporters:\n", "\nimporters:\n\nimporters:\n"), /expected one section importers/],
    ] as const) {
      expect(() => pruneFile("pnpm-lock.yaml", text, context(["gone"])), text).toThrow(message);
    }
    const unrecorded = edit("    kept:\n      specifier: 1.0.0\n      version: 1.0.0\n", "");
    expect(() => pruneFile("pnpm-lock.yaml", unrecorded, context([]))).toThrow(/an importer names default kept of a catalog the lockfile doesn't record/);
    expect(() => pruneFile("pnpm-lock.yaml", LOCKFILE, context(["gone", "apps", "package.json"]))).toThrow(/every importer would be pruned/);
    const linksOnly = edit("      '@x/peer':\n        specifier: ^3.0.0\n        version: 3.0.0(kept@1.0.0)\n", "");
    expect(() => pruneFile("pnpm-lock.yaml", linksOnly, context(["gone", "apps/empty"]))).toThrow(/importer apps\/a would be left with no dependencies/);
  });

  it("reads a lockfile with no catalogs", () => {
    const plain = LOCKFILE.replace(/\ncatalogs:\n(?: {2,}.*\n)+/, "\n").replaceAll(
      "specifier: 'catalog:'\n        version: 1.0.0",
      "specifier: 1.0.0\n        version: 1.0.0",
    );
    const pruned = pruneFile(
      "pnpm-lock.yaml",
      plain.replace("specifier: 'catalog:'\n        version: 2.0.0", "specifier: 2.0.0\n        version: 2.0.0"),
      context(["gone"]),
    );
    expect(pruned).not.toContain("catalogs:");
    expect(pruned).not.toContain("gone/b");
  });

  it("refuses a catalog it would leave empty", () => {
    const own = LOCKFILE.replace(
      "    only-gone:\n      specifier: 2.0.0\n      version: 2.0.0\n",
      "  gone-only:\n    only-gone:\n      specifier: 2.0.0\n      version: 2.0.0\n",
    ).replace("      only-gone:\n        specifier: 'catalog:'", "      only-gone:\n        specifier: 'catalog:gone-only'");
    expect(() => pruneFile("pnpm-lock.yaml", own, context(["gone"]))).toThrow(/pnpm-lock\.yaml:\d+: catalog gone-only would be left empty/);
  });
});

describe("a pruned file", () => {
  it("is one of the files the copy prunes, with LF line endings", () => {
    expect(() => pruneFile("README.md", "x\n", context([]))).toThrow(/README\.md is not a file the copy prunes/);
    expect(() => pruneFile("tsconfig.json", "{\r\n}\r\n", context([]))).toThrow(PruneShapeError);
  });
});

describe("the workspace's folders", () => {
  const files = ["apps/a/package.json", "apps/a/x/package.json", "apps/b/src/x.ts", "tools/package.json", "gone/package.json"];

  it("are each folder a glob names that holds a manifest, one level under a <folder>/*", () => {
    expect(workspaceFolders(["apps/*", "tools", "missing"], files)).toEqual(["apps/a", "tools"]);
  });

  it("refuse a glob that is more than a folder or <folder>/*", () => {
    for (const glob of ["apps/**", "!apps/a", "apps/*/x"]) {
      expect(() => workspaceFolders([glob], files), glob).toThrow(/isn't a folder or <folder>\/\*/);
    }
  });
});

describe("the edge's config", () => {
  const File = "apps/edge/wrangler.jsonc";
  // Numbers of the 555-01xx range, which no line is given.
  const us = "+12025550123";
  const numbers = `US=${us};CA=+14165550142`;
  const env = (name: string, last: string): readonly string[] => [
    `    "${name}": {`,
    '      "vars": {',
    `        "SYLO_ENV": "${name}",`,
    "        // Calls: the testers' alone.",
    '        "CALLS": "testers",',
    '        "TELNYX_CONNECTION_ID": "1000000000000000001",',
    '        "TELNYX_ASSISTANT_ID": "assistant-00000000-0000-4000-8000-000000000000",',
    '        "CALL_EDGE_ORIGIN": "https://edge.example.com",',
    `        "CALL_NUMBERS": "${numbers}",`,
    '        "CALL_VOICES": "aster=Telnyx.Ultra.example",',
    `        "NAME_TOKENS": "on"`,
    "      }",
    `    }${last}`,
  ];
  const config = lines(
    "{",
    '  "name": "edge",',
    '  "vars": { "SYLO_ENV": "local" },',
    '  "env": {',
    ...env("staging", ","),
    ...env("staging-keyrelease", ""),
    "  }",
    "}",
  );
  const without = (text: string): string =>
    text
      .split("\n")
      .filter((line) => !/"(CALL_NUMBERS|TELNYX_CONNECTION_ID|TELNYX_ASSISTANT_ID)"/.test(line))
      .join("\n");

  it("loses the phone line's numbers and Telnyx ids in every environment, and nothing else", () => {
    const pruned = pruneFile(File, config, context([]));
    expect(pruned).toBe(without(config));
    expect(pruned).not.toMatch(/\+\d{8}/);
    expect(pruned).toContain('"CALL_VOICES": "aster=Telnyx.Ultra.example",');
    expect(pruneFile(File, pruned, context([]))).toBe(pruned);
  });

  it("refuses a phone number it would leave, a var it can't drop as one line, or a pruned file that reads as more than that", () => {
    for (const [text, message] of [
      [config.replace('"https://edge.example.com"', `"https://edge.example.com/${us}"`), /:\d+: expected no phone number outside/],
      [config.replace(`"CALL_NUMBERS": "${numbers}",`, `"CALL_NUMBERS":\n          "US=${us}",`), /"CALL_NUMBERS": "<value>", on a line of its own/],
      [
        config.replace('"NAME_TOKENS": "on"', '"TELNYX_ASSISTANT_ID": "assistant-1"'),
        /"TELNYX_ASSISTANT_ID": "<value>", on a line of its own, followed by another entry/,
      ],
      [config.replace('"name": "edge",', '"name": "edge", "routes": { "CALL_NUMBERS": "x" },'), /on a line of its own/],
      [
        config.replace('  "name": "edge",', '  "name": "edge",\n  "tail": {\n    "CALL_NUMBERS": "x",\n    "kept": true\n  },'),
        /reads as more than the file less/,
      ],
    ] as const) {
      expect(() => pruneFile(File, text, context([])), text).toThrow(message);
    }
  });
});

describe("CI's timings table", () => {
  const File = "tools/ci/timings.json";
  const table = { other: { "apps/a/x.test.ts": 2 }, tests: { "apps/a/y.test.ts": 0.5, "gone/b.test.ts": 1.25, "tools/z.test.ts": 3, "gone/c.test.ts": 1e-7 } };
  const written = formatTimings(table);

  it("loses the test files the copy leaves out, and stays as the timings writer writes it", () => {
    const pruned = pruneFile(File, written, context(["gone"]));
    expect(pruned).toBe(formatTimings({ other: { "apps/a/x.test.ts": 2 }, tests: { "apps/a/y.test.ts": 0.5, "tools/z.test.ts": 3 } }));
    expect(parseTimings(pruned).tests).toEqual({ "apps/a/y.test.ts": 0.5, "tools/z.test.ts": 3 });
    expect(pruneFile(File, written, context([]))).toBe(written);
    expect(pruneFile(File, lines("{", '  "tests": {', "  }", "}"), context(["gone"]))).toBe(lines("{", '  "tests": {', "  }", "}"));
  });

  it("refuses a table it can't read line by line, one that isn't JSON, and a part it would leave empty", () => {
    for (const [text, message] of [
      [written.replace("{\n", "[\n"), /isn't JSON|timings\.json:1: expected \{/],
      [written.replace('  "tests": {', '  "tests": { "x": 1,'), /timings\.json:5: expected a part's opening line/],
      [written.replace('    "tools/z.test.ts": 3', '    "tools/z.test.ts": "3"'), /timings\.json:9: expected a test file's line in the part tests/],
      [`${written}\n`, /expected the end of the file after the table's last brace/],
      [formatTimings({ tests: { "gone/b.test.ts": 1 } }), /every file of the part tests would be pruned/],
      // An empty part is written with a blank line, which no table that balances a part holds.
      [formatTimings({ tests: {} }), /timings\.json:3: expected a test file's line in the part tests/],
    ] as const) {
      expect(() => pruneFile(File, text, context(["gone"])), text).toThrow(message);
    }
  });

  it("refuses a table that reads otherwise once pruned", () => {
    // A file listed twice and judged two ways stands for a pruned table that no longer says what the table less those files says.
    let asked = 0;
    const firstOnly = (path: string): boolean => {
      asked += path === "gone/b.test.ts" ? 1 : 0;
      return path === "gone/b.test.ts" && asked === 1;
    };
    const once: PruneContext = { leftOut: firstOnly, packageDir: () => undefined };
    const twice = written.replace('    "gone/b.test.ts": 1.25,', '    "gone/b.test.ts": 1.25,\n    "gone/b.test.ts": 1.5,');
    expect(() => pruneFile(File, twice, once)).toThrow(/reads as more than the table less those files/);
  });
});

describe("a check's list of paths", () => {
  const owners = lines(
    'import { x } from "y";',
    "",
    "const OWNERS: Readonly<Record<string, string>> = {",
    '  "apps/a/": "kept",',
    '  "gone/b.ts":',
    '    "goes, its reason on a line of its own",',
    '  "apps/c.ts": "kept too",',
    "};",
    "",
    "export const n = Object.keys(OWNERS).length;",
  );
  const workers = lines(
    "const WORKERS = {",
    '  a: fileURLToPath(new URL("../../apps/a/", import.meta.url)),',
    '  gone: fileURLToPath(new URL("../../gone/b/", import.meta.url)),',
    "};",
  );

  it("loses the entries keyed by a path the copy leaves out, each on its lines, and nothing else", () => {
    expect(pruneFile("tools/src/paid-calls.test.ts", owners, context(["gone"]))).toBe(
      owners.replace('  "gone/b.ts":\n    "goes, its reason on a line of its own",\n', ""),
    );
    expect(pruneFile("tools/src/paid-calls.test.ts", owners, context([]))).toBe(owners);
  });

  it("loses the entries whose folder, read from the file's own, the copy leaves out", () => {
    expect(pruneFile("tools/src/edge-aliases.test.ts", workers, context(["gone"]))).toBe(workers.replace(/ {2}gone: .*\n/, ""));
    expect(pruneFile("tools/src/edge-aliases.test.ts", workers, context(["tools/gone"]))).toBe(workers);
  });

  it("refuses a list it can't find, an entry naming no path or sharing a line, a list left empty, and a file that doesn't parse", () => {
    const paid = (text: string) => () => pruneFile("tools/src/paid-calls.test.ts", text, context(["gone"]));
    expect(paid(lines("const OTHER = {};"))).toThrow(/expected one top-level const OWNERS holding an object, found 0/);
    expect(paid(lines("const OWNERS = [];"))).toThrow(/expected one top-level const OWNERS holding an object, found 1/);
    expect(paid(lines("const OWNERS = {};", "let OWNERS = {};"))).toThrow(/found 2/);
    expect(paid(lines("const OWNERS = {", '  ["gone/b.ts"]: "x",', "};"))).toThrow(/paid-calls\.test\.ts:2: expected an entry of OWNERS that names one path/);
    expect(paid(lines("const OWNERS = {", '  "apps/a/": "x", "gone/b.ts": "y",', "};"))).toThrow(/:2: expected an entry of OWNERS on lines of its own/);
    expect(paid(lines("const OWNERS = {", '  "gone/b.ts": "y", // why', "};"))).toThrow(/:2: expected an entry of OWNERS on lines of its own/);
    expect(paid(lines("const OWNERS = {", '  "gone/b.ts": "y",', "};"))).toThrow(/OWNERS would be left empty/);
    expect(paid(lines("const OWNERS = {};"))).toThrow(/OWNERS would be left empty/);
    expect(paid(owners.replace("export const n", "export const ("))).toThrow(/pruned, it doesn't parse/);
    const twoUrls = lines("const WORKERS = {", '  a: [new URL("../a/", import.meta.url), new URL("../b/", import.meta.url)],', "};");
    expect(() => pruneFile("tools/src/edge-aliases.test.ts", twoUrls, context([]))).toThrow(
      /edge-aliases\.test\.ts:2: expected an entry of WORKERS that names one path/,
    );
    const notHere = lines("const WORKERS = {", '  a: new URL("../a/", "https://example.com/"),', "};");
    expect(() => pruneFile("tools/src/edge-aliases.test.ts", notHere, context([]))).toThrow(/that names one path/);
  });

  it("refuses a list that reads otherwise once pruned", () => {
    let reads = 0;
    // A reading that changes between the two reads of one entry stands for a pruned file whose list no longer says what it said.
    const drifting = (file: string, entry: Parameters<typeof keyPath>[1]): string | undefined => {
      reads += 1;
      return reads > 3 ? "apps/other/" : keyPath(file, entry);
    };
    expect(() => pruneListed("x.ts", owners, context(["gone"]), { list: "OWNERS", path: drifting })).toThrow(/OWNERS reads as more than it less those entries/);
  });
});
