// The only door to connecting an app of the Composio catalogue is a device's frame (connectors spec, rule 134 and the section on the catalogue): the auth config
// of a generic connect is found or made only from the connection flow in apps/edge/src/connectors/connectors.ts, and nothing the model's commands or the loop
// import reaches it, so a message, a page or a tool's answer can never make one.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SKIPPED = new Set(["node_modules", "dist", ".git", "target", ".wrangler", "coverage"]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name)) {
      return [];
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.(?:ts|tsx|mts)$/.test(entry.name) && !/\.test\.|\.d\.ts$|\.fixture\./.test(entry.name) ? [path] : [];
  });
}

const all = ["apps", "packages"].flatMap((top) =>
  readdirSync(join(ROOT, top), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => sources(join(ROOT, top, entry.name))),
);

/** The product files whose text matches `pattern`, relative to the root. */
function importing(pattern: RegExp): string[] {
  return all.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => relative(ROOT, file));
}

describe("the one door to connecting a catalogue app", () => {
  it("imports authConfigFor only in the connection flow and its own file", () => {
    expect(importing(/\bauthConfigFor\b/).sort()).toEqual(["apps/edge/src/connectors/composio/auth-configs.ts", "apps/edge/src/connectors/connectors.ts"]);
  });

  it("makes an auth config only through makeAuthConfig, called from nowhere but auth-configs.ts and the client", () => {
    expect(importing(/\bmakeAuthConfig\b/).sort()).toEqual([
      "apps/edge/src/connectors/composio/auth-configs.ts",
      "apps/edge/src/connectors/composio/client.ts",
    ]);
  });

  it("is reached by nothing under packages/cli or packages/loop", () => {
    const model = importing(/auth-configs|authConfigFor|makeAuthConfig|ComposioConfigs/).filter(
      (file) => file.startsWith("packages/cli/") || file.startsWith("packages/loop/"),
    );
    expect(model).toEqual([]);
  });

  it("gives the model's command line no way to connect: `sylo app add` reaches only the owed card", () => {
    const add = importing(/connect_account|startFlow|#connectThroughComposio/).filter(
      (file) => file.startsWith("packages/cli/") || file.startsWith("packages/loop/"),
    );
    expect(add).toEqual([]);
  });
});
