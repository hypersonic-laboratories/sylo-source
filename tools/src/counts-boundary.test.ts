// The anonymous counts have one door each way: events are made only by `apps/edge/src/analytics/`, the dataset is written only there, the binding is read only by the
// cloud's services, and no client carries a counting call or an analytics script. A change that goes round one of these fails here.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function files(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "dist", ".expo", "build", "target"].includes(entry.name)) {
      return [];
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return files(path, pattern);
    }
    return pattern.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

const named = (path: string) => relative(ROOT, path).split(sep).join("/");

describe("the anonymous counts' boundaries", () => {
  it("writes the dataset only in the counts module, and reads the binding only in the cloud's services", () => {
    const edge = files(join(ROOT, "apps/edge/src"), /\.tsx?$/);
    const writers = edge.filter((path) => /\bwriteDataPoint\b/.test(readFileSync(path, "utf8"))).map(named);
    expect(writers).toEqual(["apps/edge/src/analytics/counts.ts"]);
    const readers = edge.filter((path) => /\benv\??\.COUNTS\b/.test(readFileSync(path, "utf8"))).map(named);
    expect(readers).toEqual(["apps/edge/src/services/cloud.ts"]);
  });

  it("builds a data point nowhere but the events module", () => {
    const edge = files(join(ROOT, "apps/edge/src"), /\.tsx?$/).filter((path) => !named(path).startsWith("apps/edge/src/analytics/"));
    for (const path of edge) {
      // Anything that names a data point's columns by hand is building one outside the module.
      expect(readFileSync(path, "utf8"), named(path)).not.toMatch(/\bindexes:\s*\[|\bdoubles:\s*\[/);
    }
  });

  // The backend's half, that only the commercial edition's counts folder names the account rows, is a test in that folder, left out of the copy with it.
  it("makes and reads the pseudonym only inside the analytics module", () => {
    const edge = files(join(ROOT, "apps/edge/src"), /\.tsx?$/).filter((path) => !named(path).startsWith("apps/edge/src/analytics/"));
    for (const path of edge) {
      expect(readFileSync(path, "utf8"), named(path)).not.toMatch(/pseudonym/i);
    }
    // Inside the module the pseudonym is made in one file and handed to the writer by the one that keeps the day.
    const inside = files(join(ROOT, "apps/edge/src/analytics"), /\.ts$/).filter((path) => /getRandomValues/.test(readFileSync(path, "utf8")));
    expect(inside.map(named)).toEqual(["apps/edge/src/analytics/pseudonym.ts"]);
  });

  it("has no analytics call or script in any client", () => {
    const clients = ["apps/app", "apps/desktop", "tools/chat"].flatMap((dir) => files(join(ROOT, dir), /\.(tsx?|jsx?|html|rs)$/));
    const banned =
      /googletagmanager|google-analytics|gtag\(|plausible\.io|posthog|mixpanel|segment\.com|amplitude\.com|\/c\.js\b|analytics_engine|writeDataPoint/i;
    expect(clients.length).toBeGreaterThan(10);
    for (const path of clients) {
      expect(readFileSync(path, "utf8"), named(path)).not.toMatch(banned);
    }
  }, 60_000);
});
