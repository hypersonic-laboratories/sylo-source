// Production's sections of the Workers' configs: each Worker under its own name on its own host, with what staging's section has and production
// needs, and with nothing that is staging's or for testing alone. A value a maintainer sets outside the repository (a Worker secret) is held by
// the edge's own health check; what is written in the repository is held here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backendSettingName } from "@sylo/connectors/entry";
import { CONNECTORS } from "@sylo/connectors/providers";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { NEVER_IN_PRODUCTION, productionSectionRefusals, type WorkerConfig } from "./production-never.ts";

const APPS = fileURLToPath(new URL("../../apps/", import.meta.url));

type Config = WorkerConfig;
type Environment = NonNullable<Config["env"]>[string];

function config(app: string): Config {
  const path = join(APPS, app, "wrangler.jsonc");
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return parsed.config as Config;
}

/** An environment's section of the edge's config, which must be there. */
function edgeSection(name: string): Environment {
  const found = config("edge").env?.[name];
  if (found === undefined) {
    throw new Error(`apps/edge/wrangler.jsonc has no environment named ${name}`);
  }
  return found;
}

const custom = (host: string) => [{ pattern: host, custom_domain: true }];

describe("production's Workers", () => {
  it("are each named without an environment's suffix, apart from staging's and the local ones", () => {
    const names = Object.fromEntries(["edge", "keyrelease", "app", "keys", "link"].map((app) => [app, config(app).env?.production?.name]));
    expect(names).toEqual({ edge: "sylo-edge", keyrelease: "sylo-cloud-keyrelease", app: "sylo-cloud-app", keys: "sylo-cloud-keys", link: "sylo-cloud-link" });
    for (const app of Object.keys(names)) {
      const all = [config(app).name, ...Object.values(config(app).env ?? {}).map((environment) => environment.name)];
      expect(all.filter((name) => name === names[app]).length, app).toBe(app === "link" ? 2 : 1);
    }
  });

  it("the web app's is staging's section with production's name and host, and nothing more", () => {
    const { staging, production } = config("app").env ?? {};
    expect(staging).toEqual({ name: "sylo-cloud-app-staging", routes: custom("app.staging.sylo.im") });
    expect(production).toEqual({ name: "sylo-cloud-app", routes: custom("app.sylo.im") });
  });

  it("the key page's is staging's section with production's name, host and environment, and takes no origin from a var", () => {
    const { staging, production } = config("keys").env ?? {};
    expect(staging).toEqual({ name: "sylo-cloud-keys-staging", routes: custom("keys.staging.sylo.im"), vars: { ENVIRONMENT: "staging" } });
    expect(production).toEqual({ name: "sylo-cloud-keys", routes: custom("keys.sylo.im"), vars: { ENVIRONMENT: "production" } });
  });

  it("serve on their custom domains alone: no workers.dev or preview address in any production section", () => {
    for (const app of ["edge", "keyrelease", "app", "keys", "link"]) {
      const whole = config(app);
      expect([whole.workers_dev, whole.preview_urls], app).toEqual([false, false]);
      for (const [name, environment] of Object.entries(whole.env ?? {})) {
        if (name.startsWith("production")) {
          expect([environment.workers_dev, environment.preview_urls], `${app} ${name}`).toEqual([undefined, undefined]);
        }
      }
    }
  });
});

// Every var production's section may hold. One staging also has does not reach production by being copied: it is added here first.
const PRODUCTION_VARS = {
  written: [
    "SYLO_ENV",
    "MODEL_ID",
    "BACKGROUND_MODEL_ID",
    "BACKGROUND_FALLBACK_MODEL_ID",
    "TURN_FALLBACK_MODEL_ID",
    "MODEL_BASE_URL",
    "MEPEDIA_WRITER",
    "MEPEDIA_MERGE",
    "MEPEDIA_CHECK_MODEL_ID",
    "CONNECT_CALLBACK_URL",
    "CONNECT_RETURN_WEB",
    "CONNECT_RETURN_NATIVE",
  ],
  aBackendForEachConnector: [...CONNECTORS.values()].map((entry) => backendSettingName(entry.id)),
  writtenOrNotByTheOneLoopChange: ["CORE_MEMORY", "LEARNED_SKILLS", "NAME_TOKENS"],
  // Production's own trace key's public half, written by the owner once internal accounts have agreed (client protocol, rule 650); never another
  // environment's, which the trace tests below hold.
  writtenOrNotByTheOwner: ["DEBUG_TEAM_RECIPIENT"],
};
const OPTIONAL_VARS = [...PRODUCTION_VARS.writtenOrNotByTheOneLoopChange, ...PRODUCTION_VARS.writtenOrNotByTheOwner];

describe("the edge's production section", () => {
  const production = edgeSection("production");
  const staging = edgeSection("staging");

  it("is served on its host and runs the cron staging runs, for the model credit probe", () => {
    expect(production.routes).toEqual(custom("edge.sylo.im"));
    expect(production.triggers).toEqual(staging.triggers);
    expect(production.triggers).toEqual({ crons: ["*/5 * * * *"] });
  });

  it("holds exactly the vars this file lists, those the loop mode's change or the owner may add, and its Composio project's ids", () => {
    // The auth configs and scope fingerprints are held name by name, and against staging's values, by edge-connectors-config.test.ts.
    const names = Object.keys(production.vars ?? {}).filter((name) => !/^COMPOSIO_(?:AUTH|SCOPES)_/.test(name));
    const required = [...PRODUCTION_VARS.written, ...PRODUCTION_VARS.aBackendForEachConnector];
    expect(names.filter((name) => !OPTIONAL_VARS.includes(name)).sort()).toEqual([...required].sort());
    expect(production.vars?.SYLO_ENV).toBe("production");
  });

  it("names nothing that is never set in production, anywhere in its section", () => {
    const section = JSON.stringify(production);
    expect(productionSectionRefusals(config("edge"))).toEqual([]);
    expect(section).not.toMatch(/MASTER_SECRET|BOX_DEV_|"preview_urls"|"workers_dev"|\.staging\./);
  });

  it("keeps calls off: no switch, line, number or voice of staging's", () => {
    const names = Object.keys(production.vars ?? {});
    expect(names.filter((name) => /^CALLS?$|^CALL_|^TELNYX_|^REALTIME_/.test(name))).toEqual([]);
  });

  it("has every binding staging's has but the story pool's, each production's own", () => {
    const bindings = (environment: Environment): string[] =>
      Object.keys(environment)
        .filter((key) => !["name", "routes", "vars", "preview_urls", "triggers"].includes(key))
        .sort();
    expect(bindings(production)).toEqual(bindings(edgeSection("staging-keyrelease")));
    expect(production.analytics_engine_datasets).toEqual([{ binding: "COUNTS", dataset: "sylo_counts" }]);
    const limits = (environment: Environment) => (environment.ratelimits as { name: string; namespace_id: string }[]).map((limit) => limit.namespace_id);
    expect(limits(production).filter((id) => limits(staging).includes(id))).toEqual([]);
    for (const key of ["images", "worker_loaders", "ai", "containers"]) {
      expect(production[key], key).toEqual(staging[key]);
    }
  });

  // What staging's section sets and production's doesn't, each for a reason this list keeps in view: a var added to staging alone shows up here.
  it("differs from staging's vars only where this list says", () => {
    const only = (from: Environment, other: Environment): string[] =>
      Object.keys(from.vars ?? {}).filter((name) => !(name in (other.vars ?? {})) && !OPTIONAL_VARS.includes(name));
    const listed = only(staging, production).filter((name) => !/^COMPOSIO_(?:AUTH|SCOPES)_|^CALLS?$|^CALL_|^TELNYX_/.test(name));
    expect(listed.sort()).toEqual(
      [
        // Staging's trace read hash (production's is a Worker secret), its own provider client and the providers it tries with live keys.
        "DEBUG_READ_HASH",
        "NOTION_CLIENT_ID",
        "MODEL_OWN_PROVIDERS",
        // The Composio catalogue's sign-in kinds: staging and dev only, none in production.
        "COMPOSIO_CATALOGUE",
        // The schemes of staging's other phone builds, which a native return may be in: production has the app alone, so it lists none.
        "CONNECT_RETURN_SCHEMES",
        // One-time moves of data production never had.
        "GUIDE_MIGRATE",
        "NAMES_MIGRATE",
        // The uncensored mode's model and accounts: staging and dev only, production refuses the mode.
        "UNCENSORED_DEV_ACCOUNTS",
        "UNCENSORED_MODEL_ID",
      ].sort(),
    );
    expect(only(production, staging)).toEqual([]);
  });
});

// Diagnostic traces (client protocol, rule 650): production may list its internal accounts who agreed, with a trace key of its own. The account
// list and the read hash are Worker secrets there, never written in the repository; the trace key's public half may be written, and is never
// another environment's.
describe("diagnostic traces in the edge's production section", () => {
  // biome-ignore lint/security/noSecrets: staging's trace key's public half, written in staging's section, not a secret
  const stagingRecipient = "juPj0kiV6wE04JOlh9uXzXV7j7tKk0qk_RHIWmeulQQ";
  const ownRecipient = "P".repeat(43);

  /** The edge's config with these vars written into one environment's section. */
  function edgeWith(name: string, vars: Record<string, string>): Config {
    const whole = config("edge");
    const section = edgeSection(name);
    return { ...whole, env: { ...whole.env, [name]: { ...section, vars: { ...section.vars, ...vars } } } };
  }

  // Breaks if the three trace settings are put back on the never list, which would keep production from listing anyone.
  it("are no longer on the list of what production never carries, and the rest of that list stays", () => {
    expect(NEVER_IN_PRODUCTION.filter((name) => name.startsWith("DEBUG_"))).toEqual([]);
    expect(NEVER_IN_PRODUCTION).toEqual(expect.arrayContaining(["DEV_TOKENS", "CALL_TEST_ACCOUNTS", "BOX_DEV_SECRET", "KEYRELEASE_SERVICE_KEY"]));
  });

  // Breaks if the guard stops refusing the account list or the read hash written in the repository: account ids and the hash are secrets.
  it("refuse DEBUG_ACCOUNTS or DEBUG_READ_HASH written in production's section, as they are Worker secrets there", () => {
    expect(productionSectionRefusals(edgeWith("production", { DEBUG_ACCOUNTS: "acct-a" }))).toEqual(["DEBUG_ACCOUNTS"]);
    expect(productionSectionRefusals(edgeWith("production", { DEBUG_READ_HASH: "h".repeat(43) }))).toEqual(["DEBUG_READ_HASH"]);
  });

  // Breaks if production may reuse staging's trace key, so whoever holds staging's key file could open production's traces.
  it("refuse a production recipient that is staging's, however it is spaced", () => {
    expect(productionSectionRefusals(edgeWith("production", { DEBUG_TEAM_RECIPIENT: stagingRecipient }))).toEqual([
      "DEBUG_TEAM_RECIPIENT of another environment",
    ]);
    expect(productionSectionRefusals(edgeWith("production", { DEBUG_TEAM_RECIPIENT: ` ${stagingRecipient}\n` }))).toEqual([
      "DEBUG_TEAM_RECIPIENT of another environment",
    ]);
  });

  // Breaks if the edge's copy of staging's trace key drifts from staging's sections: production would then seal to staging's key unrefused.
  it("hold the edge's copy of staging's trace key equal to what staging's sections write", () => {
    const source = readFileSync(join(APPS, "edge", "src", "debug-traces.ts"), "utf8");
    const copy = source.match(/^export const STAGING_TRACE_RECIPIENT = "([A-Za-z0-9_-]{43})";$/m)?.[1];
    expect(copy).toBe(stagingRecipient);
    expect([edgeSection("staging").vars?.DEBUG_TEAM_RECIPIENT, edgeSection("staging-keyrelease").vars?.DEBUG_TEAM_RECIPIENT]).toEqual([copy, copy]);
  });

  // Breaks if the recipient stays banned in production: then no internal account could ever be traced there.
  it("take a recipient of production's own", () => {
    expect(productionSectionRefusals(edgeWith("production", { DEBUG_TEAM_RECIPIENT: ownRecipient }))).toEqual([]);
  });

  // Breaks if the guard reaches past production: staging and local keep their own trace settings as they are.
  it("bind production's section alone", () => {
    expect(productionSectionRefusals(edgeWith("staging", { DEBUG_ACCOUNTS: "acct-a", DEBUG_TEAM_RECIPIENT: "S".repeat(43) }))).toEqual([]);
  });
});
