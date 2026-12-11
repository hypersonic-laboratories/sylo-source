// The one matcher that says which of their coding sessions a text names (commands spec, rule 175).

import { describe, expect, test } from "vitest";
import { calledBy, type Nameable, readNames, wordsIn } from "./remote-names.ts";

function theirs(id: string, title: string, folder: string): Nameable {
  return { id, whose: "theirs", title, folder };
}

const SYLO4 = theirs("s4", "Sylo4 build", "~/Developer/sylo-cloud");
const QUOLL = theirs("hx", "QUOLL coordinator", "~/Developer/quoll-workspace");
const SYLO = theirs("sy", "Sylo coordinator", "~/Developer/sylo-workspace");
const ALL = [SYLO4, QUOLL, SYLO];

function one(said: string[], sessions: readonly Nameable[] = ALL): string | undefined {
  const read = readNames(said, sessions);
  return read.kind === "one" ? read.session.id : read.kind;
}

describe("the words of a text", () => {
  test("are read without case or width, parted by every mark that is no letter or digit", () => {
    expect(wordsIn("Sylo4_build/Ｑｕｏｌｌ-coordinator.")).toEqual(["sylo4", "build", "quoll", "coordinator"]);
    expect(wordsIn("!!!")).toEqual([]);
  });
});

describe("which session a text names", () => {
  test("a title said whole names the session; so does a word only it has", () => {
    expect(one(["tell sylo4 build to rerun"])).toBe("s4");
    expect(one(["ask quoll about it"])).toBe("hx");
  });

  test("a word two sessions share names neither: both are asked about", () => {
    const read = readNames(["tell the coordinator to stop"], ALL);
    expect(read.kind).toBe("several");
    expect(read.kind === "several" ? read.sessions.map((each) => each.id).sort() : []).toEqual(["hx", "sy"]);
  });

  test("a shared word with a distinguishing one names the one", () => {
    expect(one(["the quoll coordinator"])).toBe("hx");
    expect(one(["the sylo coordinator"])).toBe("sy");
  });

  test("generic words and short words name nothing", () => {
    expect(one(["ask the session to run the app"])).toBe("none");
    expect(one(["go on"])).toBe("none");
  });

  test("a title never spans two messages, and a folder's last segment is a name", () => {
    expect(one(["sylo4", "build"])).toBe("s4");
    expect(one(["workspace quoll"], [QUOLL, SYLO])).toBe("hx");
  });

  test("only sessions they started are named: a run this Sylo started goes by no name", () => {
    const run: Nameable = { id: "r1", whose: "run", title: "Sylo4 build", folder: "~/Developer/sylo-cloud" };
    expect(one(["sylo4 build"], [run])).toBe("none");
    expect(one(["sylo4 build"], [run, SYLO4])).toBe("s4");
  });

  test("a model-chosen look-alike does not match: no partial word counts", () => {
    expect(one(["syl4builder"])).toBe("none");
    expect(one(["quolls"])).toBe("none");
  });
});

describe("how a session is called", () => {
  test("by its title on one line, cut at 50 characters, else its folder's last segment", () => {
    expect(calledBy(SYLO4)).toBe("Sylo4 build");
    expect(calledBy({ ...SYLO4, title: "  " })).toBe("sylo-cloud");
    expect(Array.from(calledBy({ ...SYLO4, title: "x".repeat(80) }))).toHaveLength(50);
  });
});
