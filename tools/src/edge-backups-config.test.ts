// The bucket the box's home is backed up to (the browser-box spec, rule 180): one per environment, in that environment's jurisdiction (staging
// the EU's, production the United States'), bound to the edge as `BOX_BACKUPS` and named by the repository's rule; locally and in the tests
// Miniflare's own. A binding to a bucket that doesn't exist fails the deploy, so each environment's bucket is made before its first deploy with
// the binding (docs/ops/cloudflare.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APPS = fileURLToPath(new URL("../../apps/", import.meta.url));

type Config = Record<string, unknown> & { readonly env?: Record<string, Record<string, unknown>> };

function edgeConfig(): Config {
  const path = join(APPS, "edge", "wrangler.jsonc");
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return parsed.config as Config;
}

describe("the box's backups' bucket in the edge's config", () => {
  const config = edgeConfig();
  const environments = config.env ?? {};

  it("is Miniflare's own at the top level, which local dev and the tests run", () => {
    expect(config.r2_buckets).toEqual([{ binding: "BOX_BACKUPS", bucket_name: "sylo-cloud-box-backups-local" }]);
  });

  it("is staging's own in the EU jurisdiction, in both of its environments", () => {
    for (const name of ["staging", "staging-keyrelease"]) {
      expect(environments[name]?.r2_buckets, name).toEqual([{ binding: "BOX_BACKUPS", bucket_name: "sylo-cloud-box-backups-staging", jurisdiction: "eu" }]);
    }
  });

  it("is production's own in the United States' jurisdiction, and never staging's or the EU's", () => {
    expect(environments).toHaveProperty("production.r2_buckets", [{ binding: "BOX_BACKUPS", bucket_name: "sylo-cloud-box-backups", jurisdiction: "us" }]);
  });

  it("names a jurisdiction only for these, the EU's nowhere but on staging and the United States' nowhere but in production", () => {
    const text = readFileSync(join(APPS, "edge", "wrangler.jsonc"), "utf8");
    expect(text.match(/"jurisdiction": "[a-z]+"/g)).toEqual(['"jurisdiction": "eu"', '"jurisdiction": "eu"', '"jurisdiction": "us"']);
  });

  it("is bound in no other environment", () => {
    expect(Object.keys(environments).sort()).toEqual(["production", "staging", "staging-keyrelease"]);
  });
});
