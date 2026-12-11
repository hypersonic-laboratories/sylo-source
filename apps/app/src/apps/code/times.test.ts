/** The time between messages in a Remote thread, as the chat draws it: real for live rows, never for a line of history (which carries no time of its own). */
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children: unknown }) => h("span", null, children as string) };
});

import { stampOver } from "@/features/chat/RowStamp";
import { STAMP_GAP, stampLabel } from "@/features/chat/stamps";
import type { ChatItem } from "@/features/chat/store";

import { createStamps, itemsOf, timeIn } from "./items";
import type { ThreadRow } from "./model";

const START = new Date(2026, 10, 10, 18, 0).getTime();
const HISTORY = START - 60_000;

/** The labels over each row of `rows`, with the thread's clock at `clock.t` as each row is first seen. */
function labels(rows: readonly ThreadRow[], at: Record<string, number>, baseline: number): (string | null)[] {
  const clock = { t: START };
  const stamps = createStamps(() => clock.t, baseline, HISTORY);
  // a row is first seen when the thread first draws it
  const items: ChatItem[] = [];
  for (let n = 1; n <= rows.length; n++) {
    const row = rows[n - 1];
    if (row) clock.t = at[row.key] ?? clock.t;
    items.splice(0, items.length, ...itemsOf(rows.slice(0, n), { state: "waiting", stamps }));
  }
  const time = timeIn(stamps);
  return items.map((item, i) => stampOver(items[i - 1], item, clock.t, time));
}

const you = (key: string): ThreadRow => ({ kind: "you", key, text: key, delivery: "sent" });
const says = (key: string): ThreadRow => ({ kind: "says", key, text: key, streaming: false });

describe("the time between messages in a Remote thread", () => {
  it("never labels a line of history, whatever stands beside it", () => {
    expect(labels([you("0-a"), says("1-b"), you("2-c"), says("3-d")], {}, 4)).toEqual([null, null, null, null]);
  });

  it("labels the first live row after history, as the chat does a conversation's first message", () => {
    const got = labels([you("0-a"), says("1-b"), you("2-c")], { "2-c": START + 1000 }, 2);
    expect(got).toEqual([null, null, stampLabel(START + 1000, START + 1000)]);
  });

  it("labels a live row STAMP_GAP after the one before it, and not one sooner", () => {
    const rows = [you("0-a"), says("1-b"), you("2-c"), says("3-d"), you("4-e")];
    const got = labels(rows, { "2-c": START + 1000, "3-d": START + 2000, "4-e": START + 2000 + STAMP_GAP }, 2);
    expect(got.slice(3)).toEqual([null, stampLabel(START + 2000 + STAMP_GAP, START + 2000 + STAMP_GAP)]);
    const sooner = labels(rows, { "2-c": START + 1000, "3-d": START + 2000, "4-e": START + 1999 + STAMP_GAP }, 2);
    expect(sooner[4]).toBeNull();
  });

  it("labels a session's first words when it opens with a live row", () => {
    expect(labels([you("0-a")], { "0-a": START + 5 }, 0)).toEqual([stampLabel(START + 5, START + 5)]);
  });
});
