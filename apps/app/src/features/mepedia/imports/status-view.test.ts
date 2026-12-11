// The renderer of an import's status: what it draws is what the server said, and nothing it made (SPEC-4).
import { describe, expect, it } from "vitest";

import {
  FORGOTTEN,
  IN_FORGOTTEN,
  NOT_ABOUT_YOU,
  OLD_SERVER,
  READING,
  REPEAT,
  FORGETTING as STATUS_FORGETTING,
  STOPPED_CARRY,
  STOPPED_PERSON,
  X23,
  X25,
  Y8,
} from "./status.fixtures";
import {
  captionOf,
  cardLine,
  countsRow,
  forgetting,
  holdFacts,
  holdLabel,
  holdStays,
  isDone,
  isEmptyRepeat,
  isNotAboutYou,
  isOver,
  isRepeat,
  neutralGoing,
  neutralTitle,
  newFacts,
  sameStatus,
  secondLine,
  settledTotals,
  statusView,
} from "./status-view";

describe("statusView", () => {
  it("draws the title, line and quiet line as the server wrote them", () => {
    const view = statusView(Y8);
    expect(view).toMatchObject({
      known: true,
      phase: "brought",
      title: Y8.title,
      line: "8 new facts",
      detail: Y8.detail,
      quiet: false,
      going: false,
      settled: true,
    });
    expect(view.span).toEqual(Y8.reading);
  });

  it("is the neutral state with no status: no title, no line, no count (C7)", () => {
    const view = statusView(undefined);
    expect(view).toMatchObject({ known: false, quiet: false, going: false, carryOn: false, settled: false, tone: "plain" });
    expect(view.title).toBeUndefined();
    expect(view.line).toBeUndefined();
    expect(view.counts).toBeUndefined();
    expect(countsRow(view)).toEqual([]);
    expect(secondLine(view)).toBeUndefined();
    expect(cardLine(view)).toBeUndefined();
    expect(holdFacts(view)).toBeUndefined();
    expect(holdStays(view)).toBe(0);
    expect(isOver(view)).toBe(false);
    expect([neutralTitle(), neutralGoing()]).toEqual(["Import", "Reading…"]);
  });

  it("goes while it reads, waits or forgets, and is over after", () => {
    expect(statusView(READING).going).toBe(true);
    expect(statusView({ ...READING, phase: "paused" }).going).toBe(true);
    expect(statusView(STATUS_FORGETTING).going).toBe(true);
    for (const status of [X25, REPEAT, FORGOTTEN, STOPPED_PERSON]) expect(statusView(status).going).toBe(false);
    expect(isOver(statusView(X25))).toBe(true);
    expect(isOver(statusView(READING))).toBe(false);
  });

  it("is quiet when forgetting or forgotten: the title and line only, no counts, no quiet line", () => {
    for (const status of [FORGOTTEN, STATUS_FORGETTING]) {
      const view = statusView({ ...status, counts: { facts: 3, again: 1 }, detail: "x" });
      expect(view.quiet).toBe(true);
      expect(view.counts).toBeUndefined();
      expect(view.detail).toBeUndefined();
      expect(view.settled).toBe(false);
      expect(countsRow(view)).toEqual([]);
      expect(holdFacts(view)).toBeUndefined();
    }
    expect(statusView(FORGOTTEN).later).toBe("Forgotten later");
  });

  it("offers Carry on only when the server says carryOn on a stop (C6)", () => {
    expect(statusView(STOPPED_CARRY)).toMatchObject({ carryOn: true, tone: "warn" });
    expect(statusView(STOPPED_PERSON).carryOn).toBe(false);
    expect(statusView({ ...STOPPED_CARRY, carryOn: undefined } as never).carryOn).toBe(false);
    expect(statusView({ ...X25, carryOn: true }).carryOn).toBe(false);
    expect(statusView({ phase: "failed", title: "Import didn’t finish", line: "Couldn’t read it" }).tone).toBe("warn");
  });

  it("knows the phases that read to the end, and the repeats", () => {
    expect(isDone(statusView(X25))).toBe(true);
    expect(isDone(statusView(READING))).toBe(false);
    expect(isRepeat(statusView(REPEAT))).toBe(true);
    expect(isRepeat(statusView(IN_FORGOTTEN))).toBe(true);
    expect(isRepeat(statusView(FORGOTTEN))).toBe(true);
    expect(isEmptyRepeat(statusView(FORGOTTEN))).toBe(false);
    expect(isEmptyRepeat(statusView(REPEAT))).toBe(true);
    expect(isNotAboutYou(statusView(NOT_ABOUT_YOU))).toBe(true);
    expect(isNotAboutYou(statusView(X25))).toBe(false);
  });
});

describe("tone", () => {
  it("warns for a read that failed and a stop that was not the person's, and not for the person's own", () => {
    for (const cut of ["spend", "keys", "calls", "failed", undefined] as const) expect(statusView(STOPPED_PERSON, cut).tone, String(cut)).toBe("warn");
    expect(statusView(STOPPED_PERSON, "person").tone).toBe("plain");
    expect(statusView({ phase: "failed", title: "x", line: "Couldn’t read it" }).tone).toBe("warn");
    expect(statusView(X25).tone).toBe("plain");
    expect(statusView(READING).tone).toBe("plain");
  });
});

describe("the settled totals", () => {
  it("are the facts, from the server's counts only once settled", () => {
    expect(settledTotals(statusView(X25))).toEqual({ facts: 25 });
    expect(settledTotals(statusView(Y8))).toEqual({ facts: 8 });
    expect(settledTotals(statusView(OLD_SERVER))).toEqual({ facts: 25 });
    expect(settledTotals(statusView(READING))).toBeUndefined();
    expect(settledTotals(statusView(undefined))).toBeUndefined();
    expect(settledTotals(statusView(FORGOTTEN))).toBeUndefined();
  });
});

describe("the counts row", () => {
  it("is the facts for a plain import, from the server's numbers", () => {
    expect(countsRow(statusView(X25))).toEqual([{ key: "facts", n: 25, label: "new facts", words: "25 new facts" }]);
    expect(countsRow(statusView(X23))[0]?.n).toBe(23);
  });

  it("tells what it made and what it only said again apart, never added", () => {
    expect(countsRow(statusView(Y8)).map((cell) => [cell.key, cell.n])).toEqual([
      ["facts", 8],
      ["again", 2],
    ]);
  });

  it("ignores the page members an older server still sends: no page cell, no page word on the row, the second line or the caption", () => {
    const old = statusView(OLD_SERVER);
    expect(old.settled).toBe(true);
    expect(countsRow(old)).toEqual(countsRow(statusView(X25)));
    expect(countsRow(old).map((cell) => cell.key)).toEqual(["facts"]);
    const said = JSON.stringify([countsRow(old), secondLine(old), captionOf(settledTotals(old)?.facts ?? 0, "end"), settledTotals(old)]);
    expect(said).not.toMatch(/page/iu);
    expect(captionOf(25, "end")).toBe("25 new facts · end");
  });

  it("is nothing while it reads (the server counts facts and pages only when it settles)", () => {
    expect(statusView(READING).settled).toBe(false);
    expect(countsRow(statusView(READING))).toEqual([]);
  });

  it("names the facts of a fact-less repeat's counts as an import that only said facts again", () => {
    const there = statusView({ phase: "already_there", title: "x", line: "Nothing new.", counts: { facts: 0, again: 3 } });
    expect(countsRow(there).map((cell) => cell.key)).toEqual(["again"]);
  });
});

describe("lines", () => {
  it("says the line under the title, but not where the counts row says it", () => {
    expect(secondLine(statusView(X25))).toBeUndefined();
    expect(secondLine(statusView(REPEAT))).toBe(REPEAT.line);
    expect(secondLine(statusView(READING))).toBe(READING.line);
    expect(secondLine(statusView(STOPPED_CARRY))).toBe(STOPPED_CARRY.line);
  });
  it("the card's line is the server's line with its tone", () => {
    expect(cardLine(statusView(X25))).toEqual({ text: "25 new facts", tone: "plain" });
    expect(cardLine(statusView(STOPPED_CARRY))).toEqual({ text: STOPPED_CARRY.line, tone: "warn" });
  });
  it("the hold names the facts the server counted, and what stays", () => {
    expect(holdFacts(statusView(X23))).toBe(23);
    expect(holdFacts(statusView(Y8))).toBe(8);
    expect(holdStays(statusView(Y8))).toBe(2);
    expect(holdLabel(23)).toBe("Hold to forget 23 new facts");
    expect(holdLabel(1)).toBe("Hold to forget 1 new fact");
  });
  it("the timeline's caption says the same facts", () => {
    expect(newFacts(25)).toBe("25 new facts");
    expect(newFacts(1)).toBe("1 new fact");
    expect(captionOf(25, "end")).toBe("25 new facts · end");
    expect(captionOf(1, "now")).toBe("1 new fact · now");
  });
  it("the device's own forget word", () => {
    expect(forgetting()).toBe("Forgetting…");
  });
});

describe("sameStatus", () => {
  it("is true for the same words and numbers, false when one differs, and for none", () => {
    expect(sameStatus(X25, { ...X25 })).toBe(true);
    expect(sameStatus(X25, X23)).toBe(false);
    expect(sameStatus(undefined, undefined)).toBe(true);
    expect(sameStatus(X25, undefined)).toBe(false);
  });
});
