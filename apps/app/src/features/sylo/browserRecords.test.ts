// The Computer tab's record of tasks that ended: asked once, answered once, kept for the screens, and gone with the chat.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

const chat = vi.hoisted(() => {
  const listeners = new Set<(event: JournalEvent) => void>();
  return {
    takes: true,
    sent: [] as string[],
    answer: undefined as ((opId: string) => JournalEvent | undefined) | undefined,
    listeners,
  };
});

vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/platform/random", () => {
  let n = 0;
  return { newId: () => `op-${++n}` };
});
vi.mock("../chat/live-chat", () => ({
  liveChat: () => ({
    chat: {
      get takesBrowserTasks() {
        return chat.takes;
      },
      readBrowserTasks: (opId: string) => {
        chat.sent.push(opId);
        const event = chat.answer?.(opId);
        if (event) for (const listener of [...chat.listeners]) listener(event);
        return true;
      },
      onJournal: (listener: (event: JournalEvent) => void) => {
        chat.listeners.add(listener);
        return () => chat.listeners.delete(listener);
      },
    },
  }),
}));

import { useBrowserRecords } from "./browserRecords";

const task = { runId: "run-1", title: "Top story", startedAt: 1, endedAt: 2, outcome: "done" as const, sites: ["news.ycombinator.com"] };

beforeEach(() => {
  chat.takes = true;
  chat.sent = [];
  chat.answer = undefined;
  chat.listeners.clear();
  useBrowserRecords.getState().reset();
});

describe("the record of browser tasks that ended", () => {
  it("asks the Sylo once and keeps the tasks it answers", async () => {
    chat.answer = (opId) => ({ kind: "browser_tasks", opId, tasks: [task] });
    await useBrowserRecords.getState().load();
    expect(chat.sent).toHaveLength(1);
    expect(useBrowserRecords.getState()).toMatchObject({ status: "ready", records: [task] });
    expect(chat.listeners.size).toBe(0);
  });

  it("keeps what it had when a later read is refused, and says so when it never had any", async () => {
    chat.answer = (opId) => ({ kind: "journal_result", opId, outcome: "refused", code: "no_keys" });
    await useBrowserRecords.getState().load();
    expect(useBrowserRecords.getState()).toMatchObject({ status: "unavailable", records: [] });
    chat.answer = (opId) => ({ kind: "browser_tasks", opId, tasks: [task] });
    await useBrowserRecords.getState().load();
    chat.answer = (opId) => ({ kind: "journal_result", opId, outcome: "refused", code: "busy" });
    await useBrowserRecords.getState().load();
    expect(useBrowserRecords.getState()).toMatchObject({ status: "ready", records: [task] });
  });

  it("is forgotten with the chat", async () => {
    chat.answer = (opId) => ({ kind: "browser_tasks", opId, tasks: [task] });
    await useBrowserRecords.getState().load();
    useBrowserRecords.getState().reset();
    expect(useBrowserRecords.getState()).toMatchObject({ status: "idle", records: [] });
  });

  it("never keeps one chat's answer for the next person: a read still out when the chat goes is dropped", async () => {
    const other = { ...task, runId: "run-b", title: "Menu" };
    const emit = (event: JournalEvent) => {
      for (const listener of [...chat.listeners]) listener(event);
    };
    // A's read is out, unanswered
    const first = useBrowserRecords.getState().load();
    const [opA] = chat.sent;
    // A's chat goes (signed out, or another account signs in) and B's opens with its own read
    useBrowserRecords.getState().reset();
    const second = useBrowserRecords.getState().load();
    const opB = chat.sent[1];
    expect(opB).not.toBe(opA);
    // A's answer arrives late, then B's own
    emit({ kind: "browser_tasks", opId: opA ?? "", tasks: [task] });
    await first;
    expect(useBrowserRecords.getState()).toMatchObject({ status: "loading", records: [] });
    emit({ kind: "browser_tasks", opId: opB ?? "", tasks: [other] });
    await second;
    expect(useBrowserRecords.getState()).toMatchObject({ status: "ready", records: [other] });
  });

  it("drops an answer that comes after the chat went with no read of its own after it", async () => {
    const first = useBrowserRecords.getState().load();
    const [opA] = chat.sent;
    useBrowserRecords.getState().reset();
    for (const listener of [...chat.listeners]) listener({ kind: "browser_tasks", opId: opA ?? "", tasks: [task] });
    await first;
    expect(useBrowserRecords.getState()).toMatchObject({ status: "idle", records: [] });
  });
});
