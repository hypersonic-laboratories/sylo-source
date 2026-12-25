// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.
import { readFileSync } from "node:fs";
import { ONBOARDING_MINOR } from "@sylo/protocol/client/frames";
import { findUiBlocks, normalizeUiBlock, UI_LIMITS, uiActions, uiComponents, validateUiBlock } from "@sylo/protocol/client/ui";
import { describe, expect, test } from "vitest";
import {
  PLAN_INPUT_HELP,
  UI_COMPONENT_EXAMPLES,
  UI_COMPONENT_NAMES,
  UI_GLANCE_EXAMPLE,
  UI_PAGE_EXAMPLES,
  UI_PAGE_MAX_CHARS,
  UI_SHOW_COMPONENTS,
  uiComponentPage,
  uiGlance,
  uiPage,
} from "../ui-page.ts";
import { session } from "./session.fixture.ts";
import { UI, uiShow } from "./ui.ts";

const codePoints = (text: string): number => Array.from(text).length;

/** A block reads cleanly when a client draws all of it and the loop's repair keeps it exactly as written. */
function readsCleanly(body: string): boolean {
  const reading = validateUiBlock(body);
  const normalized = normalizeUiBlock(body);
  return reading.kind === "ui" && normalized.kind === "block" && normalized.body === body && !JSON.stringify(reading.root).includes('"Text"');
}

describe("sylo ui ask is findable", () => {
  test("the namespace line the model reads names the card for location and notifications", () => {
    expect(UI.definition.summary).toMatch(/Turn on location or notifications.*ask --for/);
  });
});

describe("sylo ui", () => {
  test("offers each component a root may hold, from the parser's catalogue", () => {
    expect(UI_COMPONENT_NAMES).toEqual([
      "table",
      "options",
      "place",
      "flight",
      "map",
      "fares",
      "stays",
      "checklist",
      "timeline",
      "stats",
      "chart",
      "link",
      "buttons",
      "quote",
    ]);
    const standing = uiComponents
      .filter(
        (entry) =>
          entry.within === undefined && entry.name !== "Stack" && entry.minor !== ONBOARDING_MINOR && entry.name !== "Brief" && entry.name !== "HeadsUp",
      )
      .map((entry) => entry.name.toLowerCase());
    expect(UI_COMPONENT_NAMES).toEqual(standing);
    // The two cards the device draws in its own words are not offered here (rules 291 and 292).
    expect(UI_COMPONENT_NAMES).not.toContain("connect");
    expect(UI_COMPONENT_NAMES).not.toContain("import");
    // Brief is written by code from a forecast, never by the model's own block
    expect(UI_COMPONENT_NAMES).not.toContain("brief");
    // HeadsUp is composed by code from what is new, never by the model's own block
    expect(UI_COMPONENT_NAMES).not.toContain("headsup");
  });

  test("prints every signature and action the parser takes, so the page can't drift from it", () => {
    const page = uiPage();
    for (const entry of uiComponents.filter(
      (each) => each.within === undefined && each.name !== "Stack" && each.minor !== ONBOARDING_MINOR && each.cap === undefined,
    )) {
      expect(page, entry.name).toContain(entry.signature);
    }
    expect(page).toContain(uiComponents.find((entry) => entry.name === "Map")?.signature ?? "missing");
    for (const action of uiActions) {
      expect(page, action.name).toContain(action.signature);
    }
    expect(page).toContain("@Reply(label) only with its own label");
    expect(page).toContain(`Table ${UI_LIMITS.tableColumns}×${UI_LIMITS.tableRows}`);
    expect(page).toContain("A tap never approves or pays.");
  });

  test("stays the size the prompt budget was planned with", () => {
    expect(codePoints(uiPage())).toBeLessThanOrEqual(UI_PAGE_MAX_CHARS);
    for (const name of UI_COMPONENT_NAMES) {
      expect(codePoints(uiComponentPage(name)), name).toBeLessThanOrEqual(UI_PAGE_MAX_CHARS);
    }
  });

  test("teaches Map: its page and its example read cleanly", () => {
    const page = uiPage();
    expect(page).toContain("no coordinates");
    const blocks = findUiBlocks(page).map((block) => block.body);
    expect(blocks).toHaveLength(3);
    expect(blocks.slice(0, 2)).toEqual(UI_PAGE_EXAMPLES);
    expect(readsCleanly(blocks[2] ?? ""), blocks[2]).toBe(true);
    // the example carries null skips, and no coordinate: code places the pins
    expect(blocks[2]).toContain("null,");
    expect(blocks[2]).not.toMatch(/\[\s*-?\d+\.\d+\s*,/u);
  });

  test("--component map asks for each spot's full address with its city and the anchor whenever the person named one: a street line or a neighbourhood alone gets no pin", () => {
    const page = uiComponentPage("map");
    expect(page).toMatch(/full address: number, street and city/u);
    expect(page).toContain("never a neighbourhood or a street alone");
    expect(page).toMatch(/Anchor is what they are near, its name and its full address, whenever the person named/u);
    // every address the page writes out names its city
    for (const address of page.match(/"\d+ [^"]+"/gu) ?? []) {
      expect(address, address).toMatch(/, [A-Z][a-z]/u);
    }
  });

  test("shows two examples, each a block that reads cleanly", () => {
    expect(UI_PAGE_EXAMPLES).toHaveLength(2);
    const blocks = findUiBlocks(uiPage());
    expect(blocks.slice(0, 2).map((block) => block.body)).toEqual(UI_PAGE_EXAMPLES);
    for (const example of UI_PAGE_EXAMPLES) {
      expect(readsCleanly(example), example).toBe(true);
    }
  });

  test("the glance is one block that reads cleanly and the forms of the components a reply most often needs, from the catalogue", () => {
    const glance = uiGlance();
    expect(findUiBlocks(glance).map((block) => block.body)).toEqual([UI_GLANCE_EXAMPLE]);
    expect(readsCleanly(UI_GLANCE_EXAMPLE)).toBe(true);
    for (const name of ["Options", "Checklist", "Timeline", "Stats", "Chart", "Buttons"]) {
      expect(glance, name).toContain(uiComponents.find((entry) => entry.name === name)?.signature ?? "missing");
    }
    expect(glance).toContain("sylo ui show");
    expect(codePoints(glance)).toBeLessThanOrEqual(600);
  });

  test("gives each component an example that reads cleanly under a root", () => {
    for (const name of UI_COMPONENT_NAMES) {
      const page = uiComponentPage(name);
      const [block] = findUiBlocks(page);
      expect(block?.body.split("\n")[0], name).toBe("root = Stack([a])");
      expect(readsCleanly(block?.body ?? ""), name).toBe(true);
    }
    expect(Object.keys(UI_COMPONENT_EXAMPLES).map((name) => name.toLowerCase())).toEqual(UI_COMPONENT_NAMES);
  });

  test("--component also takes plan, which prints the input of a plan page and asks for a sylo-plan fence, and is no component of the catalogue", async () => {
    expect(UI_SHOW_COMPONENTS).toEqual([...UI_COMPONENT_NAMES, "plan"]);
    expect(UI_COMPONENT_NAMES).not.toContain("plan");
    const page = uiComponentPage("plan");
    expect(page).toContain("fenced block named sylo-plan");
    expect(page).toContain("code draws the page");
    expect(page).toContain(PLAN_INPUT_HELP);
    expect(PLAN_INPUT_HELP).toContain('{"key","text","src"}');
    expect(PLAN_INPUT_HELP).not.toContain('"line"');
    expect(page).not.toContain("\u2014");
    expect(codePoints(page)).toBeLessThanOrEqual(UI_PAGE_MAX_CHARS);
    // the page is not a block: the model writes the input, so it holds no sylo-ui fence of its own
    expect(findUiBlocks(page)).toEqual([]);
    expect(await session().run("sylo ui show --component plan")).toBe(page);
    // the whole page and every other component are as they were
    expect(uiPage()).not.toContain("sylo-plan");
  });

  test("prints a component's items and limits with --component", () => {
    expect(uiComponentPage("timeline")).toContain("Step(when, title, detail?): One point in a timeline.");
    expect(uiComponentPage("table")).toContain("1 to 6 columns, 1 to 12 rows below the header");
    expect(() => uiComponentPage("stack")).toThrow();
  });

  test("runs as a read action: the page, one component, and a refusal for a name it doesn't know", async () => {
    const run = session();
    expect(await run.run("sylo ui show")).toBe(uiPage());
    expect(await run.run("sylo ui show --component options")).toBe(uiComponentPage("options"));
    expect(await run.run("sylo ui show --component stack")).toMatch(/^error invalid_flag_value:/);
  });

  test("ask hands the model a PermissionAsk block that reads cleanly, and refuses what it doesn't know", async () => {
    const run = session();
    for (const what of ["location", "notifications"]) {
      const out = await run.run(`sylo ui ask --for ${what}`);
      const block = findUiBlocks(out)[0]?.body ?? "";
      expect(block).toBe(`root = Stack([c])\nc = PermissionAsk("${what}")`);
      expect(readsCleanly(block)).toBe(true);
      expect(out).toContain("so your line and the card do the whole job");
      expect(out.length).toBeLessThanOrEqual(600);
    }
    expect(await run.run("sylo ui ask --for camera")).toMatch(/^error invalid_flag_value:/);
    expect(readsCleanly('root = Stack([c])\nc = PermissionAsk("camera")')).toBe(false);
  });

  test("defines its action exactly as the commands spec's vector does", () => {
    const vectors = JSON.parse(readFileSync(new URL("../../../../docs/specs/commands/v1.vectors.json", import.meta.url), "utf8")) as {
      readonly version: string;
      readonly cases: readonly { readonly id: string; readonly inputs: { readonly definition?: unknown } }[];
    };
    expect(vectors.version).toBe("1.20");
    const vector = vectors.cases.find((each) => each.id === "describe-ui-show");
    expect(JSON.parse(JSON.stringify(uiShow.definition))).toEqual(vector?.inputs.definition);
  });
});
