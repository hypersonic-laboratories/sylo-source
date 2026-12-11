// A hidden flag or action: parsed as any is, but in no manual, usage line, tool schema or namespace page. A flag may be a switch, a text or a number; an action
// hides from the namespace's page and the typed tools, and its own manual still prints.
import { describe, expect, test } from "vitest";
import { actionDefinitionSchema, flagDefinitionSchema, isHidden, listedActions, shownFlags } from "./definition.ts";
import { flagJsonSchema } from "./flag-schema.ts";
import { readFlags } from "./flags.ts";
import { actionHelp, help, usageLine } from "./help.ts";
import { browserCommandLine } from "./namespaces/catalog.ts";
import { tokenize } from "./parse.ts";

describe("a hidden flag", () => {
  test("is allowed on a switch, a text and a number, and only as true", () => {
    for (const flag of [
      { name: "a", type: "boolean", description: "A.", hidden: true },
      { name: "a", type: "string", description: "A.", hidden: true, maxLength: 20, maxItems: 4 },
      { name: "a", type: "integer", description: "A.", hidden: true, min: 0, max: 5 },
    ]) {
      expect(flagDefinitionSchema.safeParse(flag).success, flag.type).toBe(true);
      expect(isHidden(flagDefinitionSchema.parse(flag)), flag.type).toBe(true);
      expect(flagDefinitionSchema.safeParse({ ...flag, hidden: false }).success, `${flag.type} false`).toBe(false);
    }
    expect(isHidden(flagDefinitionSchema.parse({ name: "a", type: "string", description: "A." }))).toBe(false);
  });
});

describe("a hidden value flag of sylo browser observe", () => {
  const line = browserCommandLine();
  const observe = line.catalog.actions.find((each) => each.action === "observe");

  test("is read as any flag is, and shown nowhere", () => {
    if (observe === undefined) {
      throw new Error("no observe");
    }
    const tokens = tokenize('--find "a" --section "Team members"');
    const read = tokens.ok ? readFlags(observe, tokens.words) : undefined;
    expect(read?.ok && read.values).toMatchObject({ find: "a", section: "Team members" });
    const shown = ["find", "ref", "from", "outline", "links"];
    expect(shownFlags(observe).map((flag) => flag.name)).toEqual(shown);
    expect(usageLine(observe)).toBe("sylo browser observe [--find <text>] [--ref <text>] [--from <n>] [--outline] [--links]");
    expect(actionHelp(observe)).not.toContain("section");
    expect(Object.keys((flagJsonSchema(observe).properties ?? {}) as object)).toEqual(shown);
  });
});

describe("a hidden action", () => {
  test("is left out of a namespace's page but not of the catalogue, and its manual prints", () => {
    const { catalog } = browserCommandLine();
    const all = catalog.actions.filter((each) => each.namespace === "browser");
    expect(all.some((each) => each.action === "extract")).toBe(true);
    expect(listedActions(all).some((each) => each.action === "extract")).toBe(false);
    expect(listedActions(all)).toHaveLength(all.length - 1);
    const page = help(catalog, ["browser"]);
    expect(page.ok && page.text).not.toContain("extract");
    expect(page.ok && page.text).toContain("observe [read]");
    expect(help(catalog, ["browser", "extract"]).ok).toBe(true);
  });

  test("is a flag of the definition's schema as true alone", () => {
    const base = { namespace: "x", action: "y", summary: "S.", gate: "read", output: { maxChars: 10 }, examples: [{ command: "sylo x y", description: "D." }] };
    expect(actionDefinitionSchema.safeParse({ ...base, hidden: true }).success).toBe(true);
    expect(actionDefinitionSchema.safeParse({ ...base, hidden: false }).success).toBe(false);
    expect(actionDefinitionSchema.safeParse(base).success).toBe(true);
  });
});
