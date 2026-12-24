// The Workers test pool runs the tests on the workerd that wrangler builds and runs the Workers with: the pool's own pins lag wrangler's, and a
// wrangler-built bundle need not start on an older workerd. pnpm-workspace.yaml's `workerd` override gives the pool wrangler's; this keeps them one.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importersOf, LOCKFILE, poolWorkerd, wranglerWorkerd } from "./home-component.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const POOL = "@cloudflare/vitest-pool-workers";
const lock = readFileSync(join(ROOT, LOCKFILE), "utf8");
const shipped = wranglerWorkerd(lock, "apps/edge");
const pooled = importersOf(lock, POOL);

/** The lockfile with the workerd of the miniflare `apps/edge`'s test pool brings moved to `version`, and nothing else. */
function poolMovedTo(text: string, version: string): string {
  const snapshots = text.indexOf("\nsnapshots:\n");
  const pool = text.indexOf(`\n  '${POOL}@`, snapshots);
  const miniflare = text.slice(pool).match(/\n {6}miniflare: (\S+)\n/)?.[1];
  const at = text.indexOf(`\n  miniflare@${miniflare}:\n`, snapshots);
  const workerd = text.indexOf("\n      workerd: ", at);
  const end = text.indexOf("\n", workerd + 1);
  if (snapshots === -1 || pool === -1 || miniflare === undefined || at === -1 || workerd === -1) {
    throw new Error(`${LOCKFILE} has no ${POOL} snapshot bringing workerd through its miniflare`);
  }
  return `${text.slice(0, workerd)}\n      workerd: ${version}${text.slice(end)}`;
}

describe("the Workers test pool's workerd", () => {
  it("is in every package that tests in the pool, the edge's among them", () => {
    expect(pooled).toContain("apps/edge");
  });

  it.each(pooled)("is, for %s, the one the edge's wrangler builds and runs it on, in the lockfile", (importer) => {
    expect(poolWorkerd(lock, importer)).toBe(shipped);
  });

  it("is the one wrangler brings, as pnpm installed them", () => {
    const edge = createRequire(join(ROOT, "apps/edge/package.json"));
    const wrangler = createRequire(edge.resolve("wrangler/package.json"))("workerd/package.json") as { version: string };
    // The pool's package exports its entry alone, and only to `import`: its miniflare is found from its folder.
    const pool = createRequire(realpathSync(join(ROOT, "apps/edge/node_modules", POOL, "package.json")));
    const miniflare = createRequire(pool.resolve("miniflare/package.json"));
    expect((miniflare("workerd/package.json") as { version: string }).version).toBe(wrangler.version);
    expect(wrangler.version).toBe(shipped);
  });

  it("is the one wrangler is published with, so the override that makes it one workerd moves when wrangler does", () => {
    const edge = createRequire(join(ROOT, "apps/edge/package.json"));
    const wrangler = edge("wrangler/package.json") as { dependencies: Record<string, string> };
    const miniflare = createRequire(edge.resolve("wrangler/package.json"))("miniflare/package.json") as { dependencies: Record<string, string> };
    expect([wrangler.dependencies.workerd, miniflare.dependencies.workerd]).toEqual([shipped, shipped]);
  });

  it("is told apart when the pool's miniflare brings another workerd than wrangler's", () => {
    const moved = poolMovedTo(lock, "1.20990101.1");
    expect(poolWorkerd(moved, "apps/edge")).toBe("1.20990101.1");
    expect(wranglerWorkerd(moved, "apps/edge")).toBe(shipped);
  });
});
