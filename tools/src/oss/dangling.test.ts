import { describe, expect, it } from "vitest";
import {
  type CopyTree,
  exemptionProblems,
  formatDangling,
  importProblems,
  linkProblems,
  lockfileProblems,
  markdownLinks,
  projectProblems,
  referenceProblems,
  scriptProblems,
  testNameProblems,
  workflowProblems,
  workspaceProblems,
} from "./dangling.ts";

// A made-up copy: `gone/` stands for what it leaves out, so this file names nothing the real copy leaves out.
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const lines = (...each: readonly string[]): string => `${each.join("\n")}\n`;

const LOCKFILE = lines(
  "lockfileVersion: '9.0'",
  "",
  "overrides:",
  "  zod: 4.0.0",
  "",
  "importers:",
  "",
  "  .:",
  "    devDependencies:",
  "      vitest:",
  "        specifier: 'catalog:'",
  "        version: 4.1.11",
  "",
  "  apps/a:",
  "    dependencies:",
  "      '@x/tools':",
  "        specifier: workspace:*",
  "        version: link:../../tools",
  "      zod:",
  "        specifier: 4.0.0",
  "        version: 4.0.0",
  "",
  "  tools: {}",
);

const COPY: Readonly<Record<string, string>> = {
  "pnpm-workspace.yaml": lines("packages:", "  - apps/*", "  - tools"),
  "package.json": json({ name: "x", scripts: { check: "node tools/check.ts" }, devDependencies: { vitest: "catalog:" } }),
  "tools/check.ts": "",
  "tools/package.json": json({ name: "@x/tools" }),
  "tools/tsconfig.json": json({ extends: "../tsconfig.base.json" }),
  "tools/vitest.config.ts": "",
  "apps/a/package.json": json({ name: "@x/a", dependencies: { "@x/tools": "workspace:*", zod: "catalog:" } }),
  "apps/a/tsconfig.json": json({ extends: "../../tsconfig.base", references: [{ path: "../../tools" }] }),
  "apps/a/vitest.config.mts": "",
  "apps/a/src/kept.ts": "",
  "apps/a/src/x.ts": lines('import { kept } from "./kept.ts";', 'import { z } from "zod";'),
  "tsconfig.base.json": json({}),
  "tsconfig.json": json({ files: [], references: [{ path: "apps/a" }, { path: "tools/tsconfig.json" }] }),
  "vitest.config.ts": lines("export default {", "  test: {", "    projects: [", '      "apps/a",', '      "tools",', "    ],", "  },", "};"),
  "pnpm-lock.yaml": LOCKFILE,
  "mixed/kept.md": "",
  ".github/workflows/ci.yml": lines("      - run: node tools/check.ts", "# as mixed/kept.md says"),
};
const LEFT_OUT: readonly string[] = ["gone/a.ts", "gone/b.ts", "gone/c.json", "gone/d/x.ts", "gone/e.mjs", "gone/run.ts", "gone/package.json", "mixed/gone.md"];

function tree(changes: Readonly<Record<string, string | undefined>> = {}): CopyTree {
  const files = Object.fromEntries(Object.entries({ ...COPY, ...changes }).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return {
    files: new Set(Object.keys(files)),
    leftOut: new Set(LEFT_OUT),
    leftOutPackages: new Map([["@x/gone", "gone"]]),
    read: (path) => {
      const text = files[path];
      if (text === undefined) {
        throw new Error(`the made-up copy has no ${path}`);
      }
      return text;
    },
  };
}
const said = (problems: readonly { readonly file: string; readonly line: number; readonly what: string }[]): string[] =>
  problems.map((problem) => `${problem.file}:${problem.line} ${problem.what}`);

describe("a copy that stands alone", () => {
  it("has nothing dangling", () => {
    for (const check of [
      workspaceProblems,
      referenceProblems,
      projectProblems,
      lockfileProblems,
      importProblems,
      testNameProblems,
      scriptProblems,
      workflowProblems,
      linkProblems,
    ]) {
      expect(check(tree()), check.name).toEqual([]);
    }
    expect(exemptionProblems(tree(), []), "exemptionProblems").toEqual([]);
  });
});

describe("the workspace", () => {
  it("names no folder the copy holds no package in, and no package the copy doesn't hold", () => {
    const problems = workspaceProblems(
      tree({
        "pnpm-workspace.yaml": lines("packages:", "  - apps/*", "  - tools", "  - gone"),
        "apps/a/package.json": json({ name: "@x/a", dependencies: { "@x/tools": "workspace:*" }, peerDependencies: { "@x/gone": "workspace:^" } }),
      }),
    );
    expect(said(problems)).toEqual([
      "pnpm-workspace.yaml:4 the packages list names gone, which the copy holds no package in",
      "apps/a/package.json:7 peerDependencies names @x/gone, a package the copy doesn't hold",
    ]);
    expect(problems.every((problem) => problem.fix.includes("tools/src/oss/prune.ts"))).toBe(true);
  });
});

describe("the tsconfigs", () => {
  it("reference and extend only tsconfigs the copy holds, and each is one", () => {
    const problems = referenceProblems(
      tree({
        "tsconfig.json": json({ files: [], references: [{ path: "apps/a" }, { path: "gone" }] }),
        "apps/a/tsconfig.json": json({ extends: ["../../gone/base.json"] }),
        "tools/tsconfig.json": "{",
      }),
    );
    expect(said(problems)).toEqual([
      "tools/tsconfig.json:0 isn't a tsconfig ('}' expected.)",
      "apps/a/tsconfig.json:3 extends gone/base.json, which the copy doesn't hold",
      "tsconfig.json:8 references gone/tsconfig.json, which the copy doesn't hold",
    ]);
  });
});

describe("the Vitest projects", () => {
  it("each have a config in the copy", () => {
    const listed = lines("export default {", "  test: {", "    projects: [", '      "apps/a",', '      "gone",', "    ],", "  },", "};");
    expect(said(projectProblems(tree({ "vitest.config.ts": listed })))).toEqual(["vitest.config.ts:5 the project gone has no Vitest config in the copy"]);
    expect(said(projectProblems(tree({ "vitest.config.ts": "export default {};\n" })))).toEqual(["vitest.config.ts:0 lists no projects"]);
  });
});

describe("the lockfile", () => {
  it("has an importer for each package of the copy and no other, with each one's specifiers, but where an override replaces one", () => {
    const lockfile = LOCKFILE.replace("        specifier: 4.0.0\n", "        specifier: 3.0.0\n").replace("  tools: {}\n", "  gone: {}\n");
    expect(said(lockfileProblems(tree({ "pnpm-lock.yaml": lockfile })))).toEqual([
      "pnpm-lock.yaml:23 importer gone is no package of the copy",
      "pnpm-lock.yaml:14 importer apps/a records dependencies zod 3.0.0, which apps/a/package.json doesn't say",
      "pnpm-lock.yaml:14 importer apps/a lacks dependencies zod 4.0.0, which apps/a/package.json says",
      "pnpm-lock.yaml:0 the copy's package tools has no importer",
    ]);
  });
});

describe("the sources", () => {
  it("load no file and no workspace package the copy leaves out, however they load it", () => {
    const source = lines(
      'import { a } from "../../../gone/a.ts";',
      'export * from "./kept";',
      'import "../nowhere";',
      'const b = await import("../../../gone/b.js");',
      'const c = require("../../../gone/c.json");',
      'const d = new URL("../../../gone/d/", import.meta.url);',
      'const e = import.meta.resolve("../../../gone/e.mjs?raw");',
      'import { f } from "@x/gone/sub";',
      '// import { g } from "../../../gone/a.ts";',
      'import { h } from "zod";',
    );
    const problems = importProblems(tree({ "apps/a/src/x.ts": source }));
    expect(said(problems)).toEqual([
      "apps/a/src/x.ts:1 loads gone/a.ts, which the copy leaves out",
      "apps/a/src/x.ts:4 loads gone/b.js, which the copy leaves out",
      "apps/a/src/x.ts:5 loads gone/c.json, which the copy leaves out",
      "apps/a/src/x.ts:6 loads gone/d, which the copy leaves out",
      "apps/a/src/x.ts:7 loads gone/e.mjs, which the copy leaves out",
      "apps/a/src/x.ts:8 imports @x/gone (gone), a package the copy leaves out",
    ]);
    expect(problems.every((problem) => problem.fix.includes("tools/src/oss/paths.ts"))).toBe(true);
  });
});

describe("the tests", () => {
  it("name no file the copy leaves out, and no folder all of whose files it leaves out", () => {
    // A test's source interpolating its root, put together at run time: written whole, it reads as a template string written by mistake.
    const root = `$${"{"}ROOT}`;
    const test = lines(
      'read("gone/a.ts");',
      'readdirSync("gone/d");',
      'read("mixed/kept.md"); read("mixed");',
      `read(\`${root}/gone/run.ts\`);`,
      'read("gone/nowhere.ts");',
    );
    const problems = testNameProblems(tree({ "apps/a/src/x.test.ts": test, "apps/a/src/y.ts": test }));
    expect(said(problems)).toEqual([
      "apps/a/src/x.test.ts:1 names gone/a.ts, which the copy leaves out",
      "apps/a/src/x.test.ts:2 names gone/d, which the copy leaves out",
      "apps/a/src/x.test.ts:4 names gone/run.ts, which the copy leaves out",
    ]);
    expect(problems.every((problem) => problem.fix.includes("deny this test"))).toBe(true);
    expect(said(testNameProblems(tree({ "apps/a/vitest.config.mts": 'include: ["../../gone/d/**"]' })))).toEqual([
      "apps/a/vitest.config.mts:1 names gone/d, which the copy leaves out",
    ]);
  });
});

describe("a helper only tests load", () => {
  it("is read like a test, through the helpers it loads in turn, a module the product loads is not, and nor is one with a test of its own", () => {
    const reads = lines('read("gone/a.ts");', 'read("gone/b.ts");');
    const problems = testNameProblems(
      tree({
        "apps/a/src/z.test.ts": lines('import { a } from "./corpora.ts";', 'import { s } from "./shared.ts";'),
        "apps/a/src/corpora.ts": lines('import { b } from "./deeper";', reads),
        "apps/a/src/deeper.ts": 'read("gone/c.json");',
        "apps/a/src/shared.ts": reads,
        "apps/a/src/product.ts": 'import { s } from "./shared.ts";',
        "apps/a/src/unrelated.ts": reads,
        "apps/a/src/subject.ts": reads,
        "apps/a/src/subject.test.ts": 'import { s } from "./subject.ts";',
      }),
    );
    expect(said(problems)).toEqual([
      "apps/a/src/corpora.ts:2 names gone/a.ts, which the copy leaves out",
      "apps/a/src/corpora.ts:3 names gone/b.ts, which the copy leaves out",
      "apps/a/src/deeper.ts:1 names gone/c.json, which the copy leaves out",
    ]);
    expect(problems.every((problem) => problem.fix.includes("the tests that load this helper"))).toBe(true);
  });
});

describe("a path a file names that the copy never opens", () => {
  it("is let through by an entry with its reason, and an entry that matches nothing fails", () => {
    const source = { "apps/a/src/x.test.ts": 'read("gone/a.ts");' };
    const entry = { file: "apps/a/src/x.test.ts", path: "gone/a.ts", reason: "the copy's run never opens it" };
    expect(said(testNameProblems(tree(source), []))).toEqual(["apps/a/src/x.test.ts:1 names gone/a.ts, which the copy leaves out"]);
    expect(testNameProblems(tree(source), [entry])).toEqual([]);
    expect(said(exemptionProblems(tree(), [entry]))).toEqual([
      "apps/a/src/x.test.ts:0 is exempt for naming gone/a.ts, which it no longer names, or the copy no longer leaves out",
    ]);
    expect(exemptionProblems(tree(source), [entry])).toEqual([]);
    expect(said(exemptionProblems(tree(source), [entry, { ...entry, path: "gone/b.ts" }]))).toEqual([
      "apps/a/src/x.test.ts:0 is exempt for naming gone/b.ts, which it no longer names, or the copy no longer leaves out",
    ]);
  });
});

describe("the scripts", () => {
  it("run no file the copy leaves out", () => {
    const manifest = json({ name: "x", scripts: { check: "node tools/check.ts", gone: "node --import ./tools/check.ts gone/run.ts" } });
    expect(said(scriptProblems(tree({ "package.json": manifest })))).toEqual(["package.json:5 the script gone runs gone/run.ts, which the copy leaves out"]);
  });
});

describe("the copy's own workflows", () => {
  it("name no file the copy leaves out, and no folder all of whose files it leaves out, in a command, a value or a comment", () => {
    const workflow = lines(
      "      - run: node gone/run.ts --from tools/check.ts",
      "        with:",
      "          file: ./gone/c.json",
      "# as gone/d/ says, and mixed/ and gone/nowhere.ts.",
      "      - run: cat mixed/gone.md mixed/kept.md",
    );
    const problems = workflowProblems(tree({ ".github/workflows/ci.yml": workflow, "tools/check.yml": workflow }));
    expect(said(problems)).toEqual([
      ".github/workflows/ci.yml:1 names gone/run.ts, which the copy leaves out",
      ".github/workflows/ci.yml:3 names gone/c.json, which the copy leaves out",
      ".github/workflows/ci.yml:4 names gone/d, which the copy leaves out",
      ".github/workflows/ci.yml:5 names mixed/gone.md, which the copy leaves out",
    ]);
    expect(problems.every((problem) => problem.fix.includes("tools/src/oss/public/"))).toBe(true);
  });
});

describe("the Markdown files' links", () => {
  it("are read from inline links, pictures and reference definitions, outside code, as repository paths", () => {
    const doc = lines(
      'See [a](../gone/a.ts) and ![b](<../gone/c.json> "a title") and [c](../mixed/gone.md#part) [d](/gone/e.mjs?raw).',
      "[ref]: ../gone/d/",
      "Not links: [e](https://example.com/gone/a.ts), [f](#here), [g](mailto:x@example.com), [h](../../../outside.md), `[i](../gone/b.ts)`.",
      "```",
      "[j](../gone/b.ts)",
      "```",
      "[k](../mixed/a%20b.md)",
    );
    expect(markdownLinks("docs/x.md", doc).map((link) => `${link.line} ${link.target}`)).toEqual([
      "1 gone/a.ts",
      "1 gone/c.json",
      "1 mixed/gone.md",
      "1 gone/e.mjs",
      "2 gone/d",
      "7 mixed/a b.md",
    ]);
  });

  it("dangle where they name a file the copy leaves out, or a folder all of whose files it leaves out", () => {
    const doc = lines(
      "[a](gone/a.ts) [kept](mixed/kept.md) [folder](gone/d/) [mixed](mixed/) [nowhere](gone/nowhere.ts)",
      "[b](mixed/gone.md)",
      "`[c](gone/b.ts)`",
    );
    const problems = linkProblems(tree({ "README.md": doc, "apps/a/notes.txt": "[d](../../gone/a.ts)\n" }));
    expect(said(problems)).toEqual([
      "README.md:1 links gone/a.ts, which the copy leaves out",
      "README.md:1 links gone/d, which the copy leaves out",
      "README.md:2 links mixed/gone.md, which the copy leaves out",
    ]);
    expect(problems.every((problem) => problem.fix.includes("link what the copy holds"))).toBe(true);
  });
});

describe("a problem", () => {
  it("says where it is, what dangles and what to do", () => {
    expect(formatDangling({ file: "a.ts", line: 3, what: "loads b.ts", fix: "stop" })).toBe("a.ts:3: loads b.ts; stop");
    expect(formatDangling({ file: "a.ts", line: 0, what: "lists nothing", fix: "list" })).toBe("a.ts: lists nothing; list");
  });
});
