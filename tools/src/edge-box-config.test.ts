// The containers in the edge's config: your Sylo's browser box, which the `Sylo` class gained in place and where your Sylo's computer runs too,
// under the `durable_object` scheduling policy, in each deployed environment (containers aren't inherited) and never at the top level, which
// local dev and the tests run without one. The box's image is built from apps/browser's Dockerfile with the repository's root as its context
// (the broker shares the workspace), so no account id or registry path is written in the public repository. The class each task's computer
// had, `CodeSandbox`, is deleted by a migration of its own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { BOX_INPUTS, EDGE_INPUTS } from "./deploy/changes.ts";

const APPS = fileURLToPath(new URL("../../apps/", import.meta.url));

type Config = Record<string, unknown> & { readonly env?: Record<string, Record<string, unknown>> };

function edgeConfig(): { readonly text: string; readonly config: Config } {
  const path = join(APPS, "edge", "wrangler.jsonc");
  const text = readFileSync(path, "utf8");
  const parsed = ts.parseConfigFileTextToJson(path, text);
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return { text, config: parsed.config as Config };
}

const DOCKERFILE = "../browser/image/Dockerfile";
const BUILD_CONTEXT = "../..";
const CONTAINERS = [{ class_name: "Sylo", scheduling_policy: "durable_object", images: { box: { dockerfile: DOCKERFILE, build_context: BUILD_CONTEXT } } }];

describe("the containers in the edge's config", () => {
  const { text, config } = edgeConfig();
  const environments = config.env ?? {};

  it("are the Sylo class's alone, under the durable_object policy, in staging (both of its environments) and production, beside the calls' and the chats' own objects", () => {
    for (const name of ["staging", "staging-keyrelease", "production"]) {
      expect(environments[name]?.containers, name).toEqual(CONTAINERS);
      // the shared story pool is bound in staging only: production keeps the classic Feed until the pool is proven there
      expect(environments[name]?.durable_objects, name).toEqual({
        bindings: [
          { name: "SYLO", class_name: "Sylo" },
          { name: "PHONE_CALL", class_name: "PhoneCall" },
          { name: "CHAT", class_name: "Chat" },
          ...(name === "production" ? [] : [{ name: "NEWS_POOL", class_name: "NewsPool" }]),
        ],
      });
    }
  });

  it("isn't at the top level, which local dev and the tests run, nor in any other environment", () => {
    expect(config).not.toHaveProperty("containers");
    const others = Object.keys(environments).filter((name) => !["staging", "staging-keyrelease", "production"].includes(name));
    for (const name of others) {
      expect(environments[name], name).not.toHaveProperty("containers");
    }
  });

  it("gives the box to the Sylo class in place, each phone call, each chat and the shared story pool classes of their own, deletes the computer's old class, and has no `exports`, a move that can't be undone", () => {
    expect(config.migrations).toEqual([
      { tag: "v1", new_sqlite_classes: ["Sylo"] },
      { tag: "v2", new_sqlite_classes: ["CodeSandbox"] },
      { tag: "v3", new_sqlite_classes: ["PhoneCall"] },
      { tag: "v4", new_sqlite_classes: ["NewsPool"] },
      { tag: "v5", deleted_classes: ["CodeSandbox"] },
      { tag: "v6", new_sqlite_classes: ["Chat"] },
    ]);
    expect(config).not.toHaveProperty("exports");
    for (const environment of Object.values(environments)) {
      expect(environment).not.toHaveProperty("exports");
      expect(environment).not.toHaveProperty("migrations");
    }
  });

  it("builds its image from the Dockerfile the box's package keeps, from the repository's root, and names no account or registry", () => {
    expect(readFileSync(join(APPS, "edge", DOCKERFILE), "utf8")).toMatch(/^FROM /m);
    // The Dockerfile's own ignore file keeps the root's context to what the image needs, which a build from elsewhere wouldn't read.
    expect(readFileSync(join(APPS, "edge", BUILD_CONTEXT, "package.json"), "utf8")).toContain('"name": "sylo"');
    expect(readFileSync(join(APPS, "edge", `${DOCKERFILE}.dockerignore`), "utf8")).toMatch(/^\*$/m);
    expect(text).not.toMatch(/registry\.cloudflare\.com|account_id|[0-9a-f]{32}/);
  });

  it("keeps the whole checkout out of the image build's context: wrangler sends the Dockerfile on stdin, so only the root's .dockerignore applies", () => {
    const repo = join(APPS, "..");
    const lines = (path: string) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#"));
    const root = lines(join(repo, ".dockerignore"));
    // An allowlist: everything out first, then only what the images name; a missing "*" sent 2.67 GB (node_modules, .git, builds) to Docker.
    expect(root[0]).toBe("*");
    expect(root).toContain("**/node_modules");
    for (const heavy of ["!.git", "!node_modules", "!target", "!dist", "!.next", "!apps/desktop/src-tauri/target"]) {
      expect(root, heavy).not.toContain(heavy);
    }
    // What each image's own ignore file takes, the root's takes too, so the stdin build has what the path build has.
    for (const own of [join(APPS, "browser", "image", "Dockerfile.dockerignore")]) {
      for (const line of lines(own).filter((entry) => entry.startsWith("!"))) {
        expect(root, `${own} ${line}`).toContain(line);
      }
    }
  });

  it("redeploys the edge, with the image, when the image changes, and names no folder of the computer's old image", () => {
    expect(EDGE_INPUTS).toContain("apps/browser/**");
    expect(BOX_INPUTS).toContain("apps/browser/**");
    expect([...EDGE_INPUTS, ...BOX_INPUTS].filter((path) => path.startsWith("apps/sandbox"))).toEqual([]);
  });
});
