/**
 * `useScrollHistory` in a headless React root (../../fx/test-hook-root): what the screen does with `nextRead`. The empty chat is the case that matters:
 * it has no row, so none is ever "in view", and the hook must read its newest page without waiting for the settle that rows need. Without that the
 * chat stays blank (nothing else asks), and every pure test of `nextRead` stays green.
 */
import { createElement, useMemo } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { HistoryResult } from "@/core/chat/history-reads";
import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { useHistoryView } from "./history-view";
import { RETRY_MS, SETTLE_MS, useScrollHistory } from "./scroll-history";
import { fixedRows } from "./visible-rows";

type Request = Parameters<(typeof chat)["readHistory"]>[0];
const asked: Request[] = [];
let answer: HistoryResult = "added";
const chat = {
  readHistory: vi.fn(async (request: { kind: string; thread?: string }) => {
    asked.push(request as Request);
    return answer;
  }),
};
vi.mock("./live-chat", () => ({ liveChat: () => ({ chat }) }));

const NONE = {
  windowed: false,
  before: false,
  after: false,
  exhausted: new Set<string>(),
  opened: new Set<string>(),
  bare: false,
  reading: false,
  connection: 0,
};
type Props = { rows: readonly { id: string }[]; visible: readonly string[] | null; thread: string | null; synced?: boolean };
let renders = 0;
function Probe({ rows, visible, thread, synced = true }: Props) {
  renders += 1;
  useScrollHistory(
    rows,
    useMemo(() => fixedRows(visible), [visible]),
    thread,
    false,
    true,
    false,
    synced,
  );
  return null;
}
const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));
const flushMicrotasks = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

let root: HookRoot;
beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  renders = 0;
  answer = "added";
  chat.readHistory.mockClear();
  useHistoryView.setState(NONE);
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("a side chat with no row at all", () => {
  test("reads its newest page at once, without waiting for the settle that rows need or for any row to be in view", async () => {
    root.render(createElement(Probe, { rows: [], visible: null, thread: "side-1" }));
    await flushMicrotasks();
    expect(asked).toEqual([{ kind: "latest", thread: "side-1" }]);
    // nothing waited for: the settle (SETTLE_MS) has not passed
    expect(SETTLE_MS).toBeGreaterThan(0);
  });

  test("the main chat with no row reads its newest page too", async () => {
    root.render(createElement(Probe, { rows: [], visible: null, thread: null }));
    await flushMicrotasks();
    expect(asked).toEqual([{ kind: "latest" }]);
  });

  test("waits for the sync to be over: a chat with no row is then one the sync left out, not one still on its way", async () => {
    root.render(createElement(Probe, { rows: [], visible: null, thread: "side-1", synced: false }));
    await flushMicrotasks();
    expect(asked).toEqual([]);
    root.render(createElement(Probe, { rows: [], visible: null, thread: "side-1", synced: true }));
    await flushMicrotasks();
    expect(asked).toHaveLength(1);
  });

  test("does not read again once the newest page was read on this connection, whatever the page left on screen", async () => {
    root.render(createElement(Probe, { rows: [], visible: null, thread: "side-1" }));
    await flushMicrotasks();
    // the page came, and left nothing drawn (rows the transcript does not show): the store says it was read, and a read flip must not ask again
    useHistoryView.setState({ opened: new Set(["side-1"]), reading: true });
    root.flush();
    useHistoryView.setState({ reading: false });
    root.flush();
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(asked).toHaveLength(1);
  });

  test("a read the record was too busy for asks again after a pause, not at once however often the read state flips", async () => {
    answer = "later";
    root.render(createElement(Probe, { rows: [], visible: null, thread: "side-1" }));
    await flushMicrotasks();
    expect(asked).toHaveLength(1);
    for (let i = 0; i < 4; i += 1) {
      useHistoryView.setState({ reading: true });
      root.flush();
      useHistoryView.setState({ reading: false });
      root.flush();
      await flushMicrotasks();
    }
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RETRY_MS + 50);
    expect(asked).toHaveLength(2);
  });

  test("a message that arrives ends the empty chat: its rows are read as rows are", async () => {
    root.render(createElement(Probe, { rows: [], visible: null, thread: "side-1" }));
    await flushMicrotasks();
    asked.length = 0;
    root.render(createElement(Probe, { rows: rowsOf(3), visible: null, thread: "side-1" }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    expect(asked).toEqual([]);
  });
});

/**
 * An answer that changes nothing comes back at once (the store resolves "unsupported", "offline" and "end" without a network), so a read that is
 * asked again for it spins: it measured about 1,600 renders a second on the sample page, and a press in the middle of it never returned. A read is
 * asked once for what it depends on (the thread and edge, the rows at the two ends, the connection) and again only when one of those changes.
 */
describe("a read that changes nothing is not asked again", () => {
  const rows = rowsOf(5);
  const seen = rows.map((row) => row.id);
  const spin = async () => {
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
  };
  const settle = async () => {
    root.render(createElement(Probe, { rows, visible: seen, thread: null }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    await spin();
  };

  for (const result of ["unsupported", "end", "gone", "offline", "added"] as const) {
    test(`"${result}": one request and a handful of renders, over many microtasks and 10 s`, async () => {
      answer = result;
      await settle();
      const settledRenders = renders;
      await vi.advanceTimersByTimeAsync(10_000);
      await spin();
      expect(asked).toEqual([{ kind: "earlier" }]);
      expect(renders).toBe(settledRenders);
      expect(renders).toBeLessThan(20);
      // the screen's own read state flipping (a page that never came) is not new input either
      for (let i = 0; i < 3; i += 1) {
        useHistoryView.setState({ reading: true });
        root.flush();
        useHistoryView.setState({ reading: false });
        root.flush();
        await spin();
      }
      expect(asked).toHaveLength(1);
    });
  }

  test("an answer of offline is asked once more when the connection opens, and once more only for each new connection", async () => {
    answer = "offline";
    await settle();
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 4);
    expect(asked).toHaveLength(1);
    answer = "added";
    useHistoryView.setState({ connection: 1 });
    root.flush();
    await spin();
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 4);
    await spin();
    expect(asked).toHaveLength(2);
    // the connection drops and comes again, still answered offline: one more ask for it, never a run of them
    answer = "offline";
    useHistoryView.setState({ connection: 2 });
    root.flush();
    await spin();
    expect(asked).toHaveLength(3);
    for (let i = 0; i < 5; i += 1) {
      useHistoryView.setState({ reading: true });
      root.flush();
      useHistoryView.setState({ reading: false });
      root.flush();
      await spin();
    }
    await vi.advanceTimersByTimeAsync(RETRY_MS * 4);
    expect(asked).toHaveLength(3);
  });

  test("an answer of unsupported is asked again on the next connection, which may be a newer version", async () => {
    answer = "unsupported";
    await settle();
    expect(asked).toHaveLength(1);
    useHistoryView.setState({ connection: 1 });
    root.flush();
    await spin();
    expect(asked).toHaveLength(2);
  });

  test("a page that was added moves the cursor, so the next page is asked for at once", async () => {
    answer = "added";
    await settle();
    expect(asked).toHaveLength(1);
    const more = [{ id: "older-1" }, ...rows];
    root.render(createElement(Probe, { rows: more, visible: [...seen, "older-1"], thread: null }));
    await spin();
    expect(asked).toHaveLength(2);
  });

  test("another chat is its own read", async () => {
    answer = "end";
    await settle();
    root.render(createElement(Probe, { rows, visible: seen, thread: "side-1" }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    await spin();
    expect(asked).toEqual([{ kind: "earlier" }, { kind: "earlier", thread: "side-1" }]);
  });
});

describe("a placed row older than every message stays first", () => {
  test("a page added below a running-task card at the top still lets the next page be asked", async () => {
    answer = "added";
    const msgs = rowsOf(5);
    const rows = [{ id: "started:run-1" }, ...msgs];
    const seen = rows.map((row) => row.id);
    root.render(createElement(Probe, { rows, visible: seen, thread: null }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
    expect(asked).toHaveLength(1);
    // the page's messages are all newer than the run's start, so they land after the chip: first and last ids are unchanged
    const more = [{ id: "started:run-1" }, { id: "older-1" }, { id: "older-2" }, ...msgs];
    root.render(createElement(Probe, { rows: more, visible: more.map((row) => row.id), thread: null }));
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked).toHaveLength(2);
  });
});

describe("a read the record was too busy for", () => {
  const rows = rowsOf(5);
  const seen = rows.map((row) => row.id);
  const spin = async () => {
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
  };

  test("asks again when its timer fires, even if the clock reads a millisecond short of the pause", async () => {
    answer = "later";
    root.render(createElement(Probe, { rows, visible: seen, thread: null }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    await spin();
    expect(asked).toHaveLength(1);
    // the timer fires with Date.now() 1 ms before the hold's end
    const now = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    spy.mockReturnValue(now + 1);
    await spin();
    spy.mockRestore();
    expect(asked).toHaveLength(2);
  });

  test("a pause left behind by another chat asks nothing extra", async () => {
    answer = "later";
    root.render(createElement(Probe, { rows, visible: seen, thread: null }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    await spin();
    expect(asked).toHaveLength(1);
    answer = "end";
    root.render(createElement(Probe, { rows, visible: seen, thread: "side-1" }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    await spin();
    expect(asked).toHaveLength(2);
    // the first chat's timer fires while the second is shown: it re-runs the effect, which holds on the second chat's key
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    await spin();
    expect(asked).toEqual([{ kind: "earlier" }, { kind: "earlier", thread: "side-1" }]);
  });
});

describe("a chat that draws rows but holds no message of its own (cards over a sync that was all in other chats)", () => {
  const cards = [{ id: "started:run-1" }, { id: "receipt:rem-1" }];
  test("reads its newest page at once, main chat and side chat alike, without the settle or a row in view", async () => {
    useHistoryView.setState({ ...NONE, bare: true });
    root.render(createElement(Probe, { rows: cards, visible: null, thread: null }));
    await flushMicrotasks();
    expect(asked).toEqual([{ kind: "latest" }]);
    root.render(createElement(Probe, { rows: cards, visible: ["started:run-1"], thread: "side-1" }));
    await flushMicrotasks();
    expect(asked).toEqual([{ kind: "latest" }, { kind: "latest", thread: "side-1" }]);
  });

  test("waits for the sync like an empty chat, and asks nothing of a chat that holds a message", async () => {
    useHistoryView.setState({ ...NONE, bare: true });
    root.render(createElement(Probe, { rows: cards, visible: null, thread: null, synced: false }));
    await flushMicrotasks();
    expect(asked).toEqual([]);
    useHistoryView.setState({ ...NONE, bare: false });
    root.render(createElement(Probe, { rows: cards, visible: null, thread: null }));
    await flushMicrotasks();
    expect(asked).toEqual([]);
  });
});
