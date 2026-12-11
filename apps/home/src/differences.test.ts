// Every Cloudflare resource of the edge's Worker has a stated answer at a home, in the code and in the docs, so a new one can't leave a home silently without.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { experimental_readRawConfig } from "wrangler";
import { EDGE_CONFIG } from "./build.ts";
import { HOME_BINDINGS } from "./config.ts";
import { HOME_DIFFERENCES } from "./differences.ts";

const DOCS = new URL("../../../docs/architecture/home.md", import.meta.url);

/** The keys of a Worker's configuration that name no resource of its own: settings, addresses and how it's built. */
const NOT_RESOURCES = new Set([
  "name",
  "main",
  "account_id",
  "compatibility_date",
  "compatibility_flags",
  "workers_dev",
  "preview_urls",
  "route",
  "routes",
  "vars",
  "define",
  "alias",
  "rules",
  "build",
  "limits",
  "observability",
  "placement",
  "migrations",
  "upload_source_maps",
  "keep_vars",
  "logpush",
  "tail_consumers",
  "env",
  "version_metadata",
  "assets",
  "minify",
  "no_bundle",
  "find_additional_modules",
  "base_dir",
  "preserve_file_names",
  "tsconfig",
  "dev",
]);

type Section = Readonly<Record<string, unknown>>;

function record(value: unknown): Section | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Section) : undefined;
}

function named(value: unknown): string[] {
  const each = record(value);
  const name = each?.binding ?? each?.name;
  return typeof name === "string" ? [name] : [];
}

const filled = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/** The entries of a key that holds resources: a list of them, an object with `bindings`, or one on its own. */
function entries(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  const nested = record(value)?.bindings;
  return Array.isArray(nested) ? nested : [value];
}

/** What one section of the configuration has, by the name a Worker reads it under. Unknown keys count: a new kind of resource must not slip past. */
function resources(section: Section): string[] {
  return Object.entries(section).flatMap(([key, value]) => {
    if (NOT_RESOURCES.has(key)) {
      return [];
    }
    if (key === "containers") {
      return filled(value) ? ["containers"] : [];
    }
    if (key === "triggers") {
      return filled(record(value)?.crons) ? ["triggers.crons"] : [];
    }
    return entries(value).flatMap(named);
  });
}

function everyResource(): string[] {
  const { rawConfig } = experimental_readRawConfig({ config: EDGE_CONFIG });
  const sections = [rawConfig, ...Object.values(rawConfig.env ?? {})] as Section[];
  return [...new Set(sections.flatMap(resources))].sort();
}

describe("what a home answers for the cloud's resources", () => {
  it("reads the resources of the edge's configuration, in every environment", () => {
    const found = everyResource();
    for (const expected of ["SYLO", "IMAGES", "NEWS_POOL", "containers", "triggers.crons"]) {
      expect(found).toContain(expected);
    }
  });

  it("states an answer for each one, and for nothing that's gone", () => {
    expect(Object.keys(HOME_DIFFERENCES).sort(), "A resource in wrangler.jsonc needs a line in differences.ts saying what a home does instead.").toEqual(
      everyResource(),
    );
  });

  it("says a home has only what it binds", () => {
    const home = new Set<string>(HOME_BINDINGS);
    for (const [name, { home: answer }] of Object.entries(HOME_DIFFERENCES)) {
      expect(home.has(name), name).toBe(answer === "same");
    }
  });

  it("gives each its reason", () => {
    for (const [name, { why }] of Object.entries(HOME_DIFFERENCES)) {
      expect(why.length, name).toBeGreaterThan(10);
    }
  });

  it("carries each answer in the docs' table", () => {
    const docs = readFileSync(DOCS, "utf8");
    const [, section = ""] = docs.split("## How it differs from the cloud");
    const [table = ""] = section.split("\n## ");
    for (const [name, { home }] of Object.entries(HOME_DIFFERENCES)) {
      expect(table, `the docs' table has no row for ${name} as ${home}`).toMatch(new RegExp(`^\\| \`${name.replace(".", "\\.")}\` \\| ${home} \\|`, "m"));
    }
  });
});
