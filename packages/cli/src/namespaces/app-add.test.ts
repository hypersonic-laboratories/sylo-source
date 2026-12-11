// `sylo app add --app` (commands spec, rules 272 and 273): a Connect card is owed for an app of the Composio catalogue, only where the mode carries
// `catalogue-connect`, and never for one already connected or one that needs a key.
import { describe, expect, test } from "vitest";
import { CommandLine } from "../command-line.ts";
import type { CatalogueApp, ConnectedApp, Connectors } from "../context.ts";
import { syloNamespaces } from "./catalog.ts";
import { session } from "./session.fixture.ts";

const WITH = CommandLine.build(syloNamespaces({ testActions: true, caps: new Set(["catalogue-connect"]) }));

const ROWS: readonly CatalogueApp[] = [
  { id: "ramp-mcp", name: "Ramp", connectable: true },
  { id: "linear", name: "Linear", connectable: true },
  { id: "perplexityai", name: "Perplexity AI", connectable: false },
];

function connectors(connected: readonly ConnectedApp[] = []): Connectors {
  return {
    connection: async () => Promise.reject(new Error("none")),
    connected: async () => connected,
    catalogued: (words) => ROWS.filter((row) => row.name.toLowerCase().includes(words.toLowerCase())),
  };
}

describe("sylo app add --app", () => {
  test("owes the Connect card of the app named, by its connector id", async () => {
    const run = session({ commandLine: WITH, connectors: connectors() });
    const text = await run.run("sylo app add --app Ramp");
    expect(text).toContain("Connect Ramp");
    expect(run.manuals.owed()).toEqual(["ramp-mcp"]);
  });

  test("an app of a key or an app of ours owes no card and says so", async () => {
    const run = session({ commandLine: WITH, connectors: connectors() });
    expect(await run.run('sylo app add --app "Perplexity AI"')).toContain("can't be connected yet");
    expect(run.manuals.owed()).toEqual([]);
  });

  test("an unknown name is not_found and owes nothing", async () => {
    const run = session({ commandLine: WITH, connectors: connectors() });
    expect(await run.run("sylo app add --app Nonexistentapp")).toContain("not_found");
    expect(run.manuals.owed()).toEqual([]);
  });

  test("an app already connected owes no card", async () => {
    const run = session({
      commandLine: WITH,
      connectors: connectors([{ provider: "linear", level: "act" }]),
    });
    expect(await run.run("sylo app add --app Linear")).toContain("already connected");
    expect(run.manuals.owed()).toEqual([]);
  });

  test("the command is not offered without the capability", async () => {
    const run = session({ commandLine: CommandLine.build(syloNamespaces({ testActions: true })), connectors: connectors() });
    expect(await run.run("sylo app add --app Ramp")).not.toContain("Connect Ramp");
    expect(run.manuals.owed()).toEqual([]);
  });

  test("a search that finds the app on offer ends by naming it and the action, only where the mode carries the capability", async () => {
    const withIt = await session({ commandLine: WITH, connectors: connectors() }).run('sylo app search --query "Ramp"');
    expect(withIt).toContain("on offer: Ramp");
    expect(withIt).toContain("sylo app add --app");
    const without = await session({ commandLine: CommandLine.build(syloNamespaces({ testActions: true })), connectors: connectors() }).run(
      'sylo app search --query "Ramp"',
    );
    expect(without).not.toContain("on offer");
  });

  test("a search names no app that needs a key", async () => {
    const text = await session({ commandLine: WITH, connectors: connectors() }).run('sylo app search --query "Perplexity AI"');
    expect(text).not.toContain("on offer");
  });
});
