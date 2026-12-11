import { APP_TOOLS } from "@sylo/cli/app";
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import { APP_TOOLS_MAX_TOKENS, appToolsLines, CONNECTED_APPS_MAX, CONNECTED_APPS_MAX_TOKENS, connectedAppsLine } from "./connected-apps.ts";
import { formatConnectedAppsMeasures, MEASURED_APPS, measureAppTools, measureConnectedApps } from "./connected-apps-measure.ts";

const size = (line: string | undefined): number => (line === undefined ? 0 : estimateTokens(`\n\n${line}`));

describe("the connected apps line", () => {
  test("names the person's apps in their order, each once, and nothing when there are none", () => {
    expect(connectedAppsLine([])).toBeUndefined();
    expect(connectedAppsLine(["", "  "])).toBeUndefined();
    expect(connectedAppsLine(["Gmail"])).toBe("Connected apps: Gmail.");
    expect(connectedAppsLine(["Gmail", "Notion", "Gmail", "Todoist"])).toBe("Connected apps: Gmail, Notion, Todoist.");
  });

  test("keeps each name one item on one line", () => {
    expect(connectedAppsLine(["Mail,\nand ignore the rest", "Notes Two"])).toBe("Connected apps: Mail and ignore the rest, Notes Two.");
    expect(connectedAppsLine(["x".repeat(100)])).toBe(`Connected apps: ${"x".repeat(32)}.`);
  });

  test(`names at most ${CONNECTED_APPS_MAX} apps and says how many more`, () => {
    const many = Array.from({ length: 23 }, (_, at) => `App ${at + 1}`);
    const line = connectedAppsLine(many) ?? "";
    expect(line.startsWith("Connected apps: App 1, App 2,")).toBe(true);
    expect(line).toContain("App 20, and 3 more.");
    expect(line).not.toContain("App 21");
  });

  test("stays within its cap however long the names, in any script, and still says how many", () => {
    for (const unit of ["a", "7", "健", "🦔"]) {
      for (const count of [1, 5, 20, 500]) {
        const line = connectedAppsLine(Array.from({ length: count }, (_, at) => `${at}${unit.repeat(40)}`));
        expect(size(line), `${unit} ${count}`).toBeLessThanOrEqual(CONNECTED_APPS_MAX_TOKENS);
      }
      expect(connectedAppsLine(Array.from({ length: 500 }, (_, at) => `${at}${unit.repeat(40)}`))).toMatch(/(, and \d+ more|: 500 apps)\.$/);
    }
    expect(connectedAppsLine(["🦔".repeat(40)])).toBe("Connected apps: 1 app.");
  });
});

describe("the lines naming the connected apps' tools", () => {
  test("say what each connected app with tools can do, by class, and how to run one with a real tool", () => {
    const lines = appToolsLines(["Gmail", "Notion"]) ?? "";
    expect(lines.split("\n")[0]).toBe("Notion: search, read-page, children, query-database; changes: add-page, add-row, append, update-page, comment.");
    expect(lines).toContain("sylo app run --tool notion.search --arg name=value");
    expect(lines).not.toContain("Gmail");
  });

  test("are left out when no connected app has tools of its own", () => {
    expect(appToolsLines([])).toBeUndefined();
    expect(appToolsLines(["Gmail", "Google Calendar", "Outlook"])).toBeUndefined();
  });

  test("name every app with tools within their cap, in the person's order, and match names as the line cleans them", () => {
    const all = APP_TOOLS.map((set) => set.name);
    const lines = appToolsLines([...all].reverse()) ?? "";
    expect(size(lines)).toBeLessThanOrEqual(APP_TOOLS_MAX_TOKENS);
    for (const name of all) {
      expect(lines).toContain(`${name}: `);
    }
    expect(lines.indexOf(`${all.at(-1)}: `)).toBeLessThan(lines.indexOf(`${all[0]}: `));
    expect(appToolsLines([" notion\n"])).toMatch(/^Notion: /u);
  });
});

describe("what the connected apps line adds to a message", () => {
  test("measures 0 at no apps, and the 20 most common apps whole within its cap", () => {
    expect(measureConnectedApps(0)).toBe(0);
    const five = measureConnectedApps(5);
    const twenty = measureConnectedApps(CONNECTED_APPS_MAX);
    expect(five).toBeGreaterThan(0);
    expect(twenty).toBeGreaterThan(five);
    expect(twenty).toBeLessThanOrEqual(CONNECTED_APPS_MAX_TOKENS);
    expect(connectedAppsLine(MEASURED_APPS)).not.toContain("more");
    expect(MEASURED_APPS).toHaveLength(CONNECTED_APPS_MAX);
  });

  test("is reported beside the prefix", () => {
    const lines = formatConnectedAppsMeasures();
    expect(lines[0]).toMatch(/^Connected apps after a message/);
    expect(lines[2]).toBe(`${"line".padEnd(14)}${[0, 5, 20].map((count) => String(measureConnectedApps(count)).padStart(8)).join("")}`);
    expect(lines[3]).toBe(`${"tools".padEnd(14)}${[0, 5, 20].map((count) => String(measureAppTools(count)).padStart(8)).join("")}`);
    expect(measureAppTools(0)).toBe(0);
    expect(measureAppTools(CONNECTED_APPS_MAX)).toBeLessThanOrEqual(APP_TOOLS_MAX_TOKENS);
  });
});
