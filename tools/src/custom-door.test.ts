// A custom connector is made through one door (the connectors spec, rule 131; invariant 1): the writer of a `custom` or `custom_tools` record is called from
// `apps/edge/src/connectors/custom/connect.ts` alone, and nothing under `packages/` (the command line included) can reach the record store at all.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DOOR = "apps/edge/src/connectors/custom/connect.ts";
const WRITES = /\.(?:put|remove)\(\s*"custom(?:_tools)?"/u;
const STORE = /\bCustomRecords\b|\bCustomStore\b|connectors\/custom\/(?:records|store)/u;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "dist", ".wrangler"].includes(entry.name)) {
      return [];
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.(?:ts|tsx)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) && !entry.name.endsWith("testing.ts") ? [path] : [];
  });
}

const files = [...sources(join(ROOT, "apps")), ...sources(join(ROOT, "packages"))].map((file) => ({
  path: relative(ROOT, file).split(sep).join("/"),
  text: readFileSync(file, "utf8"),
}));

describe("the one door to a custom connector", () => {
  it("is written from connect.ts alone", () => {
    const writers = files.filter((file) => WRITES.test(file.text)).map((file) => file.path);
    expect(writers).toEqual([DOOR]);
  });

  it("is out of reach of the command line and every package", () => {
    const reach = files.filter((file) => file.path.startsWith("packages/") && STORE.test(file.text)).map((file) => file.path);
    expect(reach).toEqual([]);
  });

  it("is handed no writer by the edge's dispatch beyond the two frames", () => {
    const sylo = files.find((file) => file.path === "apps/edge/src/sylo.ts")?.text ?? "";
    expect(sylo).not.toMatch(WRITES);
    expect(sylo.match(/this\.#custom\.(?:connect|probe|disconnect|port|owns|callback|intentOpened|settle)\(/gu)?.length ?? 0).toBeGreaterThan(0);
  });
});
