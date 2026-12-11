// Chat's search, apart from the screen: the query a field makes, the state after each answer, the excerpt's runs, and where a hit goes.
import type { SearchPageFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import type { SearchEvent } from "../../../core/chat/store";
import {
  canRetry,
  follows,
  type Hit,
  hitLabel,
  MAX_FOLLOW,
  MAX_QUERY,
  markedRuns,
  queryOf,
  searchWords,
  stateFrom,
  stateWords,
  targetOf,
  threadName,
} from "./model";

const hit = (over: Partial<Hit> = {}): Hit => ({ seq: 41, at: 1000, from: "person", excerpt: "Remember the dentist on Tuesday", marks: [[13, 20]], ...over });
const answered = (hits: Hit[], next?: number): SearchEvent => {
  const page: SearchPageFrame = { type: "search_page", requestId: "r", hits, ...(next === undefined ? null : { next }) };
  return { kind: "search", requestId: "r", outcome: "answered", page };
};

describe("the query a field makes", () => {
  it("is the words with white space off both ends, and none for a field of none", () => {
    expect(queryOf("  dentist tuesday \n")).toBe("dentist tuesday");
    expect(queryOf("   ")).toBeNull();
    expect(queryOf("")).toBeNull();
  });

  it("is cut to 200 code points, counted as code points", () => {
    expect(Array.from(queryOf("\u{1F994}".repeat(MAX_QUERY + 5)) ?? "")).toHaveLength(MAX_QUERY);
  });
});

describe("the state after an answer", () => {
  it("shows the hits newest first as they came, with where to go on from", () => {
    const hits = [hit({ seq: 41 }), hit({ seq: 12, thread: "side-1" })];
    expect(stateFrom(answered(hits, 12), "dentist")).toEqual({ kind: "results", query: "dentist", hits, next: 12, more: "idle" });
    expect(stateFrom(answered(hits), "dentist")).toEqual({ kind: "results", query: "dentist", hits, more: "idle" });
  });

  it("puts a later page after what was shown, none twice", () => {
    const shown = [hit({ seq: 41 }), hit({ seq: 30 })];
    const state = stateFrom(answered([hit({ seq: 30 }), hit({ seq: 9 })]), "dentist", shown);
    expect(state).toMatchObject({ kind: "results", hits: [{ seq: 41 }, { seq: 30 }, { seq: 9 }] });
    expect(state).not.toHaveProperty("next");
  });

  it("says No results for none, and follows a page that met its bound a few times by itself", () => {
    const empty = stateFrom(answered([], 501), "porto");
    expect(empty).toEqual({ kind: "empty", query: "porto", next: 501 });
    expect(stateWords(empty)).toBe(searchWords().empty);
    expect(follows(empty, 0)).toBe(true);
    expect(follows(empty, MAX_FOLLOW)).toBe(false);
    expect(follows(stateFrom(answered([]), "porto"), 0)).toBe(false);
  });

  it("says a search not made plainly, with another try where one could help", () => {
    const offline = stateFrom({ kind: "search", requestId: "r", outcome: "offline" }, "dentist");
    const later = stateFrom({ kind: "search", requestId: "r", outcome: "refused", code: "no_keys" }, "dentist");
    const unknown = stateFrom({ kind: "search", requestId: "r", outcome: "refused", code: "a_later_code" }, "dentist");
    const older = stateFrom({ kind: "search", requestId: "r", outcome: "unsupported" }, "dentist");
    expect([offline.kind, later.kind, unknown.kind, older.kind]).toEqual(["offline", "later", "later", "unsupported"]);
    expect([canRetry(offline), canRetry(later), canRetry(older)]).toEqual([true, true, false]);
    expect(stateWords(older)).toBe(searchWords().unsupported);
  });

  it("keeps what was shown when a later page can't be read, offering it again", () => {
    const shown = [hit()];
    expect(stateFrom({ kind: "search", requestId: "r", outcome: "offline" }, "dentist", shown)).toEqual({
      kind: "results",
      query: "dentist",
      hits: shown,
      more: "failed",
    });
  });
});

describe("an excerpt's runs", () => {
  it("cut the excerpt at its marks, counted as code points", () => {
    expect(
      markedRuns("Remember the dentist on Tuesday", [
        [13, 20],
        [24, 31],
      ]),
    ).toEqual([
      { text: "Remember the ", marked: false },
      { text: "dentist", marked: true },
      { text: " on ", marked: false },
      { text: "Tuesday", marked: true },
    ]);
    expect(markedRuns("\u{1F994}\u{1F994} hedgehog", [[3, 11]])).toEqual([
      { text: "\u{1F994}\u{1F994} ", marked: false },
      { text: "hedgehog", marked: true },
    ]);
  });

  it("pass over a mark out of order or past the excerpt, and leave an excerpt with none whole", () => {
    expect(
      markedRuns("tea for two", [
        [8, 11],
        [0, 3],
        [9, 40],
      ]),
    ).toEqual([
      { text: "tea for ", marked: false },
      { text: "two", marked: true },
    ]);
    expect(markedRuns("tea for two", [])).toEqual([{ text: "tea for two", marked: false }]);
  });
});

describe("where a hit goes", () => {
  it("is its thread and its message, with the first words found to mark", () => {
    expect(targetOf(hit())).toEqual({ seq: 41, quote: "dentist" });
    expect(targetOf(hit({ seq: 12, thread: "side-1", excerpt: "…the Dentist", marks: [[5, 12]] }))).toEqual({ seq: 12, thread: "side-1", quote: "Dentist" });
  });

  it("names the sample conversation's row, which has no seq of its own", () => {
    expect(targetOf(hit({ seq: 3, row: "a-2" }))).toEqual({ seq: 3, quote: "dentist", row: "a-2" });
  });

  it("says the side chat by its name, the main chat by none, and one not listed yet as a side chat", () => {
    const threads = [{ id: "side-1", title: "Saturday bakery" }];
    expect(threadName(hit({ thread: "side-1" }), threads)).toBe("Saturday bakery");
    expect(threadName(hit(), threads)).toBeNull();
    expect(threadName(hit({ thread: "side-9" }), threads)).toBe("Side chat");
  });

  it("is said to a screen reader as who, what, where and when", () => {
    expect(hitLabel(hit({ thread: "side-1" }), "Saturday bakery", "Yesterday 9:00 AM", "Sylo")).toBe(
      "You: Remember the dentist on Tuesday. Saturday bakery, Yesterday 9:00 AM",
    );
    expect(hitLabel(hit({ from: "sylo" }), null, "9:00 AM", "Pip")).toBe("Pip: Remember the dentist on Tuesday. 9:00 AM");
  });
});
