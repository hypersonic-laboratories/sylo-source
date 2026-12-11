/** A Remote thread read from a transcript draws the time between messages the main chat does (capability `remote_line_times`): the same gap rule, over the times the computer's records give. */
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children: unknown }) => h("span", null, children as string) };
});

import { stampOver } from "@/features/chat/RowStamp";
import { STAMP_GAP, stampLabel } from "@/features/chat/stamps";
import type { ChatItem } from "@/features/chat/store";

import { harnessOf } from "./harness";
import { createStamps, itemsOf, timeIn } from "./items";
import { foldLines } from "./model";
import { landed, type Thread } from "./store";

const HOUR = 60 * 60 * 1000;
const START = new Date(2026, 10, 9, 9, 0).getTime();
const NOW = START + 50 * HOUR;

const blank: Thread = {
  lines: [],
  cursor: 0,
  more: false,
  sent: [],
  markers: [],
  loaded: false,
  asking: false,
  final: false,
  baseline: 0,
  top: 0,
  settled: false,
  loadedAt: NOW,
  earlier: [],
  earlierDone: true,
  hasEarlier: false,
  paging: false,
  earlierHas: false,
  earlierTop: 0,
  tasks: [],
};
const how = { fromEnd: true, unfollowable: false, parse: harnessOf("claude").parse };

const LINES = ["you said: one", "says: a", "you said: two", "says: b", "you said: three", "says: c"];

/** What the thread draws over each row, read as the Remote thread reads it: the lines held, their times, the stamps the thread makes. */
function drawn(times: readonly number[] | undefined): (string | null)[] {
  const thread = landed(blank, { lines: LINES, cursor: LINES.length, state: "ended", more: false, ...(times ? { times } : {}) }, how);
  const at = new Map<string, number>((thread.ats ?? []).map((m) => [`${m.line}`, m.at] as const));
  const stamps = createStamps(
    () => NOW,
    thread.lines.length,
    thread.loadedAt - 60_000,
    (line) => at.get(line),
  );
  const rows = foldLines(thread.lines, { harness: "claude", working: false, from: thread.top });
  const items = itemsOf(rows, { state: "ended", stamps });
  const time = timeIn(stamps);
  return items.map((item, i) => stampOver(items[i - 1], item, NOW, time));
}

/** What the main chat draws over the same messages, said at the same times. */
function inChat(times: readonly number[]): (string | null)[] {
  const items = LINES.map((text, i): ChatItem => {
    const at = times[i] ?? 0;
    return (text.startsWith("you said") ? { kind: "user", id: `${i}`, text, at } : { kind: "sylo", id: `${i}`, startedAt: at }) as unknown as ChatItem;
  });
  return items.map((item, i) => stampOver(items[i - 1], item, NOW));
}

describe("a Remote history thread's times", () => {
  const gaps = [START, START + 1000, START + 2 * HOUR, START + 2 * HOUR + 5000, START + 26 * HOUR, START + 26 * HOUR + 9000];

  it("draws the markers the main chat draws over messages said at the same times", () => {
    const got = drawn(gaps);
    expect(got).toEqual(inChat(gaps));
    // and they are real ones: the first message, then each hour-long break
    expect(got.filter((x) => x !== null)).toEqual([stampLabel(gaps[0] ?? 0, NOW), stampLabel(gaps[2] ?? 0, NOW), stampLabel(gaps[4] ?? 0, NOW)]);
    expect(got[2]).toMatch(/\d/);
  });

  it("draws none between messages closer than the gap, as the chat does", () => {
    const close = LINES.map((_, i) => START + i * (STAMP_GAP / 10));
    expect(drawn(close)).toEqual(inChat(close));
    expect(drawn(close).filter((x) => x !== null)).toHaveLength(1);
  });

  it("draws no time for a thread whose host sent none, rather than the moment it was read", () => {
    expect(drawn(undefined)).toEqual(LINES.map(() => null));
    expect(drawn(LINES.map(() => 0))).toEqual(LINES.map(() => null));
  });

  it("keeps a time with its line when later lines are read on", () => {
    const first = landed(blank, { lines: LINES.slice(0, 2), cursor: 2, state: "working", more: false, times: [START, START + 1000] }, how);
    const next = landed(
      first,
      { lines: LINES.slice(2, 4), cursor: 4, state: "working", more: false, times: [START + 2 * HOUR, 0] },
      { ...how, fromEnd: false },
    );
    expect(next.ats).toEqual([
      { line: 0, at: START },
      { line: 1, at: START + 1000 },
      { line: 2, at: START + 2 * HOUR },
    ]);
  });

  it("drops the times of lines a fresh read from the end replaces", () => {
    const held = landed(blank, { lines: ["you said: old"], cursor: 1, state: "ended", more: false, times: [START] }, how);
    expect(landed(held, { lines: ["you said: new"], cursor: 1, state: "ended", more: false }, how).ats).toEqual([]);
  });
});
