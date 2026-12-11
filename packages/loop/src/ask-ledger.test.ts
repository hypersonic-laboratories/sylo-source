import { describe, expect, test } from "vitest";
import { ASKS_KEPT, ASKS_KEY, AskLedger, type AskSpeech, judge, mayCommit, readAsks } from "./ask-ledger.ts";
import { memoryStore } from "./testing.ts";

const speech = (extra: Partial<AskSpeech> & Pick<AskSpeech, "by">): AskSpeech => ({ answers: [1], kind: "answer", messageId: "m", ...extra });

describe("one ask, one owner", () => {
  test("a second first line for an ask is dropped, and the first one's own retry is not", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    asks.planFirst([1]);
    const written: string[] = [];
    const say = (messageId: string) => asks.commit(speech({ by: { turn: "t1" }, kind: "first", messageId }), async () => written.push(messageId));
    await say("a");
    await say("b");
    await say("a");
    expect(written).toEqual(["a", "a"]);
  });

  test("a turn's answer for an ask a task owns is dropped, and the task's passes", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    await asks.handOn([1], "r1");
    const written: string[] = [];
    await asks.commit(speech({ by: { turn: "t1" }, messageId: "turn" }), async () => written.push("turn"));
    await asks.commit(speech({ by: { run: "r1", turn: "t1" }, messageId: "task" }), async () => written.push("task"));
    expect(written).toEqual(["task"]);
  });

  test("ownership never passes from a task back to a turn, not even to the turn that handed it on or a turn after a restart", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    await asks.handOn([1], "r1");
    await asks.take([1], "t1");
    await asks.take([1], "t2");
    expect(asks.runOf(1)).toBe("r1");
    expect(judge(readAsks(await store.checkpoints.get(ASKS_KEY)), speech({ by: { turn: "t2" } }))).toEqual({ ok: false, why: "owner" });
  });

  test("ownership only extends: a turn that takes the message again joins the owners, and the first turn's task keeps speaking for it", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    await asks.take([1], "t2");
    await asks.take([1], "t2");
    const state = readAsks(await store.checkpoints.get(ASKS_KEY));
    expect(Object.values(state.asks).at(0)?.owners).toEqual([{ turn: "t1" }, { turn: "t2" }]);
    expect(judge(state, speech({ by: { run: "r9", turn: "t1" } })).ok).toBe(true);
    expect(judge(state, speech({ by: { turn: "t2" } })).ok).toBe(true);
    expect(judge(state, speech({ by: { turn: "t3" } })).ok).toBe(false);
  });

  test("a message with several tasks keeps every task's words, and a turn's answer for it is still dropped", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    for (const run of ["r1", "r2", "r3"]) {
      await asks.handOn([1], run);
    }
    await asks.handOn([1], "r2");
    const state = readAsks(await store.checkpoints.get(ASKS_KEY));
    expect(Object.values(state.asks).at(0)?.owners).toEqual([{ run: "r1" }, { run: "r2" }, { run: "r3" }]);
    for (const run of ["r1", "r2", "r3"]) {
      expect(judge(state, speech({ by: { run, turn: "t1" } })).ok).toBe(true);
      expect((await mayCommit(store.checkpoints, speech({ by: { run }, kind: "first", messageId: run }))).ok).toBe(true);
    }
    expect(judge(state, speech({ by: { turn: "t1" } }))).toEqual({ ok: false, why: "owner" });
    expect(judge(state, speech({ by: { run: "r9", turn: "t1" } }))).toEqual({ ok: false, why: "owner" });
  });

  test("two messages in one batch with one task each: each task speaks, whichever message its speech is filed under", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1, 2], "t1");
    await asks.handOn([1], "r1");
    await asks.handOn([2], "r2");
    const state = readAsks(await store.checkpoints.get(ASKS_KEY));
    // A task is filed under the newest seq of its batch.
    expect(judge(state, speech({ answers: [2], by: { run: "r1", turn: "t1" } })).ok).toBe(true);
    expect(judge(state, speech({ answers: [2], by: { run: "r2", turn: "t1" } })).ok).toBe(true);
    expect(judge(state, speech({ answers: [1], by: { turn: "t1" } })).ok).toBe(false);
    expect(judge(state, speech({ answers: [2], by: { turn: "t1" } })).ok).toBe(false);
  });

  test("the first line is the ask's before it is written: a second one that arrives while it is being sent is dropped, and a failed write gives it back", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    asks.planFirst([1]);
    const written: string[] = [];
    await asks.commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "a" }), async () => {
      await asks.commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "b" }), async () => written.push("b"));
      written.push("a");
    });
    expect(written).toEqual(["a"]);
    const failing = new AskLedger(memoryStore().checkpoints);
    await failing.take([1], "t1");
    failing.planFirst([1]);
    await failing
      .commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "x" }), async () => {
        throw new Error("not written");
      })
      .catch(() => undefined);
    expect(await failing.commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "y" }), async () => "written")).toBe("written");
  });

  test("a batch that holds a message already told and a new one keeps the new one's first line", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1, 2], "t1");
    asks.planFirst([1, 2]);
    await asks.commit(speech({ answers: [1], by: { turn: "t1" }, kind: "first", messageId: "old" }), async () => "w");
    expect(await asks.commit(speech({ answers: [1, 2], by: { turn: "t1" }, kind: "first", messageId: "new" }), async () => "w")).toBe("w");
    expect(await asks.commit(speech({ answers: [2], by: { turn: "t1" }, kind: "first", messageId: "again" }), async () => "w")).toBeUndefined();
  });

  test("a follow-up speaks for its turn's asks, a task the owner turn started does too, and another turn does not", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    await asks.follow("f1", "t1");
    await asks.follow("f2", "f1");
    const state = readAsks(await store.checkpoints.get(ASKS_KEY));
    expect(judge(state, speech({ by: { turn: "f2" } })).ok).toBe(true);
    expect(judge(state, speech({ by: { run: "r9", turn: "t1" } })).ok).toBe(true);
    expect(judge(state, speech({ by: { turn: "t9" } })).ok).toBe(false);
    expect(judge(state, speech({ by: { run: "r9", turn: "t9" } })).ok).toBe(false);
  });

  test("an ask is spoken for by whoever owns any of the asks a message answers, and a message about no ask is never held", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1, 2], "t1");
    await asks.handOn([1], "r1");
    const state = readAsks(await store.checkpoints.get(ASKS_KEY));
    expect(judge(state, speech({ answers: [1, 2], by: { turn: "t1" } })).ok).toBe(true);
    expect(judge(state, speech({ answers: [1], by: { turn: "t1" } })).ok).toBe(false);
    expect(judge(state, speech({ answers: [], by: { turn: "t9" } })).ok).toBe(true);
    expect(judge(state, speech({ answers: [77], by: { turn: "t9" } })).ok).toBe(true);
  });

  test("the record is durable: a ledger read back from the store decides as the one that wrote it", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    await asks.take([1], "t1");
    asks.planFirst([1]);
    await asks.commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "a" }), async () => "written");
    await asks.handOn([1], "r1");
    const again = new AskLedger(store.checkpoints);
    await again.load();
    expect(again.runOf(1)).toBe("r1");
    expect(again.permits(speech({ by: { turn: "t1" } }))).toBe(false);
    expect(again.permits(speech({ by: { run: "r1" } }))).toBe(true);
    expect(again.permits(speech({ by: { run: "r1" }, kind: "first", messageId: "b" }))).toBe(false);
    expect((await mayCommit(store.checkpoints, speech({ by: { turn: "t1" } }))).ok).toBe(false);
    expect((await mayCommit(store.checkpoints, speech({ by: { run: "r1" } }))).ok).toBe(true);
  });

  test("a store that cannot be read holds nothing back", async () => {
    const broken = {
      get: async () => {
        throw new Error("down");
      },
      put: async () => {
        throw new Error("down");
      },
      delete: async () => undefined,
    };
    const failures: unknown[] = [];
    const asks = new AskLedger(broken, { failed: (error) => failures.push(error) });
    await asks.take([1], "t1");
    const written: string[] = [];
    await asks.commit(speech({ by: { turn: "t9" } }), async () => written.push("x"));
    expect(written).toEqual(["x"]);
    expect((await mayCommit(broken, speech({ by: { turn: "t9" } }))).ok).toBe(true);
    expect(failures.length).toBeGreaterThan(0);
  });

  test("a dropped message is counted by kind and reason alone, and a write that failed leaves the ask without a first line", async () => {
    const store = memoryStore();
    const dropped: unknown[] = [];
    const asks = new AskLedger(store.checkpoints, { dropped: (report) => dropped.push(report) });
    await asks.take([1], "t1");
    asks.planFirst([1]);
    await asks
      .commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "a" }), async () => {
        throw new Error("not written");
      })
      .catch(() => undefined);
    expect(await asks.commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "b" }), async () => "written")).toBe("written");
    await asks.commit(speech({ by: { turn: "t2" } }), async () => "never");
    await asks.commit(speech({ by: { turn: "t1" }, kind: "first", messageId: "c" }), async () => "never");
    expect(dropped).toEqual([
      { kind: "answer", why: "owner" },
      { kind: "first", why: "second_first" },
    ]);
  });

  test("a first line the plan did not stand behind is dropped: first_unplanned, and nothing is written", async () => {
    const dropped: unknown[] = [];
    const asks = new AskLedger(memoryStore().checkpoints, { dropped: (report) => dropped.push(report) });
    await asks.take([1, 2], "t1");
    asks.planFirst([1]);
    const written: string[] = [];
    const first = (answers: number[], messageId: string) =>
      asks.commit(speech({ answers, by: { turn: "t1" }, kind: "first", messageId }), async () => written.push(messageId));
    await first([2], "stray");
    await first([1, 2], "half");
    await first([1], "planned");
    expect(written).toEqual(["planned"]);
    expect(dropped).toEqual([
      { kind: "first", why: "first_unplanned" },
      { kind: "first", why: "first_unplanned" },
    ]);
    expect(asks.permits(speech({ answers: [2], by: { turn: "t1" }, kind: "first", messageId: "x" }))).toBe(false);
  });

  test("only the newest asks are kept", async () => {
    const store = memoryStore();
    const asks = new AskLedger(store.checkpoints);
    for (let seq = 1; seq <= ASKS_KEPT + 5; seq += 1) {
      await asks.take([seq], "t1");
    }
    const state = readAsks(await store.checkpoints.get(ASKS_KEY));
    expect(Object.keys(state.asks)).toHaveLength(ASKS_KEPT);
    expect(state.asks["1"]).toBeUndefined();
    expect(state.asks[String(ASKS_KEPT + 5)]).toBeDefined();
  });

  test("what is stored and does not read as a record is empty, never an error", () => {
    expect(readAsks(new TextEncoder().encode("not json"))).toEqual({ asks: {}, chain: {} });
    expect(readAsks(new TextEncoder().encode(JSON.stringify({ asks: { x: {}, "1": { owners: [{ turn: 3 }, { run: "r1" }] } }, chain: { a: 1 } })))).toEqual({
      asks: { "1": { owners: [{ run: "r1" }] } },
      chain: {},
    });
  });
});
