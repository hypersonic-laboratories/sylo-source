// A fact's sources as every store checks, merges and erases them, and the backfill that gives older notes theirs: the rules both stores share,
// tried here without a store.
import { describe, expect, it } from "vitest";
import {
  type BackfillNote,
  checkedOrigin,
  checkedRef,
  checkedRefs,
  countedSource,
  forgottenSource,
  importOrigin,
  inTheClear,
  isSourceId,
  isSourceKind,
  knownSourceKinds,
  listedSources,
  MAX_QUOTE,
  MAX_SOURCE_REFS,
  madeSource,
  mergeRefs,
  newSourceId,
  occasionOrigin,
  originKey,
  planBackfill,
  planForget,
  readRefs,
  refsAfterTombstone,
  type Source,
  SourceOriginRefused,
  type SourceRef,
  SourceRefused,
  sourceKey,
  threadOf,
} from "./sources.ts";

/** Twenty-two characters of base64url, as a source's id is, from a number. */
function id(n: number): string {
  return `s${String(n).padStart(21, "0")}`;
}

function refusal(make: () => unknown): string {
  try {
    make();
  } catch (error) {
    if (error instanceof SourceRefused || error instanceof SourceOriginRefused) {
      return error.code;
    }
    throw error;
  }
  return "kept";
}

function counter(): () => string {
  let n = 0;
  return () => id(++n);
}

describe("a source's id", () => {
  it("is 22 base64url characters from the random source it is given, and nothing else", () => {
    let calls = 0;
    const random = (length: number) => {
      calls++;
      return new Uint8Array(length).fill(calls);
    };
    const one = newSourceId(random);
    const other = newSourceId(random);
    expect(one).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(isSourceId(one)).toBe(true);
    expect(one).not.toBe(other);
    expect(newSourceId(() => new Uint8Array(16).fill(1))).toBe(newSourceId(() => new Uint8Array(16).fill(1)));
  });

  it("is recognised by its shape alone", () => {
    expect(isSourceId(id(1))).toBe(true);
    expect(isSourceId("short")).toBe(false);
    expect(isSourceId(`${id(1)}x`)).toBe(false);
    expect(isSourceId("sssssssssssssssssssss+")).toBe(false);
  });
});

describe("a ref", () => {
  it("keeps a source and the quote, trimmed", () => {
    expect(checkedRef({ source: id(1), quote: "  I take 20mg  " })).toEqual({ source: id(1), quote: "I take 20mg" });
    expect(checkedRef({ source: id(1) })).toEqual({ source: id(1) });
  });

  it("removes the format characters a quote may not hold but keeps the joiners, before it trims and counts", () => {
    const chars = (...points: number[]): string => String.fromCodePoint(...points);
    const Zwsp = chars(0x200b);
    const Rlo = chars(0x202e);
    const Zwj = chars(0x200d);
    const Zwnj = chars(0x200c);
    // a right-to-left override, a zero-width space, a soft hyphen, a byte order mark and a language tag, around words
    const hidden = `${Rlo}evil${Zwsp} ${chars(0xad)}text${chars(0xfeff, 0xe0041)}`;
    expect(checkedRef({ source: id(1), quote: `  ${hidden}  ` })).toEqual({ source: id(1), quote: "evil text" });
    // the joiners that emoji and some scripts need stay
    const family = `${chars(0x1f468)}${Zwj}${chars(0x1f469)}`;
    expect(checkedRef({ source: id(1), quote: family })).toEqual({ source: id(1), quote: family });
    expect(checkedRef({ source: id(1), quote: `a${Zwnj}b` })).toEqual({ source: id(1), quote: `a${Zwnj}b` });
    // a quote of nothing else is none, and the characters do not count against the limit
    expect(checkedRef({ source: id(1), quote: `${Zwsp}${Rlo}` })).toEqual({ source: id(1) });
    expect(checkedRef({ source: id(1), quote: `${"x".repeat(MAX_QUOTE)}${Zwsp}` })).toEqual({ source: id(1), quote: "x".repeat(MAX_QUOTE) });
  });

  it("takes an empty quote as none and drops what it doesn't know", () => {
    expect(checkedRef({ source: id(1), quote: "   " })).toEqual({ source: id(1) });
    expect(checkedRef({ source: id(1), quote: "x", extra: "y" })).toEqual({ source: id(1), quote: "x" });
  });

  it("holds a quote to MAX_QUOTE code points, not UTF-16 units", () => {
    expect(MAX_QUOTE).toBe(200);
    expect(checkedRef({ source: id(1), quote: "a".repeat(200) }).quote).toHaveLength(200);
    expect(refusal(() => checkedRef({ source: id(1), quote: "a".repeat(201) }))).toBe("quote_too_long");
    const emoji = "😀".repeat(200);
    expect(checkedRef({ source: id(1), quote: emoji }).quote).toBe(emoji);
    expect(refusal(() => checkedRef({ source: id(1), quote: `${emoji}😀` }))).toBe("quote_too_long");
  });

  it("refuses a quote that is not one line of text", () => {
    for (const quote of ["two\nlines", "tab\there", "a\rb", "a\u0085b", "a\u2028b", "a\u2029b", "bell\u0007", "nul\u0000"]) {
      expect(refusal(() => checkedRef({ source: id(1), quote }))).toBe("quote_not_one_line");
    }
    expect(refusal(() => checkedRef({ source: id(1), quote: "half \ud83d" }))).toBe("quote_not_text");
  });

  it("refuses a source that is not an id, and what is not a ref", () => {
    expect(refusal(() => checkedRef({ source: "abc" }))).toBe("source_id");
    expect(refusal(() => checkedRef({ source: `${id(1)}=` }))).toBe("source_id");
    expect(refusal(() => checkedRef({}))).toBe("sources_malformed");
    expect(refusal(() => checkedRef(null))).toBe("sources_malformed");
    expect(refusal(() => checkedRef("x"))).toBe("sources_malformed");
    expect(refusal(() => checkedRef({ source: id(1), quote: 3 }))).toBe("sources_malformed");
  });

  it("says nothing of the quote when it refuses one", () => {
    try {
      checkedRef({ source: id(1), quote: `secret\n${"x".repeat(300)}` });
    } catch (error) {
      expect((error as Error).message).not.toContain("secret");
    }
  });
});

describe("a fact's refs", () => {
  it("are 1 to MAX_SOURCE_REFS, in the order given, so the first stays first", () => {
    expect(MAX_SOURCE_REFS).toBe(8);
    const refs = Array.from({ length: 8 }, (_, n) => ({ source: id(n + 1) }));
    expect(checkedRefs(refs)).toEqual(refs);
    expect(refusal(() => checkedRefs([]))).toBe("sources_empty");
    expect(refusal(() => checkedRefs([...refs, { source: id(9) }]))).toBe("sources_too_many");
  });

  it("name no source twice, however the quotes differ", () => {
    expect(refusal(() => checkedRefs([{ source: id(1) }, { source: id(2) }, { source: id(1), quote: "again" }]))).toBe("sources_twice");
  });

  it("are a list of refs and nothing else, a hole included", () => {
    expect(refusal(() => checkedRefs("x"))).toBe("sources_malformed");
    expect(refusal(() => checkedRefs({ 0: { source: id(1) }, length: 1 }))).toBe("sources_malformed");
    // biome-ignore lint/suspicious/noSparseArray: a hole is the case
    expect(refusal(() => checkedRefs([{ source: id(1) }, , { source: id(2) }]))).toBe("sources_malformed");
  });

  it("are read back from a payload as checkedRefs would keep them, or not at all", () => {
    expect(readRefs([{ source: id(1), quote: " hi " }])).toEqual([{ source: id(1), quote: "hi" }]);
    expect(readRefs(undefined)).toBeUndefined();
    expect(readRefs(null)).toBeUndefined();
    expect(readRefs([{ source: "bad" }])).toBeUndefined();
    expect(readRefs([])).toBeUndefined();
  });
});

describe("merging refs", () => {
  const one: SourceRef = { source: id(1), quote: "first" };

  it("adds a ref to a new source last", () => {
    expect(mergeRefs([one], [{ source: id(2) }])).toEqual([one, { source: id(2) }]);
    expect(mergeRefs(undefined, [{ source: id(2) }])).toEqual([{ source: id(2) }]);
  });

  it("adds nothing for a source the fact already has, but takes a quote it lacked", () => {
    expect(mergeRefs([one], [{ source: id(1), quote: "other" }])).toEqual([one]);
    expect(mergeRefs([{ source: id(1) }], [{ source: id(1), quote: "now" }])).toEqual([{ source: id(1), quote: "now" }]);
    expect(mergeRefs([{ source: id(1) }], [{ source: id(1) }])).toEqual([{ source: id(1) }]);
  });

  it("drops the oldest after the first once there are more than eight", () => {
    const eight = Array.from({ length: 8 }, (_, n) => ({ source: id(n + 1) }));
    const merged = mergeRefs(eight, [{ source: id(9) }]);
    expect(merged).toHaveLength(8);
    expect(merged.map((ref) => ref.source)).toEqual([id(1), id(3), id(4), id(5), id(6), id(7), id(8), id(9)]);
    const many = mergeRefs(eight, [{ source: id(9) }, { source: id(10) }, { source: id(11) }]);
    expect(many.map((ref) => ref.source)).toEqual([id(1), id(5), id(6), id(7), id(8), id(9), id(10), id(11)]);
  });

  it("changes nothing it was handed", () => {
    const existing = [one];
    mergeRefs(existing, [{ source: id(2) }]);
    expect(existing).toEqual([one]);
  });
});

describe("what an erased source leaves in a fact", () => {
  const refs: SourceRef[] = [{ source: id(1), quote: "my words" }, { source: id(2), quote: "other words" }, { source: id(3) }];

  it("strips the quote of every ref to a deleted source and keeps the source", () => {
    expect(refsAfterTombstone(refs, new Set([id(1), id(3)]))).toEqual([{ source: id(1) }, { source: id(2), quote: "other words" }, { source: id(3) }]);
    expect(refsAfterTombstone(refs, [id(2)])).toEqual([{ source: id(1), quote: "my words" }, { source: id(2) }, { source: id(3) }]);
  });

  it("hands back the same list when no quote was to go, and none for none", () => {
    expect(refsAfterTombstone(refs, new Set([id(3), id(9)]))).toBe(refs);
    expect(refsAfterTombstone(refs, new Set())).toBe(refs);
    expect(refsAfterTombstone(undefined, new Set([id(1)]))).toBeUndefined();
  });

  it("leaves no word of the quote anywhere in what it returns", () => {
    expect(JSON.stringify(refsAfterTombstone(refs, [id(1), id(2)]))).not.toMatch(/words/);
  });
});

describe("forgetting everything from a source", () => {
  it("removes the facts whose only ref it is and trims the others", () => {
    const plan = planForget(
      [
        { id: 1, sources: [{ source: id(1) }] },
        { id: 2, sources: [{ source: id(1), quote: "q" }, { source: id(2) }] },
        { id: 3, sources: [{ source: id(2) }] },
        { id: 4 },
        { id: 5, sources: [{ source: id(3) }, { source: id(1) }] },
      ],
      id(1),
    );
    expect(plan.remove).toEqual([1]);
    expect(plan.trim).toEqual([
      { id: 2, sources: [{ source: id(2) }] },
      { id: 5, sources: [{ source: id(3) }] },
    ]);
  });
});

describe("a source's origin", () => {
  it("is held to the limits and made into the closed set", () => {
    expect(checkedOrigin({ kind: "message", thread: "t_1", seq: 4 })).toEqual({ kind: "message", thread: "t_1", seq: 4 });
    expect(checkedOrigin({ kind: "message", seq: 4 })).toEqual({ kind: "message", seq: 4 });
    expect(refusal(() => checkedOrigin({ kind: "message", seq: 0 }))).toBe("bad_seq");
    expect(refusal(() => checkedOrigin({ kind: "message", seq: 1.5 }))).toBe("bad_seq");
    expect(refusal(() => checkedOrigin({ kind: "message", thread: "bad thread!", seq: 1 }))).toBe("bad_thread");
    expect(refusal(() => checkedOrigin({ kind: "conversation", thread: "x".repeat(65) }))).toBe("bad_thread");
    expect(refusal(() => checkedOrigin({ kind: "import", batch: "bad batch" }))).toBe("bad_batch");
    for (const kind of ["File", "", "1file", "has space", "x".repeat(25), "attach-ment"]) {
      expect(
        refusal(() => checkedOrigin({ kind })),
        kind,
      ).toBe("bad_origin");
    }
    expect(refusal(() => checkedOrigin(null as never))).toBe("bad_origin");
    expect(checkedOrigin({ kind: "import", batch: "b-1", from: "ChatGPT" as never })).toEqual({ kind: "import", batch: "b-1", from: "chatgpt" });
    expect(checkedOrigin({ kind: "import", from: "paste" as never })).toEqual({ kind: "import", from: "unknown" });
    expect(checkedOrigin({ kind: "entry" })).toEqual({ kind: "entry" });
  });

  it("maps an import's word to the closed set", () => {
    expect(["chatgpt", "claude", "gemini", "meta", "muse", "file"].map(importOrigin)).toEqual(["chatgpt", "claude", "gemini", "meta", "muse", "file"]);
    expect(["paste", "", undefined, "Claude", "something else"].map(importOrigin)).toEqual(["unknown", "unknown", "unknown", "claude", "unknown"]);
  });

  it("finds a source again by the origin it was made from, and an entry never", () => {
    const origins = [
      { kind: "import", batch: "b1" },
      { kind: "message", thread: "t1", seq: 3 },
      { kind: "message", seq: 3 },
      { kind: "conversation", thread: "t1" },
      { kind: "conversation" },
    ] as const;
    for (const origin of origins) {
      expect(sourceKey(madeSource(origin, id(1), 5))).toBe(originKey(origin));
    }
    expect(new Set(origins.map(originKey)).size).toBe(origins.length);
    expect(originKey({ kind: "entry" })).toBeUndefined();
    expect(sourceKey(madeSource({ kind: "entry" }, id(1), 5))).toBeUndefined();
  });

  it("finds the conversation of one occasion by that occasion, and the one made before keys by its thread alone", () => {
    const first = { kind: "conversation", thread: "t1", key: "run-1", seq: 4, title: "Packing" } as const;
    const second = { kind: "conversation", thread: "t1", key: "run-2", seq: 4 } as const;
    const shared = { kind: "conversation", thread: "t1" } as const;
    for (const origin of [first, second, shared]) {
      expect(sourceKey(madeSource(origin, id(1), 5))).toBe(originKey(origin));
    }
    expect(new Set([first, second, shared, { kind: "conversation" }, { kind: "conversation", key: "run-1" }].map(originKey)).size).toBe(5);
  });
});

describe("the conversation of one occasion", () => {
  it("is anchored to the message that started it, called by its title, and keeps its key", () => {
    expect(madeSource({ kind: "conversation", thread: "t1", seq: 4, key: "run-1", title: "Packing" }, id(1), 10)).toEqual({
      source: id(1),
      kind: "conversation",
      at: 10,
      version: 1,
      state: "kept",
      title: "Packing",
      anchor: { thread: "t1", seq: 4 },
      key: "run-1",
    });
    expect(madeSource({ kind: "conversation", key: "turn-1" }, id(2), 10).anchor).toBeUndefined();
    expect(madeSource({ kind: "conversation", thread: "t1", key: "turn-1" }, id(2), 10).anchor).toEqual({ thread: "t1" });
  });

  it("is made from an id, a thread, a message and a title that are cut to what a source keeps", () => {
    expect(occasionOrigin({ id: "run:1/a", thread: "t1", seq: 4, title: "  Plan\nthe  trip\u2028now " })).toEqual({
      kind: "conversation",
      thread: "t1",
      seq: 4,
      key: "run_1_a",
      title: "Plan the trip now",
    });
    const long = occasionOrigin({ id: "x".repeat(90), title: "é".repeat(300) });
    expect(long).toMatchObject({ key: "x".repeat(64) });
    expect([...(long as { title: string }).title]).toHaveLength(120);
    expect(occasionOrigin({ id: "run-1", seq: 0, title: " \u200b " })).toEqual({ kind: "conversation", key: "run-1" });
    expect(() => checkedOrigin(occasionOrigin({ id: "run-1", seq: 3, title: "A task\u0007title" }))).not.toThrow();
  });

  it("dates a source by when its message was sent, never later than the fact that first cites it, and ignores a time that is not one", () => {
    const made = (sent: unknown, at = 5000) => madeSource(checkedOrigin({ kind: "message", seq: 3, sent } as never), id(1), at).at;
    expect(made(1000)).toBe(1000);
    expect(made(5000)).toBe(5000);
    // a message cannot have been sent after the fact that cites it; nor is a time a negative, fractional or non-number
    expect(made(9000)).toBe(5000);
    expect(made(-1)).toBe(5000);
    expect(made(1.5)).toBe(5000);
    expect(made("1000")).toBe(5000);
    expect(madeSource(checkedOrigin({ kind: "conversation", seq: 3, key: "run-1", sent: 700 }), id(2), 5000).at).toBe(700);
    // a conversation of no message has no time of one's: only an occasion that names its starting message carries it
    expect(occasionOrigin({ id: "run-1", sent: 700 })).not.toHaveProperty("sent");
    expect(occasionOrigin({ id: "run-1", seq: 2, sent: 700 })).toMatchObject({ sent: 700 });
    // the time is not what finds the source again
    expect(originKey({ kind: "message", seq: 3, sent: 1 })).toBe(originKey({ kind: "message", seq: 3 }));
  });

  it("keeps the joiners of a title, drops its other format characters, and refuses an occasion with no id", () => {
    const joined = ["a", "b"].join("\u200D");
    expect(occasionOrigin({ id: "run-1", title: `${joined}\u202E\u200B` })).toMatchObject({ title: joined });
    // an empty id would otherwise fall onto the one source every fact of a thread shared
    expect(refusal(() => occasionOrigin({ id: "" }))).toBe("bad_key");
  });

  it("is refused with a seq or a key that is not one", () => {
    expect(refusal(() => checkedOrigin({ kind: "conversation", seq: 0 }))).toBe("bad_seq");
    expect(refusal(() => checkedOrigin({ kind: "conversation", key: "a b" }))).toBe("bad_key");
    expect(checkedOrigin({ kind: "conversation", thread: "t1", seq: 2, key: "run-1" })).toEqual({ kind: "conversation", thread: "t1", seq: 2, key: "run-1" });
  });
});

describe("a source made and forgotten", () => {
  it("is made kept, at version 1, with the anchor of its origin", () => {
    expect(madeSource({ kind: "message", thread: "t1", seq: 3 }, id(1), 10)).toEqual({
      source: id(1),
      kind: "message",
      at: 10,
      version: 1,
      state: "kept",
      anchor: { thread: "t1", seq: 3 },
    });
    expect(madeSource({ kind: "import", batch: "b1", from: "claude" }, id(2), 10)).toMatchObject({ kind: "import", from: "claude", batch: "b1" });
    expect(madeSource({ kind: "import" }, id(2), 10).from).toBe("unknown");
    expect(madeSource({ kind: "conversation" }, id(3), 10).anchor).toBeUndefined();
    expect(madeSource({ kind: "conversation", thread: "t1" }, id(3), 10).anchor).toEqual({ thread: "t1" });
  });

  it("is deleted with its kind, time, anchor and ids kept, one version on", () => {
    const made = madeSource({ kind: "message", thread: "t1", seq: 3 }, id(1), 10);
    const gone = forgottenSource(made, 99);
    expect(gone).toEqual({ ...made, state: "deleted", deletedAt: 99, version: 2 });
    expect(forgottenSource(gone, 200)).toBe(gone);
  });

  it("carries its count of facts only beside it", () => {
    const made = madeSource({ kind: "entry" }, id(1), 10);
    expect(countedSource(made, 3)).toEqual({ ...made, facts: 3 });
    expect("facts" in made).toBe(false);
  });

  it("tells the thread of a message or a conversation and no other", () => {
    expect(threadOf(madeSource({ kind: "message", thread: "t1", seq: 3 }, id(1), 1))).toBe("t1");
    expect(threadOf(madeSource({ kind: "message", seq: 3 }, id(1), 1))).toBeUndefined();
    expect(threadOf(madeSource({ kind: "conversation", thread: "t2" }, id(1), 1))).toBe("t2");
    expect(threadOf(madeSource({ kind: "import", batch: "t1" }, id(1), 1))).toBeUndefined();
  });
});

describe("listing sources", () => {
  const sources: Source[] = [
    { ...madeSource({ kind: "entry" }, "a".repeat(22), 5) },
    { ...madeSource({ kind: "message", seq: 1 }, "b".repeat(22), 5) },
    { ...madeSource({ kind: "import", batch: "x" }, "c".repeat(22), 9) },
    { ...madeSource({ kind: "entry" }, "d".repeat(22), 1) },
  ];

  it("goes newest first by time then id, both descending", () => {
    expect(listedSources(sources, { limit: 10 }).map((each) => each.source[0])).toEqual(["c", "b", "a", "d"]);
  });

  it("goes on after a cursor, even through sources made at one time", () => {
    const first = listedSources(sources, { limit: 2 });
    expect(first.map((each) => each.source[0])).toEqual(["c", "b"]);
    const last = first.at(-1);
    const next = listedSources(sources, { limit: 2, before: { at: last?.at ?? 0, source: last?.source ?? "" } });
    expect(next.map((each) => each.source[0])).toEqual(["a", "d"]);
  });

  it("lists one kind when asked and at most the limit", () => {
    expect(listedSources(sources, { limit: 10, kind: "entry" }).map((each) => each.source[0])).toEqual(["a", "d"]);
    expect(listedSources(sources, { limit: 1, kind: "entry" })).toHaveLength(1);
    expect(listedSources(sources, { limit: 0 })).toEqual([]);
  });
});

describe("the backfill", () => {
  /** Where each seq is: a side thread by its id, `main`, or nowhere. */
  const inThread = (map: Record<number, string | undefined>) => (seq: number) => {
    const place = map[seq];
    if (place === undefined) {
      return undefined;
    }
    return place === "main" ? {} : { thread: place };
  };

  const notes: BackfillNote[] = [
    { id: 1, at: 100, by: "import", from: "chatgpt", batch: "b1" },
    { id: 2, at: 101, by: "import", from: "chatgpt", batch: "b1" },
    { id: 3, at: 102, by: "import", from: "paste", batch: "b2" },
    { id: 4, at: 200, by: "sylo", seq: 7 },
    { id: 5, at: 201, by: "sylo", seq: 7 },
    { id: 6, at: 202, by: "sylo", seq: 9 },
    { id: 7, at: 300, by: "you" },
    { id: 8, at: 301, by: "you" },
    { id: 9, at: 400, by: "sylo" },
    { id: 10, at: 401, by: "sylo" },
  ];
  const threads = inThread({ 7: "main", 9: "side_1" });

  it("makes one import source per batch, one message source per seq, one entry per note of the person's and one shared conversation", () => {
    const plan = planBackfill(notes, threads, counter(), 1000);
    const kinds = plan.sources.map((each) => each.kind);
    expect(kinds).toEqual(["import", "import", "message", "message", "entry", "entry", "conversation"]);
    const byId = new Map(plan.refs.map((ref) => [ref.id, ref.sources[0]?.source]));
    expect(byId.get(1)).toBe(byId.get(2));
    expect(byId.get(3)).not.toBe(byId.get(1));
    expect(byId.get(4)).toBe(byId.get(5));
    expect(byId.get(6)).not.toBe(byId.get(4));
    expect(byId.get(7)).not.toBe(byId.get(8));
    expect(byId.get(9)).toBe(byId.get(10));
    expect(plan.refs.every((ref) => ref.sources.length === 1 && ref.sources[0]?.quote === undefined)).toBe(true);
  });

  it("gives each source its kind, anchor, import origin and earliest time", () => {
    const plan = planBackfill(notes, threads, counter(), 1000);
    const get = (note: number) => plan.sources.find((each) => each.source === plan.refs.find((ref) => ref.id === note)?.sources[0]?.source);
    expect(get(1)).toMatchObject({ kind: "import", from: "chatgpt", batch: "b1", at: 100, state: "kept", version: 1 });
    expect(get(3)).toMatchObject({ kind: "import", from: "unknown", batch: "b2" });
    expect(get(4)).toMatchObject({ kind: "message", anchor: { seq: 7 }, at: 200 });
    expect(get(4)?.anchor).not.toHaveProperty("thread");
    expect(get(6)).toMatchObject({ kind: "message", anchor: { thread: "side_1", seq: 9 } });
    expect(get(7)).toMatchObject({ kind: "entry", at: 300 });
    expect(get(9)).toMatchObject({ kind: "conversation", at: 400 });
    expect(get(9)?.anchor).toBeUndefined();
  });

  it("takes the earliest note's time even when its notes come out of order", () => {
    const plan = planBackfill(
      [
        { id: 5, at: 900, by: "sylo", seq: 1 },
        { id: 2, at: 500, by: "sylo", seq: 1 },
      ],
      threads,
      counter(),
      1000,
    );
    expect(plan.sources).toHaveLength(1);
    expect(plan.sources[0]?.at).toBe(500);
    expect(plan.refs.map((ref) => ref.id)).toEqual([2, 5]);
  });

  it("makes a message source deleted when its message is gone", () => {
    const plan = planBackfill([{ id: 1, at: 5, by: "sylo", seq: 42 }], threads, counter(), 1000);
    expect(plan.sources[0]).toMatchObject({ kind: "message", state: "deleted", deletedAt: 1000, anchor: { seq: 42 } });
  });

  it("is the same for the same notes and ids, whatever order they are handed in", () => {
    const first = planBackfill(notes, threads, counter(), 1000);
    expect(planBackfill(notes, threads, counter(), 1000)).toEqual(first);
    expect(planBackfill(notes.toReversed(), threads, counter(), 1000)).toEqual(first);
  });

  it("makes nothing when run again over notes that have their refs", () => {
    const plan = planBackfill(notes, threads, counter(), 1000);
    const done = notes.map((note) => ({ ...note, sources: plan.refs.find((ref) => ref.id === note.id)?.sources ?? [] }));
    const again = planBackfill(done, threads, counter(), 2000);
    expect(again).toEqual({ sources: [], refs: [] });
  });

  it("goes on in chunks, finding what an earlier chunk made rather than making it twice", () => {
    const makeId = counter();
    const first = planBackfill(notes.slice(0, 2), threads, makeId, 1000);
    const second = planBackfill(notes.slice(2, 6), threads, makeId, 1000, first.sources);
    const third = planBackfill(notes.slice(6), threads, makeId, 1000, [...first.sources, ...second.sources]);
    const together = planBackfill(notes, threads, counter(), 1000);
    expect([...first.sources, ...second.sources, ...third.sources].map((each) => each.kind)).toEqual(together.sources.map((each) => each.kind));
    const gotten = new Map([...first.refs, ...second.refs, ...third.refs].map((ref) => [ref.id, ref.sources[0]?.source]));
    expect(gotten.get(1)).toBe(gotten.get(2));
    const sharedImport = planBackfill([{ id: 20, at: 300, by: "import", from: "chatgpt", batch: "b1" }], threads, makeId, 1000, first.sources);
    expect(sharedImport.sources).toEqual([]);
    expect(sharedImport.refs[0]?.sources[0]?.source).toBe(gotten.get(1));
  });

  it("reads nothing of a note's words", () => {
    const withWords = notes.map((note) => ({ ...note, text: "a secret", topic: "Health" }));
    expect(planBackfill(withWords, threads, counter(), 1000)).toEqual(planBackfill(notes, threads, counter(), 1000));
    expect(JSON.stringify(planBackfill(withWords, threads, counter(), 1000))).not.toContain("secret");
  });

  it("files an import-authored note with no batch under one shared import of unknown origin", () => {
    const plan = planBackfill(
      [
        { id: 1, at: 1, by: "import" },
        { id: 2, at: 2, by: "import" },
      ],
      threads,
      counter(),
      10,
    );
    expect(plan.sources).toHaveLength(1);
    expect(plan.sources[0]).toMatchObject({ kind: "import", from: "unknown" });
  });
});

describe("a source of a kind this version does not name", () => {
  it("names the kinds it knows, and takes any other token as a kind", () => {
    expect(knownSourceKinds).toEqual(["import", "message", "conversation", "file", "email", "entry", "document", "photo", "audio", "link", "calendar"]);
    for (const kind of ["podcast", "x", "a_1", "a".repeat(24)]) {
      expect(isSourceKind(kind), kind).toBe(true);
    }
    for (const kind of ["Podcast", "1a", "_a", "a-b", "a".repeat(25), ""]) {
      expect(isSourceKind(kind), kind).toBe(false);
    }
  });

  it("is never refused by the origin check, whether the version names it or not", () => {
    const others = [...knownSourceKinds.filter((kind) => !["import", "message", "conversation", "entry"].includes(kind)), "podcast", "attachment_like"];
    for (const kind of others) {
      expect(checkedOrigin({ kind, key: "k_1" }), kind).toMatchObject({ kind, key: "k_1" });
    }
    expect(refusal(() => checkedOrigin({ kind: "document", key: "has space" }))).toBe("bad_key");
    expect(refusal(() => checkedOrigin({ kind: "document", key: "k".repeat(65) }))).toBe("bad_key");
  });

  it("is made with its kind, key, media type and title, and found again by kind and key", () => {
    const origin = checkedOrigin({ kind: "podcast", key: "ep_9", mime: " audio/mpeg ", title: "  Episode nine  " });
    const made = madeSource(origin, id(1), 5);
    expect(made).toEqual({ source: id(1), kind: "podcast", at: 5, version: 1, state: "kept", key: "ep_9", mime: "audio/mpeg", title: "Episode nine" });
    expect(sourceKey(made)).toBe(originKey(origin));
    expect(originKey({ kind: "podcast", key: "ep_9" })).not.toBe(originKey({ kind: "document", key: "ep_9" }));
    expect(originKey({ kind: "podcast" })).toBeUndefined();
    expect(sourceKey(madeSource({ kind: "podcast" }, id(2), 5))).toBeUndefined();
  });

  it("holds a media type to 100 code points and a title to 120, one line each", () => {
    expect(checkedOrigin({ kind: "photo", mime: "a".repeat(100) }).mime).toHaveLength(100);
    expect(refusal(() => checkedOrigin({ kind: "photo", mime: "a".repeat(101) }))).toBe("bad_mime");
    expect(refusal(() => checkedOrigin({ kind: "photo", mime: "image/png\n" + "x" }))).toBe("bad_mime");
    expect(checkedOrigin({ kind: "photo", title: "😀".repeat(120) }).title).toBe("😀".repeat(120));
    expect(refusal(() => checkedOrigin({ kind: "photo", title: "😀".repeat(121) }))).toBe("bad_title");
    expect(refusal(() => checkedOrigin({ kind: "photo", title: "two\nlines" }))).toBe("bad_title");
    expect(refusal(() => checkedOrigin({ kind: "photo", title: "half \ud83d" }))).toBe("bad_title");
    expect(checkedOrigin({ kind: "photo", title: "   " })).not.toHaveProperty("title");
    expect(checkedOrigin({ kind: "message", seq: 1, title: " a " })).toMatchObject({ title: "a" });
    expect(madeSource({ kind: "message", seq: 1, title: "a", mime: "text/plain" }, id(1), 1)).toMatchObject({ title: "a", mime: "text/plain" });
  });

  it("is kept through listing, forgetting, the thread rule and the backfill, never dropped", () => {
    const podcast = madeSource({ kind: "podcast", key: "ep_9", title: "Nine" }, id(1), 50);
    const mail = madeSource({ kind: "email", key: "m1" }, id(2), 40);
    expect(listedSources([mail, podcast], { limit: 10 }).map((each) => each.kind)).toEqual(["podcast", "email"]);
    expect(listedSources([mail, podcast], { limit: 10, kind: "podcast" })).toEqual([podcast]);
    expect(forgottenSource(podcast, 99)).toEqual({ ...podcast, state: "deleted", deletedAt: 99, version: 2 });
    expect(threadOf(podcast)).toBeUndefined();
    expect(planForget([{ id: 1, sources: [{ source: podcast.source }] }], podcast.source).remove).toEqual([1]);
    const plan = planBackfill([{ id: 1, at: 1, by: "you" }], () => ({}), counter(), 10, [podcast, mail]);
    expect(plan.sources.map((each) => each.kind)).toEqual(["entry"]);
  });

  it("is not named in the clear: what a store keeps outside the seal is the id, time, version, state and deletion time", () => {
    const made = forgottenSource(madeSource({ kind: "podcast", key: "ep_9", mime: "audio/mpeg", title: "Nine" }, id(1), 5), 9);
    const outside = inTheClear(made);
    expect(outside).toEqual({ source: id(1), at: 5, version: 2, state: "deleted", deletedAt: 9 });
    expect(JSON.stringify(outside)).not.toMatch(/podcast|audio|Nine|ep_9/);
    expect(inTheClear(madeSource({ kind: "message", seq: 3 }, id(2), 1))).toEqual({ source: id(2), at: 1, version: 1, state: "kept" });
  });
});
