// What a pull request may touch is decided from the paths alone, before any check runs or any byte is fetched.
import { describe, expect, test } from "vitest";
import { type ChangedFile, classify } from "./scope.ts";

const added = (...paths: string[]): ChangedFile[] => paths.map((path) => ({ path, status: "added" }));

describe("the scope of a pull request", () => {
  test("one entry's entry.json and one new version folder is in scope", () => {
    const scope = classify([...added("community/apps/my-list/entry.json", "community/apps/my-list/v1/sylo.json", "community/apps/my-list/v1/view/index.html")]);
    expect(scope).toEqual({ ok: true, kind: "app", id: "my-list", version: 1, entryPath: "community/apps/my-list", versionPath: "community/apps/my-list/v1" });
  });

  test("a new version of an existing entry needs no entry.json in the pull request, and may change it", () => {
    expect(classify(added("community/skills/x/v2/sylo.json")).ok).toBe(true);
    expect(classify([{ path: "community/skills/x/entry.json", status: "modified" }, ...added("community/skills/x/v2/sylo.json")]).ok).toBe(true);
  });

  test.each([
    ["owners.json", added("community/apps/a/owners.json", "community/apps/a/v1/sylo.json")],
    ["a report at the version's root", added("community/apps/a/v1/sylo.json", "community/apps/a/v1/report.json")],
    ["report.md", added("community/apps/a/v1/sylo.json", "community/apps/a/v1/report.md")],
    ["two entries", added("community/apps/a/v1/sylo.json", "community/apps/b/v1/sylo.json")],
    ["two kinds of one id", added("community/apps/a/v1/sylo.json", "community/souls/a/v1/sylo.json")],
    ["two versions", added("community/apps/a/v1/sylo.json", "community/apps/a/v2/sylo.json")],
    ["a path outside community/", added("community/apps/a/v1/sylo.json", "apps/hub/src/main.ts")],
    ["a workflow", added("community/apps/a/v1/sylo.json", ".github/workflows/x.yml")],
    ["a first-party folder", added("apps/a/v1/sylo.json")],
    ["a bad id", added("community/apps/A_b/v1/sylo.json")],
    ["a traversal", added("community/apps/a/v1/../../../x")],
    ["no version", added("community/apps/a/entry.json")],
    ["a nested folder beside the versions", added("community/apps/a/art/pic.png", "community/apps/a/v1/sylo.json")],
    ["a changed file in a version", [{ path: "community/apps/a/v1/sylo.json", status: "modified" }]],
    [
      "a removed file",
      [
        { path: "community/apps/a/v1/sylo.json", status: "added" },
        { path: "community/apps/a/v0/x", status: "removed" },
      ],
    ],
    ["nothing", []],
  ])("refused: %s", (_name, files) => {
    const scope = classify(files);
    expect(scope.ok).toBe(false);
  });

  test("too deep and too many are refused, and a truncated list too", () => {
    expect(classify(added("community/apps/a/v1/a/b/c/d/e/f/g/h/sylo.json")).ok).toBe(false);
    expect(classify(added(...Array.from({ length: 201 }, (_, at) => `community/apps/a/v1/f${at}.txt`))).ok).toBe(false);
    expect(classify(added("community/apps/a/v1/sylo.json"), true).ok).toBe(false);
  });

  test("a change to withdrawn.json alone is a withdrawal for a maintainer, never auto-merged; mixed with anything it is refused", () => {
    expect(classify([{ path: "community/withdrawn.json", status: "modified" }])).toMatchObject({ ok: false, code: "withdrawal" });
    expect(classify([{ path: "community/withdrawn.json", status: "modified" }, ...added("community/apps/a/v1/sylo.json")])).toMatchObject({
      ok: false,
      code: "out-of-scope",
    });
  });
});
