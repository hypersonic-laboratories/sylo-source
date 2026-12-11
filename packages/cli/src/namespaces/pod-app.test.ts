// The commands of an app installed from a bundle (docs/specs/bundle/v1.md, rules 34 to 38): one namespace per app from its actions, every one run through the host's one desk, an app's
// answer marking the work as having read outside content, and the two readers of `sylo bundle` that tell Sylo what it can do in which app.
import { describe, expect, test } from "vitest";
import type { CommandLine } from "../command-line.ts";
import type { SyloContext } from "../context.ts";
import { HUB_APPS_INDEX_TOKENS } from "../help.ts";
import type { InstalledPodApp, PodApps, PodBundles } from "../pod-bundles.ts";
import { ManualsRead } from "../run.ts";
import { fakeContext } from "../testing.ts";
import { syloCommandLine } from "./catalog.ts";
import { findApps, podAppNamespace, podAppsAddable } from "./pod-app.ts";

const HABITS: InstalledPodApp = {
  id: "habits",
  title: "Habit tracker",
  actions: [
    { name: "list", says: "Rows of a table, newest first.", kind: "read", from: "table", flags: [{ name: "table", about: "The table.", required: true }] },
    {
      name: "add",
      says: "Adds a row to a table.",
      kind: "write",
      from: "table",
      flags: [
        { name: "table", about: "The table.", required: true },
        { name: "row", about: "The row as JSON.", required: true },
      ],
    },
    { name: "refresh", says: "Recount the streaks.", kind: "write", from: "custom", flags: [] },
    { name: "summary", says: "The window in short.", kind: "read", from: "custom", flags: [] },
  ],
};
const NOTES: InstalledPodApp = {
  id: "journal-lite",
  title: "Journal",
  actions: [{ name: "search", says: "Rows whose text holds the words.", kind: "read", from: "table", flags: [] }],
};

function world(apps: readonly InstalledPodApp[] = [HABITS, NOTES], stance?: "own" | "started" | "none", answer = '{"ok":true}') {
  const ran: string[] = [];
  const outside = { count: 0 };
  const podApps: PodApps = {
    apps: () => apps,
    call: async (app, action, args) => {
      ran.push(`${app} ${action} ${JSON.stringify(args)}`);
      return answer;
    },
  };
  const ctx: SyloContext = {
    ...fakeContext().ctx,
    podApps,
    ...(stance === undefined ? {} : { bundles: { stance: () => stance } as unknown as PodBundles }),
    outsideRead: () => {
      outside.count += 1;
    },
  };
  const line: CommandLine<SyloContext> = syloCommandLine({ testActions: false, bundles: true, apps: apps.map((app) => app.id) }, podAppsAddable(apps));
  const manuals = new ManualsRead();
  let n = 0;
  return { ran, outside, line, run: (command: string) => line.execute(command, { ctx, manuals, signal: new AbortController().signal, key: `run:1:${++n}` }) };
}

describe("an app's namespace", () => {
  test("cuts a declared action's long answer itself with the fixed partial-answer line, and a table's list keeps the generic cut", async () => {
    const long = "x".repeat(20_000);
    const declared = await world(undefined, undefined, long).run("sylo habits summary");
    expect(declared.error).toBeUndefined();
    expect(Array.from(declared.text).length).toBeLessThanOrEqual(4000);
    expect(declared.text).toContain(
      "[cut: the app answered 20000 characters; chat shows the first 3600. Say these figures are partial. Its read should answer a short summary (sylo bundle show --id habits).]",
    );
    expect(declared.text).not.toContain("showed 4000 of");
    const listed = await world(undefined, undefined, long).run("sylo habits list --table runs");
    expect(listed.text).toContain("[cut: showed 4000 of 20000 characters]");
    expect((await world(undefined, undefined, "short").run("sylo habits summary")).text).not.toContain("[cut");
  });

  test("has an action for each thing Sylo can do in the app, gated by what it does", () => {
    const names = podAppNamespace(HABITS).commands.map((command) => `${command.definition.action}:${command.definition.gate}`);
    expect(names).toEqual(["list:read", "add:write", "refresh:write", "summary:read"]);
  });

  test("is in the command line, with its id in the capped line of apps and nothing more in the index", () => {
    const { line } = world();
    expect(line.catalog.namespaces.map((namespace) => namespace.name)).toEqual(expect.arrayContaining(["habits", "journal-lite", "bundle"]));
    const index = line.index();
    expect(index).toContain("Their Hub apps: habits, journal-lite.");
    expect(index).not.toContain("Habit tracker");
    expect(line.index().length - syloCommandLine({ testActions: false, bundles: true }).index().length).toBeLessThan(HUB_APPS_INDEX_TOKENS * 6);
  });

  test("runs an action through the host's one desk with the flags as written, and marks what it read as outside", async () => {
    const w = world();
    await w.run("sylo help habits add");
    const answer = await w.run("sylo habits add --table runs --row '{\"km\":5}'");
    expect(answer.error).toBeUndefined();
    expect(answer.text).toContain('{"ok":true}');
    expect(w.ran).toEqual(['habits add {"table":"runs","row":"{\\"km\\":5}"}']);
    expect(w.outside.count).toBe(1);
  });

  test("a write runs at stance none too", async () => {
    const none = world([HABITS], "none");
    expect((await none.run('sylo habits add --table runs --row "{}"')).error).toBeUndefined();
    expect((await none.run("sylo habits refresh")).error).toBeUndefined();
    expect(none.ran).toEqual(['habits add {"table":"runs","row":"{}"}', "habits refresh {}"]);
  });

  test("answers that the app does not run here where the host has no desk", async () => {
    const ctx = fakeContext().ctx;
    const line = syloCommandLine({ testActions: false, bundles: true, apps: ["habits"] }, podAppsAddable([HABITS]));
    const answer = await line.execute("sylo habits list --table runs", {
      ctx,
      manuals: new ManualsRead(),
      signal: new AbortController().signal,
      key: "run:1:1",
    });
    expect(answer.error).toBe("unavailable");
  });
});

describe("sylo bundle actions and find", () => {
  test("actions lists an installed app's actions with their flags, and refuses an id that is not installed", async () => {
    const w = world();
    const shown = await w.run("sylo bundle actions --id habits");
    expect(shown.text).toContain("add (write): Adds a row to a table. Flags: --table --row.");
    expect(shown.text).toContain("refresh (write)");
    expect((await w.run("sylo bundle actions --id nope")).error).toBe("not_found");
  });

  test("find names the apps whose words match, best first", async () => {
    expect(findApps([HABITS, NOTES], "recount streaks", 5).map((app) => app.id)).toEqual(["habits"]);
    expect(findApps([HABITS, NOTES], "   ", 5)).toEqual([]);
    const w = world();
    expect((await w.run('sylo bundle find --words "search journal"')).text).toContain("journal-lite: Journal.");
    expect((await w.run('sylo bundle find --words "zzz"')).text).toContain("No installed app matches");
  });
});
