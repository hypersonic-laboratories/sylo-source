// The globe being born, as the guide decides it (./born): what a filing that ended means, the gate (none, wait, play), once, the creature's
// lines and what a screen reader hears.
import { describe, expect, it } from "vitest";

import { birthAhead, birthGate, birthPages, bornCount, bornFrom, bornLabel, bornLine, bornTask, filedTask, filingNow, firstNames, sorting } from "./born";
import { GUIDE_START, type GuideRecord, reaction } from "./tasks";

const IMPORTED: GuideRecord = { connect: "skipped", import: { notes: 9, batches: ["b1"] } };
const done = (inUse: number) => ({ kind: "done" as const, count: 9, subjects: inUse, inUse, missed: 0 });

describe("a filing that ended", () => {
  it("owes the globe where it names at least one person, place or thing", () => {
    expect(filedTask(IMPORTED, done(1)).globe).toBe("due");
    expect(filedTask(IMPORTED, done(23)).globe).toBe("due");
  });

  it("owes nothing where it named no one or failed, and nothing while it is still under way or never came", () => {
    expect(filedTask(IMPORTED, done(0)).globe).toBe("nothing");
    expect(filedTask(IMPORTED, { kind: "failed", why: "busy" }).globe).toBe("failed");
    expect(filedTask(IMPORTED, { kind: "filing" })).toBe(IMPORTED);
    expect(filedTask(IMPORTED, undefined)).toBe(IMPORTED);
  });

  it("never for an import the guide didn't count (none, skipped)", () => {
    expect(filedTask(GUIDE_START, done(5))).toBe(GUIDE_START);
    const skipped: GuideRecord = { connect: null, import: "skipped" };
    expect(filedTask(skipped, done(5))).toBe(skipped);
  });

  it("keeps a globe owed when a later filing names no one or fails; a later filing that names someone owes it after either", () => {
    const owed = filedTask(IMPORTED, done(4));
    expect(filedTask(owed, done(0))).toBe(owed);
    expect(filedTask(owed, { kind: "failed", why: "busy" })).toBe(owed);
    expect(filedTask(filedTask(IMPORTED, { kind: "failed", why: "busy" }), done(2)).globe).toBe("due");
    expect(filedTask(filedTask(IMPORTED, done(0)), done(2)).globe).toBe("due");
    // the same outcome again changes nothing (said once)
    const nothing = filedTask(IMPORTED, done(0));
    expect(filedTask(nothing, done(0))).toBe(nothing);
  });
});

describe("once", () => {
  it("is born for good once it begins, and only where it was owed", () => {
    const owed = filedTask(IMPORTED, done(3));
    const born = bornTask(owed);
    expect(born.globe).toBe("born");
    expect(bornTask(born)).toBe(born);
    expect(bornTask(IMPORTED)).toBe(IMPORTED);
    expect(filedTask(born, done(9))).toBe(born);
    expect(filedTask(born, { kind: "failed", why: "busy" })).toBe(born);
  });
});

describe("the gate", () => {
  const owed = filedTask(IMPORTED, done(3));
  it("plays once the pages show someone; waits while they're read or show no one yet", () => {
    expect(birthGate(owed, { loading: false, subjects: 3 })).toBe("play");
    expect(birthGate(owed, { loading: true, subjects: 3 })).toBe("wait");
    expect(birthGate(owed, { loading: false, subjects: 0 })).toBe("wait");
    expect(birthGate(owed, undefined)).toBe("wait");
  });

  it("never where nothing is owed: no subjects, a failure, already born, no guide", () => {
    for (const record of [IMPORTED, filedTask(IMPORTED, done(0)), filedTask(IMPORTED, { kind: "failed", why: "busy" }), bornTask(owed), null])
      expect(birthGate(record, { loading: false, subjects: 9 })).toBe("none");
  });

  it("counts the pages as people, places and things, You aside", () => {
    const pages = [{ id: "you" }, { id: "a" }, { id: "b" }] as never[];
    expect(birthPages(pages, false)).toEqual({ loading: false, subjects: 2 });
    expect(birthPages(pages.slice(0, 1), true)).toEqual({ loading: true, subjects: 0 });
  });

  it("knows a filing under way for the guide's own import, and nothing else", () => {
    expect(filingNow(IMPORTED, { kind: "filing" })).toBe(true);
    expect(filingNow(IMPORTED, done(2))).toBe(false);
    expect(filingNow(GUIDE_START, { kind: "filing" })).toBe(false);
    expect(filingNow(bornTask(filedTask(IMPORTED, done(1))), { kind: "filing" })).toBe(false);
    expect(filingNow(null, { kind: "filing" })).toBe(false);
  });
});

describe("ahead of a sticker", () => {
  it("is ahead while the import's filing goes and while a globe owed hasn't begun (a sticker the import earned waits for it)", () => {
    expect(birthAhead(IMPORTED, { kind: "filing" })).toBe(true);
    expect(birthAhead(filedTask(IMPORTED, done(3)), undefined)).toBe(true);
    expect(birthAhead(filedTask(IMPORTED, done(3)), done(3))).toBe(true);
  });

  it("isn't once born, where nothing is owed, or with no import", () => {
    expect(birthAhead(bornTask(filedTask(IMPORTED, done(3))), done(3))).toBe(false);
    expect(birthAhead(filedTask(IMPORTED, done(0)), done(0))).toBe(false);
    expect(birthAhead(filedTask(IMPORTED, { kind: "failed", why: "busy" }), undefined)).toBe(false);
    expect(birthAhead(GUIDE_START, undefined)).toBe(false);
    expect(birthAhead(null, undefined)).toBe(false);
  });
});

describe("words", () => {
  it("lands the true count", () => {
    expect(bornCount(1)).toBe("1 person, place or thing");
    expect(bornCount(23)).toBe("23 people, places and things");
    expect(bornCount(1200)).toBe("1,200 people, places and things");
    expect(bornFrom()).toBe("from what you brought in");
  });

  it("gives a screen reader the count and the first few names, closest first, You aside", () => {
    const pages = [
      { id: "you", name: "You" },
      { id: "a", name: "Maya" },
      { id: "b", name: "Lisbon" },
      { id: "c", name: "Pepper" },
      { id: "d", name: "Cello" },
    ];
    expect(firstNames(pages)).toEqual(["Maya", "Lisbon", "Pepper"]);
    expect(bornLabel(4, firstNames(pages), true)).toBe("Your graph: 4 people, places and things from what you brought in. Among them Maya, Lisbon and Pepper.");
    expect(bornLabel(1, ["Pepper"], false)).toBe("Your graph: 1 person, place or thing from what you brought in. They are Pepper.");
    expect(bornLabel(2, ["Maya", "Lisbon"], false)).toBe("Your graph: 2 people, places and things from what you brought in. They are Maya and Lisbon.");
  });

  it("has the creature say it's sorting, then one line as it settles, and each plain line for no globe", () => {
    expect(sorting(9).words).toBe("9 facts in. Let me sort out who they’re about…");
    expect(sorting(1).words.startsWith("1 fact in.")).toBe(true);
    expect(bornLine(23).hop).toBe(true);
    expect(reaction({ kind: "born", count: 23 }, IMPORTED)).toEqual(bornLine(23));
    expect(reaction({ kind: "born", count: 1 }, IMPORTED).words).not.toBe(bornLine(23).words);
    expect(reaction({ kind: "filed-nothing" }, IMPORTED).words).toContain("no map yet");
    expect(reaction({ kind: "filing-failed" }, IMPORTED).words).toContain("no map yet");
    expect(reaction({ kind: "filing-failed" }, IMPORTED).words).not.toBe(reaction({ kind: "filed-nothing" }, IMPORTED).words);
  });

  it("uses no long dash and none of the words the app keeps out", () => {
    const lines = [
      sorting(9).words,
      bornLine(1).words,
      bornLine(9).words,
      bornLabel(3, ["A", "B", "C"], true),
      reaction({ kind: "filed-nothing" }, IMPORTED).words,
      reaction({ kind: "filing-failed" }, IMPORTED).words,
    ];
    for (const line of lines) expect(line).not.toMatch(/[—–]|\bAI\b|\bmemory\b/i);
  });
});
