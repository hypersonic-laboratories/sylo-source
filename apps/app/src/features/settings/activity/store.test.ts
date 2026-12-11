// The Activity log's store: asked once for the newest page, then page by page, with each refusal a state, and gone with the chat.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

import type { ActivityEntry } from "./model";

const chat = vi.hoisted(() => {
  const listeners = new Set<(event: JournalEvent) => void>();
  return {
    live: true,
    sent: [] as { opId: string; before: number | undefined; limit: number | undefined }[],
    answer: undefined as ((opId: string, before: number | undefined) => JournalEvent | undefined) | undefined,
    listeners,
  };
});

vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/platform/random", () => {
  let n = 0;
  return { newId: () => `op-${++n}` };
});
vi.mock("../../chat/live-chat", () => ({
  liveChat: () =>
    chat.live
      ? {
          chat: {
            readActivity: (opId: string, before?: number, limit?: number) => {
              chat.sent.push({ opId, before, limit });
              const event = chat.answer?.(opId, before);
              if (event) for (const listener of [...chat.listeners]) listener(event);
              return true;
            },
            onJournal: (listener: (event: JournalEvent) => void) => {
              chat.listeners.add(listener);
              return () => chat.listeners.delete(listener);
            },
          },
        }
      : null,
}));

import { PAGE_SIZE, useActivity } from "./store";

const entry = (seq: number): ActivityEntry => ({ seq, event: { at: 1_000_000 - seq, actor: "sylo", action: "sylo.edit", kind: "note" } });
const page = (opId: string, seqs: number[], more: boolean): JournalEvent => ({ kind: "activity_page", opId, events: seqs.map(entry), more });
const refused = (opId: string, code: string): JournalEvent => ({ kind: "journal_result", opId, outcome: "refused", code });

beforeEach(() => {
  chat.live = true;
  chat.sent = [];
  chat.answer = undefined;
  chat.listeners.clear();
  useActivity.getState().reset();
});

describe("the Activity log's store", () => {
  it("asks once for the newest page, with a limit, and keeps what it answers", async () => {
    chat.answer = (opId) => page(opId, [3, 2, 1], false);
    await useActivity.getState().load();
    expect(chat.sent).toEqual([{ opId: "op-1", before: undefined, limit: PAGE_SIZE }]);
    expect(useActivity.getState()).toMatchObject({ status: "ready", more: false, problem: undefined });
    expect(useActivity.getState().entries.map((e) => e.seq)).toEqual([3, 2, 1]);
    expect(chat.listeners.size).toBe(0);
  });

  it("loads older from the oldest held, and never twice at once", async () => {
    chat.answer = (opId, before) => (before === undefined ? page(opId, [6, 5, 4], true) : page(opId, [3, 2, 1], false));
    await useActivity.getState().load();
    expect(useActivity.getState().more).toBe(true);
    const a = useActivity.getState().loadMore();
    await a;
    expect(chat.sent.at(-1)).toMatchObject({ before: 4 });
    expect(useActivity.getState().entries.map((e) => e.seq)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(useActivity.getState().more).toBe(false);
    await useActivity.getState().loadMore();
    expect(chat.sent).toHaveLength(2);
  });

  it("says why when the first read is refused, and keeps a list it had when a later one is", async () => {
    chat.answer = (opId) => refused(opId, "no_keys");
    await useActivity.getState().load();
    expect(useActivity.getState()).toMatchObject({ status: "problem", problem: "sealed", entries: [] });
    chat.answer = (opId) => page(opId, [2, 1], false);
    await useActivity.getState().load();
    expect(useActivity.getState()).toMatchObject({ status: "ready", problem: undefined });
    chat.answer = (opId) => refused(opId, "busy");
    await useActivity.getState().load();
    expect(useActivity.getState()).toMatchObject({ status: "ready", problem: "busy" });
    expect(useActivity.getState().entries).toHaveLength(2);
  });

  it("reads an older Sylo as unsupported, and a code it does not know as unavailable", async () => {
    chat.answer = (opId) => ({ kind: "journal_result", opId, outcome: "unsupported" });
    await useActivity.getState().load();
    expect(useActivity.getState()).toMatchObject({ status: "problem", problem: "unsupported" });
    chat.answer = (opId) => refused(opId, "a_later_code");
    await useActivity.getState().load();
    expect(useActivity.getState()).toMatchObject({ problem: "unavailable" });
  });

  it("keeps the list and says so when Load older does not come", async () => {
    chat.answer = (opId, before) => (before === undefined ? page(opId, [4, 3], true) : refused(opId, "busy"));
    await useActivity.getState().load();
    await useActivity.getState().loadMore();
    expect(useActivity.getState()).toMatchObject({ paging: false, pagingFailed: true, more: true });
    expect(useActivity.getState().entries).toHaveLength(2);
    chat.answer = (opId) => page(opId, [2, 1], false);
    await useActivity.getState().loadMore();
    expect(useActivity.getState()).toMatchObject({ pagingFailed: false, more: false });
    expect(useActivity.getState().entries).toHaveLength(4);
  });

  it("is forgotten with the chat, and a read still out when the chat goes is dropped", async () => {
    const first = useActivity.getState().load();
    const [a] = chat.sent;
    useActivity.getState().reset();
    expect(useActivity.getState()).toMatchObject({ status: "idle", entries: [] });
    for (const listener of [...chat.listeners]) listener(page(a?.opId ?? "", [2, 1], false));
    await first;
    expect(useActivity.getState()).toMatchObject({ status: "idle", entries: [], more: false });
  });
});
