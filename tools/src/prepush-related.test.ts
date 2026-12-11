import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { relatedTests } from "./prepush-related.ts";

let root = "";
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "prepush-related-"));
  put("packages/lib/package.json", JSON.stringify({ name: "@sylo/lib", exports: { "./core": { "@sylo/source": "./src/core.ts" } } }));
  put("packages/lib/src/core.ts", "export const core = 1;\n");
  put("packages/lib/src/helper.ts", 'import { core } from "./core.ts";\nexport const helper = core;\n');
  put("packages/lib/src/helper.test.ts", 'import { helper } from "./helper.ts";\n');
  put("packages/lib/src/alone.test.ts", 'import "./alone.ts";\n');
  put("packages/lib/src/alone.ts", "export {};\n");
  put("apps/site/package.json", JSON.stringify({ name: "@sylo/site" }));
  put("apps/site/src/page.ts", 'import { core } from "@sylo/lib/core";\nexport const page = core;\n');
  put("apps/site/src/page.test.ts", 'import { page } from "./page";\nvi.mock("./missing");\n');
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the tests a change reaches", () => {
  it("follows relative imports, extensionless ones included, up to the tests that import the changed file", () => {
    expect(relatedTests(root, ["packages/lib/src/helper.ts"], ["packages/lib"])).toEqual(["packages/lib/src/helper.test.ts"]);
  });

  it("follows a workspace package's source export into another project, and only into the folders asked", () => {
    expect(relatedTests(root, ["packages/lib/src/core.ts"], ["packages/lib", "apps/site"])).toEqual([
      "apps/site/src/page.test.ts",
      "packages/lib/src/helper.test.ts",
    ]);
    expect(relatedTests(root, ["packages/lib/src/core.ts"], ["apps/site"])).toEqual(["apps/site/src/page.test.ts"]);
  });

  it("runs a changed test file itself, and nothing else for a file no test imports", () => {
    expect(relatedTests(root, ["packages/lib/src/alone.test.ts"], ["packages/lib"])).toEqual(["packages/lib/src/alone.test.ts"]);
    expect(relatedTests(root, ["README.md"], ["packages/lib"])).toEqual([]);
  });

  it("does not answer for what it can't judge: a manifest, a config, a deleted code file, the app's own aliases", () => {
    expect(relatedTests(root, ["packages/lib/package.json"], ["packages/lib"])).toBeUndefined();
    expect(relatedTests(root, ["vitest.config.ts"], ["packages/lib"])).toBeUndefined();
    expect(relatedTests(root, ["packages/lib/src/gone.ts"], ["packages/lib"])).toBeUndefined();
    expect(relatedTests(root, ["packages/lib/src/core.ts"], ["apps/app"])).toBeUndefined();
  });
});
