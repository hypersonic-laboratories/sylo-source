import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// A URL's `.pathname` keeps a space as `%20`, so a file read through it is missed in a checkout under a folder with a space; `fileURLToPath` (or the URL itself) decodes it.
const PATHNAME_OF_MODULE_URL = new RegExp(["import", "meta", "url\\s*\\)\\s*\\.pathname"].join("\\."), "u");

function filesWithPattern(): string[] {
  const files = execFileSync("git", ["-C", ROOT, "ls-files", "--", "*.ts", "*.tsx", "*.mjs"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "");
  return files.filter((file) => PATHNAME_OF_MODULE_URL.test(readFileSync(join(ROOT, file), "utf8")));
}

describe("a file beside the module is read by path, not by URL pathname", () => {
  it("has no pathname taken straight from a module-relative URL in a tracked source file", () => {
    expect(filesWithPattern()).toEqual([]);
  });
});
