// Today's ended tasks after a restart: the journal names the runs that ended, each run's record says the rest, and the run book takes them,
// driven the way the app drives it: src/core's real chat store over a socket that never touches the network, the run book and the journal
// linked to it as a session links them.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "../../core/chat/connection";
import type { ChatSnapshot, ChatStore as CoreChat } from "../../core/chat/store";
import { ChatStore } from "../../core/chat/store";
import { helpersFor } from "../background/model";
import { attach, endLive } from "../chat/live-chat";
import { startedRows } from "../chat/started";
import { LiveJournal } from "../sylo/journal/live";
import type { JournalEntry, JournalPage, RunDetail } from "../sylo/journal/types";
import { JournalRefusal } from "../sylo/journal/types";
import { liveThings } from "./live-model";
import { BATCH, endedSince, lastSiteOf, type PastReads, pastHistory, pastRun } from "./restore";
import { linkRuns, loadMoreDone, useRuns } from "./run-link";
import { EMPTY_BOOK, MAX_ENDED, type PastRun, restored } from "./runs";

const HOUR = 3_600_000;
// noon on a day, so "since midnight" has room on both sides
const NOON = Date.UTC(2026, 9, 20, 12, 0, 0);
const MIDNIGHT = Date.UTC(2026, 9, 20, 0, 0, 0);

const past = (runId: string, endedAgo: number, extra: Partial<PastRun> = {}): PastRun => ({
  runId,
  title: `Task ${runId}`,
  startedAt: NOON - endedAgo - HOUR,
  outcome: "done",
  endedAt: NOON - endedAgo,
  ...extra,
});

describe("the run book takes runs that ended before this device listened", () => {
  test("each comes in as the run it was, in the chat it belonged to, newest first among the ones the app heard end", () => {
    const heardEnd = restored(EMPTY_BOOK, [past("old", 5 * HOUR)]);
    const book = restored(heardEnd, [
      past("a", 3 * HOUR, { thread: "side-1", summary: "Found it.", steps: [{ stepId: "s1", state: "done", label: "Read", at: 1 }] }),
      past("b", HOUR, { outcome: "failed" }),
    ]);
    expect(book.ended.map((run) => [run.runId, run.ending, run.thread])).toEqual([
      ["b", "failed", null],
      ["a", "done", "side-1"],
      ["old", "done", null],
    ]);
    expect(book.ended[1]).toMatchObject({ summary: "Found it.", steps: [{ stepId: "s1" }] });
  });

  test("a run the book already holds, going or ended, is left as the app heard it", () => {
    const book = restored(EMPTY_BOOK, [past("a", HOUR)]);
    const again = restored({ going: [], ended: book.ended.map((run) => ({ ...run, title: "As heard" })) }, [past("a", HOUR, { title: "From the record" })]);
    expect(again.ended.map((run) => run.title)).toEqual(["As heard"]);
    expect(restored(book, [])).toBe(book);
    expect(restored(book, [past("a", HOUR)])).toBe(book);
  });

  test("the book keeps the newest it keeps", () => {
    const many = Array.from({ length: MAX_ENDED + 5 }, (_, i) => past(`r${i}`, (i + 1) * 1000));
    const book = restored(EMPTY_BOOK, many);
    expect(book.ended).toHaveLength(MAX_ENDED);
    expect(book.ended[0].runId).toBe("r0");
  });
});

describe("a browser task that failed, read back after a restart", () => {
  const message = 'Sorry, I got stuck on "Reading Polish city populations" and had to stop.';
  const failed: RunDetail = {
    runId: "f",
    title: "Reading Polish city populations",
    kind: "task",
    steps: [{ id: "m1", state: "done", label: "Waiting for the browser", at: NOON - 3 * HOUR }],
    outcome: "failed",
    startedAt: NOON - 3 * HOUR,
    endedAt: NOON - HOUR,
    summary: message,
  };
  const entry = { id: "j1", at: NOON - HOUR, day: "2026-10-20", kind: "task.failed", ref: { run: "f" } } as JournalEntry;

  test("keeps its message on its row: the journal names it, its record is read, and the Tasks list says what it told the person", async () => {
    let book = EMPTY_BOOK;
    const history = pastHistory(
      {
        list: async () => ({ days: [{ day: "2026-10-20", count: 1, notable: 1, entries: [entry] }], more: false }),
        day: async () => ({ entries: [], more: false }),
        run: async () => failed,
      },
      () => new Set(),
      (run) => {
        book = restored(book, [run]);
      },
      () => true,
    );
    await history.load();
    const [row] = liveThings(book, new Map(), "Sylo");
    expect(row).toMatchObject({ id: "f", state: "failed", line: message });
  });

  test("says nothing of it when its record kept no message, as a record from before it did", () => {
    const { summary: _, ...bare } = failed;
    const book = restored(EMPTY_BOOK, [pastRun(bare) as PastRun]);
    expect(liveThings(book, new Map(), "Sylo")[0]).toMatchObject({ id: "f", state: "failed" });
    expect(liveThings(book, new Map(), "Sylo")[0]?.line).toBeUndefined();
  });
});

describe("which runs the journal says ended today", () => {
  const entry = (id: string, kind: string, at: number, run?: string) =>
    ({ id, at, day: "2026-10-20", kind, ...(run === undefined ? {} : { ref: { run } }) }) as never;
  const page: JournalEntry[] = [
    entry("j1", "task.started", NOON - 4 * HOUR, "a"),
    entry("j2", "task.finished", NOON - 3 * HOUR, "a"),
    entry("j3", "task.failed", NOON - HOUR, "b"),
    entry("j4", "memory.added", NOON - HOUR),
    entry("j5", "task.stopped", NOON - 2 * HOUR, "c"),
    entry("j6", "task.finished", MIDNIGHT - HOUR, "yesterday"),
    entry("j7", "task.finished", NOON - 5 * HOUR),
  ];

  test("the ones that ended since midnight, newest first, each once, and nothing else", () => {
    expect(endedSince(page, MIDNIGHT)).toEqual(["b", "c", "a"]);
  });

  test("a task read back keeps the emoji it was started with (client protocol, rule 692)", () => {
    const base: RunDetail = { runId: "a", title: "T", steps: [], startedAt: 1, outcome: "done", endedAt: 5, emoji: "🔎" };
    expect(pastRun(base)).toMatchObject({ emoji: "🔎" });
  });

  test("a browser task read back keeps the last site its record names, the last of the sites it reached", () => {
    const base: RunDetail = { runId: "a", title: "T", steps: [], startedAt: 1, outcome: "stopped", endedAt: 5 };
    const visit = (n: number, site: string) => ({ id: `visit-${n}`, state: "done" as const, label: `Opened ${site}`, at: 1 + n, site });
    // the record's sites in order, wherever the steps sit in the list
    expect(pastRun({ ...base, steps: [visit(2, "b.example"), visit(1, "a.example")] })?.site).toBe("b.example");
    // none of them: the newest step that names a site; and none at all
    const step = (id: string, at: number, site?: string) => ({ id, state: "done" as const, label: id, at, ...(site === undefined ? {} : { site }) });
    expect(pastRun({ ...base, steps: [step("s2", 9, "late.example"), step("s1", 3, "early.example"), step("s3", 12)] })?.site).toBe("late.example");
    expect(pastRun({ ...base, steps: [step("s1", 3)] })?.site).toBeUndefined();
    expect(lastSiteOf([])).toBeUndefined();
  });

  test("a running browser task's own steps for the pages it reached (m<n> with a site) name the last site by when, and mix with the record's visits", () => {
    const moment = (id: string, at: number, site: string) => ({ id, at, site });
    expect(lastSiteOf([moment("m3", 30, "c.example"), moment("m1", 10, "a.example"), moment("m2", 20, "b.example")])).toBe("c.example");
    // a site the task had no step for is worked out from the record, dated when it got the browser, before the pages it wrote steps for
    expect(lastSiteOf([moment("visit-1", 1, "early.example"), moment("m2", 20, "late.example")])).toBe("late.example");
    // a step that merely names a site is not a page the task reached while a page step exists
    expect(lastSiteOf([moment("m2", 20, "page.example"), moment("s9", 40, "read.example")])).toBe("page.example");
  });

  test("a task restored with a site keeps it on its row", () => {
    const book = restored(EMPTY_BOOK, [past("a", HOUR, { kind: "browser", site: "en.wikipedia.org" }), past("b", 2 * HOUR, { kind: "browser" })]);
    expect(book.ended.map((run) => run.site)).toEqual(["en.wikipedia.org", undefined]);
  });

  test("a record with no ending is no ended run", () => {
    const base: RunDetail = { runId: "a", title: "T", steps: [], startedAt: 1 };
    expect(pastRun(base)).toBeUndefined();
    expect(pastRun({ ...base, outcome: "done" })).toBeUndefined();
    expect(pastRun({ ...base, outcome: "stopped", endedAt: 5, thread: "side-1", parent: "p" })).toMatchObject({
      outcome: "stopped",
      endedAt: 5,
      thread: "side-1",
      parent: "p",
    });
  });
});

describe("reading them back", () => {
  const detail = (runId: string, endedAt: number): RunDetail => ({
    runId,
    title: `Task ${runId}`,
    steps: [],
    outcome: "done",
    startedAt: endedAt - 1000,
    endedAt,
  });
  const entry = (id: string, at: number, run: string, day = "2026-10-20") => ({ id, at, day, kind: "task.finished", ref: { run } }) as JournalEntry;
  const today = (ids: string[]): JournalPage => ({
    days: [{ day: "2026-10-20", count: ids.length, notable: ids.length, entries: ids.map((id, i) => entry(`j${i}`, NOON - i * 1000, id)) }],
    more: false,
  });
  const none = async () => ({ entries: [], more: false });

  test("reads each one the book lacks, newest first and one at a time, and adds them together once the batch is read", async () => {
    const read: string[] = [];
    const added: string[] = [];
    const history = pastHistory(
      { list: async () => today(["a", "b", "c"]), day: none, run: async (id) => (read.push(id), detail(id, NOON)) },
      () => new Set(["b"]),
      (run) => added.push(run.runId),
      () => true,
    );
    await history.load();
    expect(read).toEqual(["a", "c"]);
    expect(added).toEqual(["a", "c"]);
    expect(history.more()).toBe(false);
  });

  test("adds nothing while the batch is still being read, then all of it at once", async () => {
    const events: string[] = [];
    const history = pastHistory(
      { list: async () => today(["a", "b", "c"]), day: none, run: async (id) => (events.push(`read ${id}`), detail(id, NOON)) },
      () => new Set(),
      (run) => events.push(`add ${run.runId}`),
      () => true,
    );
    await history.load();
    expect(events).toEqual(["read a", "read b", "read c", "add a", "add b", "add c"]);
  });

  test("what was read before a busy answer ends the batch is still added", async () => {
    const added: string[] = [];
    const history = pastHistory(
      {
        list: async () => today(["a", "b"]),
        day: none,
        run: async (id) => {
          if (id === "b") throw new JournalRefusal("busy");
          return detail(id, NOON);
        },
      },
      () => new Set(),
      (run) => added.push(run.runId),
      () => true,
    );
    await history.load();
    expect(added).toEqual(["a"]);
  });

  test("a batch of BATCH, and Show more reads the next batch from what the journal still holds", async () => {
    const ids = Array.from({ length: BATCH + 10 }, (_, i) => `r${i}`);
    const read: string[] = [];
    const history = pastHistory(
      { list: async () => today(ids), day: none, run: async (id) => (read.push(id), detail(id, NOON)) },
      () => new Set(),
      () => {},
      () => true,
    );
    await history.load();
    expect(read).toHaveLength(BATCH);
    expect(history.more()).toBe(true);
    await history.load();
    expect(read).toHaveLength(BATCH + 10);
    expect(history.more()).toBe(false);
  });

  test("it walks back through the journal's pages, every day, however old, and no day is read twice", async () => {
    const asked: Array<string | undefined> = [];
    const dayRead: string[] = [];
    const pages: Record<string, JournalPage> = {
      first: {
        days: [
          { day: "2026-10-21", count: 1, notable: 1, entries: [entry("j9", NOON, "new", "2026-10-21")] },
          { day: "2026-10-15", count: 1, notable: 1 },
        ],
        more: true,
      },
      "2026-10-15": { days: [{ day: "2026-09-02", count: 1, notable: 1 }], more: false },
    };
    const byDay: Record<string, JournalEntry[]> = {
      "2026-10-15": [entry("j5", NOON - 6 * 86_400_000, "week", "2026-10-15")],
      "2026-09-02": [entry("j1", NOON - 49 * 86_400_000, "old", "2026-09-02")],
    };
    const read: string[] = [];
    const history = pastHistory(
      {
        list: async (before) => (asked.push(before), pages[before ?? "first"] as JournalPage),
        day: async (day) => (dayRead.push(day), { entries: byDay[day] ?? [], more: false }),
        run: async (id) => (read.push(id), detail(id, NOON)),
      },
      () => new Set(),
      () => {},
      () => true,
    );
    await history.load();
    expect(asked).toEqual([undefined, "2026-10-15"]);
    expect(dayRead).toEqual(["2026-10-15", "2026-09-02"]);
    expect(read).toEqual(["new", "week", "old"]);
    expect(history.more()).toBe(false);
  });

  test("none is added once the link is gone", async () => {
    const added: string[] = [];
    let live = true;
    const history = pastHistory(
      { list: async () => today(["a", "b"]), day: none, run: async (id) => ((live = false), detail(id, NOON)) },
      () => new Set(),
      (run) => added.push(run.runId),
      () => live,
    );
    await history.load();
    expect(added).toEqual([]);
  });

  test("a run with no record is skipped, a busy server ends the batch and keeps the rest for the next ask, and an unreadable journal changes nothing", async () => {
    const added: string[] = [];
    let busy = true;
    const run = async (id: string) => {
      if (id === "gone") throw new JournalRefusal("unknown");
      if (id === "busy" && busy) throw new JournalRefusal("busy");
      return detail(id, NOON);
    };
    const history = pastHistory(
      { list: async () => today(["a", "gone", "b", "busy", "c"]), day: none, run },
      () => new Set(),
      (r) => added.push(r.runId),
      () => true,
    );
    await history.load();
    expect(added).toEqual(["a", "b"]);
    expect(history.more()).toBe(true);
    busy = false;
    await history.load();
    expect(added).toEqual(["a", "b", "busy", "c"]);
    const locked = pastHistory(
      { list: async () => Promise.reject(new JournalRefusal("locked")), day: none, run },
      () => new Set(),
      () => {},
      () => true,
    );
    await expect(locked.load()).resolves.toBeUndefined();
  });
});

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }
}

let unlinks: (() => void)[] = [];

afterEach(() => {
  for (const unlink of unlinks) unlink();
  unlinks = [];
  endLive();
  vi.useRealTimers();
});

describe("a restarted app, end to end", () => {
  test("a task that ended earlier today is back in its chat's sheet and has its chip, from the journal and the run's record alone", async () => {
    const sockets: FakeSocket[] = [];
    let next = 0;
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      newId: () => `msg-${++next}`,
      random: () => 0.5,
      now: () => NOON,
    });
    store.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    const journal = new LiveJournal({ newId: () => `read-${++next}` });
    journal.link(store);
    unlinks.push(
      attach(store, () => {}, "user-1"),
      () => journal.unlink(store),
      linkRuns(store, () => NOON, journal),
    );
    // a fresh start: the sync lists no run and says nothing of how the earlier ones ended
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: NOON },
      { type: "journal", today: "2026-10-20", count: 2, notable: 2, newestAt: NOON },
      { type: "pong" },
    );
    expect(helpersFor(useRuns.getState().book, useRuns.getState().written, null).finished).toEqual([]);

    const asked = async (type: string) =>
      vi.waitFor(() => expect(socket.sent.find((frame) => frame.type === type)).toBeDefined()).then(() => socket.sent.find((frame) => frame.type === type));
    const list = (await asked("journal_list")) as Extract<ClientFrame, { type: "journal_list" }>;
    const mine = { at: NOON - HOUR, day: "2026-10-20" } as const;
    socket.receive({
      type: "journal_page",
      opId: list.opId,
      days: [
        {
          day: "2026-10-20",
          count: 2,
          notable: 2,
          entries: [
            { id: "j2", kind: "task.finished", ref: { run: "r1" }, p: { title: "Finding flights" }, ...mine },
            { id: "j1", kind: "task.finished", ref: { run: "r2" }, p: { title: "Gift ideas" }, ...mine, at: NOON - 2 * HOUR },
          ],
        },
      ],
      more: false,
    });
    for (const [id, title, thread] of [
      ["r1", "Finding flights", undefined],
      ["r2", "Gift ideas", "side-gift"],
    ] as const) {
      const get = (await vi.waitFor(() => {
        const frame = socket.sent.find((each) => each.type === "run_detail_get" && each.runId === id);
        expect(frame).toBeDefined();
        return frame;
      })) as Extract<ClientFrame, { type: "run_detail_get" }>;
      socket.receive({
        type: "run_detail",
        opId: get.opId,
        runId: id,
        title,
        steps: [{ stepId: "s1", state: "done", label: "Compared the fares", at: NOON - 2 * HOUR }],
        outcome: "done",
        startedAt: NOON - 3 * HOUR,
        endedAt: NOON - HOUR,
        ...(thread === undefined ? {} : { thread }),
      });
    }
    await vi.waitFor(() => expect(useRuns.getState().book.ended).toHaveLength(2));
    const { book, written } = useRuns.getState();
    expect(helpersFor(book, written, null).finished.map((h) => h.title)).toEqual(["Finding flights"]);
    expect(helpersFor(book, written, "side-gift").finished.map((h) => h.title)).toEqual(["Gift ideas"]);
    expect(startedRows(book, null).map((row) => row.started)).toEqual([{ runId: "r1", title: "Finding flights", emoji: "🗂️" }]);
  });
});

describe("a re-sync refreshes Done and never pages it further back", () => {
  // forty-five finished tasks in the journal, newest first, as the real one lists them; `extra` are ones that finished since (newer than all)
  const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
  const journal = (total: number, extra: string[] = []): PastReads => {
    // read afresh each time: `extra` is added to while a test runs
    const endsNow = () => [
      ...extra.map((runId, i) => ({ runId, endedAt: NOON - i * 1000 })),
      ...Array.from({ length: total }, (_, i) => ({ runId: `p${i}`, endedAt: NOON - HOUR - i * 4 * HOUR })),
    ];
    const entryOf = (end: { runId: string; endedAt: number }): JournalEntry =>
      ({ id: `e-${end.runId}`, at: end.endedAt, day: dayOf(end.endedAt), kind: "task.finished", ref: { run: end.runId } }) as JournalEntry;
    return {
      list: async (before) => {
        const ends = endsNow();
        const days = [...new Set(ends.map((end) => dayOf(end.endedAt)))];
        const from = before === undefined ? 0 : days.indexOf(before) + 1;
        const page = days.slice(from, from + 7);
        return { days: page.map((day) => ({ day, count: ends.filter((e) => dayOf(e.endedAt) === day).length, notable: 0 })), more: from + 7 < days.length };
      },
      day: async (day) => ({
        entries: endsNow()
          .filter((e) => dayOf(e.endedAt) === day)
          .map(entryOf),
        more: false,
      }),
      run: async (runId) => {
        const end = endsNow().find((e) => e.runId === runId);
        if (end === undefined) throw new JournalRefusal("unknown");
        return { runId, title: `Task ${runId}`, steps: [], outcome: "done", startedAt: end.endedAt - 1000, endedAt: end.endedAt };
      },
    };
  };

  // a chat the test opens and drops: only what the run book reads of it
  const chatOf = () => {
    let snapshot = {
      runs: [],
      items: [],
      isOpen: false,
      isSynced: false,
      isSyncHeld: false,
      hasSynced: false,
      status: { kind: "idle" },
    } as unknown as ChatSnapshot;
    const listeners = new Set<() => void>();
    const chat = {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
      onRuns: () => () => {},
      onTaskKeys: () => () => {},
      heldTasks: new Map(),
      stopRun: () => {},
    } as unknown as CoreChat;
    const sync = (synced: boolean) => {
      snapshot = { ...snapshot, isOpen: synced, isSynced: synced, hasSynced: snapshot.hasSynced || synced };
      for (const listener of [...listeners]) listener();
    };
    return { chat, sync };
  };

  // the reads that follow a sync have all been made
  const settled = async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    await vi.waitFor(() => expect(useRuns.getState().loadingDone).toBe(false));
  };

  test("each re-sync leaves the twenty read back at twenty; only Show more reads further", async () => {
    const { chat, sync } = chatOf();
    unlinks.push(linkRuns(chat, () => NOON, journal(45)));
    sync(true);
    await vi.waitFor(() => expect(useRuns.getState().book.ended).toHaveLength(BATCH));
    await settled();
    for (let again = 0; again < 3; again++) {
      sync(false);
      sync(true);
      await settled();
      expect(useRuns.getState().book.ended).toHaveLength(BATCH);
    }
    await loadMoreDone();
    expect(useRuns.getState().book.ended).toHaveLength(2 * BATCH);
    sync(false);
    sync(true);
    await settled();
    expect(useRuns.getState().book.ended).toHaveLength(2 * BATCH);
    await loadMoreDone();
    expect(useRuns.getState().book.ended).toHaveLength(45);
    expect(useRuns.getState().moreDone).toBe(false);
  });

  test("a re-sync does bring in what finished while the connection was down, and reads nothing older than that", async () => {
    const newer: string[] = [];
    const { chat, sync } = chatOf();
    unlinks.push(linkRuns(chat, () => NOON, journal(45, newer)));
    sync(true);
    await vi.waitFor(() => expect(useRuns.getState().book.ended).toHaveLength(BATCH));
    await settled();
    sync(false);
    newer.push("fresh-1", "fresh-2");
    sync(true);
    await vi.waitFor(() => expect(useRuns.getState().book.ended.map((run) => run.runId)).toContain("fresh-1"));
    await settled();
    const ids = useRuns.getState().book.ended.map((run) => run.runId);
    expect(ids).toHaveLength(BATCH + 2);
    expect(ids.slice(0, 2)).toEqual(["fresh-1", "fresh-2"]);
  });
});
