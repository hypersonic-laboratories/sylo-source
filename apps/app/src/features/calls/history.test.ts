import type { CallRef, RecordLine } from "@sylo/protocol/client/call";
import { callFrameSchema } from "@sylo/protocol/client/call";
import type { CallRecord } from "@sylo/protocol/client/call-kept";
import { describe, expect, test } from "vitest";

import {
  EMPTY_LIST,
  filterCalls,
  groupByDay,
  heldFromRecord,
  isUnanswered,
  listRow,
  nextBefore,
  noneWords,
  whenWords,
  withoutCall,
  withPage,
  withRecordPage,
} from "./history";

const NOW = new Date(2026, 9, 22, 15, 0, 0).getTime();
const MIN = 60_000;

const ref = (callId: string, opened: number, more: Partial<CallRef> = {}): CallRef => ({
  callId,
  name: "BlueWave Pool Service",
  topic: "Pool cleaning",
  opened,
  seconds: 222,
  outcome: "booked",
  audio: true,
  ...more,
});

const line = (id: number, more: Partial<RecordLine> = {}): RecordLine => ({ id, speaker: "them", kind: "said", text: `Line ${id}`, at: id * 1000, ...more });

const record = (more: Partial<CallRecord> = {}): CallRecord => ({
  callId: "call-1",
  name: "BlueWave Pool Service",
  number: "+14165550187",
  topic: "Pool cleaning",
  voice: "aster",
  opened: NOW - 30 * MIN,
  answered: NOW - 30 * MIN + 5000,
  seconds: 222,
  outcome: "booked",
  placed: "envelope",
  summary: "Booked every other week.",
  facts: ["$140 a visit"],
  lines: [line(1), line(2)],
  more: false,
  parts: [{ id: "p1", blob: "b1", scope: "conversation", offsetMs: 0, lengthMs: 222_000 }],
  ...more,
});

describe("the Calls list", () => {
  test("merges pages newest first, a call read again replacing the one held, and says where the next page starts", () => {
    let list = withPage(EMPTY_LIST, [ref("c3", NOW - 1 * MIN), ref("c2", NOW - 2 * MIN)], true);
    expect(list.status).toBe("ready");
    expect(nextBefore(list)).toBe(NOW - 2 * MIN);
    list = withPage(list, [ref("c1", NOW - 3 * MIN)], false);
    list = withPage(list, [ref("c3", NOW - 1 * MIN, { outcome: "failed" })], true);
    expect(list.calls.map((call) => [call.callId, call.outcome])).toEqual([
      ["c3", "failed"],
      ["c2", "booked"],
      ["c1", "booked"],
    ]);
    // the oldest page said none follow; a fresh first page doesn't undo that
    expect(list.more).toBe(false);
    expect(nextBefore(list)).toBeUndefined();
  });

  test("lets a call go once it is gone", () => {
    const list = withPage(EMPTY_LIST, [ref("c1", NOW), ref("c2", NOW - MIN)], false);
    expect(withoutCall(list, "c1").calls.map((call) => call.callId)).toEqual(["c2"]);
    expect(withoutCall(list, "nope")).toBe(list);
  });

  test("says each call in one row: how it went, the topic and when, its length", () => {
    expect(listRow(ref("c1", NOW - 48 * MIN), NOW)).toMatchObject({
      title: "Booked with BlueWave Pool Service",
      line: `Pool cleaning · ${whenWords(NOW - 48 * MIN, NOW)}`,
      length: "3:42",
      glyph: "booked",
      tone: "good",
      audio: true,
    });
    // a call that never connected says so in its title alone: the length column stays empty, never a second line
    const missed = listRow(ref("c2", NOW, { outcome: "no_answer", seconds: 0, audio: false }), NOW);
    expect(missed).toMatchObject({ title: "BlueWave Pool Service didn’t answer", tone: "quiet" });
    expect(missed.length).toBeUndefined();
  });

  test("says when by the calendar day: today and yesterday with the time, the date before", () => {
    expect(whenWords(NOW - 2 * 60 * MIN, NOW)).toMatch(/^Today, 1:00\sPM$/);
    expect(whenWords(new Date(2026, 9, 21, 23, 30).getTime(), NOW)).toMatch(/^Yesterday, 11:30\sPM$/);
    expect(whenWords(new Date(2026, 9, 19, 9, 0).getTime(), NOW)).toBe("Mon, Oct 19");
    expect(whenWords(new Date(2025, 11, 30, 9, 0).getTime(), NOW)).toBe("Tue, Dec 30, 2025");
  });
});

describe("one call's record", () => {
  test("merges transcript pages by line, asking for the next while more follow", () => {
    const first = withRecordPage({ status: "loading", whole: false }, record({ lines: [line(1), line(2)], more: true }));
    expect(first.from).toBe(3);
    expect(first.view.whole).toBe(false);
    const second = withRecordPage(first.view, record({ lines: [line(3), line(2, { text: "Again" })], more: false }));
    expect(second.from).toBeUndefined();
    expect(second.view.whole).toBe(true);
    expect(second.view.record?.lines.map((each) => [each.id, each.text])).toEqual([
      [1, "Line 1"],
      [2, "Again"],
      [3, "Line 3"],
    ]);
  });

  test("a page that says more follow but holds no line is taken as the whole", () => {
    const page = withRecordPage({ status: "loading", whole: false }, record({ lines: [], more: true }));
    expect(page.from).toBeUndefined();
    expect(page.view.whole).toBe(true);
  });

  test("reads as an ended call the card and the saved transcript take", () => {
    const held = heldFromRecord(record({ lines: [line(1), line(2, { kind: "gap", speaker: "sylo", text: undefined, lengthMs: 4000 })] }));
    expect(callFrameSchema.safeParse(held.call).success).toBe(true);
    expect(held.call).toMatchObject({ state: "ended", outcome: "booked", recording: true, placed: "envelope", seconds: 222 });
    expect(held.lines[1]).toEqual({ id: 2, speaker: "sylo", kind: "gap", at: 2000, lengthMs: 4000, final: true });
    expect(heldFromRecord(record({ parts: [], seconds: 0, answered: undefined })).call.recording).toBe(false);
  });
});

describe("the Calls list by day", () => {
  const YESTERDAY = new Date(2026, 9, 21, 23, 30).getTime();
  const LAST_WEEK = new Date(2026, 9, 12, 9, 0).getTime();

  test("groups newest first under Today, Yesterday and Earlier, and leaves out a day with no call", () => {
    const calls = [ref("a", NOW - 5 * MIN), ref("b", NOW - 90 * MIN), ref("c", YESTERDAY), ref("d", LAST_WEEK), ref("e", LAST_WEEK - 60 * MIN)];
    expect(groupByDay(calls, NOW).map((d) => [d.name, d.calls.map((c) => c.callId)])).toEqual([
      ["Today", ["a", "b"]],
      ["Yesterday", ["c"]],
      ["Earlier", ["d", "e"]],
    ]);
    expect(groupByDay([ref("a", NOW - 5 * MIN), ref("d", LAST_WEEK)], NOW).map((d) => d.name)).toEqual(["Today", "Earlier"]);
    expect(groupByDay([], NOW)).toEqual([]);
  });

  test("a grouped row says the time under Today and Yesterday, and the date under Earlier", () => {
    expect(listRow(ref("a", NOW - 2 * 60 * MIN), NOW, true).line).toMatch(/^Pool cleaning · 1:00\sPM$/);
    expect(listRow(ref("c", YESTERDAY), NOW, true).line).toMatch(/^Pool cleaning · 11:30\sPM$/);
    expect(listRow(ref("d", LAST_WEEK), NOW, true).line).toBe("Pool cleaning · Mon, Oct 12");
    // the row outside a group is unchanged
    expect(listRow(ref("a", NOW - 2 * 60 * MIN), NOW).line).toMatch(/^Pool cleaning · Today, 1:00\sPM$/);
  });

  test("a grouped row still says its day to a screen reader, which moves row by row past the headings", () => {
    const today = listRow(ref("a", NOW - 2 * 60 * MIN), NOW, true);
    expect(today.line).not.toMatch(/Today/);
    expect(today.label).toMatch(/Pool cleaning · Today, 1:00\sPM/);
    expect(listRow(ref("c", YESTERDAY), NOW, true).label).toMatch(/Pool cleaning · Yesterday, 11:30\sPM/);
    expect(listRow(ref("c", YESTERDAY), NOW, true).label).toBe(listRow(ref("c", YESTERDAY), NOW).label);
  });

  test("Not answered claims nothing about calls it has not loaded", () => {
    expect(noneWords("unanswered", false)).toBe("Nothing went unanswered.");
    expect(noneWords("unanswered", true)).not.toMatch(/^Nothing went unanswered/);
    expect(noneWords("unanswered", true)).toMatch(/older/i);
    // the filter hides the calls it leaves out, so nothing on the screen is "these": the words speak of the calls loaded
    expect(noneWords("unanswered", true)).toBe("None of the calls loaded went unanswered. Show older calls to look further back.");
    expect(noneWords("unanswered", true)).not.toMatch(/\bthese\b/i);
  });

  test("Not answered keeps the calls nobody picked up", () => {
    const calls = [
      ref("booked", NOW),
      ref("none", NOW, { outcome: "no_answer", seconds: 0, audio: false }),
      ref("busy", NOW, { outcome: "busy", seconds: 0, audio: false }),
      ref("vm", NOW, { outcome: "voicemail", seconds: 9 }),
      ref("you", NOW, { outcome: "you", seconds: 7 }),
      ref("failed", NOW, { outcome: "failed", seconds: 0 }),
    ];
    expect(filterCalls(calls, "unanswered").map((c) => c.callId)).toEqual(["none", "busy", "vm"]);
    expect(filterCalls(calls, "all")).toHaveLength(6);
    expect(isUnanswered(ref("x", NOW))).toBe(false);
  });
});
