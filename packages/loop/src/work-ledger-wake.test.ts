// Holds that wake the chat (client protocol, rules 1033 and 1034): a hold that waits for a time or for a task is handed to the conversation as an outcome when
// it falls due, built from the rows as they are then, once; one set from outside words, or from a turn that read none of the person's messages, never.
import { type HoldRow, type LedgerRow, MAX_TIMED_HOLDS } from "@sylo/protocol/work-ledger";
import { describe, expect, it } from "vitest";
import { WorkLedgerDesk } from "./work-ledger-desk.ts";
import { MemoryLedger } from "./work-ledger-memory.ts";
import { WAKE_LATE_MS } from "./work-ledger-wake.ts";

const MIN = 60_000;

function setup() {
  const reads = { open: 0 };
  /** A memory ledger that counts how often the open rows are read: asking for due holds must cost no read when none waits. */
  class CountingLedger extends MemoryLedger {
    override async open(): ReturnType<MemoryLedger["open"]> {
      reads.open += 1;
      return super.open();
    }
  }
  const store = new CountingLedger();
  const clock = { now: 1_000_000_000_000 };
  const live = new Set<string>();
  const alarms: number[] = [];
  const failures: unknown[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const newDesk = (): WorkLedgerDesk =>
    new WorkLedgerDesk({
      store,
      enabled: () => true,
      now: () => clock.now,
      serialize: (task) => {
        const next = tail.then(task, task);
        tail = next.catch(() => undefined);
        return next;
      },
      failed: (error) => failures.push(error),
      said: async () => undefined,
      retracted: () => undefined,
      live: () => [...live],
      ended: async () => undefined,
      runOf: async () => undefined,
      keyMissing: (error) => error instanceof Error && error.message === "locked",
      wakeAt: (at) => void alarms.push(at),
    });
  const w = { desk: newDesk() };
  const turn = (over: { outside?: boolean; thread?: string; seqs?: readonly number[] } = {}) => {
    let marked = false;
    const ledger = w.desk.forTurn({
      turnId: "t1",
      thread: () => over.thread,
      seq: () => 5,
      seqs: () => over.seqs ?? [5],
      seen: () => undefined,
      outside: () => over.outside === true || marked,
    });
    return {
      ...ledger,
      show: async (query: Parameters<typeof ledger.show>[0]) => {
        const shown = await ledger.show(query);
        marked ||= shown.outside;
        return shown;
      },
    };
  };
  const startTask = (id: string): void => {
    w.desk.startingClean(id);
    w.desk.runStarted({ runId: id, title: `Task ${id}` });
    live.add(id);
  };
  const endTask = async (id: string, outcome: "done" | "failed"): Promise<void> => {
    live.delete(id);
    w.desk.runEnded({ runId: id, outcome, at: clock.now });
    await w.desk.digest(undefined);
  };
  return {
    store,
    clock,
    alarms,
    failures,
    reads,
    w,
    turn,
    startTask,
    endTask,
    restart: () => {
      w.desk = newDesk();
    },
  };
}

/** A refusal of the ledger: a `not_allowed` error whose message matches. */
const refused = (call: Promise<unknown>, message: RegExp): Promise<void> =>
  expect(call).rejects.toMatchObject({ error: { code: "not_allowed", message: expect.stringMatching(message) } }) as Promise<void>;

const hold = (s: ReturnType<typeof setup>, id = "h1"): HoldRow => {
  const row: LedgerRow | undefined = s.store.rows.get(id);
  if (row?.kind !== "hold") {
    throw new Error(`no hold ${id}`);
  }
  return row;
};

describe("holds that wake the chat", () => {
  // Breaks if the answer promises a wake that needs a device, or one that never comes, without saying so.
  it("answers with what wakes the chat, that it waits while their devices are away, and that a day late they are asked first", async () => {
    const s = setup();
    const away = /With their devices away it waits for one to come back, and over a day late they are asked first whether they still want it/u;
    expect(await s.turn().hold({ until: "7am", todo: "check the site", wake: s.clock.now + 5 * MIN })).toMatch(away);
    s.startTask("r1");
    expect(await s.turn().hold({ until: "r1 lands", todo: "update the README", after: "r1" })).toMatch(away);
    const event = await s.turn().hold({ until: "the invoice is paid", todo: "tell Sam" });
    expect(event).toMatch(/Nothing wakes this chat for it/u);
    expect(event).not.toMatch(/wakes for it|devices/u);
  });

  it("offers a timed hold at its time and not a second before, in its own words and the board as it stands then", async () => {
    const s = setup();
    s.startTask("r1");
    s.startTask("r2");
    const ledger = s.turn();
    await ledger.ask({ say: ["release table"], lane: "r1" });
    const at = s.clock.now + 15 * MIN;
    expect(await ledger.hold({ until: "15 minutes pass", todo: "tell them where the release table stands", wake: at })).toContain("h1");
    expect(hold(s)).toMatchObject({ wake: at, status: "open" });
    expect(s.alarms.at(-1)).toBe(at);
    s.clock.now = at - 1;
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    // A task is dropped after the hold was set: the words a turn reads are built when it takes them, so they show it.
    await s.endTask("r2", "failed");
    await ledger.close({ id: "a1", status: "dropped" });
    s.clock.now = at;
    const [outcome, ...rest] = await s.w.desk.wakes.pending();
    expect(rest).toEqual([]);
    expect(outcome).toMatchObject({ id: 1, at, command: "sylo ledger show --id h1" });
    expect(outcome?.thread).toBeUndefined();
    expect(outcome?.text).toContain("Hold h1 is due now");
    expect(outcome?.text).toContain('"tell them where the release table stands"');
    expect(outcome?.text).toContain("a1 dropped");
    expect(outcome?.text).toContain("sylo ledger close --id h1");
    expect(hold(s)).toMatchObject({ status: "due" });
    expect(s.failures).toEqual([]);
  });

  it("offers a hold once: taken, never again; given back, offered once a device comes; closed, never", async () => {
    const s = setup();
    await s.turn().hold({ until: "soon", todo: "say hi", wake: s.clock.now + 2 * MIN });
    s.clock.now += 2 * MIN;
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
    await s.w.desk.wakes.consume([1]);
    expect(hold(s).woke).toBe(s.clock.now);
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    expect(await s.w.desk.wakes.restore([1])).toEqual([1]);
    expect(hold(s).woke).toBeUndefined();
    s.w.desk.keysCame();
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
    await s.turn().close({ id: "h1" });
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    // Taking a hold that is gone brings nothing back.
    await s.w.desk.wakes.consume([1]);
    await s.w.desk.wakes.consume([7]);
    expect(s.store.rows.get("h7")).toBeUndefined();
  });

  it("wakes for a task only when it ends well, in the same call, and not when it fails", async () => {
    const s = setup();
    s.startTask("r1");
    s.startTask("r2");
    await s.turn().hold({ until: "r1 lands", todo: "update the README", after: "r1" });
    await s.turn().hold({ until: "r2 lands", todo: "tell Sam", after: "r2" });
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    await s.endTask("r2", "failed");
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    s.alarms.length = 0;
    await s.endTask("r1", "done");
    expect(s.alarms).toContain(s.clock.now);
    const pending = await s.w.desk.wakes.pending();
    expect(pending.map((each) => each.id)).toEqual([1]);
    expect(pending[0]?.text).toContain("its task r1 finished");
  });

  it("falls due through the alarm, counts what fell due, and costs no read when nothing waits", async () => {
    const s = setup();
    expect(await s.w.desk.wakeDue(s.clock.now)).toBe(0);
    await s.w.desk.wakes.pending();
    const before = s.reads.open;
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    expect(await s.w.desk.wakeDue(s.clock.now)).toBe(0);
    expect(s.reads.open).toBe(before);
    await s.turn().hold({ until: "a", todo: "x", wake: s.clock.now + 5 * MIN });
    await s.turn().hold({ until: "b", todo: "y", wake: s.clock.now + 9 * MIN });
    expect(await s.w.desk.wakeDue(s.clock.now + 5 * MIN - 1)).toBe(0);
    s.clock.now += 5 * MIN;
    expect(await s.w.desk.wakeDue(s.clock.now)).toBe(1);
    expect(hold(s, "h1").status).toBe("due");
    expect(hold(s, "h2").status).toBe("open");
    expect(s.alarms.at(-1)).toBe(s.clock.now);
  });

  it("asks for its time again when another alarm rang first and cleared the object's one alarm, with no restart", async () => {
    const s = setup();
    const at = s.clock.now + 15 * MIN;
    await s.turn().hold({ until: "15 minutes pass", todo: "tell them where it stands", wake: at });
    await s.w.desk.wakes.pending();
    // A task's drive alarm rings 3 minutes in: the object clears its alarm, and the ledger step finds nothing due yet.
    s.clock.now += 3 * MIN;
    s.alarms.length = 0;
    expect(await s.w.desk.wakeDue(s.clock.now)).toBe(0);
    expect(s.alarms).toEqual([at]);
    s.clock.now = at;
    expect(await s.w.desk.wakeDue(s.clock.now)).toBe(1);
  });

  it("sets the alarm again after a restart, for the earliest time still waiting", async () => {
    const s = setup();
    const first = s.clock.now + 30 * MIN;
    await s.turn().hold({ until: "later", todo: "a", wake: s.clock.now + 90 * MIN });
    await s.turn().hold({ until: "sooner", todo: "b", wake: first });
    s.restart();
    s.alarms.length = 0;
    s.w.desk.wake();
    await s.w.desk.digest(undefined);
    expect(s.alarms).toEqual([first]);
  });

  // Breaks if a hold missed while every device was away is left for the person to find by themselves.
  it("asks for an alarm at once for a hold missed for days, on a restart and when the keys come, and offers it once, as missed", async () => {
    const s = setup();
    await s.turn().hold({ until: "7am", todo: "check the site", wake: s.clock.now + 2 * MIN });
    s.clock.now += 2 * MIN + 3 * WAKE_LATE_MS;
    for (const again of [() => s.restart(), () => s.w.desk.keysCame()]) {
      again();
      expect(await s.w.desk.wakeDue(s.clock.now)).toBeLessThanOrEqual(1);
      expect(hold(s).status).toBe("due");
      s.alarms.length = 0;
      s.w.desk.wake();
      await s.w.desk.digest(undefined);
      expect(s.alarms).toEqual([s.clock.now]);
    }
    const [missed, ...others] = await s.w.desk.wakes.pending();
    expect(others).toEqual([]);
    expect(missed?.text).toMatch(/^Hold h1 was missed \(its time came 3 days ago, .*when "7am", then "check the site"\..*ask whether they still want it\./u);
    expect(missed?.text).not.toContain("Do it now from what is true now");
    await s.w.desk.wakes.consume([1]);
    s.restart();
    expect(await s.w.desk.wakes.pending()).toEqual([]);
  });

  it("says a hold is due now while it is under a day late", async () => {
    const s = setup();
    await s.turn().hold({ until: "7am", todo: "check the site", wake: s.clock.now + 2 * MIN });
    s.clock.now += 2 * MIN + WAKE_LATE_MS - 1;
    expect((await s.w.desk.wakes.pending())[0]?.text).toMatch(/^Hold h1 is due now/u);
    s.clock.now += 1;
    expect((await s.w.desk.wakes.pending())[0]?.text).toMatch(/^Hold h1 was missed/u);
  });

  it("gives the board once to the holds of a chat that are due together, under the last, and to each chat its own", async () => {
    const s = setup();
    for (const [thread, wake] of [
      [undefined, 2],
      [undefined, 3],
      ["side1", 4],
    ] as const) {
      await s.turn({ ...(thread === undefined ? {} : { thread }) }).hold({ until: "soon", todo: "say hi", wake: s.clock.now + wake * MIN });
    }
    s.clock.now += 3 * 24 * 60 * MIN;
    const due = await s.w.desk.wakes.pending();
    expect(due.map(({ id, thread, text }) => [id, thread, text.includes("\n")])).toEqual([
      [1, undefined, false],
      [2, undefined, true],
      [3, "side1", true],
    ]);
  });

  it("offers a hold a failed turn gave back only after a turn was answered or the keys came anew, and asks for no alarm until then", async () => {
    const s = setup();
    await s.turn().hold({ until: "7am", todo: "check the site", wake: s.clock.now + 2 * MIN });
    s.clock.now += 3 * MIN;
    const settled = (spoken: boolean) => s.w.desk.settled({ turnId: "t9", seqs: [9], said: "hi", spoken });
    for (const free of [() => settled(true), async () => s.w.desk.keysCame()]) {
      expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
      await s.w.desk.wakes.consume([1]);
      expect(await s.w.desk.wakes.restore([1])).toEqual([1]);
      s.alarms.length = 0;
      await settled(false);
      await s.w.desk.wakeDue(s.clock.now);
      expect([await s.w.desk.wakes.pending(), s.alarms]).toEqual([[], []]);
      await free();
      await s.w.desk.digest(undefined);
      expect(s.alarms).toEqual([s.clock.now]);
    }
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
  });

  it("offers a hold a failed turn gave back only after a turn was answered or the keys came anew, and asks for no alarm until then", async () => {
    const s = setup();
    await s.turn().hold({ until: "7am", todo: "check the site", wake: s.clock.now + 2 * MIN });
    s.clock.now += 3 * MIN;
    const settled = (spoken: boolean) => s.w.desk.settled({ turnId: "t9", seqs: [9], said: "hi", spoken });
    for (const free of [() => settled(true), async () => s.w.desk.keysCame()]) {
      expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
      await s.w.desk.wakes.consume([1]);
      expect(await s.w.desk.wakes.restore([1])).toEqual([1]);
      s.alarms.length = 0;
      await settled(false);
      await s.w.desk.wakeDue(s.clock.now);
      expect([await s.w.desk.wakes.pending(), s.alarms]).toEqual([[], []]);
      await free();
      await s.w.desk.digest(undefined);
      expect(s.alarms).toEqual([s.clock.now]);
    }
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
  });

  it("reads nothing without the key, and offers the hold once the keys come", async () => {
    const s = setup();
    await s.turn().hold({ until: "soon", todo: "say hi", wake: s.clock.now + 2 * MIN });
    s.clock.now += 3 * MIN;
    s.store.lock(true);
    s.restart();
    expect(await s.w.desk.wakes.pending()).toEqual([]);
    expect(await s.w.desk.wakeDue(s.clock.now)).toBe(0);
    s.store.lock(false);
    s.w.desk.keysCame();
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1]);
    expect(s.failures).toEqual([]);
  });

  it("never offers a hold marked outside, on time or late", async () => {
    const s = setup();
    await s.turn().hold({ until: "soon", todo: "say hi", wake: s.clock.now + 2 * MIN });
    await s.turn().hold({ until: "old", todo: "say ho", wake: s.clock.now + 5 * MIN });
    await s.turn().hold({ until: "page", todo: "send it", wake: s.clock.now + 3 * MIN });
    s.store.rows.set("h3", { ...hold(s, "h3"), outside: true });
    s.clock.now += 10 * MIN;
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1, 2]);
    s.clock.now += WAKE_LATE_MS;
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([1, 2]);
    expect((await s.w.desk.digest(undefined))?.text).toMatch(/h3/u);
  });

  it("refuses a hold set from outside words, from a turn that read none of their messages (the woken turn), and by a task", async () => {
    const s = setup();
    await refused(s.turn({ outside: true }).hold({ until: "x", todo: "y", wake: s.clock.now + 5 * MIN }), /own words/u);
    // The turn a wake starts took an outcome and no message of the person's, so it sets no hold: a wake cannot set the next one.
    await refused(s.turn({ seqs: [] }).hold({ until: "x", todo: "y", wake: s.clock.now + 5 * MIN }), /read none of their messages/u);
    expect(s.store.rows.size).toBe(0);
  });

  it("refuses a time that has come, one past 31 days, with a task, and the 21st open timed hold", async () => {
    const s = setup();
    const ledger = s.turn();
    const now = s.clock.now;
    for (const wake of [now - MIN, now, now + 32 * 24 * 60 * MIN]) {
      await refused(ledger.hold({ until: "x", todo: "y", wake }), /a time ahead, at most 31 days/u);
    }
    s.startTask("r1");
    await refused(ledger.hold({ until: "x", todo: "y", wake: now + 5 * MIN, after: "r1" }), /task or for a time, not both/u);
    for (let n = 1; n <= MAX_TIMED_HOLDS; n += 1) {
      await ledger.hold({ until: `t${n}`, todo: "z", wake: now + (n + 1) * MIN });
    }
    await refused(ledger.hold({ until: "one more", todo: "z", wake: now + 40 * MIN }), /already 20 holds waiting for a time/u);
    // A plain hold is not counted, and closing a timed one makes room.
    await ledger.hold({ until: "plain", todo: "z" });
    await ledger.close({ id: "h1" });
    await ledger.hold({ until: "one more", todo: "z", wake: now + 40 * MIN });
    expect(s.failures).toEqual([]);
  });

  it("keeps the shortest hold there is, a minute, though its time was counted a moment before the ledger reads its own clock", async () => {
    const s = setup();
    const wake = s.clock.now + MIN;
    s.clock.now += 5;
    await s.turn().hold({ until: "a minute passes", todo: "say hi", wake });
    expect(hold(s)).toMatchObject({ wake, status: "open" });
  });

  it("wakes the chat the hold was set in, and no other, and nothing after the thread is erased", async () => {
    const s = setup();
    await s.turn({ thread: "side" }).hold({ until: "soon", todo: "side thing", wake: s.clock.now + 2 * MIN });
    await s.turn().hold({ until: "soon", todo: "main thing", wake: s.clock.now + 2 * MIN });
    s.clock.now += 2 * MIN;
    const pending = await s.w.desk.wakes.pending();
    expect(pending.map((each) => [each.id, each.thread])).toEqual([
      [1, "side"],
      [2, undefined],
    ]);
    expect(pending[0]?.text).toContain("side thing");
    expect(pending[0]?.text).not.toContain("main thing");
    expect(pending[1]?.text).not.toContain("side thing");
    await s.w.desk.eraseThread("side");
    expect((await s.w.desk.wakes.pending()).map((each) => each.id)).toEqual([2]);
    await s.w.desk.wakes.consume([1]);
    expect(s.store.rows.get("h1")).toBeUndefined();
  });
});
