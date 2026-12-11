// Every read-gated action of the catalogue, in every build and mode that offers it, is placed: one that does nothing but read is run again after a restart cut it
// off (`RERUN_READS`), and one that does something keeps its start mark (`MARKED_READS`). A new read-gated action fails here until it is placed, so one that does
// something can't join the reads that are run again by its gate alone.
import { ADDABLE, ALL_COMMAND_CAPS, browserNamespaces, type CatalogOptions, ownedNamespaces } from "@sylo/cli/catalog";
import { CommandLine } from "@sylo/cli/command-line";
import { hubAppNamespace, type InstalledHubApp } from "@sylo/cli/hub-app";
import { readAppManifest } from "@sylo/protocol/client/hub-app";
import { describe, expect, it } from "vitest";
import { MARKED_READS, RERUN_READS, rerunsAfterRestart } from "./ledger-reads.ts";

const EVERYTHING: CatalogOptions = {
  testActions: true,
  hands: true,
  chats: true,
  folders: true,
  profiles: true,
  recallChecks: true,
  coreMemory: true,
  learnedSkills: true,
  apps: ADDABLE.map((each) => each.app),
  ledger: true,
  bundles: true,
  sandbox: true,
};

/** The builds whose catalogues differ: every capability, none, a Sylo at home, calls coming soon. */
const BUILDS: readonly CatalogOptions[] = [
  { ...EVERYTHING, caps: ALL_COMMAND_CAPS },
  EVERYTHING,
  { ...EVERYTHING, home: true, caps: ALL_COMMAND_CAPS },
  { testActions: false, callsSoon: true },
];

/** Every read-gated action of every build, and of a browser task's catalogue, as `<namespace> <action>`. */
function readGated(): ReadonlySet<string> {
  const names = new Set<string>();
  for (const build of BUILDS) {
    for (const { namespace } of [...ownedNamespaces(build), ...browserNamespaces()]) {
      for (const { definition } of namespace.commands) {
        if (definition.gate === "read") {
          names.add(`${definition.namespace} ${definition.action}`);
        }
      }
    }
  }
  return names;
}

describe("the read-gated actions a durable run's ledger runs again after a restart", () => {
  it("places every read-gated action of the catalogue on exactly one list", () => {
    const unplaced = [...readGated()].filter((name) => !RERUN_READS.has(name) && !MARKED_READS.has(name));
    expect(unplaced, "a read-gated action on neither list: put it on RERUN_READS only if it does nothing but read").toEqual([]);
    expect([...RERUN_READS].filter((name) => MARKED_READS.has(name))).toEqual([]);
  });

  it("names no action the catalogue has not, or has with another gate", () => {
    const gated = readGated();
    expect([...RERUN_READS, ...MARKED_READS].filter((name) => !gated.has(name))).toEqual([]);
  });

  it("never runs a tool of the person's app again, though it reads and is named as one of the catalogue's reads", () => {
    // A tool that only thinks is gated read (the apps spec, rule 19), and what it thinks with is a paid model call.
    const read = readAppManifest(
      '{"manifest":1,"tools":[{"name":"now","says":"Say the time","about":"Says the time","takes":[],"output":200}],"uses":[{"api":"ai","why":"To say it"}]}',
    );
    if (!read.ok) {
      throw new Error(read.problem);
    }
    const app: InstalledHubApp = { id: "time", title: "Time", manifest: read.manifest };
    const line = CommandLine.build([hubAppNamespace(app)]);
    const tool = line.catalog.actions.find((each) => each.namespace === "time" && each.action === "now");
    expect(tool?.gate).toBe("read");
    expect(tool === undefined ? undefined : rerunsAfterRestart(line, tool)).toBe(false);
  });
});
