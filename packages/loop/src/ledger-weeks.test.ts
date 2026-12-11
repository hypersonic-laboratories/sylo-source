// The ledger over weeks (client protocol rules 1033 and 1034): a month of a busy account, at the volume of a heavy user's Sylo (about 600 asks and 2,600 tasks), read
// through the real `sylo ledger` command line. Every ask a chat still keeps is found by its id and by a word of its own, however many rows closed since, a side
// chat reads its own rows and no others, and the board does not grow with the rows kept.
import { syloCommandLine } from "@sylo/cli/catalog";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { describe, expect, it, vi } from "vitest";
import { WorkLedgerDesk } from "./work-ledger-desk.ts";
import { MemoryLedger } from "./work-ledger-memory.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ASKS = 600;
const LANES = 2600;
const SIDE_ASKS = 20;
const START = 1_800_000_000_000;

/** A word of its own for each ask, the same width for all so no word holds another. */
const wordOf = (n: number, side = false): string => `${side ? "sw" : "tk"}${String(n).padStart(4, "0")}x`;
/** What a row prints of its ask: a miss prints the id or the word looked for, so only the person's whole words show a row was found. */
const askedOf = (n: number, side = false): string => `${side ? "side" : "please do"} ${wordOf(n, side)}`;

function world() {
  const store = new MemoryLedger();
  const clock = { now: START };
  const live = new Set<string>();
  const failures: unknown[] = [];
  const texts = new Map<number, string>();
  let tail: Promise<unknown> = Promise.resolve();
  /** A desk over the store: a restart is another desk over the same store, with nothing pending. */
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
      said: async (seqs) => [...seqs].flatMap((seq) => texts.get(seq) ?? []).join(" ") || undefined,
      retracted: () => undefined,
      live: () => [...live],
      ended: async () => undefined,
      runOf: async () => undefined,
      keyMissing: () => false,
    });
  const w = { desk: newDesk() };
  const line = syloCommandLine({ testActions: false, ledger: true });
  /** One `sylo ledger ...` call as a turn of `thread` makes it: through the real command line and context. */
  const run = async (command: string, seq: number, thread?: string): Promise<string> => {
    const ctx = {
      ...fakeContext({ now: clock.now, zone: "UTC" }).ctx,
      ledger: w.desk.forTurn({
        turnId: `t${seq}`,
        thread: () => thread,
        seq: () => seq,
        seqs: () => [seq],
        seen: () => undefined,
        outside: () => false,
      }),
    };
    const result = await executeTool(line, { command }, { manuals: new ManualsRead(), ctx, signal: AbortSignal.timeout(30_000) });
    return result.text;
  };
  return {
    store,
    clock,
    live,
    failures,
    texts,
    w,
    run,
    restart: () => {
      w.desk = newDesk();
    },
  };
}

type World = ReturnType<typeof world>;

interface Month {
  readonly ids: Map<number, string>;
  readonly sideIds: Map<number, string>;
  readonly day1Board: string;
  readonly day1Open: number;
}

const openCount = (s: World): number => [...s.store.rows.values()].filter((row) => row.status === "open" || row.status === "going").length;

/** The month: 600 asks, each carried by a task, 2,600 tasks in all, three asks that stay open, a side chat on day 2 and a restart on day 15. */
async function simulate(s: World): Promise<Month> {
  const ids = new Map<number, string>();
  const sideIds = new Map<number, string>();
  let seq = 0;
  let lane = 0;
  let owed = 0;
  let day1Board = "";
  let day1Open = 0;
  const startLane = (): string => {
    lane += 1;
    const id = `r${lane}`;
    s.w.desk.startingClean(id);
    s.w.desk.runStarted({ runId: id, title: `Task ${lane}` });
    s.live.add(id);
    return id;
  };
  const endLane = (id: string): void => {
    s.live.delete(id);
    s.w.desk.runEnded({ runId: id, outcome: "done", at: s.clock.now, summary: `finished ${id}` });
  };
  const board = async (): Promise<string> => (await s.w.desk.digest(undefined))?.text ?? "";
  const sideChat = async (): Promise<void> => {
    for (let k = 1; k <= SIDE_ASKS; k += 1) {
      seq += 1;
      s.texts.set(seq, `side ${wordOf(k, true)}`);
      const reply = await s.run(`sylo ledger ask --say "side ${wordOf(k, true)}"`, seq, "side");
      const id = idOf(reply);
      sideIds.set(k, id);
      await s.run(`sylo ledger close --id ${id} --status answered --outcome "told them"`, seq, "side");
    }
  };
  for (let n = 1; n <= ASKS; n += 1) {
    // 20 asks a waking day of 16 hours, after an 8-hour night, for 30 days.
    s.clock.now = START + Math.floor((n - 1) / 20) * DAY + 8 * HOUR + ((n - 1) % 20) * 48 * 60_000;
    seq += 1;
    s.texts.set(seq, `please do ${wordOf(n)}`);
    const first = startLane();
    ids.set(n, idOf(await s.run(`sylo ledger ask --say "please do ${wordOf(n)}" --lane ${first}`, seq)));
    // The other tasks of the day (2,600 over 600 asks) start and end around it; the first three asks stay open all month.
    const others: string[] = [];
    owed += LANES / ASKS - 1;
    for (; owed >= 1; owed -= 1) {
      others.push(startLane());
    }
    s.clock.now += 20 * 60_000;
    for (const id of n > 3 ? [first, ...others] : others) {
      endLane(id);
    }
    await board();
    if (n === 60) {
      day1Board = await board();
      day1Open = openCount(s);
    }
    if (n === 25) {
      await sideChat();
    }
    if (n === 300) {
      s.restart();
    }
  }
  s.clock.now = START + 30 * DAY;
  return { ids, sideIds, day1Board, day1Open };
}

function idOf(reply: string): string {
  const id = reply.split(/[^a-z0-9]+/u).find((word) => /^a\d+$/u.test(word));
  if (id === undefined) {
    throw new Error(`no ask id in: ${reply}`);
  }
  return id;
}

/** How many of the asks the chat finds by its id and by its own word (a miss prints the id or the word, never the person's whole words). */
async function recall(s: World, asks: Map<number, string>, side: boolean, thread?: string): Promise<{ byId: number; byWord: number }> {
  let byId = 0;
  let byWord = 0;
  for (const [n, id] of asks) {
    if ((await s.run(`sylo ledger show --id ${id}`, 9000, thread)).includes(askedOf(n, side))) {
      byId += 1;
    }
    const found = await s.run(`sylo ledger show --find ${wordOf(n, side)}`, 9000, thread);
    if (found.includes(askedOf(n, side)) && found.includes(id)) {
      byWord += 1;
    }
  }
  return { byId, byWord };
}

describe("the work ledger over weeks", () => {
  it("finds every ask of a month by its id and by a word of its own, and keeps the board the same size", async () => {
    const s = world();
    const month = await simulate(s);
    const day30Board = (await s.w.desk.digest(undefined))?.text ?? "";
    expect(openCount(s)).toBe(month.day1Open);
    expect(await recall(s, month.ids, false)).toEqual({ byId: ASKS, byWord: ASKS });
    expect(day30Board.length).toBeLessThanOrEqual(month.day1Board.length * 1.2);
    expect(s.failures).toEqual([]);
  }, 120_000);

  it("keeps a side chat's rows to the side chat, found by itself and never by the main chat", async () => {
    const s = world();
    const month = await simulate(s);
    expect(await recall(s, month.sideIds, true, "side")).toEqual({ byId: SIDE_ASKS, byWord: SIDE_ASKS });
    // Nothing of the side chat in the main chat's reads, by id, by word or in the index; nothing of the main chat in the side chat's.
    expect(await recall(s, month.sideIds, true)).toEqual({ byId: 0, byWord: 0 });
    expect(await s.run("sylo ledger show --all", 9000)).not.toContain("side sw");
    expect(await recall(s, new Map([[1, month.ids.get(1) as string]]), false, "side")).toEqual({ byId: 0, byWord: 0 });
  }, 120_000);

  it("finds an ask by its id with one read of that row, however many rows closed since, and still reads the shelf for a word", async () => {
    const s = world();
    const month = await simulate(s);
    const closed = vi.spyOn(s.store, "closed");
    const old = month.ids.get(10) as string;
    const shown = await s.run(`sylo ledger show --id ${old}`, 9000);
    expect(shown).toContain(askedOf(10, false));
    // The line says how its task ended, from the one task row it names, and the board's other rows are not read.
    expect(shown).toMatch(/-> r\d+ done/u);
    expect(closed).not.toHaveBeenCalled();
    expect(await s.run("sylo ledger show --id a99999", 9000)).toContain("No row a99999");
    expect(closed).not.toHaveBeenCalled();
    expect(await s.run(`sylo ledger show --find ${wordOf(10)}`, 9000)).toContain(askedOf(10, false));
    expect(closed).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("adds to the old row when they write again about an ask of day 1, and starts no new one", async () => {
    const s = world();
    const month = await simulate(s);
    const asks = (): number => [...s.store.rows.values()].filter((row) => row.kind === "ask").length;
    const before = asks();
    const reply = await s.run(`sylo ledger again --id ${month.ids.get(1)} --add "and make it faster"`, 9001);
    expect(reply).not.toMatch(/No row|not found/iu);
    expect(asks()).toBe(before);
    expect(s.failures).toEqual([]);
  }, 120_000);
});
