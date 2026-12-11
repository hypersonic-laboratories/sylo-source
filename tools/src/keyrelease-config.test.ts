// What the key release spec asks of the two Workers' configs (rules 1 and 25): the master secret and the key-release Worker's service key are
// bound to that Worker alone, never to the edge, whose code never reads them; the key-release Worker has no public route; the edge reaches it
// through one service binding, which staging takes only in its `staging-keyrelease` environment, the same as `staging` but for that binding,
// and production always, to its own key-release Worker and no other.
// The deploy job's own check reads the edge's bound secrets on staging each time it deploys.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APPS = fileURLToPath(new URL("../../apps/", import.meta.url));
const KEYRELEASE_SECRETS = /MASTER_SECRET|KEYRELEASE_SERVICE_KEY/;

type Config = Record<string, unknown> & { readonly env?: Record<string, Record<string, unknown>> };

function config(app: string): { readonly text: string; readonly config: Config } {
  const path = join(APPS, app, "wrangler.jsonc");
  const text = readFileSync(path, "utf8");
  const parsed = ts.parseConfigFileTextToJson(path, text);
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return { text, config: parsed.config as Config };
}

/** Every TypeScript file under `dir`, tests and the generated runtime types left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("the edge Worker", () => {
  const { text, config: edge } = config("edge");

  it("is bound to no key-release secret, and its code reads none", () => {
    expect(text).not.toMatch(KEYRELEASE_SECRETS);
    const reading = sources(join(APPS, "edge", "src")).filter((file) => KEYRELEASE_SECRETS.test(readFileSync(file, "utf8")));
    expect(reading).toEqual([]);
  });

  it("reaches the key-release Worker through one service binding, which staging has only in staging-keyrelease", () => {
    expect(edge.services).toEqual([{ binding: "KEYRELEASE", service: "sylo-cloud-keyrelease-local" }]);
    const environments = edge.env ?? {};
    expect(environments.staging).not.toHaveProperty("services");
    // Production has no twin without it: its key-release Worker deploys first, and its edge never serves without the binding.
    expect(environments).toHaveProperty("production.services", [{ binding: "KEYRELEASE", service: "sylo-cloud-keyrelease" }]);
    expect(Object.keys(environments).sort()).toEqual(["production", "staging", "staging-keyrelease"]);
    expect(environments["staging-keyrelease"]).toEqual({
      ...environments.staging,
      services: [{ binding: "KEYRELEASE", service: "sylo-cloud-keyrelease-staging" }],
    });
  });
});

describe("the key-release Worker", () => {
  const { config: keyrelease } = config("keyrelease");
  const environments = [keyrelease, ...Object.values(keyrelease.env ?? {})];

  it("has no public route in any environment: no workers.dev or preview address, route or custom domain", () => {
    expect([keyrelease.workers_dev, keyrelease.preview_urls, keyrelease.route, keyrelease.routes]).toEqual([false, false, undefined, undefined]);
    // An environment inherits the top level's two switches unless it sets them, and takes no route unless it names one.
    for (const environment of Object.values(keyrelease.env ?? {})) {
      expect([environment.route, environment.routes, environment.workers_dev, environment.preview_urls]).toEqual([undefined, undefined, undefined, undefined]);
    }
  });

  it("is the Worker each edge environment's binding names, and no edge reaches another environment's", () => {
    const names = Object.fromEntries(Object.entries(keyrelease.env ?? {}).map(([name, environment]) => [name, environment.name]));
    expect(names).toEqual({ staging: "sylo-cloud-keyrelease-staging", production: "sylo-cloud-keyrelease" });
    const { config: edge } = config("edge");
    const bound = (name: string) => (edge.env?.[name]?.services as { service: string }[] | undefined)?.map((binding) => binding.service);
    expect([bound("staging-keyrelease"), bound("production")]).toEqual([[names.staging], [names.production]]);
  });

  it("binds its per-person object in every environment, and names its signing generation", () => {
    for (const environment of environments) {
      expect(environment.durable_objects).toEqual({ bindings: [{ name: "PERSON", class_name: "PersonObject" }] });
      expect((environment.vars as Record<string, string> | undefined)?.SIGNING_GENERATION).toMatch(/^[1-9][0-9]*$/);
    }
  });
});
