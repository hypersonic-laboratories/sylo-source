// What your Sylo learned, in the store: one ask for the lines, forgets answered with the lines left, each refusal a state, gone with the chat.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

import type { KnowHowLine, KnowTold } from "./model";

const chat = vi.hoisted(() => {
  const listeners = new Set<(event: JournalEvent) => void>();
  return {
    live: true,
    sent: [] as { type: "get" | "forget"; opId: string; target?: number | "all" }[],
    answer: undefined as ((sent: { type: "get" | "forget"; opId: string; target?: number | "all" }) => JournalEvent | undefined) | undefined,
    listeners,
  };
});

vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/platform/random", () => {
  let n = 0;
  return { newId: () => `op-${++n}` };
});
function deliver(sent: { type: "get" | "forget"; opId: string; target?: number | "all" }) {
  chat.sent.push(sent);
  const event = chat.answer?.(sent);
  if (event) for (const listener of [...chat.listeners]) listener(event);
  return true;
}
vi.mock("../../chat/live-chat", () => ({
  liveChat: () =>
    chat.live
      ? {
          chat: {
            readKnowHow: (opId: string) => deliver({ type: "get", opId }),
            forgetKnowHow: (opId: string, target: number | "all") => deliver({ type: "forget", opId, target }),
            onJournal: (listener: (event: JournalEvent) => void) => {
              chat.listeners.add(listener);
              return () => chat.listeners.delete(listener);
            },
          },
        }
      : null,
}));

import { UNDO_MS, useLearned } from "./store";

const AT = "2026-10-20T09:41:00.000Z";
const line = (id: number): KnowHowLine => ({ id, kind: "way", text: `Note ${id}.`, at: AT });
const lines = (...ids: number[]): KnowHowLine[] => ids.map(line);
const answer = (opId: string, held: KnowHowLine[], reflected?: string): JournalEvent => ({
  kind: "know_how",
  opId,
  lines: held,
  ...(reflected ? { reflected } : {}),
});
const refused = (opId: string, code: "no_keys" | "busy" | "unavailable" | "not_found"): JournalEvent => ({ kind: "know_how", opId, lines: [], code });

beforeEach(() => {
  vi.useRealTimers();
  chat.live = true;
  chat.sent = [];
  chat.answer = undefined;
  chat.listeners.clear();
  useLearned.getState().reset();
});

describe("what your Sylo learned, in the store", () => {
  it("asks once for the lines and keeps them with when it last looked back", async () => {
    chat.answer = ({ opId }) => answer(opId, lines(3, 2, 1), AT);
    await useLearned.getState().load();
    expect(chat.sent).toMatchObject([{ type: "get" }]);
    expect(useLearned.getState()).toMatchObject({ status: "ready", reflected: AT, problem: undefined });
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([3, 2, 1]);
    // nothing is left listening
    expect(chat.listeners.size).toBe(0);
  });

  it("keeps the standing instructions of the last answer that had them, through a forget of every note, and drops them with the chat", async () => {
    const told: KnowTold[] = [{ id: 4, text: "Never book before 9am.", at: AT }];
    chat.answer = ({ opId }) => ({ ...answer(opId, lines(1)), told }) as JournalEvent;
    await useLearned.getState().load();
    expect(useLearned.getState().told).toEqual(told);
    // an answer that couldn't read them says nothing of them
    chat.answer = ({ opId }) => answer(opId, []);
    await useLearned.getState().forget("all");
    expect(useLearned.getState()).toMatchObject({ lines: [], told });
    // and one that says none leaves none: they were dropped in the chat
    chat.answer = ({ opId }) => ({ ...answer(opId, []), told: [] }) as JournalEvent;
    await useLearned.getState().load();
    expect(useLearned.getState().told).toEqual([]);
    chat.answer = ({ opId }) => ({ ...answer(opId, []), told }) as JournalEvent;
    await useLearned.getState().load();
    useLearned.getState().reset();
    expect(useLearned.getState().told).toEqual([]);
  });

  it("makes each refusal a state", async () => {
    for (const [code, why] of [
      ["no_keys", "sealed"],
      ["busy", "busy"],
      ["unavailable", "unavailable"],
    ] as const) {
      useLearned.getState().reset();
      chat.answer = ({ opId }) => refused(opId, code);
      await useLearned.getState().load();
      expect(useLearned.getState()).toMatchObject({ status: "problem", problem: why, lines: [] });
    }
    useLearned.getState().reset();
    chat.answer = ({ opId }) => ({ kind: "journal_result", opId, outcome: "unsupported" });
    await useLearned.getState().load();
    expect(useLearned.getState()).toMatchObject({ status: "problem", problem: "unsupported" });
  });

  it("says offline when there is no chat, after trying while the connection opens", async () => {
    vi.useFakeTimers();
    chat.live = false;
    const loading = useLearned.getState().load();
    await vi.runAllTimersAsync();
    await loading;
    vi.useRealTimers();
    expect(useLearned.getState()).toMatchObject({ status: "problem", problem: "offline" });
  });

  it("forgets one line and keeps the lines left from the answer", async () => {
    chat.answer = ({ opId }) => answer(opId, lines(3, 2, 1));
    await useLearned.getState().load();
    chat.answer = ({ opId }) => answer(opId, lines(3, 1));
    await useLearned.getState().forget(2);
    expect(chat.sent.at(-1)).toMatchObject({ type: "forget", target: 2 });
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([3, 1]);
    expect(useLearned.getState()).toMatchObject({ forgetting: undefined, forgetFailed: false });
  });

  it("forgets all, and shows nothing left", async () => {
    chat.answer = ({ opId }) => answer(opId, lines(2, 1));
    await useLearned.getState().load();
    chat.answer = ({ opId }) => answer(opId, []);
    await useLearned.getState().forget("all");
    expect(chat.sent.at(-1)).toMatchObject({ type: "forget", target: "all" });
    expect(useLearned.getState().lines).toEqual([]);
    expect(useLearned.getState().status).toBe("ready");
  });

  it("changes nothing until the answer comes, and says so when a forget is refused or not answered", async () => {
    chat.answer = ({ opId }) => answer(opId, lines(2, 1));
    await useLearned.getState().load();
    chat.answer = ({ opId }) => refused(opId, "busy");
    await useLearned.getState().forget(1);
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([2, 1]);
    expect(useLearned.getState()).toMatchObject({ forgetFailed: true, forgetting: undefined });
    chat.answer = ({ opId }) => ({ kind: "journal_result", opId, outcome: "offline" });
    await useLearned.getState().forget(1);
    expect(useLearned.getState().forgetFailed).toBe(true);
    // a forget that works clears it
    chat.answer = ({ opId }) => answer(opId, lines(2));
    await useLearned.getState().forget(1);
    expect(useLearned.getState()).toMatchObject({ forgetFailed: false });
  });

  it("reads the lines again when the one to forget was already gone", async () => {
    chat.answer = ({ opId }) => answer(opId, lines(2, 1));
    await useLearned.getState().load();
    chat.answer = ({ type, opId }) => (type === "forget" ? refused(opId, "not_found") : answer(opId, lines(2)));
    await useLearned.getState().forget(1);
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([2]);
    expect(useLearned.getState().forgetFailed).toBe(false);
  });

  it("keeps a list it holds through a refresh that fails, and drops everything with the chat", async () => {
    chat.answer = ({ opId }) => answer(opId, lines(1));
    await useLearned.getState().load();
    chat.answer = ({ opId }) => refused(opId, "busy");
    await useLearned.getState().load();
    expect(useLearned.getState()).toMatchObject({ status: "ready", problem: "busy" });
    expect(useLearned.getState().lines).toHaveLength(1);
    useLearned.getState().reset();
    expect(useLearned.getState()).toMatchObject({ status: "idle", lines: [], reflected: undefined });
  });

  it("does not forget before the lines are read", async () => {
    await useLearned.getState().forget(1);
    expect(chat.sent).toEqual([]);
  });
});

describe("forgetting a note with a way back", () => {
  async function loaded(...ids: number[]): Promise<void> {
    chat.answer = ({ opId }) => answer(opId, lines(...ids), AT);
    await useLearned.getState().load();
    chat.sent = [];
  }

  it("hides the note at once, asks the server only when the time has passed, and then holds the lines left", async () => {
    vi.useFakeTimers();
    await loaded(3, 2, 1);
    chat.answer = ({ opId, target }) =>
      answer(
        opId,
        lines(3, 1).filter((l) => l.id !== target),
        AT,
      );
    useLearned.getState().forgetSoon(2);
    expect(useLearned.getState().pending).toBe(2);
    expect(chat.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(chat.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(chat.sent).toMatchObject([{ type: "forget", target: 2 }]);
    expect(useLearned.getState().pending).toBeUndefined();
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([3, 1]);
  });

  it("sends nothing when the person undoes it in time, and the note was never gone", async () => {
    vi.useFakeTimers();
    await loaded(3, 2, 1);
    useLearned.getState().forgetSoon(2);
    useLearned.getState().undo();
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(chat.sent).toEqual([]);
    expect(useLearned.getState().pending).toBeUndefined();
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([3, 2, 1]);
  });

  it("forgets the earlier note at once when another is forgotten, and before everything is", async () => {
    vi.useFakeTimers();
    await loaded(3, 2, 1);
    chat.answer = ({ opId, target }) => answer(opId, target === "all" ? [] : lines(3, 2, 1).filter((l) => l.id !== target), AT);
    useLearned.getState().forgetSoon(2);
    useLearned.getState().forgetSoon(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toMatchObject([{ type: "forget", target: 2 }]);
    await useLearned.getState().forget("all");
    expect(chat.sent.map((sent) => sent.target)).toEqual([2, 3, "all"]);
    expect(useLearned.getState().lines).toEqual([]);
  });

  it("sends a note waiting out its time on its own chat when the chat is let go, and holds nothing of it", async () => {
    vi.useFakeTimers();
    await loaded(2, 1);
    useLearned.getState().forgetSoon(2);
    // signed out: the chat is let go before the stores are cleared
    chat.live = false;
    useLearned.getState().reset();
    expect(chat.sent).toMatchObject([{ type: "forget", target: 2 }]);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(chat.sent).toHaveLength(1);
    expect(useLearned.getState()).toMatchObject({ pending: undefined, queued: [], status: "idle" });
  });

  it("does not send a note the person undid when the chat is let go", async () => {
    vi.useFakeTimers();
    await loaded(2, 1);
    useLearned.getState().forgetSoon(2);
    useLearned.getState().undo();
    useLearned.getState().reset();
    expect(chat.sent).toEqual([]);
  });

  it("does not drop a note whose time passed while the earlier forget is still awaiting its answer", async () => {
    vi.useFakeTimers();
    await loaded(3, 2, 1);
    chat.answer = undefined;
    const reply = (event: JournalEvent) => {
      for (const listener of [...chat.listeners]) listener(event);
    };
    useLearned.getState().forgetSoon(2);
    useLearned.getState().forgetSoon(3);
    // 2 is out, unanswered; 3 is hidden and its time passes
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toMatchObject([{ type: "forget", target: 2 }]);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(chat.sent).toHaveLength(1);
    expect(useLearned.getState()).toMatchObject({ pending: undefined, queued: [2, 3] });
    // the answer to 2 sends 3, which was waiting
    reply(answer(chat.sent[0].opId, lines(3, 1), AT));
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toMatchObject([{ target: 2 }, { type: "forget", target: 3 }]);
    reply(answer(chat.sent[1].opId, lines(1), AT));
    await vi.advanceTimersByTimeAsync(0);
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([1]);
    expect(useLearned.getState()).toMatchObject({ queued: [], forgetting: undefined, forgetFailed: false });
  });

  it("does not drop Forget all asked while a forget is out", async () => {
    vi.useFakeTimers();
    await loaded(2, 1);
    chat.answer = undefined;
    const reply = (event: JournalEvent) => {
      for (const listener of [...chat.listeners]) listener(event);
    };
    const one = useLearned.getState().forget(1);
    const all = useLearned.getState().forget("all");
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toMatchObject([{ target: 1 }]);
    reply(answer(chat.sent[0].opId, lines(2), AT));
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toMatchObject([{ target: 1 }, { target: "all" }]);
    reply(answer(chat.sent[1].opId, [], AT));
    await Promise.all([one, all]);
    expect(useLearned.getState().lines).toEqual([]);
  });

  it("sends the forgets still waiting when the chat is let go", async () => {
    vi.useFakeTimers();
    await loaded(3, 2, 1);
    chat.answer = undefined;
    void useLearned.getState().forget(1);
    void useLearned.getState().forget(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toMatchObject([{ target: 1 }]);
    chat.live = false;
    useLearned.getState().reset();
    expect(chat.sent).toMatchObject([{ target: 1 }, { target: 2 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(chat.sent).toHaveLength(2);
  });

  it("says a forget did not go through when an earlier one in the same round failed and a later one worked", async () => {
    vi.useFakeTimers();
    await loaded(3, 2, 1);
    chat.answer = undefined;
    const reply = (event: JournalEvent) => {
      for (const listener of [...chat.listeners]) listener(event);
    };
    const first = useLearned.getState().forget(1);
    const second = useLearned.getState().forget(2);
    await vi.advanceTimersByTimeAsync(0);
    reply(refused(chat.sent[0].opId, "busy"));
    await vi.advanceTimersByTimeAsync(0);
    reply(answer(chat.sent[1].opId, lines(3, 1), AT));
    await Promise.all([first, second]);
    expect(useLearned.getState().forgetFailed).toBe(true);
    expect(useLearned.getState().lines.map((l) => l.id)).toEqual([3, 1]);
  });
});
