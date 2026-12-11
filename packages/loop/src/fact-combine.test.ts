// The pure lines of a merge that writes one combined fact: which parents may be folded, what the fact carries of them, how an erasure and a person's removal reach it.
import { describe, expect, it } from "vitest";
import { planForget, unionRefs } from "./sources.ts";
import {
  changedNote,
  checkedMerge,
  combinedOf,
  goneReplacement,
  intoParents,
  MAX_NOTE_SUBJECTS,
  MAX_NOTE_TEXT,
  mergedInto,
  type Note,
  NoteRefused,
  type NoteSubject,
} from "./store.ts";

const ana: NoteSubject = { name: "Ana Lima", kind: "person" };
const ref = (source: string, quote?: string) => ({ source: source.padEnd(22, "A"), ...(quote === undefined ? {} : { quote }) });

function note(id: number, extra: Partial<Note> = {}): Note {
  return { id, at: 1000 + id, by: "sylo", text: `Fact ${id}`, about: [ana], sources: [ref(`src${id}`)], version: 1, ...extra };
}

function code(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof NoteRefused ? error.code : "other";
  }
}

describe("combinedOf", () => {
  const parents = [
    note(1, { topic: "Laptop", day: "2025-01-02", importance: 0.4, seen: 2, lastSeen: 1500, claim: "state", until: "2026-01-01" }),
    note(2, { day: "2025-03-02", importance: 0.7, about: [ana, { name: "MacBook", kind: "concept" }], claim: "state", until: "2026-03-01", changed: 1700 }),
    note(3, { about: [{ name: "Berlin", kind: "place" }, ana, { name: "Lima", kind: "place" }], claim: "state", until: "2026-02-01" }),
  ];

  it("carries what the parents carry: the union of sources and subjects, the latest day, the sums and highs, and nothing it cannot vouch for", () => {
    const { text, origin } = combinedOf(parents, "  One fact  ");
    expect(text).toBe("One fact");
    expect(origin).toEqual({
      by: "sylo",
      judged: true,
      outside: false,
      topic: "Laptop",
      about: [ana, { name: "MacBook", kind: "concept" }, { name: "Berlin", kind: "place" }].slice(0, MAX_NOTE_SUBJECTS),
      sources: [ref("src1"), ref("src2"), ref("src3")],
      seen: 4,
      lastSeen: 1700,
      importance: 0.7,
      day: "2025-03-02",
      until: "2026-03-01",
      claim: "state",
    });
    for (const absent of ["said", "key", "value", "confidence", "sensitive", "source"] as const) {
      expect(origin).not.toHaveProperty(absent);
    }
  });

  it("carries a day it lasts until only when every parent has one, and a claim only when they agree", () => {
    const loose = combinedOf([parents[0] as Note, note(2)], "One fact").origin;
    expect(loose).not.toHaveProperty("until");
    expect(loose).not.toHaveProperty("claim");
  });

  it("is said only when every parent is, and outside only when every parent is", () => {
    const [said, outside] = [{ said: true as const }, { outside: true as const }];
    expect(combinedOf([note(1, said), note(2, said)], "One fact").origin).toMatchObject({ said: true, outside: false });
    expect(combinedOf([note(1, outside), note(2, outside)], "One fact").origin).toMatchObject({ outside: true });
    expect(code(() => combinedOf([note(1, said), note(2)], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(2, outside)], "One fact"))).toBe("merge_not_allowed");
  });

  it("refuses parents that may not be folded, fewer than two, words a note may not have, and sources it would have to cut", () => {
    expect(code(() => combinedOf([note(1)], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(1)], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(2, { by: "you" })], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(2, { importanceBy: "you", importance: 0.9 })], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(2, { sensitive: true })], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(2, { faded: true })], "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf([note(1), note(2)], " "))).toBe("text_empty");
    expect(code(() => combinedOf([note(1), note(2)], "x".repeat(MAX_NOTE_TEXT + 1)))).toBe("text_too_long");
    expect(code(() => combinedOf([note(1), note(2)], "x".repeat(MAX_NOTE_TEXT)))).toBeUndefined();
    expect(code(() => combinedOf([note(1), note(2, { sources: [] })], "One fact"))).toBeUndefined();
    expect(code(() => combinedOf([note(1, { sources: [] }), note(2, { sources: [] })], "One fact"))).toBe("merge_not_allowed");
    const nine = Array.from({ length: 9 }, (_, n) => note(n + 1));
    expect(code(() => combinedOf(nine, "One fact"))).toBe("merge_not_allowed");
    expect(code(() => combinedOf(nine.slice(0, 8), "One fact"))).toBeUndefined();
  });

  it("refuses words the secrets backstop marks, a model having judged them", () => {
    expect(code(() => combinedOf([note(1), note(2)], "Her card number is 4111 1111 1111 1111"))).toBe("merge_not_allowed");
  });
});

describe("mergedInto", () => {
  it("archives each parent behind the combined fact as `into`, by sylo, one version on, changing nothing else", () => {
    const parents = [note(1, { seen: 2 }), note(2)];
    const combined = note(3, { combined: true });
    const [one, two] = mergedInto(parents, combined, 5000);
    expect(one).toEqual({ ...parents[0], faded: true, replacedBy: 3, merged: "into", version: 2 });
    expect(two).toEqual({ ...parents[1], faded: true, replacedBy: 3, merged: "into", version: 2 });
  });

  it("holds the line whoever builds the plan: a said parent is never archived behind a fact that is not said", () => {
    expect(code(() => mergedInto([note(1, { said: true }), note(2)], note(3, { combined: true }), 5000))).toBe("merge_not_allowed");
    expect(code(() => mergedInto([note(1, { by: "you" }), note(2)], note(3, { combined: true }), 5000))).toBe("merge_not_allowed");
    expect(code(() => mergedInto([note(1), note(2)], note(3, { sensitive: true }), 5000))).toBe("merge_not_allowed");
  });
});

describe("checkedMerge", () => {
  const shown = [1, 2, 3, 4, 5].map((id) => ({ id, version: 1 }));

  it("reads an `into` beside a same and a newer, each id in one op once", () => {
    const checked = checkedMerge({ shown: [...shown, { id: 6, version: 1 }], same: [[1, 2]], newer: [[3, 4]], into: [{ from: [5, 6], text: "x" }] });
    expect(checked).toEqual({
      archives: [
        { id: 2, by: 1, how: "same" },
        { id: 4, by: 3, how: "newer" },
      ],
      combines: [{ from: [5, 6], text: "x" }],
    });
    expect(checkedMerge({ shown, same: [], newer: [], into: [{ from: [4, 5], text: "x" }] })).toEqual({
      archives: [],
      combines: [{ from: [4, 5], text: "x" }],
    });
    expect(checkedMerge({ shown, same: [[1, 2]], newer: [] }).combines).toEqual([]);
  });

  it("refuses an `into` of one parent, an unshown or repeated parent, and a parent in two ops", () => {
    const into =
      (from: number[], same: number[][] = []) =>
      () =>
        checkedMerge({ shown, same, newer: [], into: [{ from, text: "x" }] });
    expect(code(into([1]))).toBe("merge_malformed");
    expect(code(into([1, 9]))).toBe("merge_malformed");
    expect(code(into([1, 2, 2]))).toBe("merge_malformed");
    expect(code(into([1, 2], [[2, 3]]))).toBe("merge_malformed");
    expect(code(into([1, 2], [[3, 1]]))).toBe("merge_malformed");
    expect(
      code(() =>
        checkedMerge({
          shown,
          same: [],
          newer: [],
          into: [
            { from: [1, 2], text: "x" },
            { from: [2, 3], text: "x" },
          ],
        }),
      ),
    ).toBe("merge_malformed");
  });
});

describe("goneReplacement", () => {
  it("brings a parent of a removed combined fact back current, for the next merge, as it does a same copy", () => {
    const parent = note(1, { faded: true, replacedBy: 3, merged: "into", version: 2 });
    const copy = note(2, { faded: true, replacedBy: 3, merged: "same", version: 2 });
    expect(goneReplacement(parent)).toEqual({ note: { ...note(1), version: 3 }, again: true });
    expect(goneReplacement(copy)).toEqual({ note: { ...note(2), version: 3 }, again: true });
    expect(goneReplacement({ ...parent, merged: "newer" })).toEqual({ note: { ...note(1), faded: true, version: 3 }, again: false });
  });
});

describe("intoParents", () => {
  const archived = [
    note(1, { faded: true, replacedBy: 4, merged: "into" }),
    note(2, { faded: true, replacedBy: 4, merged: "into" }),
    note(3, { faded: true, replacedBy: 4, merged: "same" }),
    note(4, { faded: true, replacedBy: 7, merged: "into" }),
    note(5, { faded: true, replacedBy: 7, merged: "newer" }),
    note(6, { faded: true, replacedBy: 8, merged: "into" }),
  ];

  it("names the parents of the removed combined facts and their parents in turn, never a copy, a replaced fact or another fact's parent", () => {
    expect(intoParents(archived, new Set([7])).map((each) => each.id)).toEqual([1, 2, 4]);
    expect(intoParents(archived, new Set([4])).map((each) => each.id)).toEqual([1, 2]);
    expect(intoParents(archived, new Set([8])).map((each) => each.id)).toEqual([6]);
    expect(intoParents(archived, new Set([1, 2, 3]))).toEqual([]);
  });
});

describe("planForget", () => {
  const notes = [
    { id: 1, sources: [ref("a")] },
    { id: 2, sources: [ref("a"), ref("b")] },
    { id: 3, sources: [ref("a"), ref("b")], combined: true },
    { id: 4, sources: [ref("b"), ref("c")], combined: true },
  ];

  it("removes a combined fact that cites the source whole, and trims any other fact with a source left", () => {
    expect(planForget(notes, ref("a").source)).toEqual({ remove: [1, 3], trim: [{ id: 2, sources: [ref("b")] }] });
    expect(planForget(notes, ref("c").source)).toEqual({ remove: [4], trim: [] });
    expect(planForget(notes, ref("z").source)).toEqual({ remove: [], trim: [] });
  });
});

describe("unionRefs", () => {
  it("keeps every source once in the order given, the first quote kept, and is undefined for none or more than the limit", () => {
    expect(unionRefs([[ref("a"), ref("b")], undefined, [ref("b", "said it"), ref("c")]])).toEqual([ref("a"), ref("b", "said it"), ref("c")]);
    expect(unionRefs([undefined, []])).toBeUndefined();
    expect(unionRefs([Array.from({ length: 9 }, (_, n) => ref(`s${n}`))])).toBeUndefined();
    expect(unionRefs([Array.from({ length: 8 }, (_, n) => ref(`s${n}`))])).toHaveLength(8);
  });
});

describe("changedNote", () => {
  const made = note(1, { combined: true, by: "sylo" });

  it("takes `combined` off when the person words the fact themselves, and only then", () => {
    expect(changedNote(made, { text: "My words" }, 2000, "you")).not.toHaveProperty("combined");
    expect(changedNote(made, { text: "A pass's words" }, 2000, "sylo")).toMatchObject({ combined: true });
    expect(changedNote(made, { importance: 0.9 }, 2000, "you")).toMatchObject({ combined: true, importanceBy: "you" });
    expect(changedNote(made, { importance: 0.9 }, 2000, "sylo")).toMatchObject({ combined: true });
    expect(changedNote(made, { text: made.text }, 2000, "you")).toBeUndefined();
  });
});

describe("a combined fact past the source cap", () => {
  const sources = Array.from({ length: 8 }, (_, at) => ref(`parent${at}`));
  const combined = note(9, { combined: true, sources });

  it("keeps every source it rests on: an add that would drop one is not made, so forgetting any of them still removes it whole", () => {
    const next = changedNote(combined, { sources: [ref("sweep9")], text: "Reworded by a later message", importance: 0.9 }, 5000, "sylo");
    expect(next?.sources).toEqual(sources);
    expect(next?.text).toBe(combined.text);
    expect(next?.importance).toBe(0.9);
    expect(planForget([{ id: 9, sources: next?.sources ?? [], combined: true }], sources[1]?.source ?? "").remove).toEqual([9]);
  });

  it("takes a new source while there is room, and a person's edit is theirs", () => {
    const roomy = note(10, { combined: true, sources: sources.slice(0, 3) });
    expect(changedNote(roomy, { sources: [ref("sweep9")] }, 5000, "sylo")?.sources).toHaveLength(4);
    expect(changedNote(combined, { text: "Their words", sources: [ref("mine")] }, 5000, "you")?.combined).toBeUndefined();
  });
});
