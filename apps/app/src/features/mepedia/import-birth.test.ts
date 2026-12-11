// The globe being born from an import made in Mepedia: when it is owed, when it plays, and that it plays once an import.
import { beforeEach, describe, expect, test } from "vitest";

import {
  BIRTH_FILING_GRACE_MS,
  BIRTH_MOST_MS,
  beforeOf,
  birthGate,
  bornByImport,
  doneBirth,
  importStarted,
  type OwedBirth,
  oweBirth,
  owedBirth,
  resetBirths,
  seeBirth,
  subjectCount,
} from "./import-birth";
import type { NotedImport } from "./noted/source";

const done = (over: Partial<NotedImport> = {}): NotedImport =>
  ({
    kind: "done",
    rest: 0,
    batch: "b1",
    from: "chatgpt",
    lines: 64,
    answered: 64,
    came: 64,
    same: 0,
    leftOut: 0,
    read: { skipped: 1, split: 0, over: 0 },
    ...over,
  }) as NotedImport;

const owed = (over: Partial<OwedBirth> = {}): OwedBirth => ({ batch: "b1", before: 0, at: 1_000, settle: () => undefined, ...over });

beforeEach(() => resetBirths());

describe("when an import gives birth to the globe", () => {
  test("its first subject, or ten or more new ones at once", () => {
    expect(bornByImport(0, 0)).toBe(false);
    expect(bornByImport(0, 1)).toBe(true);
    expect(bornByImport(5, 14)).toBe(false);
    expect(bornByImport(5, 15)).toBe(true);
    expect(bornByImport(40, 30)).toBe(false);
  });

  test("subjects are the pages but yours", () => {
    expect(subjectCount([{ id: "you" }, { id: "mira" }, { id: "halifax" }])).toBe(2);
  });
});

describe("See them in Mepedia", () => {
  test("owes the moment where the globe is born already, or the filing goes; else the facts, as before", () => {
    expect(seeBirth(done(), 0, 12)).toBe("owe");
    expect(seeBirth(done({ labels: { kind: "filing" } }), 0, 0)).toBe("owe");
    expect(seeBirth(done({ about: { count: 4, filed: 1, failed: 0 } }), 3, 3)).toBe("owe");
    expect(seeBirth(done({ labels: { kind: "done", count: 64, subjects: 2, inUse: 2, missed: 0 } }), 8, 10)).toBe("notes");
    // a Sylo that files nothing, nothing that came in, a count not known, the pages still read: the notes
    expect(seeBirth(done(), 0, 0)).toBe("notes");
    expect(seeBirth(done({ came: 0, labels: { kind: "filing" } }), 0, 0)).toBe("notes");
    expect(seeBirth(done({ labels: { kind: "filing" } }), undefined, 0)).toBe("notes");
    expect(seeBirth(done({ labels: { kind: "done", count: 64, subjects: 0, inUse: 0, missed: 0 } }), 0, undefined)).toBe("notes");
  });
});

describe("the owed moment over the globe", () => {
  test("waits while the pages are read and the filing goes, plays once someone is there, and drops once the filing ended without", () => {
    const filing = done({ labels: { kind: "filing" } });
    expect(birthGate(owed(), filing, { loading: true, subjects: 9 }, 2_000)).toBe("wait");
    expect(birthGate(owed(), filing, { loading: false, subjects: 0 }, 2_000)).toBe("wait");
    expect(birthGate(owed(), filing, { loading: false, subjects: 3 }, 2_000)).toBe("play");
    expect(birthGate(owed(), done({ labels: { kind: "done", count: 9, subjects: 0, inUse: 0, missed: 0 } }), { loading: false, subjects: 0 }, 2_000)).toBe(
      "drop",
    );
    // the import let go meanwhile, with no one new: the globe as it is
    expect(birthGate(owed(), undefined, { loading: false, subjects: 0 }, 2_000)).toBe("drop");
    // another import's filing is no reason to wait
    expect(birthGate(owed(), done({ batch: "b2", labels: { kind: "filing" } }), { loading: false, subjects: 0 }, 2_000)).toBe("drop");
  });

  test("a beat for a filing to start, and never longer than the most", () => {
    expect(birthGate(owed(), done(), { loading: false, subjects: 0 }, 1_000 + BIRTH_FILING_GRACE_MS - 1)).toBe("wait");
    expect(birthGate(owed(), done(), { loading: false, subjects: 0 }, 1_000 + BIRTH_FILING_GRACE_MS)).toBe("drop");
    expect(birthGate(owed(), done({ labels: { kind: "filing" } }), { loading: false, subjects: 0 }, 1_000 + BIRTH_MOST_MS)).toBe("drop");
  });

  test("ten new on a globe that had some", () => {
    const filing = done({ labels: { kind: "filing" } });
    expect(birthGate(owed({ before: 6 }), filing, { loading: false, subjects: 15 }, 2_000)).toBe("wait");
    expect(birthGate(owed({ before: 6 }), filing, { loading: false, subjects: 16 }, 2_000)).toBe("play");
  });
});

describe("once an import", () => {
  test("keeps the count from the start, owes one moment at a time, and never again for an import played or dropped", () => {
    let settled = 0;
    importStarted("b1", 0);
    importStarted("b2", undefined);
    expect(beforeOf("b1")).toBe(0);
    expect(beforeOf("b2")).toBeUndefined();
    expect(oweBirth(owed({ settle: () => (settled += 1) }))).toBe(true);
    expect(oweBirth(owed({ batch: "b3" }))).toBe(false);
    expect(owedBirth()?.batch).toBe("b1");
    doneBirth("b1");
    expect(settled).toBe(1);
    expect(owedBirth()).toBeUndefined();
    expect(beforeOf("b1")).toBeUndefined();
    expect(oweBirth(owed())).toBe(false);
    // the same text brought in again is a new import, with a batch of its own: it may be born again
    expect(oweBirth(owed({ batch: "b4" }))).toBe(true);
  });
});
