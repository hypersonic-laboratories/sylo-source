// Uncensored mode's files in the app are reached only through `features/uncensored/gate.ts`, and every file that takes the gate asks `RELEASE.uncensored` as well, so a store
// build (which never requires the feature) carries no control, string or route for it. `apps/app/src/release.test.ts` pins that the gate and RELEASE agree.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "apps", "app", "src");
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "locales" ? [] : sources(path);
    }
    return /\.(ts|tsx)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [path] : [];
  });
const outside = sources(root).filter((path) => !path.includes(`${join("features", "uncensored")}/`));

describe("Uncensored mode's files in the app", () => {
  it("are imported from nowhere but the gate", () => {
    const reaching = outside.filter((path) => /features\/uncensored\/(?!gate["'])/u.test(readFileSync(path, "utf8")));
    expect(reaching).toEqual([]);
  });

  it("are used behind RELEASE.uncensored by every file that takes the gate", () => {
    const takers = outside.filter((path) => readFileSync(path, "utf8").includes("features/uncensored/gate"));
    expect(takers.length).toBeGreaterThan(0);
    for (const path of takers) {
      expect(readFileSync(path, "utf8"), path).toContain("RELEASE.uncensored");
    }
  });

  it("keep the pretend server for renders dev-only: one importer, chosen only under __DEV__, and in no file of a release path", () => {
    const dir = join(root, "features", "uncensored");
    const importers = sources(dir).filter((path) => /from "\.\/pretend"/u.test(readFileSync(path, "utf8")));
    expect(importers.map((path) => path.slice(dir.length + 1))).toEqual(["use-uncensored.ts"]);
    const user = readFileSync(join(dir, "use-uncensored.ts"), "utf8");
    expect(user).toContain("__DEV__ && pretendUncensored ? usePretendUncensored");
    expect(readFileSync(join(dir, "pretend.ts"), "utf8")).toContain("MOCK && asked()");
  });
});
