// A hold's line is the chat's, not the dock's (./held-lines.ts): a dock drawn again finds every hold still there, Cancel and all, and an ended line goes
// on its own time whether or not a dock is drawn.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const kept = vi.hoisted(() => ({ live: new Map<string, boolean>(), kept: [] as string[], said: 0 }));
vi.mock("../asks/kept", () => ({
  hasKept: (id: string) => kept.kept.includes(id),
  keepReceipt: (id: string) => kept.kept.push(id),
  liveReceipt: (id: string, on: boolean) => kept.live.set(id, on),
  newestRow: () => "row-1",
}));
vi.mock("@/design", () => ({ announce: () => kept.said++ }));
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: () => {} }, Platform: { OS: "ios" } }));
vi.mock("./words", () => ({ heldSaid: () => "said", heldWords: () => "words", SHOWN_MS: { sent: 12_000, ended: 6_000 } }));

import type { HeldView } from "@/core/chat/store";
import { heldLines, keptId } from "./held-lines";

const view = (held: Partial<HeldView>) => ({ heldId: "h1", state: "holding", until: Date.now() + 20_000, ...held }) as HeldView;

/** A chat that, as the chat store does, tells a late listener the latest of each hold heard before it (`earlier`). */
function pretendChat(earlier: readonly Partial<HeldView>[] = []) {
  let tell: ((held: HeldView) => void) | undefined;
  return {
    chat: {
      onHeld: (listener: (held: HeldView) => void) => {
        tell = listener;
        for (const held of earlier) listener(view(held));
        return () => {};
      },
    },
    tell: (held: Partial<HeldView>) => tell?.(view(held)),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  kept.kept = [];
  kept.live.clear();
  kept.said = 0;
});
afterEach(() => vi.useRealTimers());

describe("a chat's held lines", () => {
  test("hear the chat only once something subscribes (an effect), never while a dock renders", () => {
    let heard = 0;
    const chat = { onHeld: () => (heard++, () => {}) };
    const store = heldLines(chat);
    expect(heard).toBe(0);
    store.subscribe(() => {});
    store.subscribe(() => {});
    expect(heard).toBe(1);
  });

  test("are the chat's for its life: asked for again (a dock drawn again), the same store holds the hold, Cancel and all", () => {
    const { chat, tell } = pretendChat();
    const first = heldLines(chat);
    first.subscribe(() => {});
    tell({});
    expect(first.lines.map((line) => line.state)).toEqual(["holding"]);
    // the dock goes and comes back: nothing is heard again, and nothing is lost
    expect(heldLines(chat)).toBe(first);
    expect(heldLines(chat).lines).toHaveLength(1);
  });

  test("an ended line keeps its receipt, shows it for its time, then goes and lets the kept copy show", () => {
    const { chat, tell } = pretendChat();
    const store = heldLines(chat);
    store.subscribe(() => {});
    tell({ state: "sent" });
    expect(kept.kept).toContain(keptId("h1"));
    expect(kept.live.get(keptId("h1"))).toBe(true);
    vi.advanceTimersByTime(12_001);
    expect(store.lines).toEqual([]);
    expect(kept.live.get(keptId("h1"))).toBe(false);
  });

  test("the newest three stand", () => {
    const { chat, tell } = pretendChat();
    const store = heldLines(chat);
    store.subscribe(() => {});
    for (const id of ["a", "b", "c", "d"]) tell({ heldId: id });
    expect(store.lines.map((line) => line.heldId)).toEqual(["b", "c", "d"]);
  });

  // Breaks if a hold that began, or ended, before Chat first drew is lost: its Cancel never shown, its ending never kept in the conversation.
  test("a hold the chat heard before Chat first drew stands, Cancel and all, and one that just ended shows how", () => {
    const { chat } = pretendChat([{ heldId: "a" }, { heldId: "b", state: "sent", until: Date.now() - 2_000 }]);
    const store = heldLines(chat);
    store.subscribe(() => {});
    expect(store.lines.map((line) => `${line.heldId} ${line.state}`)).toEqual(["a holding", "b sent"]);
    expect(kept.kept).toEqual([keptId("b")]);
  });

  // Breaks if a sync's holds of the last 24 hours (rule 806) flash as lines, are said again, or move their receipts to the bottom of the chat.
  test("an ending heard first long after it was due changes nothing: no line, no receipt, said to no one", () => {
    const old = { heldId: "old", state: "sent" as const, until: Date.now() - 3_600_000 };
    const { chat, tell } = pretendChat([old]);
    const store = heldLines(chat);
    store.subscribe(() => {});
    expect(store.lines).toEqual([]);
    expect(kept.kept).toEqual([]);
    expect(kept.said).toBe(0);
    // the next sync tells it again
    tell(old);
    expect(store.lines).toEqual([]);
    expect(kept.kept).toEqual([]);
    expect(kept.said).toBe(0);
  });

  // Breaks if a holding view from before a long disconnect stands for good, its Cancel naming a hold the server no longer keeps.
  test("a hold still holding long after it was due shows no line", () => {
    const { chat } = pretendChat([{ heldId: "stale", until: Date.now() - 3_600_000 }]);
    const store = heldLines(chat);
    store.subscribe(() => {});
    expect(store.lines).toEqual([]);
    expect(kept.said).toBe(0);
  });

  // Breaks if the cutoff counts from `until` alone: a send is carried out for up to 2 minutes after it, still holding.
  test("a send that ended 90 s after it was due, heard just after, still shows how it ended", () => {
    const { chat } = pretendChat([{ heldId: "slow", state: "sent", until: Date.now() - 95_000 }]);
    const store = heldLines(chat);
    store.subscribe(() => {});
    expect(store.lines.map((line) => line.heldId)).toEqual(["slow"]);
    expect(kept.kept).toEqual([keptId("slow")]);
  });

  test("a line told again as it stands takes what changed in its place, and is not said again", () => {
    const { chat, tell } = pretendChat();
    const store = heldLines(chat);
    store.subscribe(() => {});
    tell({ heldId: "a" });
    tell({ heldId: "b" });
    const said = kept.said;
    const until = Date.now() + 40_000;
    tell({ heldId: "a", until, connection: "conn-1" });
    expect(store.lines.map((line) => line.heldId)).toEqual(["a", "b"]);
    expect(store.lines[0]?.until).toBe(until);
    expect(store.lines[0]?.connection).toBe("conn-1");
    expect(kept.said).toBe(said);
  });

  test("an ended line told again as it stands stays its time from then", () => {
    const { chat, tell } = pretendChat();
    const store = heldLines(chat);
    store.subscribe(() => {});
    tell({ state: "sent" });
    vi.advanceTimersByTime(8_000);
    tell({ state: "sent" });
    vi.advanceTimersByTime(8_000);
    expect(store.lines.map((line) => line.state)).toEqual(["sent"]);
    vi.advanceTimersByTime(4_001);
    expect(store.lines).toEqual([]);
  });

  test("an ending told again after its line went (a sync) shows no line again and is not said again", () => {
    const { chat, tell } = pretendChat();
    const store = heldLines(chat);
    store.subscribe(() => {});
    tell({});
    tell({ state: "sent" });
    vi.advanceTimersByTime(12_001);
    const said = kept.said;
    tell({ state: "sent" });
    expect(store.lines).toEqual([]);
    expect(kept.said).toBe(said);
    expect(kept.kept).toEqual([keptId("h1")]);
  });

  test("the same ending told again (a sync while its line stands) is not said again", () => {
    const { chat, tell } = pretendChat();
    const store = heldLines(chat);
    store.subscribe(() => {});
    tell({});
    tell({ state: "sent" });
    const said = kept.said;
    tell({ state: "sent" });
    expect(kept.said).toBe(said);
    expect(store.lines.map((line) => line.state)).toEqual(["sent"]);
  });
});
