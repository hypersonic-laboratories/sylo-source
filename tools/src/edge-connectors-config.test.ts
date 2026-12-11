// The backend of each connector's new connections, in the edge's config (connectors spec, rules 47 and 101): an unset `CONNECTOR_<ID>` means our own
// client wherever the entry has one, so every deployed environment names a backend for every connector, and production names `composio` until a
// connector's provider has reviewed our app, or `off` for one it doesn't offer. A connector that gains a `native` definition then changes nothing
// there until its line does. Production's Composio auth configs are its own project's, one for every level a connector offers: never staging's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backendSettingName, backendsOf, chooseBackend, composioAuthSettingName, composioScopesSettingName } from "@sylo/connectors/entry";
import { CONNECTORS } from "@sylo/connectors/providers";
import { ENFORCED, levelScopes, scopeSetId } from "@sylo/connectors/scopes";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APPS = fileURLToPath(new URL("../../apps/", import.meta.url));

type Config = { readonly env?: Partial<Record<string, { readonly vars?: Record<string, unknown> }>> };

function edgeConfig(): Config {
  const path = join(APPS, "edge", "wrangler.jsonc");
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return parsed.config as Config;
}

describe("each deployed environment's connector backends", () => {
  const environments = edgeConfig().env ?? {};

  it.each(["staging", "staging-keyrelease"])("%s names a backend for every connector that has more than one, and one the entry has", (name) => {
    const vars = environments[name]?.vars ?? {};
    for (const entry of CONNECTORS.values()) {
      const setting = backendSettingName(entry.id);
      expect(backendsOf(entry), `${entry.id} has a backend`).not.toEqual([]);
      expect(typeof vars[setting] === "string" && backendsOf(entry).includes(vars[setting] as "native" | "composio"), `${name} ${setting}`).toBe(true);
    }
  });

  // The connectors production doesn't offer for now, each written as the rule's own `off`, never left unset (which would mean our own client): none today.
  const notOfferedInProduction: readonly string[] = [];

  it("production names a backend for every connector: Composio, or off for one it doesn't offer, and never our own client", () => {
    const vars = environments.production?.vars ?? {};
    for (const entry of CONNECTORS.values()) {
      const off = notOfferedInProduction.includes(entry.id);
      expect(vars[backendSettingName(entry.id)], entry.id).toBe(off ? "off" : "composio");
      expect(chooseBackend(backendsOf(entry), vars[backendSettingName(entry.id)] as string), entry.id).toBe(off ? "off" : "composio");
    }
    expect(notOfferedInProduction.filter((id) => !CONNECTORS.has(id))).toEqual([]);
  });

  it("production names an auth config for every level of each connector it offers, a held level's scope fingerprint, and nothing else of Composio's", () => {
    const vars = environments.production?.vars ?? {};
    const levels = [...CONNECTORS.values()]
      .filter((entry) => !notOfferedInProduction.includes(entry.id))
      .flatMap((entry) => (entry.composio?.levels ?? []).map((level) => ({ id: entry.id, level })));
    const held = levels.filter(({ id }) => ENFORCED.has(id));
    for (const { id, level } of levels) {
      expect(vars[composioAuthSettingName(id, level)], `${id} ${level}`).toMatch(/^ac_[A-Za-z0-9_-]{12}$/);
    }
    for (const { id, level } of held) {
      expect(vars[composioScopesSettingName(id, level)], `${id} ${level}`).toBe(scopeSetId(levelScopes(id, level) ?? []));
    }
    expect(held.length).toBeGreaterThan(0);
    const expected = [
      ...levels.map(({ id, level }) => composioAuthSettingName(id, level)),
      ...held.map(({ id, level }) => composioScopesSettingName(id, level)),
    ];
    expect(
      Object.keys(vars)
        .filter((name) => /^COMPOSIO_/.test(name))
        .sort(),
    ).toEqual([...expected].sort());
  });

  it("production carries no provider client and none of staging's auth configs or clients, which are another project's", () => {
    const vars = environments.production?.vars ?? {};
    expect(Object.keys(vars).filter((name) => /_CLIENT_ID$/.test(name))).toEqual([]);
    for (const name of ["staging", "staging-keyrelease"]) {
      const stagingIds = Object.entries(environments[name]?.vars ?? {})
        .filter(([key]) => /^COMPOSIO_AUTH_|_CLIENT_ID$/.test(key))
        .map(([, value]) => value);
      expect(stagingIds.length, name).toBeGreaterThan(0);
      expect(
        Object.values(vars).filter((value) => stagingIds.includes(value)),
        name,
      ).toEqual([]);
    }
  });

  it("a held level's scope fingerprint is the table's in every environment that sets one, so staging's and production's lines agree", () => {
    const levels = [...CONNECTORS.values()].flatMap((entry) => (entry.composio?.levels ?? []).map((level) => ({ id: entry.id, level })));
    const setting = Object.entries(environments).filter(([name, environment]) => {
      const held = levels.filter(({ id, level }) => environment?.vars?.[composioScopesSettingName(id, level)] !== undefined);
      for (const { id, level } of held) {
        expect(environment?.vars?.[composioScopesSettingName(id, level)], `${name} ${id} ${level}`).toBe(scopeSetId(levelScopes(id, level) ?? []));
      }
      return held.length > 0;
    });
    expect(setting.map(([name]) => name).sort()).toEqual(["production", "staging", "staging-keyrelease"]);
  });
});
