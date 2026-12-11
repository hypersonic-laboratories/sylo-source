import { describe, expect, test } from "vitest";
import { CATALOGUE, type CatalogueRow, catalogueId, catalogueRow, checkCatalogue, searchRows } from "./catalogue.ts";
import { connectorOf, entryFromMark, genericEntry, genericEntryFor, markOf } from "./catalogue-entry.ts";
import { checkConnector } from "./entry.ts";
import { CONNECTORS } from "./providers.ts";

const row = (slug: string) => {
  const found = CATALOGUE.find((each) => each.slug === slug);
  if (found === undefined) {
    throw new Error(`no row ${slug}`);
  }
  return found;
};

describe("the generic entry", () => {
  test("a managed row and an open row make entries of their own sign-in kind, with both levels and no tool of their own", () => {
    const linear = genericEntry(row("linear"));
    expect(linear).toMatchObject({ id: "linear", name: "Linear", serves: ["app"], generic: true });
    expect(linear?.composio).toMatchObject({ toolkit: "linear", auth: "managed", levels: ["read", "act"], via: { kind: "tools", tools: [] } });
    const ramp = genericEntry(row("ramp_mcp"));
    expect(ramp?.id).toBe("ramp-mcp");
    expect(ramp?.composio?.auth).toBe("open");
    expect(ramp?.composio?.version).toMatch(/^[0-9]{8}_[0-9]{2}$/);
  });

  test("a key row makes a key entry and a row that needs an app of ours makes none", () => {
    const key = CATALOGUE.find((each) => each.access === "k");
    const own = CATALOGUE.find((each) => each.access === "o");
    expect(key !== undefined && genericEntry(key)?.composio?.auth).toBe("key");
    expect(own !== undefined && genericEntry(own)).toBeUndefined();
  });

  test("every recorded row's entry passes check_connector, and the id is the slug with hyphens", () => {
    for (const each of CATALOGUE) {
      const entry = genericEntry(each);
      expect(entry === undefined, each.slug).toBe(each.access === "o");
      if (entry !== undefined) {
        expect(entry.id, each.slug).toBe(catalogueId(each.slug));
        expect(checkConnector(entry, []), each.slug).toEqual({ ok: true });
      }
    }
  });

  test("no row shadows a curated connector, takes custom connectors' prefix or repeats, and every row has a version", () => {
    const ids = CATALOGUE.map((each) => catalogueId(each.slug));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(CONNECTORS.has(id), id).toBe(false);
      expect(id.startsWith("x-"), id).toBe(false);
      expect(id.length).toBeGreaterThanOrEqual(2);
      expect(id.length).toBeLessThanOrEqual(32);
    }
    for (const each of CATALOGUE) {
      expect(each.version, each.slug).toMatch(/^[0-9]{8}_[0-9]{2}$/);
    }
  });

  test("check_catalogue accepts the recorded rows and refuses a curated id, custom's prefix, a repeat and a row with no version", () => {
    const curated = [...CONNECTORS.keys()];
    expect(checkCatalogue(CATALOGUE, curated)).toEqual({ ok: true });
    const base = row("linear");
    const refused = (rows: readonly CatalogueRow[]) => checkCatalogue(rows, curated);
    expect(refused([{ ...base, slug: "gmail" }])).toEqual({ ok: false, code: "invalid_catalogue" });
    expect(refused([{ ...base, slug: "x_mcp" }])).toEqual({ ok: false, code: "invalid_catalogue" });
    expect(refused([base, base])).toEqual({ ok: false, code: "invalid_catalogue" });
    expect(refused([{ ...base, version: "" }])).toEqual({ ok: false, code: "invalid_catalogue" });
  });

  test("the table wins: a curated id is its own entry, never a generic one", () => {
    expect(connectorOf("gmail")?.generic).toBeUndefined();
    expect(connectorOf("gmail")?.native).toBeDefined();
    expect(connectorOf("ramp-mcp")?.generic).toBe(true);
    expect(connectorOf("nothing-here")).toBeUndefined();
  });

  test("check_connector refuses a generic entry that is loosened: a tool, a missing level, another namespace, an own auth", () => {
    const base = genericEntryFor("ramp-mcp");
    expect(base).toBeDefined();
    const binding = base?.composio;
    const refused = (change: object) => checkConnector({ ...base, ...change }, []);
    expect(refused({ serves: ["mail"] })).toEqual({ ok: false, code: "invalid_connector" });
    expect(refused({ composio: { ...binding, auth: "own" } })).toEqual({ ok: false, code: "invalid_connector" });
    expect(refused({ composio: { ...binding, levels: ["read"] } })).toEqual({ ok: false, code: "invalid_connector" });
    expect(refused({ composio: { ...binding, levels: ["read", "draft", "act"] } })).toEqual({ ok: false, code: "invalid_connector" });
    expect(refused({ id: "x-ramp" })).toEqual({ ok: false, code: "invalid_connector" });
    expect(refused({ native: {} })).toEqual({ ok: false, code: "invalid_connector" });
    expect(checkConnector({ ...base, generic: undefined }, [])).toEqual({ ok: false, code: "invalid_connector" });
  });

  test("a curated entry still refuses an empty tools list and the new sign-in kinds", () => {
    const gmail = CONNECTORS.get("gmail");
    const binding = gmail?.composio;
    expect(binding).toBeDefined();
    expect(checkConnector({ ...gmail, composio: { ...binding, via: { kind: "tools", tools: [] } } }, ["gmail"])).toEqual({
      ok: false,
      code: "invalid_connector",
    });
    expect(checkConnector({ ...gmail, composio: { ...binding, auth: "open" } }, ["gmail"])).toEqual({ ok: false, code: "invalid_connector" });
  });
});

describe("a connection outlives its row", () => {
  const mark = { toolkit: "gone_app", version: "20250101_00", auth: "managed" } as const;

  test("with the row missing, the entry is rebuilt from the record's mark", () => {
    expect(catalogueRow("gone-app")).toBeUndefined();
    const entry = connectorOf("gone-app", { label: "Gone", ext: { catalogue: mark } });
    expect(entry?.composio).toMatchObject({ toolkit: "gone_app", version: "20250101_00", auth: "managed" });
    expect(entry?.name).toBe("Gone");
    expect(checkConnector(entry, [])).toEqual({ ok: true });
    expect(markOf(entryFromMark("gone-app", "Gone", mark))).toEqual(mark);
  });

  test("a record without a mark and without a row has no entry", () => {
    expect(connectorOf("gone-app", { label: "Gone" })).toBeUndefined();
  });

  test("with the row there, calls go at the current row's version", () => {
    const current = row("linear");
    const entry = connectorOf("linear", { label: "Linear", ext: { catalogue: { toolkit: "linear", version: "20200101_00", auth: "managed" } } });
    expect(entry?.composio?.version).toBe(current.version);
  });
});

describe("searching rows", () => {
  test("finds Ramp by name, names that start with the words first", () => {
    expect(searchRows("ramp")[0]?.slug).toBe("ramp_mcp");
    expect(searchRows("  ")).toEqual([]);
    expect(searchRows("zzzzqqq")).toEqual([]);
  });
});
