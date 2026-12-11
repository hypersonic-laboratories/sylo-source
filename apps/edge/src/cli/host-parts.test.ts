// A command line lists an action only where the context the same host builds has the part its handler needs: "listed implies present". The host's flags
// (`commandLineFor`'s options) and its parts (`doContext`'s) are two lists that have to agree, and a part spread past an object literal and dropped, or a flag
// set without its part, makes a command the model is shown that answers "not offered" (`sylo calc run` on a host with no sandbox). Table-driven over the
// catalogue: each flag's actions are what the line gains from it, and every action a flag gains is covered by a row, so a new one is too.

import { hubAppsAddable, type InstalledHubApp } from "@sylo/cli/hub-app";
import type { InstalledPodApp } from "@sylo/cli/pod-bundles";
import { fixedClock, memoryNotes, recordingCards } from "@sylo/cli/testing";
import type { KeepingRead } from "@sylo/loop/store";
import { appManifestSchema } from "@sylo/protocol/client/hub-app";
import { describe, expect, test } from "vitest";
import object from "../sylo.ts?raw";
import { type CommandLineOptions, commandLineFor } from "./catalog.ts";
import { type DoContextParts, doContext } from "./context.ts";

const neverSet = async (): Promise<KeepingRead> => ({ state: "default" });
const BASE: DoContextParts = { notesPages: undefined, keeping: neverSet, store: { notes: memoryNotes([]) }, cards: recordingCards(), clock: fixedClock(1) };

const HUB_APP: InstalledHubApp = {
  id: "a1",
  title: "Counter",
  manifest: appManifestSchema.parse({ manifest: 1, tools: [{ name: "count", says: "Counting", about: "Counts.", takes: [], output: 100 }], uses: [] }),
};

const POD_APP: InstalledPodApp = { id: "habits", title: "Habits", actions: [{ name: "refresh", says: "Recount the streaks.", kind: "write", flags: [] }] };

/** An optional part of the context, and the flags of `commandLineFor` that list the actions whose handlers need it. */
interface Row {
  readonly part: keyof DoContextParts & keyof ReturnType<typeof doContext>;
  readonly flags: Partial<CommandLineOptions>;
}

// Every flag of `commandLineFor` is either a row below (it lists actions whose handlers need an optional part) or says why it is not. A new flag is a type error here
// until it is placed, and one placed as a row is held to its part below.
const FLAGS: { readonly [K in keyof CommandLineOptions]-?: "row" | "no actions" | "no optional part" } = {
  hands: "row",
  apps: "row",
  hubApps: "row",
  hubAway: "no actions",
  sandbox: "row",
  callsSoon: "no optional part",
  ledger: "row",
  bundles: "row",
  chats: "no optional part",
  // No capability lists an action yet; the one that does becomes a row, with the places or flights part its handler needs.
  caps: "no actions",
  profiles: "row",
  coreMemory: "row",
  learnedSkills: "row",
  recallChecks: "no optional part",
  podApps: "row",
  homeEnvironment: "no actions",
  hq: "row",
  inBrowser: "row",
};

// Every way a host's flags list more of the catalogue.
const ROWS: Readonly<Record<string, Row>> = {
  sandbox: { part: "sandbox", flags: { hands: false, sandbox: true } },
  ledger: { part: "ledger", flags: { hands: false, sandbox: false, ledger: true } },
  bundles: { part: "bundles", flags: { hands: false, sandbox: false, bundles: true } },
  profiles: { part: "profiles", flags: { hands: false, sandbox: false, profiles: true } },
  coreMemory: { part: "coreMemory", flags: { hands: false, sandbox: false, coreMemory: true } },
  learnedSkills: { part: "learned", flags: { hands: false, sandbox: false, learnedSkills: true } },
  remote: { part: "remote", flags: { hands: false, sandbox: false, apps: ["remote"] } },
  hubApps: { part: "hubApps", flags: { hands: false, sandbox: false, hubApps: [HUB_APP] } },
  podApps: { part: "podApps", flags: { hands: false, sandbox: false, bundles: true, podApps: [POD_APP] } },
  hands: { part: "hands", flags: { hands: true, sandbox: false } },
  hq: { part: "hq", flags: { hands: false, sandbox: false, hq: true } },
  inBrowser: { part: "browser", flags: { hands: false, sandbox: false, inBrowser: true } },
};

const OFF: CommandLineOptions = { hands: false, sandbox: false };
const actionsOf = (options: CommandLineOptions): Set<string> =>
  new Set(commandLineFor("staging", options).catalog.actions.map((each) => `${each.namespace} ${each.action}`));
const gained = (flags: Partial<CommandLineOptions>): string[] => {
  const base = actionsOf(OFF);
  return [...actionsOf({ ...OFF, ...flags })].filter((each) => !base.has(each));
};

describe("a flag that lists actions and the part the context carries for them", () => {
  test.for(Object.entries(ROWS))("%s: the flags list actions, and the context built with the part carries it as given", ([, row]) => {
    expect(gained(row.flags).length).toBeGreaterThan(0);
    const given = {};
    const withPart = doContext({ ...BASE, [row.part]: given } as DoContextParts);
    expect(withPart[row.part as keyof typeof withPart]).toBe(given);
  });

  test("the flags a row is made of are the flags the table above names as rows", () => {
    const rows = new Set(Object.values(ROWS).flatMap((row) => Object.keys(row.flags)));
    const named = Object.entries(FLAGS)
      .filter(([, kind]) => kind === "row")
      .map(([flag]) => flag);
    expect(named.toSorted()).toEqual([...rows].toSorted());
  });

  test("the sandbox is listed only when the host binds one: asked for none, the line lists no `calc run` on a deployment that offers it", () => {
    expect(actionsOf({ hands: false })).toContain("calc run");
    expect(actionsOf({ hands: false, sandbox: false })).not.toContain("calc run");
    expect(actionsOf({ hands: false, sandbox: true })).toContain("calc run");
  });

  test("every action the flags can add is covered by a row: a new flag, or a new action under one, names its part here", () => {
    // Every row's flags switched on together (what each switches off is only to isolate it above).
    const on = Object.values(ROWS).flatMap((row) => Object.entries(row.flags).filter(([, value]) => value !== false));
    const everything = commandLineFor("staging", { ...OFF, ...Object.fromEntries(on) });
    const all = everything.catalog.actions.map((each) => `${each.namespace} ${each.action}`);
    const covered = new Set([...actionsOf(OFF), ...Object.values(ROWS).flatMap((row) => gained(row.flags))]);
    expect(all.filter((each) => !covered.has(each))).toEqual([]);
    // The Hub app's namespace is the one `hubAppsAddable` makes for it.
    expect(hubAppsAddable([HUB_APP]).length).toBeGreaterThan(0);
  });

  // The object decides the line's flag and the context's part from the one field, so a line never lists what its context lacks.
  test("the object builds every command line with the sandbox flag its context part is made from", () => {
    const calls = [...object.matchAll(/commandLineFor\(deployment, \{[\s\S]*?\}\);/g)].map((match) => match[0]);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      expect(call).toContain("sandbox: this.#sandbox !== undefined");
    }
    expect(object).toContain("return this.#sandbox !== undefined ? { sandbox: this.#sandbox } : {};");
  });

  // Every context the object builds for commands carries the sandbox part, but the approved second step's, which carries out one action and has no `calc`,
  // and the one code's own acts write through, which only runs `sylo note add`.
  test("every context the object builds for commands spreads the sandbox part, but the approved second step's and the own-act one", () => {
    const sites = object.split("doContext({").slice(1);
    expect(sites.length).toBeGreaterThanOrEqual(4);
    const without = sites.filter((site) => !site.includes("this.#sandboxPart("));
    expect(without).toHaveLength(2);
    expect(without.some((site) => site.slice(0, 600).includes("never run in an approved second step"))).toBe(true);
    expect(without.some((site) => site.includes('cause: "turn"') && site.slice(0, 1500).includes("forPerson: true"))).toBe(true);
  });
});
