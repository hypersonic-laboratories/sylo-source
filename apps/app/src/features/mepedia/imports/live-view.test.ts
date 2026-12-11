import { describe, expect, it } from "vitest";

import type { LocalImport } from "../../chat/paste/import-desk";
import type { Reading } from "../../chat/paste/import-words";
import type { NotedLine } from "../noted/source";
import type { PageEntry } from "../pages/source";
import { type ImportLive, JUST_MADE_MS, type LiveInput, liveView, ROWS, titleOf } from "./live-view";
import { FORGOTTEN, history as historyOf, IN_FORGOTTEN, READING, REPEAT, STOPPED_CARRY, STOPPED_PERSON, X25 } from "./status.fixtures";
import { neutralGoing, neutralTitle, type WireStatus } from "./status-view";

const made = (over: Partial<LocalImport> = {}): LocalImport => ({
  importId: "i1",
  id: "p:i1",
  surface: "screen",
  thread: null,
  at: 0,
  from: "chatgpt",
  lines: 10,
  parts: 4,
  received: 4,
  status: "made",
  source: "s1",
  again: false,
  full: true,
  ...over,
});
const line = (id: string, at: number, over: Partial<NotedLine> = {}): NotedLine => ({
  id,
  text: `fact ${id}`,
  at,
  by: "import",
  sources: [{ source: "s1" }],
  ...over,
});
const page = (id: string, lineIds: string[], over: Partial<PageEntry> = {}): PageEntry =>
  ({
    id,
    kind: "person",
    name: `Page ${id}`,
    ring: 3,
    lines: lineIds.map((l, i) => ({ id: l, text: l, at: i })),
    links: [],
    at: 0,
    second: "",
    preview: "",
    ...over,
  }) as PageEntry;
const reading = (over: Partial<Reading> = {}): Reading => ({ state: "reading", chunks: 100, done: 0, ...over });
/** A finished reading the server has said of. */
const said = (status: WireStatus, over: Partial<Reading> = {}): Reading => ({ state: "done", chunks: 100, done: 100, status, ...over });
const input = (over: Partial<LiveInput> = {}): LiveInput => ({
  imports: [made()],
  reading: () => reading(),
  percent: () => undefined,
  lines: [],
  pages: [],
  now: 1_000_000,
  dismissed: new Set(),
  ...over,
});

describe("liveView", () => {
  it("says nothing when nothing is importing", () => {
    expect(liveView(input({ imports: [] }))).toBeUndefined();
    expect(liveView(input({ reading: () => undefined }))).toBeUndefined();
  });

  it("counts the parts while sending", () => {
    const v = liveView(input({ imports: [made({ status: "sending", source: undefined, received: 3, parts: 12 })] }));
    expect(v).toMatchObject({ phase: "sending", line: "Sending 3 of 12 parts", fraction: 0.25, going: false });
  });

  it("follows the run's percent while reading, in the server's words; the facts it holds are the device's, never counted into a line", () => {
    const v = liveView(
      input({
        reading: () => reading({ status: READING }),
        percent: () => 40,
        lines: [line("a", 1), line("b", 2), line("c", 3, { sources: [{ source: "other" }] })],
        pages: [page("p", ["a", "b"])],
      }),
    );
    expect(v).toMatchObject({
      phase: "reading",
      chunks: 100,
      chunksDone: 50,
      fraction: 0.5,
      going: true,
      line: READING.line,
      title: READING.title,
      quiet: READING.detail,
    });
    expect(v?.factRows).toHaveLength(2);
  });

  it("lists the newest facts first, and never says a sensitive fact's words", () => {
    const v = liveView(
      input({ lines: [line("a", 1), line("b", 3, { sensitive: true, text: "secret words" }), line("c", 2)], pages: [page("p", ["a", "b", "c"])] }),
    );
    expect(v?.factRows.map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(v?.factRows[0]).toMatchObject({ sensitive: true, text: "" });
    expect(JSON.stringify(v)).not.toContain("secret words");
  });

  it("names no page for a sensitive fact, whose only page would be named by it", () => {
    const v = liveView(input({ lines: [line("a", 1), line("b", 3, { sensitive: true })], pages: [page("p", ["a"]), page("hidden", ["b"])] }));
    expect(v?.factRows.find((r) => r.id === "b")?.pages).toEqual([]);
    expect(v?.factRows.find((r) => r.id === "a")?.pages).not.toEqual([]);
  });

  it("marks a page the import made, and one it only added to", () => {
    const v = liveView(input({ lines: [line("a", 1), line("b", 2)], pages: [page("fresh", ["a"]), page("old", ["b", "z"])] }));
    expect(v?.pageRows.find((p) => p.id === "fresh")?.fresh).toBe(true);
    expect(v?.pageRows.find((p) => p.id === "old")?.fresh).toBe(false);
  });

  it("holds every fact and page, for the screen to draw a page at a time", () => {
    const lines = Array.from({ length: ROWS + 40 }, (_, i) => line(`n${i}`, i));
    const v = liveView(
      input({
        reading: () => said(X25),
        lines,
        pages: [
          page(
            "p",
            lines.map((l) => l.id),
          ),
        ],
      }),
    );
    expect(v?.factRows).toHaveLength(ROWS + 40);
    expect(v?.factRows[0]?.id).toBe(`n${ROWS + 39}`);
  });

  it("says the server's line, whatever the device holds (C2): it is not rebuilt from the notes", () => {
    const lines = [line("a", 1), line("b", 2)];
    const pages = [page("p1", ["a"], { serverId: "x" }), page("p2", ["b"], { serverId: "y" })];
    const going = liveView(input({ reading: () => reading({ chunks: 163, done: 41, status: READING }), lines, pages }));
    expect(going?.line).toBe(READING.line);
    const done = liveView(input({ reading: () => said(X25), lines, pages }));
    expect(done).toMatchObject({ phase: "done", line: "25 new facts" });
    expect(done?.status).toMatchObject({ settled: true, counts: { facts: 25 } });
    // two notes held, the server says 25: the screen says 25
    expect(done?.factRows).toHaveLength(2);
  });

  it("says no device count of pages written: a finished reading is done, in the server's words (SPEC-4)", () => {
    const lines = [line("a", 1), line("b", 2)];
    const pages = [page("p1", ["a"], { serverId: "x" }), page("p2", ["b"])];
    const v = liveView(input({ reading: () => said(X25), lines, pages }));
    expect(v).toMatchObject({ phase: "done", line: "25 new facts", going: false });
    expect(JSON.stringify(v?.line)).not.toMatch(/written|Writing|Gathering/u);
  });

  it("says how a cut or stopped reading ended, and lets a finished bar go", () => {
    const cut = liveView(input({ reading: () => said(STOPPED_CARRY, { state: "stopped", done: 80 }) }));
    expect(cut).toMatchObject({ phase: "cut", going: false, carryOn: true, line: STOPPED_CARRY.line, title: "Imported part of it" });
    const stopped = liveView(input({ reading: () => said(STOPPED_PERSON, { state: "stopped", done: 10 }) }));
    expect(stopped).toMatchObject({ phase: "stopped", title: "Import stopped" });
    expect(stopped?.carryOn).toBeUndefined();
    const failed = liveView(
      input({ reading: () => said({ phase: "failed", title: "Import didn’t finish", line: "Couldn’t read it" }, { state: "stopped", done: 0 }) }),
    );
    expect(failed).toMatchObject({ phase: "failed", line: "Couldn’t read it" });
    expect(liveView(input({ reading: () => said(X25), dismissed: new Set(["s1"]) }))).toBeUndefined();
    expect(liveView(input({ dismissed: new Set(["s1"]) }))?.phase).toBe("reading");
  });

  it("is the neutral state where the server has said nothing: no count, no state line, the kind's title (C7)", () => {
    const going = liveView(input({ reading: () => reading({ chunks: 4, done: 2 }) }));
    expect(going).toMatchObject({ phase: "reading", line: neutralGoing(), going: true });
    expect(going?.status.known).toBe(false);
    const done = liveView(
      input({
        reading: () => ({ state: "done", chunks: 4, done: 4 }),
        lines: [line("a", 1), line("b", 2)],
        pages: [page("p", ["a", "b"], { serverId: "x" })],
      }),
    );
    expect(done).toMatchObject({ phase: "done", line: "" });
    expect(done?.status).toMatchObject({ known: false, settled: false });
    expect(done?.title).toBeUndefined();
    expect(titleOf(done as ImportLive)).toBe(neutralTitle());
    expect(JSON.stringify([done?.line, done?.quiet])).not.toMatch(/\d/u);
  });
});

describe("liveView without this session's import", () => {
  it("goes on to say how a reading ended that this session did not start, once it was seen going", () => {
    const done = said(X25, { chunks: 50, done: 50 });
    const v = liveView(input({ imports: [], adopted: ["old"], reading: () => done, lines: [line("a", 1, { sources: [{ source: "old" }] })] }));
    expect(v?.phase).toBe("done");
    expect(v?.going).toBe(false);
    expect(liveView(input({ imports: [], adopted: ["old"], reading: () => done, dismissed: new Set(["old"]) }))).toBeUndefined();
  });

  it("shows a reading that was started before the app was opened", () => {
    const v = liveView(input({ imports: [], active: [["old", reading({ chunks: 50, done: 10 })]], percent: () => 16 }));
    expect(v).toMatchObject({ phase: "reading", source: "old", going: true });
    expect(v?.from).toBeUndefined();
  });
});

describe("liveView, for the timeline and the record", () => {
  const facts = [line("a", 10), line("b", 20, { sensitive: true }), line("c", 30), line("d", 40, { sources: [{ source: "other" }] })];
  const pages = [page("p", ["a", "b"], { kind: "person" }), page("q", ["c", "d"], { kind: "place" }), page("r", ["c"], { kind: "project" })];

  it("has every fact of the import as a moment, oldest first, by the kind of page it is on, a sensitive one as private", () => {
    const v = liveView(input({ lines: facts, pages }));
    expect(v?.moments).toEqual([
      { at: 10, kind: "person" },
      { at: 20, kind: "private" },
      { at: 30, kind: "place" },
    ]);
    expect(v?.hidden).toBe(1);
  });

  it("has as many moments as facts, past a page of the lists", () => {
    const many = Array.from({ length: ROWS + 40 }, (_, i) => line(`f${i}`, i + 1));
    const v = liveView(
      input({
        lines: many,
        pages: [
          page(
            "p",
            many.map((l) => l.id),
          ),
        ],
      }),
    );
    expect(v?.factRows).toHaveLength(ROWS + 40);
    expect(v?.moments).toHaveLength(ROWS + 40);
  });

  it("knows when each page the import made was born, and not the ones that already had facts", () => {
    const v = liveView(input({ lines: facts, pages: [...pages, page("old", ["a", "z"])] }));
    // "p" holds only facts of the import, and so does "r"; "q" also holds one the import did not bring, and "old" one of its own: both were there before
    expect([...(v?.born ?? [])].sort()).toEqual([
      ["p", 10],
      ["r", 30],
    ]);
  });

  it("opens one source's own record, going or done, however long ago, and never another import's", () => {
    const done = said(X25, { chunks: 4, done: 4 });
    const both = input({
      imports: [],
      reading: (s) => (s === "s1" ? done : s === "s2" ? reading() : undefined),
      lines: facts,
      pages,
      only: "s1",
      fromOf: () => "Claude",
    });
    expect(liveView(both)).toMatchObject({ source: "s1", phase: "done", from: "Claude", line: "25 new facts" });
    expect(liveView({ ...both, only: "s2" })).toMatchObject({ source: "s2", phase: "reading" });
    expect(liveView({ ...both, only: "nope" })).toBeUndefined();
  });

  it("is not let go of when it is asked for by name", () => {
    const done = said(X25, { chunks: 4, done: 4 });
    expect(liveView(input({ reading: () => done, dismissed: new Set(["s1"]) }))).toBeUndefined();
    expect(liveView(input({ reading: () => done, dismissed: new Set(["s1"]), only: "s1" }))?.phase).toBe("done");
  });

  it("is titled by the server, and the device names only what it does itself (sending, writing)", () => {
    const quick = liveView(
      input({ imports: [made({ full: undefined })], reading: () => reading({ status: { ...READING, title: "Importing from ChatGPT" } }), lines: facts, pages }),
    );
    const deep = liveView(input({ reading: () => reading({ status: READING }), lines: facts, pages }));
    expect(titleOf(quick as ImportLive)).toBe("Importing from ChatGPT");
    expect(titleOf(deep as ImportLive)).toBe("Importing your ChatGPT history");
    expect(titleOf({ phase: "done", title: "Imported from Muse", going: false })).toBe("Imported from Muse");
    expect(titleOf({ phase: "reading", going: true })).toBe("Importing memories");
    expect(titleOf({ phase: "sending", going: false })).toBe("Importing memories");
    expect(titleOf({ phase: "stopped", going: false })).toBe(neutralTitle());
  });
});

describe("liveView, between made and the first word of the reading", () => {
  it("says reading for an import just made, so the view it opened on is never empty", () => {
    const v = liveView(input({ imports: [made({ at: 1_000_000 - 5_000 })], reading: () => undefined }));
    expect(v).toMatchObject({ phase: "reading", going: true, line: "Reading…", from: "ChatGPT" });
    expect(liveView(input({ imports: [made({ at: 1_000_000 - 5_000 })], reading: () => undefined, only: "s1" }))).toMatchObject({ phase: "reading" });
  });

  it("lets go of one that never heard, and of a source this session did not make", () => {
    expect(liveView(input({ imports: [made({ at: 1_000_000 - JUST_MADE_MS - 1 })], reading: () => undefined }))).toBeUndefined();
    expect(liveView(input({ imports: [], reading: () => undefined, only: "s1" }))).toBeUndefined();
  });

  it("gives each fact the kind of the page it is on, private for a sensitive one", () => {
    const lines = [line("a", 1), line("b", 2, { sensitive: true }), line("c", 3)];
    const v = liveView(input({ lines, pages: [page("p", ["a"], { kind: "place" }), page("q", ["b", "c"], { kind: "person" })] }));
    expect(Object.fromEntries((v?.factRows ?? []).map((row) => [row.id, row.kind]))).toEqual({ a: "place", b: "private", c: "person" });
  });

  describe("an import with no extraction (a record opened by name)", () => {
    const lines = [line("a", 1), line("b", 2)];
    const pages = [page("p", ["a", "b"])];
    const opened = (over: Partial<LiveInput> = {}) => input({ imports: [], reading: () => undefined, only: "s1", lines, pages, ...over });

    it("waits for nothing: a listed import that was never read is finished, with the facts the device holds and no count of its own", () => {
      const v = liveView(opened({ settled: () => true }));
      expect(v).toMatchObject({ phase: "done", going: false, source: "s1", line: "" });
      expect(v?.factRows).toHaveLength(2);
    });
    it("is nothing yet while the list has not said what it is", () => {
      expect(liveView(opened({ settled: () => false }))).toBeUndefined();
      expect(liveView(opened())).toBeUndefined();
    });
    it("a reading that is held still wins over the settled record", () => {
      const v = liveView(opened({ settled: () => true, reading: () => reading() }));
      expect(v?.phase).toBe("reading");
    });
  });

  describe("two imports at once", () => {
    const two = [made({ importId: "i1", source: "old", at: 10 }), made({ importId: "i2", source: "new", at: 20 })];
    const states: Record<string, Reading> = {
      old: reading({ chunks: 10, done: 3 }),
      new: said(X25, { chunks: 2, done: 2 }),
    };
    it("enters the one still reading, though the other is newer and finished", () => {
      expect(liveView(input({ imports: two, reading: (source) => states[source] }))?.source).toBe("old");
    });
    it("otherwise the newest", () => {
      const done = { old: said(X25, { chunks: 2, done: 2 }), new: states.new as Reading };
      expect(liveView(input({ imports: two, reading: (source) => done[source as "old" | "new"] }))?.source).toBe("new");
    });
    it("the newest of two still reading", () => {
      const both = { old: reading({ chunks: 10, done: 3 }), new: reading({ chunks: 10, done: 1 }) };
      expect(liveView(input({ imports: two, reading: (source) => both[source as "old" | "new"] }))?.source).toBe("new");
    });
    it("a reading seen going that this session did not start beats a finished import it made", () => {
      const v = liveView(
        input({
          imports: [two[1] as LocalImport],
          reading: (source) => (source === "new" ? states.new : reading()),
          adopted: ["other"],
          active: [["other", reading()]],
        }),
      );
      expect(v?.source).toBe("other");
    });
  });
});

describe("liveView of a history", () => {
  const history = (over: Partial<NonNullable<Reading["history"]>> = {}): NonNullable<Reading["history"]> => ({
    phase: "reading",
    from: "2023-01-02",
    to: "2025-12-30",
    day: "2024-03-05",
    messages: 15_000,
    read: 4000,
    ...over,
  });
  const going = (status: WireStatus = READING): WireStatus => ({ ...status, line: "Reading March 2024" });
  const live = (h: NonNullable<Reading["history"]>, over: Partial<Reading> = {}): ImportLive | undefined =>
    liveView(input({ reading: () => reading({ chunks: 700, done: 300, history: h, status: going(), ...over }) }));

  it("draws the server's line, with the months bar across the first and last month and the device's own fraction", () => {
    const v = live(history());
    expect(v).toMatchObject({ phase: "reading", line: "Reading March 2024", going: true, months: { from: "Jan 2023", to: "Dec 2025" } });
    expect(v?.fraction).toBeGreaterThan(0.3);
    expect(v?.fraction).toBeLessThan(0.5);
  });

  it("is a history on every screen whichever device began it", () => {
    const v = liveView(
      input({
        imports: [],
        reading: () => said({ ...X25, title: "Imported your ChatGPT history" }, { chunks: 700, done: 700, history: historyOf({ phase: "done" }) }),
        fromOf: () => "ChatGPT",
        only: "s1",
      }),
    );
    expect(v && titleOf(v)).toBe("Imported your ChatGPT history");
    expect(v?.full).toBe(true);
  });

  it("tidies, then writes pages: the phase is the history's own, the words are the server's", () => {
    expect(live(history({ phase: "merging" }))).toMatchObject({ phase: "writing", line: "Reading March 2024", going: true });
    const pages = live(history({ phase: "pages", pages: { done: 38, of: 168 } }));
    expect(pages).toMatchObject({ phase: "writing", line: "Reading March 2024" });
    expect(pages?.fraction).toBeCloseTo(38 / 168);
    expect(pages?.months).toBeUndefined();
  });

  it("is paused when the server says so", () => {
    const status: WireStatus = { ...READING, phase: "paused", line: "Paused, carries on soon" };
    expect(live(history({ phase: "paused", paused: "provider" }), { status })).toMatchObject({ phase: "paused", line: "Paused, carries on soon", going: true });
    expect(titleOf(live(history({ phase: "paused", paused: "sparks" }), { status }) as ImportLive)).toBe("Importing your ChatGPT history");
  });

  it("is done once the source is", () => {
    const v = liveView(
      input({
        lines: [line("a", 1)],
        pages: [page("p", ["a"])],
        reading: () => said(X25, { chunks: 700, done: 700, history: history({ phase: "done", day: "2025-12-30" }) }),
      }),
    );
    expect(v).toMatchObject({ phase: "done", line: "25 new facts" });
    expect(v?.carryOn).toBeUndefined();
  });

  it("offers Carry on from the month it stopped at only when the server says carryOn (C6)", () => {
    const v = live(history(), { state: "stopped", status: STOPPED_CARRY });
    expect(v).toMatchObject({ phase: "cut", carryOn: true, going: false, line: STOPPED_CARRY.line, months: { from: "Jan 2023", to: "Dec 2025" } });
    expect(v?.fraction).toBeGreaterThan(0.3);
    expect(v?.fraction).toBeLessThan(0.5);
  });

  it("offers no Carry on when the person stopped it, when a paste ran out, or when the server has not said (C6, C7)", () => {
    expect(live(history(), { state: "stopped", status: STOPPED_PERSON })?.carryOn).toBeUndefined();
    expect(
      liveView(input({ reading: () => said({ ...STOPPED_CARRY, carryOn: undefined } as unknown as WireStatus, { state: "stopped", done: 5 }) }))?.carryOn,
    ).toBeUndefined();
    expect(live(history(), { state: "stopped", status: undefined })?.carryOn).toBeUndefined();
  });
});

describe("liveView, counts are the server's (SPEC-4)", () => {
  it("never makes a number of its own: the notes held are rows to list, the status is the count (C2)", () => {
    const lines = [line("a", 10), line("b", 20), line("c", 30), line("d", 40), line("k", 5, { sources: [{ source: "old" }, { source: "s1" }] })];
    const pages = [page("p1", ["a", "b", "c", "d"], { serverId: "x" })];
    const done = liveView(input({ reading: () => said(X25), lines, pages, now: 100_000_000 }));
    expect(done?.line).toBe("25 new facts");
    expect(done?.status.counts).toMatchObject({ facts: 25, again: 0 });
    expect(done?.factRows).toHaveLength(4);
    expect(done?.knownRows).toHaveLength(1);
    // while it reads: the same, no count in the line from the notes held
    const reads = liveView(input({ reading: () => reading({ status: READING }), lines, pages }));
    expect(reads?.line).toBe(READING.line);
  });

  // a repeat import: it made nothing, said three facts again, and each of them cites an older source first
  const repeat = (status: WireStatus = REPEAT) => {
    const lines = [
      line("a", 10, { sources: [{ source: "old" }, { source: "s1" }] }),
      line("b", 20, { sources: [{ source: "old" }, { source: "s1" }] }),
      line("c", 30, { sources: [{ source: "old" }, { source: "s1" }] }),
    ];
    const pages = [page("p1", ["a", "b", "c"], { serverId: "x" })];
    return liveView(input({ reading: () => said(status), lines, pages, now: 100_000_000 }));
  };

  it("a repeat import says the server's line, lists what it said again apart, and makes no pages or moments of its own", () => {
    const v = repeat();
    expect(v).toMatchObject({ phase: "done", repeat: true, line: REPEAT.line });
    expect(v?.factRows).toHaveLength(0);
    expect(v?.knownRows.map((row) => row.id)).toEqual(["c", "b", "a"]);
    expect(v?.moments).toHaveLength(0);
    expect(v?.born.size).toBe(0);
  });

  it("an import whose messages were all in a forgotten one is a repeat too", () => {
    expect(repeat(IN_FORGOTTEN)).toMatchObject({ repeat: true, line: IN_FORGOTTEN.line });
  });

  it("a forgotten import says the server's line and is hushed (C3)", () => {
    const v = liveView(input({ reading: () => said(FORGOTTEN, { sourceState: "forgotten" }) }));
    expect(v).toMatchObject({ phase: "forgotten", repeat: true, line: FORGOTTEN.line, going: false });
    expect(v?.status.quiet).toBe(true);
    expect(v?.status.counts).toBeUndefined();
  });

  it("a forget on its way says Forgetting… and nothing else (C3)", () => {
    const v = liveView(input({ reading: () => said(X25), forgetting: "s1" }));
    expect(v).toMatchObject({ phase: "forgetting", line: "Forgetting…", title: "Forgetting…", going: false });
    expect(v?.factRows).toHaveLength(0);
    expect(v?.status.counts).toBeUndefined();
  });

  it("the server's own forgetting status says the same, whatever the notes held say meanwhile", () => {
    const v = liveView(
      input({
        reading: () => said({ phase: "forgetting", title: "Forgetting…", line: "Forgetting…", quiet: true }),
        lines: [line("a", 1)],
        pages: [page("p", ["a"])],
      }),
    );
    expect(v).toMatchObject({ phase: "forgetting", line: "Forgetting…" });
  });
});

describe("the day a fact was said", () => {
  it("lists an import's facts newest first by the day said, and tells the day", () => {
    const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();
    const lines = [
      line("old", day(2026, 11, 7), { day: "2024-07-14" }),
      line("recent", day(2026, 11, 7), { day: "2026-03-02" }),
      line("today", day(2026, 11, 7) + 5),
    ];
    const v = liveView(input({ lines, now: day(2026, 11, 7) + 1000, pages: [page("p", ["old", "recent", "today"])] }));
    expect(v?.factRows.map((row) => row.id)).toEqual(["today", "recent", "old"]);
    expect(v?.factRows.find((row) => row.id === "old")?.said).toMatch(/^Said .*2024/);
    // the import's own replay plays it as it landed, not as it was said
    expect(v?.moments.map((m) => m.at)).toEqual([day(2026, 11, 7), day(2026, 11, 7), day(2026, 11, 7) + 5]);
  });
});
