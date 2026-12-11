import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_LINK_HOST, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

// The link host each environment's pairing links use (pairing code spec, rules 8 and 12): the link Worker serves it on that environment's
// custom domain alone, and each kind of phone build claims its own environment's host and no other, for the app the Worker's files name.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

type Route = { readonly pattern: string; readonly custom_domain?: boolean };
type Environment = Record<string, unknown> & { readonly name?: string; readonly routes?: readonly Route[] };
type WranglerConfig = Environment & { readonly env?: Readonly<Record<string, Environment>> };
type IntentFilter = { readonly action: string; readonly autoVerify?: boolean; readonly data?: unknown; readonly category?: unknown };
type ExpoConfig = {
  readonly ios?: { readonly associatedDomains?: readonly string[] };
  readonly android?: { readonly intentFilters?: readonly IntentFilter[] };
};
type AppConfigModule = {
  readonly LINK_HOSTS: { readonly staging: string; readonly production: string };
  readonly default: (context: { config: Record<string, unknown> }) => ExpoConfig;
};

function wranglerConfig(path: string): WranglerConfig {
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(join(ROOT, path), "utf8"));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return parsed.config as WranglerConfig;
}

const link = wranglerConfig("apps/link/wrangler.jsonc");
const app = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as AppConfigModule;
const { APP_ID } = (await import(new URL("../../apps/link/src/config.ts", import.meta.url).href)) as { readonly APP_ID: string };
const appJson = JSON.parse(readFileSync(join(ROOT, "apps/app/app.json"), "utf8")) as {
  readonly expo: { readonly ios: { readonly bundleIdentifier: string }; readonly android: { readonly package: string } };
};

describe("the link Worker's config", () => {
  // The page-view counter (apps/link/src/views.ts) every environment repeats with its own dataset: bindings are not inherited.
  const counter = (dataset: string) => ({
    durable_objects: { bindings: [{ name: "DAY_SALT", class_name: "DaySalt" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["DaySalt"] }],
    analytics_engine_datasets: [{ binding: "VIEWS", dataset }],
  });
  const staging = { name: "sylo-cloud-link-staging", routes: [{ pattern: app.LINK_HOSTS.staging, custom_domain: true }], ...counter("sylo_views_staging") };
  const production = { name: "sylo-cloud-link", routes: [{ pattern: app.LINK_HOSTS.production, custom_domain: true }], ...counter("sylo_views") };
  const bucket = (name: string) => [{ binding: "DESKTOP_DOWNLOADS", bucket_name: name }];

  it("serves each environment on its own link host, with no workers.dev or preview address", () => {
    expect([link.workers_dev, link.preview_urls, link.routes]).toEqual([false, false, undefined]);
    expect(Object.keys(link.env ?? {})).toEqual(["staging", "staging-downloads", "production", "production-downloads"]);
    expect(link.env?.staging).toEqual(staging);
    expect(link.env?.production).toEqual(production);
  });

  // The deploy takes an environment's twin once its bucket exists (deploy.yml, LINK_DOWNLOADS): the same Worker on the same host, plus the
  // bucket it reads its desktop releases from. Neither names a route of the public site: a deploy naming one another Worker holds is refused,
  // so what of `sylo.im` reaches a link Worker is a route made on the zone, by hand.
  it("has a twin of each environment with that environment's desktop bucket, which differs from it in nothing else", () => {
    expect(link.env?.["staging-downloads"]).toEqual({ ...staging, r2_buckets: bucket("sylo-desktop-staging") });
    expect(link.env?.["production-downloads"]).toEqual({ ...production, r2_buckets: bucket("sylo-desktop") });
    for (const [name, environment] of Object.entries(link.env ?? {})) {
      expect(
        environment.routes?.map((route) => Object.keys(route).sort()),
        name,
      ).toEqual([["custom_domain", "pattern"]]);
      expect(environment.routes?.[0]?.custom_domain, name).toBe(true);
    }
  });

  it("logs only what its code writes, with no invocation lines, which would hold each request's address and headers, and no query", () => {
    expect(link.observability).toEqual({ enabled: true, redact_query_string: true, logs: { invocation_logs: false } });
  });

  it("binds only a bucket and the page-view counter of its own, and holds no value in the repository: the deploy passes each environment's configuration", () => {
    const bindings = ["vars", "kv_namespaces", "services", "d1_databases", "tail_consumers"];
    for (const environment of [link, ...Object.values(link.env ?? {})]) {
      for (const key of bindings) {
        expect(environment[key], key).toBeUndefined();
      }
    }
    // Staging's environments write the staging dataset and production's the production one, so a staging view never lands among real ones.
    expect(Object.entries(link.env ?? {}).map(([name, environment]) => [name, environment.analytics_engine_datasets])).toEqual([
      ["staging", [{ binding: "VIEWS", dataset: "sylo_views_staging" }]],
      ["staging-downloads", [{ binding: "VIEWS", dataset: "sylo_views_staging" }]],
      ["production", [{ binding: "VIEWS", dataset: "sylo_views" }]],
      ["production-downloads", [{ binding: "VIEWS", dataset: "sylo_views" }]],
    ]);
    // Locally and in the tests, a bucket wrangler simulates: no deployed environment inherits it.
    expect(link.r2_buckets).toEqual(bucket("sylo-desktop-local"));
  });

  it("names the app the phone builds are: one id on both platforms", () => {
    expect([appJson.expo.ios.bundleIdentifier, appJson.expo.android.package]).toEqual([APP_ID, APP_ID]);
  });
});

describe("the links a phone build claims", () => {
  const profile = process.env.SYLO_APP_PROFILE;
  const variant = process.env.SYLO_APP_VARIANT;
  afterEach(() => {
    if (profile === undefined) {
      delete process.env.SYLO_APP_PROFILE;
    } else {
      process.env.SYLO_APP_PROFILE = profile;
    }
    if (variant === undefined) {
      delete process.env.SYLO_APP_VARIANT;
    } else {
      process.env.SYLO_APP_VARIANT = variant;
    }
  });

  function claimed(
    name: string | undefined,
    appVariant?: string,
  ): { readonly ios: readonly string[] | undefined; readonly android: readonly IntentFilter[] | undefined } {
    if (name === undefined) {
      delete process.env.SYLO_APP_PROFILE;
    } else {
      process.env.SYLO_APP_PROFILE = name;
    }
    if (appVariant === undefined) {
      delete process.env.SYLO_APP_VARIANT;
    } else {
      process.env.SYLO_APP_VARIANT = appVariant;
    }
    const config = app.default({ config: { ...appJson.expo } });
    return { ios: config.ios?.associatedDomains, android: config.android?.intentFilters };
  }

  // One filter for the pairing link and the two invite links (the people spec, rule 21): Android takes every path its data elements name.
  const filterFor = (host: string): IntentFilter => ({
    action: "VIEW",
    autoVerify: true,
    data: ["/p", "/i", "/g"].map((path) => ({ scheme: "https", host, path })),
    category: ["BROWSABLE", "DEFAULT"],
  });

  it("are its own environment's host alone: staging's for a staging build, as internal, TestFlight, Play and review builds all are", () => {
    expect(claimed("staging")).toEqual({ ios: [`applinks:${app.LINK_HOSTS.staging}`], android: [filterFor(app.LINK_HOSTS.staging)] });
    expect(claimed("production")).toEqual({ ios: [`applinks:${app.LINK_HOSTS.production}`], android: [filterFor(app.LINK_HOSTS.production)] });
  });

  // Sylo Dev (its own package and bundle id) is built with no profile and talks to staging: the link Worker names it beside the app on staging's host.
  it("are staging's host for Sylo Dev, which has no profile, so its own pairing links open it", () => {
    expect(claimed(undefined, "dev")).toEqual({ ios: [`applinks:${app.LINK_HOSTS.staging}`], android: [filterFor(app.LINK_HOSTS.staging)] });
    expect(claimed("production", "dev").ios).toEqual([`applinks:${app.LINK_HOSTS.production}`]);
  });

  it("are none for a local build, which has no link host, nor for a profile the config doesn't know", () => {
    expect(claimed(undefined)).toEqual({ ios: undefined, android: undefined });
    expect(claimed("review")).toEqual({ ios: undefined, android: undefined });
  });

  it("are the hosts the pairing code spec names", () => {
    expect(app.LINK_HOSTS).toEqual({ staging: STAGING_LINK_HOST, production: PRODUCTION_LINK_HOST });
  });

  it("are the pairing link and the invite links on Android, by their exact paths, with no prefix or pattern that would take another path", () => {
    const filter = claimed("staging").android?.[0];
    const data = (filter?.data ?? []) as readonly Record<string, string>[];
    expect(data.map((entry) => entry.path)).toEqual(["/p", "/i", "/g"]);
    for (const entry of data) {
      expect(Object.keys(entry).sort()).toEqual(["host", "path", "scheme"]);
    }
  });

  // Apple's file reaches every installed build at once, so it names the invite paths only once the build that handles them is the oldest a
  // store offers (multiplayer phase 0, PR 22); until then an iPhone opens the invite page, which asks the person to open the link again.
  it("leave iOS's paths to the link host's Apple file, which names the pairing link alone for now", async () => {
    const { appleAppSiteAssociation } = (await import(new URL("../../apps/link/src/files.ts", import.meta.url).href)) as {
      readonly appleAppSiteAssociation: (team: string, appIds: readonly string[]) => string;
    };
    const file = JSON.parse(appleAppSiteAssociation("A1B2C3D4E5", ["im.sylo.app"])) as { applinks: { details: { components: { "/": string }[] }[] } };
    expect(file.applinks.details.flatMap((detail) => detail.components.map((component) => component["/"]))).toEqual(["/p"]);
  });
});
