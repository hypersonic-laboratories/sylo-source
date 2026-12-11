// An app's namespace is in the catalogue, the index and the parser exactly while the person's record lists the app (commands spec, rule 171; apps spec,
// rule 9), and in no other. Tried with a stand-in app, since the first addable app's commands are built in another lane.
import { describe, expect, test } from "vitest";
import { defineCommand, defineNamespace } from "../command.ts";
import { ADDABLE, type AddableApp, ownedNamespaces, syloCommandLine } from "./catalog.ts";
import { session } from "./session.fixture.ts";

const PING = defineCommand(
  {
    namespace: "pingpong",
    action: "ping",
    summary: "Answer a ping.",
    gate: "read",
    output: { maxChars: 20 },
    examples: [{ command: "sylo pingpong ping", description: "Ping." }],
  },
  async () => "pong",
);
const PINGPONG = defineNamespace({ name: "pingpong", summary: "A stand-in for an addable app's commands." }, [PING]);
const STAND_IN: readonly AddableApp[] = [{ app: "pingpong", namespaces: [{ lane: "cli", namespace: PINGPONG }] }];

describe("the catalogue of the apps the person added", () => {
  test("offers no addable app's namespace until the app is added", () => {
    const names = (apps?: readonly string[]) =>
      ownedNamespaces({ testActions: false, ...(apps === undefined ? {} : { apps }) }, STAND_IN).map((owned) => owned.namespace.definition.name);
    expect(names()).not.toContain("pingpong");
    expect(names([])).not.toContain("pingpong");
    expect(names(["other"])).not.toContain("pingpong");
    expect(names(["pingpong"])).toContain("pingpong");
  });

  test("leaves the index, and so the prompt, as it was while the app is not added", () => {
    const without = syloCommandLine({ testActions: false }, STAND_IN).index();
    expect(without).not.toContain("pingpong");
    expect(without).toBe(syloCommandLine({ testActions: false, apps: [] }, STAND_IN).index());
    expect(syloCommandLine({ testActions: false, apps: ["pingpong"] }, STAND_IN).index()).toContain("pingpong");
  });

  test("parses and runs a command of the namespace only while the app is added", async () => {
    const added = session({ commandLine: syloCommandLine({ testActions: false, apps: ["pingpong"] }, STAND_IN) });
    expect(await added.run("sylo pingpong ping")).toContain("pong");
    const absent = session({ commandLine: syloCommandLine({ testActions: false }, STAND_IN) });
    expect(await absent.run("sylo pingpong ping")).toContain("unknown_namespace");
    expect(await absent.run("sylo help pingpong")).toContain("unknown_namespace");
  });

  test("offers Remote's remote namespace for the app remote, and no namespace for an app the table doesn't list", () => {
    expect(ADDABLE.map((each) => [each.app, each.namespaces.map((owned) => `${owned.namespace.definition.name} ${owned.lane}`)])).toEqual([
      ["remote", ["remote loop"]],
    ]);
    const names = (apps: readonly string[]) => ownedNamespaces({ testActions: false, apps }).map((owned) => owned.namespace.definition.name);
    expect(names(["remote"])).toContain("remote");
    expect(names([])).not.toContain("remote");
    expect(names(["pingpong", "a-mine"])).toEqual(names([]));
  });
});
