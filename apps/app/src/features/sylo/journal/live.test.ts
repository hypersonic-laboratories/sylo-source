// The signed-in build's journal (./live.ts): reads sent once the connection is open, answered by opId, refused in the screen's words, and entries and
// summaries heard as they are written.
import type { JournalFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

import { ANSWER_MS, type JournalLink, LiveJournal, WAIT_MS, whyCode } from "./live";
import { JournalRefusal, type JournalWhy, type LiveHandlers } from "./types";

class FakeChat implements JournalLink {
  takesJournal = true;
  journal: JournalFrame | undefined;
  open = true;
  sent: { read: string; opId: string; args: unknown[] }[] = [];
  readonly #subs = new Set<() => void>();
  readonly #heard = new Set<(event: JournalEvent) => void>();
  getSnapshot = () => ({ isOpen: this.open });
  subscribe = (listener: () => void) => {
    this.#subs.add(listener);
    return () => this.#subs.delete(listener);
  };
  onJournal = (listener: (event: JournalEvent) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  listJournal = (opId: string, before?: string) => {
    this.sent.push({ read: "list", opId, args: [before] });
    return true;
  };
  readJournalDay = (opId: string, day: string, before?: number) => {
    this.sent.push({ read: "day", opId, args: [day, before] });
    return true;
  };
  readRunDetail = (opId: string, runId: string) => {
    this.sent.push({ read: "run", opId, args: [runId] });
    return true;
  };
  tell(event: JournalEvent) {
    for (const listener of this.#heard) listener(event);
  }
  changed() {
    for (const listener of this.#subs) listener();
  }
}

const frame = (today = "2026-10-16"): JournalFrame => ({ type: "journal", today, count: 0, notable: 0 });
const entry = { id: "j4", at: 1, day: "2026-10-16", kind: "task.started", p: { title: "Finding flights" }, ref: { run: "r1" } } as const;

function setup() {
  let n = 0;
  const timers: { run: () => void; ms: number; dead: boolean }[] = [];
  const chat = new FakeChat();
  const live = new LiveJournal({
    newId: () => `op${++n}`,
    setTimer: (run, ms) => {
      const timer = { run, ms, dead: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { dead: boolean }).dead = true;
    },
  });
  live.link(chat);
  const fire = (ms: number) => {
    for (const timer of timers.filter((each) => each.ms === ms && !each.dead)) {
      timer.dead = true;
      timer.run();
    }
  };
  return { chat, live, fire };
}

const why = async (promise: Promise<unknown>): Promise<JournalWhy | undefined> => {
  try {
    await promise;
  } catch (error) {
    return error instanceof JournalRefusal ? error.why : undefined;
  }
  return undefined;
};

describe("reading the journal", () => {
  it("lists the newest seven days, then the seven before a day, answered by the read's own id", async () => {
    const { chat, live } = setup();
    const first = live.list();
    await Promise.resolve();
    chat.tell({ kind: "journal_page", opId: "nobody", days: [], more: false });
    chat.tell({ kind: "journal_page", opId: "op1", days: [{ day: "2026-10-16", count: 1, notable: 1, entries: [entry] }], more: true });
    expect(await first).toEqual({ days: [{ day: "2026-10-16", count: 1, notable: 1, entries: [entry] }], more: true });
    const next = live.list("2026-10-10");
    await Promise.resolve();
    expect(chat.sent).toEqual([
      { read: "list", opId: "op1", args: [undefined] },
      { read: "list", opId: "op2", args: ["2026-10-10"] },
    ]);
    chat.tell({ kind: "journal_page", opId: "op2", days: [], more: false });
    expect((await next).more).toBe(false);
  });

  it("reads a day's entries, from the entry number the page before ended at", async () => {
    const { chat, live } = setup();
    const read = live.day("2026-10-15", "j40");
    await Promise.resolve();
    expect(chat.sent).toEqual([{ read: "day", opId: "op1", args: ["2026-10-15", 40] }]);
    chat.tell({ kind: "journal_page", opId: "op1", days: [{ day: "2026-10-15", count: 90, notable: 80, entries: [entry] }], more: true });
    expect(await read).toEqual({ entries: [entry], more: true });
  });

  it("reads what a run did into the sheet's own shape", async () => {
    const { chat, live } = setup();
    const read = live.run("r1");
    await Promise.resolve();
    chat.tell({
      kind: "run_detail",
      opId: "op1",
      detail: {
        type: "run_detail",
        opId: "op1",
        runId: "r1",
        title: "Finding flights",
        brief: "Flights to Lisbon",
        steps: [
          { stepId: "s1", state: "done", label: "Searched", at: 5 },
          { stepId: "s2", state: "done", label: "Only after 10am", at: 6, kind: "steer" },
        ],
        helpers: ["r2"],
        outcome: "done",
        startedAt: 1,
        endedAt: 9,
      },
    });
    expect(await read).toEqual({
      runId: "r1",
      title: "Finding flights",
      brief: "Flights to Lisbon",
      steps: [
        { id: "s1", state: "done", label: "Searched", at: 5 },
        { id: "s2", state: "done", label: "Only after 10am", at: 6, kind: "steer" },
      ],
      helpers: ["r2"],
      outcome: "done",
      startedAt: 1,
      endedAt: 9,
    });
  });
});

describe("what an ended task took", () => {
  it("is carried from the run's detail into the sheet's own shape, as the six counts", async () => {
    const { chat, live } = setup();
    const read = live.run("r1");
    await Promise.resolve();
    const record = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 };
    chat.tell({
      kind: "run_detail",
      opId: "op1",
      detail: { type: "run_detail", opId: "op1", runId: "r1", title: "Invite", steps: [], outcome: "done", startedAt: 1, endedAt: 9, record },
    });
    expect(await read).toMatchObject({ runId: "r1", record });
  });
});

describe("what a refusal becomes", () => {
  it("is a calm reason: sealed, busy, no such day or run, unavailable, and a code a later minor adds", async () => {
    expect(["no_keys", "busy", "unknown", "unavailable", "something_new", undefined].map(whyCode)).toEqual([
      "locked",
      "busy",
      "unknown",
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    const { chat, live } = setup();
    for (const [code, expected] of [
      ["no_keys", "locked"],
      ["busy", "busy"],
      ["unknown", "unknown"],
    ] as const) {
      const read = live.list();
      await Promise.resolve();
      const opId = chat.sent.at(-1)?.opId ?? "";
      chat.tell({ kind: "journal_result", opId, outcome: "refused", code });
      expect(await why(read)).toBe(expected);
    }
  });

  it("is offline for a read the connection dropped, and unsupported for a Sylo older than the journal", async () => {
    const { chat, live } = setup();
    const read = live.list();
    await Promise.resolve();
    chat.tell({ kind: "journal_result", opId: "op1", outcome: "offline" });
    expect(await why(read)).toBe("offline");
    chat.takesJournal = false;
    expect(await why(live.list())).toBe("unsupported");
  });

  it("is offline after a few seconds without a connection, and goes out the moment one opens", async () => {
    const { chat, live, fire } = setup();
    chat.open = false;
    const waiting = live.list();
    await Promise.resolve();
    expect(chat.sent).toEqual([]);
    chat.open = true;
    chat.changed();
    await Promise.resolve();
    await Promise.resolve();
    expect(chat.sent).toHaveLength(1);
    chat.tell({ kind: "journal_page", opId: "op1", days: [], more: false });
    await waiting;
    chat.open = false;
    const lost = live.list();
    await Promise.resolve();
    fire(WAIT_MS);
    expect(await why(lost)).toBe("offline");
  });

  it("is unavailable for a read that never gets its answer, and offline when the link is let go", async () => {
    const { chat, live, fire } = setup();
    const silent = live.list();
    await Promise.resolve();
    fire(ANSWER_MS);
    expect(await why(silent)).toBe("unavailable");
    const dropped = live.run("r1");
    await Promise.resolve();
    live.unlink(chat);
    expect(await why(dropped)).toBe("offline");
    expect(await why(live.list())).toBe("offline");
  });
});

describe("what is written while the screen is open", () => {
  it("hands each entry and summary over, and the sync (at once, when one is already held)", () => {
    const { chat, live } = setup();
    chat.journal = frame("2026-10-16");
    const heard: string[] = [];
    const on: LiveHandlers = {
      entry: (e) => heard.push(`entry:${e.id}`),
      summary: (day, text, at) => heard.push(`summary:${day}:${text}:${at}`),
      synced: (today) => heard.push(`synced:${today}`),
    };
    const stop = live.live(on);
    chat.tell({ kind: "journal_entry", entry });
    chat.tell({ kind: "journal_summary", day: "2026-10-16", summary: "Today I started on flights.", at: 9 });
    expect(heard).toEqual(["synced:2026-10-16", "entry:j4", "summary:2026-10-16:Today I started on flights.:9"]);
    stop();
    chat.tell({ kind: "journal_entry", entry });
    expect(heard).toHaveLength(3);
    expect(live.today()).toBe("2026-10-16");
  });

  it("calls a `journal` a sync only when it is the first of a connection or names a new day, not the counts after each entry", () => {
    const { chat, live } = setup();
    const heard: string[] = [];
    live.live({ entry: () => {}, summary: () => {}, synced: (today) => heard.push(today) });
    // the first connection's sync, then the counts your Sylo says again after each entry and summary
    chat.journal = frame("2026-10-16");
    chat.tell({ kind: "journal" });
    chat.tell({ kind: "journal" });
    chat.tell({ kind: "journal" });
    expect(heard).toEqual(["2026-10-16"]);
    // the connection drops (the counts are let go) and comes back: a sync again, though the day is the same
    chat.journal = undefined;
    chat.tell({ kind: "journal" });
    chat.journal = frame("2026-10-16");
    chat.tell({ kind: "journal" });
    expect(heard).toEqual(["2026-10-16", "2026-10-16"]);
    // midnight passes on an open connection
    chat.journal = frame("2026-10-17");
    chat.tell({ kind: "journal" });
    expect(heard).toEqual(["2026-10-16", "2026-10-16", "2026-10-17"]);
  });
});
