import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { readCommunity } from "./community.ts";

const dirs: string[] = [];
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "hub-community-"));
  dirs.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("reading the community record as data", () => {
  test("reads each entry's versions, and takes the report's two files out of the version's own", () => {
    const root = repo({
      "community/souls/friend/entry.json": "{}",
      "community/souls/friend/owners.json": "[]",
      "community/souls/friend/picture.webp": "p",
      "community/souls/friend/v2/body.txt": "b",
      "community/souls/friend/v2/report.json": "{}",
      "community/souls/friend/v2/report.md": "r",
      "community/souls/friend/v1/body.txt": "a",
      "community/withdrawn.json": "[]",
    });
    const out = readCommunity(root);
    expect(out.problems).toEqual([]);
    const friend = out.entries[0];
    expect(friend?.versions.map((each) => [each.version, [...each.files.keys()], each.report !== undefined])).toEqual([
      [1, ["body.txt"], false],
      [2, ["body.txt"], true],
    ]);
    expect([...(friend?.entryFiles.keys() ?? [])]).toEqual(["picture.webp"]);
    expect(out.withdrawn).toBeDefined();
  });

  test("a symlink is refused, and so is anything not named by the grammar", () => {
    const root = repo({
      "community/souls/friend/entry.json": "{}",
      "community/souls/friend/v1/body.txt": "a",
      "community/souls/Bad_Id/entry.json": "{}",
      "community/odd/x": "y",
    });
    symlinkSync("/etc/passwd", join(root, "community/souls/friend/v1/link.txt"));
    const out = readCommunity(root);
    expect(out.problems.join("\n")).toContain("friend/v1: link.txt is not a regular file");
    expect(out.problems.join("\n")).toContain("community/souls/Bad_Id is not an entry folder");
    expect(out.problems.join("\n")).toContain("community/odd is not a kind folder");
    expect(out.entries[0]?.versions).toEqual([]);
  });

  test("a version folder with a name that is not a plain file name is refused without a read", () => {
    const root = repo({ "community/souls/friend/entry.json": "{}", "community/souls/friend/v1/.hidden": "a" });
    expect(readCommunity(root).problems.join("\n")).toContain(".hidden is not a plain file name");
  });

  test("an entry with no entry.json is a problem, and no checkout is no community", () => {
    expect(readCommunity(repo({ "community/souls/friend/v1/body.txt": "a" })).problems).toEqual(["community/souls/friend has no entry.json"]);
    expect(readCommunity(repo({ "README.md": "x" }))).toEqual({ entries: [], withdrawn: undefined, problems: [] });
  });
});
