// The fact merge's pure half: which facts a call is shown and how a large subject is cut into calls (G10), how a request reads, what an answer may do (G1+),
// and how a second model's check is asked, read and applied (G11), without a model or a store.
import { describe, expect, it } from "vitest";
import {
  checkMerge,
  MERGE_CALL_FACTS,
  MERGE_INSTRUCTION,
  MERGE_MAX_ARCHIVED,
  type MergeAnswer,
  type MergeChecked,
  type MergeOp,
  mergeCalls,
  mergeGroupKey,
  mergeRequest,
  type Near,
  opsOf,
  planOf,
  readMerge,
  readVerify,
  VERIFY_CALL_OPS,
  VERIFY_INSTRUCTION,
  verifyRequests,
} from "./fact-merge.ts";
import { MAX_NOTE_TEXT, type Note, type NoteSubject } from "./store.ts";

const ANA: NoteSubject = { name: "Ana Lima", kind: "person" };
const TOM: NoteSubject = { name: "Tom", kind: "person" };

/** A source ref as the stores keep them: a 22 character id. */
const src = (name: string): { source: string } => ({ source: name.padEnd(22, "A") });

/** A fact resting on one source of its own, unless `over` says otherwise (a merge needs sources: the combined fact rests on their union). */
function note(id: number, text: string, over: Partial<Note> = {}): Note {
  return { id, at: 1_000_000 + id, by: "sylo", text, version: 1, about: [ANA], sources: [src(`s${id}`)], ...over };
}

/** A fact about the person themself: no subject at all. */
function mine(id: number, text: string): Note {
  const { about: _about, ...rest } = note(id, text);
  return rest;
}

/** `count` plain facts that nothing in a test names, so a plan over a few of them is not over half of what the call was shown. */
const crowd = (count: number, from = 500): Note[] => Array.from({ length: count }, (_, at) => note(from + at, `Filler ${from + at}`));

/** A request's refs for `facts` in id order, as the map `checkMerge` reads. */
const shownOf = (facts: readonly Note[]): ReadonlyMap<string, Note> => mergeRequest(facts, "2026-11-06").refs;

const ask = (over: Partial<MergeAnswer>): MergeAnswer => ({ merge: [], newer: [], ...over });
/** A merge whose words are the first fact's own: a same behind that fact. */
const sameOf = (shown: ReadonlyMap<string, Note>, ...refs: string[]): { from: string[]; text: string } => ({
  from: refs,
  text: shown.get(refs[0] ?? "")?.text ?? "",
});
const intoOf = (text: string, ...from: string[]): { from: string[]; text: string } => ({ from, text });

describe("checkMerge (G1+)", () => {
  const old = note(1, "Owns a 1981 DeLorean", { day: "2025-01-02", said: true });
  const sold = note(2, "Sold his DeLorean", { day: "2025-06-01", said: true });

  it("keeps a plain same (a merge in a parent's own words), a combined fact and a plain newer, each as ids", () => {
    const shown = shownOf([
      old,
      sold,
      note(3, "Keeps replies short"),
      note(4, "Wants short replies"),
      note(5, "Likes tea"),
      note(6, "Has a sister"),
      note(7, "Uses a Pixel"),
      ...crowd(6),
    ]);
    const checked = checkMerge(ask({ merge: [sameOf(shown, "n3", "n4"), intoOf("Likes tea and has a sister", "n5", "n6")], newer: [["n2", "n1"]] }), shown);
    expect(checked).toMatchObject({ same: [[3, 4]], newer: [[2, 1]], into: [{ from: [5, 6], text: "Likes tea and has a sister" }] });
    expect(checked.refused).toBeUndefined();
  });

  it("writes a merge whose words are a parent's own as a same behind that parent, whatever its place in `from`, white space folded, a cut text as cut", () => {
    const long = `Wants it short ${"and plain ".repeat(40)}`.trimEnd();
    const shown = shownOf([note(1, "Keeps replies short"), note(2, "Wants short replies"), note(3, long), note(4, "Another way to say it"), ...crowd(6)]);
    // The keeper is the parent whose words these are, first in the op; the others follow in the order of `from`.
    expect(checkMerge(ask({ merge: [intoOf("Wants short replies", "n1", "n2")] }), shown).same).toEqual([[2, 1]]);
    expect(checkMerge(ask({ merge: [intoOf("  Wants   short\n replies ", "n1", "n2")] }), shown)).toMatchObject({ same: [[2, 1]], into: [] });
    // The request shows a long fact cut; a model copying what it saw copies the cut words.
    const line = mergeRequest([note(1, "Keeps replies short"), note(2, "Wants short replies"), note(3, long)], "2026-11-06").user.split("\n")[3] ?? "";
    const cut = (JSON.parse(line) as { text: string }).text;
    expect(cut.endsWith("…")).toBe(true);
    expect(checkMerge(ask({ merge: [intoOf(cut, "n4", "n3")] }), shown)).toMatchObject({ same: [[3, 4]], into: [] });
    // Any other words are a combined fact, not a same.
    expect(checkMerge(ask({ merge: [intoOf("Wants short, plain replies", "n1", "n2")] }), shown)).toMatchObject({
      same: [],
      into: [{ from: [1, 2], text: "Wants short, plain replies" }],
    });
  });

  it("drops a merge naming a ref that was not shown, one ref twice or only one fact; a newer op names its refs as before", () => {
    const shown = shownOf([old, sold, note(3, "a"), note(4, "b"), ...crowd(6)]);
    const checked = checkMerge(
      ask({
        merge: [intoOf("x", "n99", "n1"), intoOf("x", "n3", "n77"), intoOf("x", "n3"), intoOf("x", "n3", "n3"), intoOf("x", "n3", "n4", "n3")],
        newer: [["n99", "n1"], ["n3"]],
      }),
      shown,
    );
    expect(checked).toMatchObject({ same: [], newer: [], into: [] });
    expect(checked.dropped.unknown_ref).toBe(3);
    expect(checked.dropped.too_small).toBeGreaterThanOrEqual(2);
    expect(checked.dropped.repeated).toBe(2);
  });

  it("puts a ref in one op only: a parent or a keeper is never archived twice, and a dropped merge leaves its refs free", () => {
    const shown = shownOf([...Array.from({ length: 8 }, (_, at) => note(at + 1, `fact ${String.fromCharCode(97 + at)}`)), ...crowd(8)]);
    const checked = checkMerge(
      ask({
        merge: [
          sameOf(shown, "n1", "n2"),
          sameOf(shown, "n2", "n3"),
          intoOf("combined", "n4", "n2", "n5"),
          intoOf("combined of 4 and 5", "n4", "n5"),
          intoOf("bad", "n99", "n7"),
          intoOf("combined of 7 and 8", "n7", "n8"),
        ],
        newer: [["n6", "n1"]],
      }),
      shown,
    );
    expect(checked.same).toEqual([[1, 2]]);
    expect(checked.into).toEqual([
      { from: [4, 5], text: "combined of 4 and 5" },
      { from: [7, 8], text: "combined of 7 and 8" },
    ]);
    expect(checked.newer).toEqual([]);
    // n2 in a second same and in a combined fact, n1 under a newer op, are repeats; the merge naming n99 left n7 free.
    expect(checked.dropped.repeated).toBe(3);
    expect(checked.dropped.unknown_ref).toBe(1);
  });

  it("never archives a sensitive, pinned, person-written or archived fact, nor takes one into a merge", () => {
    const facts = [note(1, "keeper"), note(2, "sensitive", { sensitive: true }), note(3, "pinned", { importanceBy: "you" }), note(4, "theirs", { by: "you" })];
    const shown = mergeRequest([...facts, note(5, "faded", { faded: true }), note(6, "fine"), ...crowd(8)], "2026-11-06").refs;
    const ref = (id: number): string => [...shown].find(([, each]) => each.id === id)?.[0] ?? `none${id}`;
    // The sensitive and the archived fact are never shown, so they are not even refs; the pinned and the person's own are shown and refused.
    expect(ref(2)).toBe("none2");
    expect(ref(5)).toBe("none5");
    for (const bad of [3, 4]) {
      const checked = checkMerge(ask({ merge: [intoOf("together", ref(1), ref(bad)), sameOf(shown, ref(1), ref(bad))] }), shown);
      expect(checked).toMatchObject({ same: [], into: [] });
      expect(checked.dropped.not_changeable).toBe(2);
    }
    // A fact that slipped past the request (a sensitive or archived one) is refused by the check itself, for a combined fact and as a keeper.
    const both = new Map([
      ["n1", facts[0] as Note],
      ["n2", facts[1] as Note],
      ["n3", note(7, "gone", { faded: true })],
      ["n4", note(8, "fine too")],
    ]);
    for (const [from, why] of [
      [["n1", "n2"], "not_changeable"],
      [["n1", "n3"], "not_changeable"],
    ] as const) {
      const checked = checkMerge(ask({ merge: [intoOf("together", ...from)] }), both);
      expect(checked.into).toEqual([]);
      expect(checked.dropped[why]).toBe(1);
    }
    const sensitiveKeeper = checkMerge(ask({ merge: [sameOf(both, "n2", "n4")] }), both);
    expect(sensitiveKeeper.same).toEqual([]);
    expect(sensitiveKeeper.dropped.keeper_unusable).toBe(1);
  });

  it("writes a combined fact only from parents the person all said or all did not, for a combined fact and for a same", () => {
    const said = note(1, "Loves jazz", { said: true, day: "2025-01-01" });
    const guess = note(2, "Maybe likes jazz", { day: "2025-03-01" });
    const shown = shownOf([said, guess, note(3, "Also said jazz", { said: true }), ...crowd(8)]);
    const mixed = checkMerge(ask({ merge: [intoOf("Likes jazz", "n1", "n2")] }), shown);
    expect(mixed.into).toEqual([]);
    expect(mixed.dropped.said_behind_unsaid).toBe(1);
    // All said is fine.
    expect(checkMerge(ask({ merge: [intoOf("Loves jazz a lot", "n1", "n3")] }), shown).into).toEqual([{ from: [1, 3], text: "Loves jazz a lot" }]);
    // A same keeps the old rule: a said fact only behind a said one.
    const behindGuess = checkMerge(ask({ merge: [sameOf(shown, "n2", "n1")] }), shown);
    expect(behindGuess.same).toEqual([]);
    expect(behindGuess.dropped.said_behind_unsaid).toBeGreaterThanOrEqual(1);
    expect(checkMerge(ask({ merge: [sameOf(shown, "n1", "n2")] }), shown).same).toEqual([[1, 2]]);
    // And for a newer op.
    const newer = checkMerge(ask({ newer: [["n2", "n1"]] }), shown);
    expect(newer.newer).toEqual([]);
    expect(newer.dropped.said_behind_unsaid).toBeGreaterThanOrEqual(1);
  });

  it("writes a combined fact only from parents that all have outside words or all have none; a same lets an outside fact go behind either", () => {
    const inside = note(1, "Lives in Porto", { day: "2025-01-01" });
    const outside = note(2, "Lives in Lisbon", { day: "2025-06-01", outside: true });
    const shown = shownOf([inside, outside, note(3, "Lives near Porto"), note(4, "Read it online: Lisbon", { outside: true }), ...crowd(8)]);
    const mixed = checkMerge(ask({ merge: [intoOf("Lives in Porto or Lisbon", "n1", "n2")] }), shown);
    expect(mixed.into).toEqual([]);
    expect(mixed.dropped.outside_takes_place).toBe(1);
    expect(checkMerge(ask({ merge: [intoOf("Lives in Lisbon, as read online", "n2", "n4")] }), shown).into).toHaveLength(1);
    const newer = checkMerge(ask({ newer: [["n2", "n1"]] }), shown);
    expect(newer.newer).toEqual([]);
    expect(newer.dropped.outside_takes_place).toBe(1);
    expect(checkMerge(ask({ merge: [sameOf(shown, "n1", "n2")] }), shown).same).toEqual([[1, 2]]);
    expect(checkMerge(ask({ merge: [sameOf(shown, "n2", "n1")] }), shown).same).toEqual([]);
  });

  it("drops a combined fact whose words are empty, over MAX_NOTE_TEXT points, or that the secrets backstop marks; the longest allowed is kept", () => {
    const shown = shownOf([note(1, "Has a card"), note(2, "Pays by card"), ...crowd(6)]);
    const into = (text: string): MergeChecked => checkMerge(ask({ merge: [intoOf(text, "n1", "n2")] }), shown);
    expect(into("x".repeat(MAX_NOTE_TEXT + 1))).toMatchObject({ into: [] });
    expect(into("x".repeat(MAX_NOTE_TEXT + 1)).dropped.bad_text).toBe(1);
    expect(into("😀".repeat(MAX_NOTE_TEXT + 1)).dropped.bad_text).toBe(1);
    expect(into("   \n ").dropped.bad_text).toBe(1);
    expect(into("Her card number is 4111 1111 1111 1111").dropped.bad_text).toBe(1);
    expect(into("x".repeat(MAX_NOTE_TEXT)).into).toHaveLength(1);
    expect(into("😀".repeat(MAX_NOTE_TEXT)).into).toHaveLength(1);
  });

  it("never cuts a source: a union of sources over 8 refs is dropped (too_many_sources), 8 and a shared source are kept", () => {
    const sources = (from: number, count: number): { source: string }[] => Array.from({ length: count }, (_, at) => src(`m${from + at}`));
    const shown = shownOf([
      note(1, "one", { sources: sources(0, 3) }),
      note(2, "two", { sources: sources(3, 3) }),
      note(3, "three", { sources: sources(6, 3) }),
      note(4, "four", { sources: sources(0, 3) }),
      note(5, "five", { sources: sources(3, 2) }),
      ...crowd(8),
    ]);
    const nine = checkMerge(ask({ merge: [intoOf("all three", "n1", "n2", "n3")] }), shown);
    expect(nine.into).toEqual([]);
    expect(nine.dropped.too_many_sources).toBe(1);
    // 3 + 3 + 2 distinct is 8; a source cited by two parents counts once.
    expect(checkMerge(ask({ merge: [intoOf("eight", "n1", "n2", "n5")] }), shown).into).toHaveLength(1);
    expect(checkMerge(ask({ merge: [intoOf("six", "n1", "n2", "n4")] }), shown).into).toHaveLength(1);
    // A fact with no source at all cannot have a combined fact rest on it either.
    const bare = shownOf([note(1, "a", { sources: [] }), note(2, "b", { sources: [] }), ...crowd(6)]);
    expect(checkMerge(ask({ merge: [intoOf("both", "n1", "n2")] }), bare).into).toEqual([]);
  });

  it("takes a newer op only when the new fact is later: a later day, or the same day (or none) and later kept", () => {
    const facts = [
      note(1, "old", { day: "2025-06-01", at: 5_000 }),
      note(2, "earlier day", { day: "2025-05-01", at: 9_000 }),
      note(3, "same day, later", { day: "2025-06-01", at: 6_000 }),
      note(4, "same day, earlier", { day: "2025-06-01", at: 4_000 }),
      note(5, "no day, later", { at: 7_000 }),
      note(6, "later day", { day: "2025-07-01", at: 1_000 }),
      note(7, "x"),
      note(8, "y"),
      note(9, "z"),
      note(10, "w"),
      note(11, "v"),
      note(12, "u"),
    ];
    const shown = shownOf(facts);
    const ref = (id: number): string => [...shown].find(([, each]) => each.id === id)?.[0] as string;
    const newer = (id: number): number[][] => checkMerge(ask({ newer: [[ref(id), ref(1)]] }), shown).newer;
    expect(newer(2)).toEqual([]);
    expect(newer(4)).toEqual([]);
    expect(newer(3)).toEqual([[3, 1]]);
    expect(newer(5)).toEqual([[5, 1]]);
    expect(newer(6)).toEqual([[6, 1]]);
  });

  it("refuses a plan whole that archives over half of what the call was shown, a combined fact's parents counted, or more than the most a plan may", () => {
    const facts = Array.from({ length: 6 }, (_, at) => note(at + 1, `fact ${at}`));
    const shown = shownOf(facts);
    const half = checkMerge(ask({ merge: [sameOf(shown, "n1", "n2", "n3", "n4", "n5")] }), shown);
    expect(half).toMatchObject({ same: [], newer: [], into: [], refused: "too_many" });
    // Exactly half is not over half.
    expect(checkMerge(ask({ merge: [sameOf(shown, "n1", "n2", "n3", "n4")] }), shown).same).toEqual([[1, 2, 3, 4]]);
    expect(checkMerge(ask({ merge: [intoOf("three", "n1", "n2", "n3")] }), shown).into).toHaveLength(1);
    // Every parent of a combined fact is archived, so four of six is over half; one op refused takes the others with it.
    expect(checkMerge(ask({ merge: [intoOf("four", "n1", "n2", "n3", "n4")] }), shown)).toMatchObject({ into: [], refused: "too_many" });
    expect(checkMerge(ask({ merge: [intoOf("two", "n1", "n2")], newer: [["n6", "n3", "n4", "n5"]] }), shown)).toMatchObject({
      into: [],
      newer: [],
      refused: "too_many",
    });
    // The most a plan may archive, for a same and for a combined fact (one shared source so the union is one).
    const many = Array.from({ length: 300 }, (_, at) => note(at + 1, `fact ${at}`, { sources: [src("shared")] }));
    const refs = [...shownOf(many).keys()];
    const manyShown = shownOf(many);
    const wide = checkMerge(ask({ merge: [sameOf(manyShown, ...refs.slice(0, MERGE_MAX_ARCHIVED + 2))] }), manyShown);
    expect(wide.refused).toBe("too_many");
    const wideInto = checkMerge(ask({ merge: [intoOf("all of them", ...refs.slice(0, MERGE_MAX_ARCHIVED + 1))] }), manyShown);
    expect(wideInto).toMatchObject({ into: [], refused: "too_many" });
    expect(checkMerge(ask({ merge: [intoOf("most of them", ...refs.slice(0, MERGE_MAX_ARCHIVED))] }), manyShown).into).toHaveLength(1);
  });
});

describe("reading an answer", () => {
  it("reads a fenced object, an envelope, and merge ops with only refs and words; anything else is unreadable", () => {
    const one = { merge: [{ from: ["n1", "n2"], text: "Both" }], newer: [] };
    expect(readMerge(JSON.stringify(one))).toEqual(one);
    expect(readMerge('```json\n{"newer":[["n3","n1"]]}\n```')).toEqual({ merge: [], newer: [["n3", "n1"]] });
    expect(readMerge(JSON.stringify({ result: one }))).toEqual(one);
    expect(readMerge(JSON.stringify({ answer: { merge: [], newer: [["n2", "n1"]] } }))).toEqual({ merge: [], newer: [["n2", "n1"]] });
    expect(readMerge('{"merge":[{"from":["n1",5,"n2"],"text":"T"},"junk",{"from":["n1"]},{"text":7}],"newer":[["n1",3,"n2"],"junk"]}')).toEqual({
      merge: [{ from: ["n1", "n2"], text: "T" }],
      newer: [["n1", "n2"]],
    });
    for (const bad of [undefined, "", "no ops", "[]", '{"other":1}', '{"merge":"n1","newer":[]}', '{"merge":[],"newer":"n1"}', '{"result":"x"}']) {
      expect(readMerge(bad)).toBeUndefined();
    }
  });

  it("reads the old `same` shape as no op: a stale same list is never a plan", () => {
    expect(readMerge('{"same":[["n1","n2"]],"newer":[]}')).toEqual({ merge: [], newer: [] });
  });
});

describe("the request", () => {
  it("is one line a fact with a call-local ref, no source or topic, the date last, and the same fixed instruction for everyone", () => {
    const facts = [
      note(40, "Wants short replies", { day: "2025-03-05", said: true, topic: "preferences", key: "reply_length" }),
      note(7, "Heard it in an email", { outside: true }),
    ];
    const request = mergeRequest(facts, "2026-11-06");
    expect(request.system).toBe(MERGE_INSTRUCTION);
    const lines = request.user.split("\n").filter((line) => line.startsWith("{"));
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { r: "n1", day: "1970-01-01", ext: 1, text: "Heard it in an email" },
      { r: "n2", day: "2025-03-05", said: 1, text: "Wants short replies" },
    ]);
    expect(request.user).not.toContain("preferences");
    expect(request.user).not.toContain("reply_length");
    expect(request.user.endsWith('<today>"2026-11-06"</today>')).toBe(true);
    expect(request.refs.get("n2")?.id).toBe(40);
    expect(MERGE_INSTRUCTION).not.toContain("—");
  });

  it("tells the model a merge keeps every detail of the facts it folds and a newer must itself say the change, and that doubt means no op", () => {
    // The two senses an archive rests on: a fold that loses a detail, and a "newer" that only differs, are what the audit found wrong.
    expect(MERGE_INSTRUCTION).toContain(
      "one fact that says every name, number, place, date, reason and condition each of them says, and nothing that none of them says",
    );
    expect(MERGE_INSTRUCTION).toContain("`text` is that fact's text copied exactly");
    expect(MERGE_INSTRUCTION).toContain("The later fact itself must say that what the earlier one states has ended or changed");
    expect(MERGE_INSTRUCTION).toContain('is a "merge" or nothing, never "newer"');
    expect(MERGE_INSTRUCTION).toContain("Where you are not sure, do nothing");
    expect(MERGE_INSTRUCTION).toContain("A ref is in one op at most");
  });

  it("shows nothing a dreaming call may not: a sensitive, archived or app-written fact is left out", () => {
    const request = mergeRequest(
      [
        note(1, "fine"),
        note(2, "private", { sensitive: true }),
        note(3, "gone", { faded: true }),
        note(4, "app", { source: { by: "app", app: "x" } as never }),
      ],
      "2026-11-06",
    );
    expect([...request.refs.values()].map((each) => each.id)).toEqual([1]);
  });
});

describe("which facts a call is shown (G10)", () => {
  /** A 600-fact group about one subject, with planted pairs a year apart that share a `key`. */
  function bigGroup(): { facts: Note[]; pairs: [number, number][] } {
    const facts: Note[] = [];
    const pairs: [number, number][] = [];
    for (let id = 1; id <= 600; id++) {
      facts.push(note(id, `Fact number ${id}`));
    }
    // A pair is a fact in the first fifth of the history and one in the last fifth, which no neighbourhood by meaning would join.
    for (let pair = 0; pair < 12; pair++) {
      const [a, b] = [10 + pair * 7, 560 + pair * 3];
      facts[a - 1] = note(a, `Pair ${pair} said first`, { key: `pair_${pair}` });
      facts[b - 1] = note(b, `Pair ${pair} said a year later`, { key: `pair_${pair}` });
      pairs.push([a, b]);
    }
    return { facts, pairs };
  }
  /** Meaning here is distance in id: the nearest facts to one are the ids around it. */
  const near: Near = (id, among, limit) =>
    [...among]
      .filter((other) => other !== id)
      .sort((a, b) => Math.abs(a - id) - Math.abs(b - id) || a - b)
      .slice(0, limit);

  const together = (calls: ReturnType<typeof mergeCalls>, a: number, b: number): boolean =>
    calls.some((call) => call.facts.some((x) => x.id === a) && call.facts.some((x) => x.id === b));

  it("puts each planted pair in one call, none past the most, and every due fact in a call, when only some facts are due", () => {
    const { facts, pairs } = bigGroup();
    const due = new Set(pairs.flat());
    const calls = mergeCalls(facts, due, near, false);
    for (const [a, b] of pairs) {
      expect(together(calls, a, b)).toBe(true);
    }
    expect(calls.every((call) => call.facts.length <= MERGE_CALL_FACTS)).toBe(true);
    for (const id of due) {
      expect(calls.some((call) => call.due.includes(id))).toBe(true);
    }
  });

  it("splits the first night's partition at the most, with a pair together and every fact in a call", () => {
    const { facts, pairs } = bigGroup();
    const calls = mergeCalls(facts, new Set(facts.map((each) => each.id)), near, true);
    expect(calls.every((call) => call.facts.length <= MERGE_CALL_FACTS)).toBe(true);
    const seen = new Set(calls.flatMap((call) => call.facts.map((each) => each.id)));
    expect(seen.size).toBe(600);
    for (const [a, b] of pairs) {
      expect(together(calls, a, b)).toBe(true);
    }
    expect(calls.length).toBeGreaterThanOrEqual(5);
  });

  it("joins a pair by key when the index has no vector for either, makes one call for a small subject, and none for one fact or nothing due", () => {
    const { facts, pairs } = bigGroup();
    const blind: Near = () => [];
    const calls = mergeCalls(facts, new Set(pairs.flat()), blind, false);
    for (const [a, b] of pairs) {
      expect(together(calls, a, b)).toBe(true);
    }
    const small = [note(1, "a"), note(2, "b"), note(3, "c", { about: [TOM] })];
    expect(mergeCalls(small, new Set([1]), near, false).map((call) => call.facts.map((each) => each.id))).toEqual([[1, 2]]);
    expect(mergeCalls(small, new Set(), near, false)).toEqual([]);
    expect(mergeCalls([note(1, "alone")], new Set([1]), near, false)).toEqual([]);
  });

  it("groups by a fact's main subject, the person's own facts apart, and the largest subject first", () => {
    const facts = [
      note(1, "a"),
      note(2, "b"),
      note(3, "c"),
      note(4, "t1", { about: [TOM] }),
      note(5, "t2", { about: [TOM] }),
      mine(6, "me1"),
      mine(7, "me2"),
      note(8, "both", { about: [TOM, ANA] }),
    ];
    const calls = mergeCalls(facts, new Set(facts.map((each) => each.id)), near, false);
    expect(calls.map((call) => [call.group, call.facts.map((each) => each.id)])).toEqual([
      ["ana lima", [1, 2, 3]],
      ["tom", [4, 5, 8]],
      ["", [6, 7]],
    ]);
    expect(mergeGroupKey(facts[5] as Note)).toBe("");
  });
});

// ── The check: a second model reads each op (G11) ────────────────────────────────────────────────────────────────────────────────────────

describe("the ops of a checked plan", () => {
  const [a, b, c, d, e, f] = [
    note(1, "Keeps replies short"),
    note(2, "Wants short replies"),
    note(3, "Owns a car"),
    note(4, "Sold the car"),
    note(5, "Likes tea"),
    note(6, "Likes green tea"),
  ];
  const byId = new Map([a, b, c, d, e, f].map((each) => [each.id, each] as const));
  const checked = (over: Partial<MergeChecked> = {}): MergeChecked => ({
    same: [[1, 2]],
    newer: [[4, 3]],
    into: [{ from: [5, 6], text: "Likes tea, green tea" }],
    dropped: {
      unknown_ref: 0,
      repeated: 0,
      not_changeable: 0,
      said_behind_unsaid: 0,
      outside_takes_place: 0,
      not_newer: 0,
      keeper_unusable: 0,
      too_small: 0,
      too_many_sources: 0,
      bad_text: 0,
    },
    ...over,
  });

  it("lists same, then newer, then combined facts, each with the facts it touches and the words that would replace them", () => {
    expect(opsOf(checked(), byId)).toEqual([
      { op: { how: "merge", facts: [a, b], text: "Keeps replies short" } },
      { op: { how: "newer", facts: [d, c] } },
      { op: { how: "merge", facts: [e, f], text: "Likes tea, green tea" } },
    ]);
  });

  it("returns no op for one whose fact is missing, so it can never be asked about or accepted", () => {
    const partial = new Map([a, b, e, f].map((each) => [each.id, each] as const));
    expect(opsOf(checked(), partial).map(({ op }) => op?.how)).toEqual(["merge", undefined, "merge"]);
  });
});

describe("planOf (G11)", () => {
  const plan: MergeChecked = {
    same: [
      [1, 2],
      [3, 4],
    ],
    newer: [[6, 5]],
    into: [
      { from: [7, 8], text: "one" },
      { from: [9, 10], text: "two" },
    ],
    dropped: {
      unknown_ref: 0,
      repeated: 0,
      not_changeable: 0,
      said_behind_unsaid: 0,
      outside_takes_place: 0,
      not_newer: 0,
      keeper_unusable: 0,
      too_small: 0,
      too_many_sources: 0,
      bad_text: 0,
    },
  };

  it("keeps exactly the ops that were accepted, by their place in the order of opsOf, and nothing else", () => {
    expect(planOf(plan, new Set([0, 1, 2, 3, 4]))).toEqual({ same: plan.same, newer: plan.newer, into: plan.into });
    expect(planOf(plan, new Set([1, 4]))).toEqual({ same: [[3, 4]], newer: [], into: [{ from: [9, 10], text: "two" }] });
    expect(planOf(plan, new Set([2]))).toEqual({ same: [], newer: [[6, 5]], into: [] });
    expect(planOf(plan, new Set([3]))).toEqual({ same: [], newer: [], into: [{ from: [7, 8], text: "one" }] });
  });

  it("keeps nothing when nothing is accepted, and ignores a number that names no op", () => {
    expect(planOf(plan, new Set())).toEqual({ same: [], newer: [], into: [] });
    expect(planOf(plan, new Set([5, 6, 99, -1]))).toEqual({ same: [], newer: [], into: [] });
  });
});

describe("the check request", () => {
  /** An op over facts that carry a topic, key, quote and other subject the check must never see. */
  const rich = (id: number, text: string): Note =>
    note(id, text, {
      topic: `TOPIC${id}`,
      key: `KEY${id}`,
      about: [ANA, { name: `Other${id}`, kind: "person" }],
      sources: [{ ...src(`src${id}`), quote: `QUOTE${id}` }],
      ...(id % 2 === 0 ? { said: true as const } : {}),
    });
  const merge = (id: number, text = "Both facts"): MergeOp => ({ how: "merge", facts: [rich(id, `first ${id}`), rich(id + 1, `second ${id}`)], text });

  it("is built only from the ops' facts and words: no topic, key, quote, source, other subject or any fact not in an op", () => {
    const [call] = verifyRequests([merge(10, "Folded   words"), { how: "newer", facts: [rich(20, "later"), rich(21, "earlier")] }]);
    expect(call?.system).toBe(VERIFY_INSTRUCTION);
    const lines = (call?.user ?? "").split("\n").filter((line) => line.startsWith("{"));
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        i: 1,
        how: "merge",
        facts: [
          { r: "n1", day: "1970-01-01", said: 1, text: "first 10" },
          { r: "n2", day: "1970-01-01", text: "second 10" },
        ],
        text: "Folded words",
      },
      { i: 2, how: "newer", later: { r: "n1", day: "1970-01-01", said: 1, text: "later" }, earlier: [{ r: "n2", day: "1970-01-01", text: "earlier" }] },
    ]);
    for (const hidden of ["TOPIC", "KEY", "QUOTE", "src", "Other", "Ana"]) {
      expect(call?.user).not.toContain(hidden);
    }
    expect(VERIFY_INSTRUCTION).not.toContain("—");
  });

  it("chunks at 20 ops a call, numbers each from 1, maps a number back to its op, and skips an op that is undefined", () => {
    const ops = Array.from({ length: 45 }, (_, at): MergeOp | undefined => (at === 3 ? undefined : merge(100 + at * 2)));
    const calls = verifyRequests(ops);
    expect(VERIFY_CALL_OPS).toBe(20);
    expect(calls.map((call) => call.at.length)).toEqual([20, 20, 4]);
    expect(calls[0]?.at).toEqual([0, 1, 2, ...Array.from({ length: 17 }, (_, at) => at + 4)]);
    expect(calls[2]?.at).toEqual([41, 42, 43, 44]);
    for (const call of calls) {
      const numbers = call.user
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => (JSON.parse(line) as { i: number }).i);
      expect(numbers).toEqual(call.at.map((_, at) => at + 1));
    }
    // Number 4 of the first call is op 4 (index 4), since index 3 was not asked: the words of op 4 are the fourth line.
    expect(calls[0]?.user).toContain(`first ${100 + 4 * 2}`);
    expect(calls[0]?.user).not.toContain(`first ${100 + 3 * 2}"`);
    expect(verifyRequests([])).toEqual([]);
    expect(verifyRequests([undefined])).toEqual([]);
  });
});

describe("reading the check's answer (G11)", () => {
  it("accepts only the numbers marked ok true; a number it left out, marked false or marked anything else is not accepted", () => {
    const read = readVerify(
      '{"ops":[{"i":1,"ok":true,"why":"same"},{"i":2,"ok":false,"why":"adds"},{"i":3,"ok":"true"},{"i":4,"ok":1},{"i":"5","ok":true},{"i":7,"ok":true},{"ok":true}]}',
    );
    expect([...(read ?? [])].sort()).toEqual([1, 7]);
    expect(readVerify('```json\n{"ops":[{"i":2,"ok":true,"why":""}]}\n```')).toEqual(new Set([2]));
    expect(readVerify('{"result":[{"i":3,"ok":true}]}')).toEqual(new Set([3]));
    expect(readVerify('[{"i":1,"ok":true}]')).toEqual(new Set([1]));
    expect(readVerify('{"ops":[]}')).toEqual(new Set());
    expect(readVerify('{"ops":["junk",null,3]}')).toEqual(new Set());
  });

  it("is undefined for anything that is not a list of verdicts", () => {
    for (const bad of [
      undefined,
      "",
      "all fine",
      "ok",
      "true",
      "{}",
      '{"ops":"yes"}',
      '{"ops":{"i":1,"ok":true}}',
      '{"other":[{"i":1,"ok":true}]}',
      "null",
      "[",
      '{"ops":',
    ]) {
      expect(readVerify(bad)).toBeUndefined();
    }
  });
});
