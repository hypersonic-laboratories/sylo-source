// The Dynamic Worker loader a Hub tool app runs under (the apps spec, rule 15): `LOADER`, in every environment of the edge's config. Bindings aren't inherited, so
// an environment that forgets it serves its Hub, once its Hub has an app, with nothing to run it under and answers every tool as unavailable.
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

describe("the Hub apps' loader in the edge's config", () => {
  const config = edgeConfig();
  const environments = Object.entries(config.env ?? {});
  const loader = [{ binding: "LOADER" }];

  it("is declared at the top level, which local dev and the tests run", () => {
    expect(config.worker_loaders).toEqual(loader);
  });

  it("is declared in every environment, the same line as staging's", () => {
    expect(environments.map(([name]) => name).sort()).toEqual(["production", "staging", "staging-keyrelease"]);
    for (const [name, environment] of environments) {
      expect(environment.worker_loaders, name).toEqual(loader);
    }
  });
});
