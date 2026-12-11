import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatStore as CoreChat } from "@/core/chat/store";

import { isKeptRuns, KEEP_RUNS, type KeptRuns, keptRuns, type RunKeeper } from "./kept-runs";
import { linkRuns, useRuns } from "./run-link";
import { EMPTY_BOOK, type EndedRun, type RunBook, restored } from "./runs";

const AT = Date.UTC(2026, 9, 22, 9, 0, 0);

const ended = (n: number, ending: EndedRun["ending"] = "done"): EndedRun => ({
  runId: `r-${n}`,
  title: `Task ${n}`,
  startedAt: AT + n * 1000,
  beats: [{ at: AT, text: "beat" }] as unknown as EndedRun["beats"],
  thread: n % 2 === 0 ? null : "s1",
  ending,
  endedAt: AT + n * 1000 + 500,
  stopSent: false,
  emoji: "🧳",
});

/** Enough of a chat for linkRuns: a snapshot with no runs, restored or not. */
function chat(isRestored: boolean, isKeepable = true): CoreChat {
  const snapshot = { items: [], runs: [], hasSynced: false, isRestored, isSynced: false, isOpen: false, isSyncHeld: false, status: { kind: "connecting" } };
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    onRuns: () => () => undefined,
    onTaskKeys: () => () => undefined,
    heldTasks: new Map(),
    isKeepable,
  } as unknown as CoreChat;
}

afterEach(() => vi.useRealTimers());

describe("today's finished tasks kept beside the chat", () => {
  it("keeps the newest ended runs as the journal tells them, without their beats or unseen ones", () => {
    const book: RunBook = { going: [], ended: [ended(3), ended(2, "unseen"), ended(1, "failed")] };
    const kept = keptRuns(book);
    expect(kept.runs.map((run) => [run.runId, run.outcome])).toEqual([
      ["r-3", "done"],
      ["r-1", "failed"],
    ]);
    expect(kept.runs[0]).toMatchObject({ thread: "s1", emoji: "🧳" });
    expect(JSON.stringify(kept)).not.toContain("beat");
    expect(isKeptRuns(JSON.parse(JSON.stringify(kept)))).toBe(true);
    const many = keptRuns({ going: [], ended: Array.from({ length: KEEP_RUNS + 5 }, (_, n) => ended(n)) });
    expect(many.runs).toHaveLength(KEEP_RUNS);
  });

  it("keeps the message that opened the reply a task was started in, so a relaunch joins its reply to that message's row", () => {
    const kept = keptRuns({ going: [], ended: [{ ...ended(1), turn: "t1", opener: "m-4" }] });
    expect(kept.runs[0]).toMatchObject({ turn: "t1", opener: "m-4" });
    expect(restored(EMPTY_BOOK, (JSON.parse(JSON.stringify(kept)) as KeptRuns).runs).ended[0]).toMatchObject({ opener: "m-4" });
    expect(isKeptRuns({ v: 2, runs: [{ ...kept.runs[0], opener: 4 }] })).toBe(false);
  });

  it("keeps the turn that started a task, so a relaunch draws its chip inside that turn's reply", () => {
    const kept = keptRuns({ going: [], ended: [{ ...ended(1), turn: "t1" }] });
    expect(kept.runs[0]).toMatchObject({ turn: "t1" });
    expect(restored(EMPTY_BOOK, (JSON.parse(JSON.stringify(kept)) as KeptRuns).runs).ended[0]).toMatchObject({ turn: "t1" });
    expect(isKeptRuns({ v: 2, runs: [{ ...kept.runs[0], turn: 4 }] })).toBe(false);
  });

  it("keeps a browser task's last site, so a relaunch draws its row as it was", () => {
    const book: RunBook = { going: [], ended: [{ ...ended(1), kind: "browser", site: "en.wikipedia.org" }] };
    const kept = keptRuns(book);
    expect(kept.runs[0]).toMatchObject({ kind: "browser", site: "en.wikipedia.org" });
    const back = restored(EMPTY_BOOK, (JSON.parse(JSON.stringify(kept)) as KeptRuns).runs);
    expect(back.ended[0]).toMatchObject({ kind: "browser", site: "en.wikipedia.org" });
    expect(isKeptRuns({ v: 2, runs: [{ ...kept.runs[0], site: 4 }] })).toBe(false);
  });

  it("a copy kept by an older build (version 1, steps without their whole words) is not read: the read-back brings the runs again", () => {
    expect(isKeptRuns({ v: 1, runs: [] })).toBe(false);
  });

  it("takes nothing it can't read as kept runs", () => {
    expect(isKeptRuns({ v: 2, runs: [] })).toBe(true);
    expect(isKeptRuns({ v: 2, runs: [{ runId: "r", title: "t", startedAt: 1, endedAt: 2, outcome: "unseen" }] })).toBe(false);
    expect(isKeptRuns(null)).toBe(false);
  });

  it("draws the kept runs with a chat drawn from what was kept, and writes the book back once it changes", () => {
    vi.useFakeTimers();
    let written: KeptRuns | undefined;
    const keeper: RunKeeper = { read: () => keptRuns({ going: [], ended: [ended(2), ended(1)] }).runs, write: (kept) => (written = kept) };
    const unlink = linkRuns(chat(true), () => AT, undefined, keeper);
    expect(useRuns.getState().book.ended.map((run) => run.runId)).toEqual(["r-2", "r-1"]);
    useRuns.setState({ book: { going: [], ended: [ended(3), ...useRuns.getState().book.ended] } });
    vi.advanceTimersByTime(1000);
    expect(written?.runs.map((run) => run.runId)).toEqual(["r-3", "r-2", "r-1"]);
    unlink();
  });

  it("reads nothing kept for a chat that starts bare", () => {
    const keeper: RunKeeper = { read: () => keptRuns({ going: [], ended: [ended(1)] }).runs, write: () => undefined };
    const unlink = linkRuns(chat(false), () => AT, undefined, keeper);
    expect(useRuns.getState().book.ended).toEqual([]);
    unlink();
  });
});
