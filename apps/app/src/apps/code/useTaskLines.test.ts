// A background task's lines in the store: the newest page and the brief at open, the pages above merged over what is held (nothing re-read, nothing lost), the
// lines after the last one while it goes, and the device's kept copy painting before any read and being settled by it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { createFixture } from "./fixture";
import type { Session } from "./model";
import type { CodeSource, ReadResult } from "./source";
import { boundedTask, forgetKeptTasks, isKeptSizes, isKeptTask, KEEP_TASK_CHARS, KEEP_TASK_LINES, readKeptTask, slotOfTask } from "./task-kept";
import { endOf } from "./task-lines";
import { forgetTaskSizes, type KeptSizes, knownTaskRow, noteTaskRow, shelfOf, threadOf } from "./task-sizes";
import { codeTurnedOff } from "./turnedOff";
import { entryKey, forgetTasks, keepSizes, keepTaskForTests, keptEntry, primeTask, pull, pullEarlier, useTasks } from "./useTaskLines";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

function shelf(): CacheShelf & { readonly everything: () => string } {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
    everything: () => [...entries.entries()].map(([key, value]) => `${key}=${typeof value === "string" ? value : String.fromCharCode(...value)}`).join("\n"),
  };
}
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

const TASK = "c4e9b05d71";
const flush = () => vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);

let where: ReturnType<typeof shelf>;
beforeEach(() => {
  vi.useFakeTimers();
  where = shelf();
  openCache(sealer, where);
});
afterEach(() => {
  forgetTasks();
  closeCache({ wipe: true });
  vi.useRealTimers();
});

/** The scripted host with the long task, and the session that holds it. */
function longTask(): { readonly host: CodeSource; readonly session: Session; readonly all: readonly string[] } {
  const host = createFixture("backgroundlong", { hold: true });
  const session = host.snapshot().sessions.find((s) => s.key === host.focus);
  if (!session) throw new Error("no session");
  return { host, session, all: [] };
}

/** A host that answers a task's reads as the Mac does over lines a test grows: a page of 60 that ends at the end, just before a line, or after one. */
function growing(lines: string[]): { readonly source: CodeSource; readonly session: Session; readonly asked: unknown[] } {
  const { host, session } = longTask();
  const asked: unknown[] = [];
  const source: CodeSource = {
    ...host,
    readTask: (_s, _t, place): Promise<ReadResult | undefined> => {
      asked.push(place);
      if ("after" in place) {
        const got = lines.slice(place.after, place.after + 60);
        return Promise.resolve({ lines: got, cursor: place.after + got.length, state: "working", more: place.after + got.length < lines.length });
      }
      const end = "before" in place ? Math.min(lines.length, place.before - 1) : lines.length;
      const start = Math.max(0, end - 60);
      return Promise.resolve({ lines: lines.slice(start, end), cursor: end, state: "working", more: false, first: start + 1, earlier: start > 0 });
    },
  };
  return { source, session, asked };
}

const brief = "you said: Walk the queue and list every race.";
const task = (n: number): string[] => [brief, ...Array.from({ length: n - 1 }, (_, i) => `says: line ${i + 2}`)];
const entryOf = (session: Session) => useTasks.getState().entries[entryKey(session, TASK)];

describe("a task opened", () => {
  it("reads its newest page and, beside it, the brief, which stands first although the lines above it are not read", async () => {
    const lines = task(300);
    const { source, session, asked } = growing(lines);
    await pull(source, session, TASK, true);
    await vi.advanceTimersByTimeAsync(5);
    const held = entryOf(session);
    expect(held?.window).toMatchObject({ top: 241, hasEarlier: true });
    expect(held?.window?.lines).toEqual(lines.slice(240));
    expect(held?.brief).toBe(brief);
    expect(held?.phase).toBe("ready");
    // the newest page first, the start of the task for the brief
    expect(asked).toContainEqual({ last: true });
    expect(asked).toContainEqual({ after: 0 });
  });

  it("reads no brief for a command: its lines are what it printed", async () => {
    const { source, session, asked } = growing(task(300));
    await pull(source, session, TASK, false);
    expect(asked).toEqual([{ last: true }]);
    expect(entryOf(session)?.brief).toBeUndefined();
  });

  it("says it cannot be read when the host answers nothing, and keeps what it held when a later read answers nothing", async () => {
    const { source, session } = growing(task(100));
    const none: CodeSource = { ...source, readTask: () => Promise.resolve(undefined) };
    await pull(none, session, TASK, true);
    expect(entryOf(session)?.phase).toBe("missing");
    await pull(source, session, TASK, true);
    await pull(none, session, TASK, true);
    expect(entryOf(session)?.phase).toBe("ready");
    expect(entryOf(session)?.window?.lines.length).toBeGreaterThan(0);
  });
});

describe("the page above", () => {
  it("merges over what is held: every line stays, in its place, and the same row objects are not read again", async () => {
    const lines = task(603);
    const { source, session, asked } = growing(lines);
    await pull(source, session, TASK, true);
    const first = entryOf(session)?.window;
    expect(first?.top).toBe(544);
    expect(await pullEarlier(source, session, TASK)).toBe(true);
    const next = entryOf(session)?.window;
    expect(next?.top).toBe(484);
    expect(next?.lines).toEqual(lines.slice(483));
    expect(next?.lines.slice(60)).toEqual(first?.lines);
    expect(asked.filter((p) => typeof p === "object" && p !== null && "before" in p)).toEqual([{ before: 544 }]);
  });

  it("goes up page by page to the first line: each line once, ascending, nothing above at the end, and a page is never asked for twice", async () => {
    const lines = task(603);
    const { source, session, asked } = growing(lines);
    await pull(source, session, TASK, true);
    let guard = 0;
    while (entryOf(session)?.window?.hasEarlier && guard++ < 30) await pullEarlier(source, session, TASK);
    const win = entryOf(session)?.window;
    expect(win?.top).toBe(1);
    expect(win?.lines).toEqual(lines);
    expect(win?.hasEarlier).toBe(false);
    const befores = asked.filter((p): p is { before: number } => typeof p === "object" && p !== null && "before" in p).map((p) => p.before);
    expect(new Set(befores).size).toBe(befores.length);
    // nothing above: no read
    const count = asked.length;
    expect(await pullEarlier(source, session, TASK)).toBe(false);
    expect(asked.length).toBe(count);
  });

  it("is one at a time: a second ask while a page is on its way reads nothing", async () => {
    const { source, session, asked } = growing(task(300));
    await pull(source, session, TASK, true);
    const one = pullEarlier(source, session, TASK);
    const two = pullEarlier(source, session, TASK);
    expect(await two).toBe(false);
    expect(await one).toBe(true);
    expect(asked.filter((p) => typeof p === "object" && p !== null && "before" in p)).toHaveLength(1);
  });

  it("does not collapse what is shown when the page does not come", async () => {
    const lines = task(300);
    const { source, session } = growing(lines);
    await pull(source, session, TASK, true);
    const before = entryOf(session)?.window;
    const refusing: CodeSource = { ...source, readTask: () => Promise.resolve(undefined) };
    expect(await pullEarlier(refusing, session, TASK)).toBe(false);
    expect(entryOf(session)?.window).toBe(before);
    expect(entryOf(session)?.paging).toBe(false);
  });
});

describe("a task that goes", () => {
  it("reads only the lines after the last one held, and the lines held stay as they were", async () => {
    const lines = task(300);
    const { source, session, asked } = growing(lines);
    await pull(source, session, TASK, true);
    const held = entryOf(session)?.window;
    lines.push("says: new one", "says: new two");
    await pull(source, session, TASK, true);
    const grown = entryOf(session)?.window;
    expect(asked.at(-1)).toEqual({ after: 300 });
    expect(grown?.top).toBe(held?.top);
    expect(grown?.lines).toEqual(lines.slice(240));
    expect(grown?.lines.slice(0, 60)).toEqual(held?.lines);
    // a read that finds nothing new changes nothing: the entry is the same object, so no row is drawn again
    const same = entryOf(session);
    await pull(source, session, TASK, true);
    expect(entryOf(session)).toBe(same);
  });

  it("catches up over every page after lines held far behind, each merged as it lands: what was loaded is never dropped", async () => {
    const lines = task(300);
    const { source, session } = growing(lines);
    await pull(source, session, TASK, true);
    const loaded = entryOf(session)?.window;
    expect(loaded?.top).toBe(241);
    for (let i = 0; i < 400; i += 1) lines.push(`says: more ${i}`);
    await pull(source, session, TASK, true);
    const win = entryOf(session)?.window;
    expect(endOf(win as NonNullable<typeof win>)).toBe(700);
    // the top did not move and the lines held are all still there, in order, once each
    expect(win?.top).toBe(241);
    expect(win?.lines).toEqual(lines.slice(240));
    expect(win?.hasEarlier).toBe(true);
  });
});

describe("the device's kept copy", () => {
  async function seen(lines: string[]): Promise<{ source: CodeSource; session: Session; asked: unknown[] }> {
    const got = growing(lines);
    keepTaskForTests(got.session, TASK);
    await pull(got.source, got.session, TASK, true);
    await vi.advanceTimersByTimeAsync(5);
    await flush();
    return got;
  }

  it("paints a task seen before in the first frame, before any read, with its brief and where its lines begin", async () => {
    const lines = task(300);
    const { session } = await seen(lines);
    forgetTasks();
    expect(entryOf(session)).toBeUndefined();
    const kept = keptEntry(session, TASK);
    expect(kept).toMatchObject({ cached: true, phase: "ready", brief, settled: false });
    expect(kept?.window).toEqual({ top: 241, lines: lines.slice(240), hasEarlier: true, cursor: 300, cuts: [{ at: 0, before: 241 }] });
  });

  it("is settled by the read behind it: the lines after the kept ones are added, and nothing it painted is replaced", async () => {
    const lines = task(300);
    const { source, session, asked } = await seen(lines);
    forgetTasks();
    const kept = keptEntry(session, TASK);
    useTasks.setState({ entries: { [entryKey(session, TASK)]: kept } });
    lines.push("says: while you were away");
    asked.length = 0;
    await pull(source, session, TASK, true);
    const now = entryOf(session);
    expect(asked[0]).toEqual({ after: 300 });
    expect(now?.window?.lines).toEqual(lines.slice(240));
    expect(now?.window?.lines.slice(0, 60)).toEqual(kept?.window?.lines);
    expect(now).toMatchObject({ cached: false, settled: true });
  });

  it("is on the shelf sealed: none of its words, nor the session or the task, in the clear", async () => {
    await seen(task(300));
    const text = where.everything();
    expect(text).not.toContain("line 250");
    expect(text).not.toContain(TASK);
  });

  it("is dropped with the rest when Coding sessions are turned off: by the call the layout makes, shelf and memory", async () => {
    const { session } = await seen(task(300));
    expect(readKeptTask(session.hostId, session.key, TASK)).toBeDefined();
    expect(entryOf(session)).toBeDefined();
    codeTurnedOff(true, () => true);
    expect(readKeptTask(session.hostId, session.key, TASK)).toBeUndefined();
    expect(entryOf(session)).toBeUndefined();
    expect(keptEntry(session, TASK)).toBeUndefined();
  });

  it("is kept when the record is not the person's own word yet, and when Remote was turned on again before the cache opened", async () => {
    const { session } = await seen(task(300));
    codeTurnedOff(false, () => true);
    expect(readKeptTask(session.hostId, session.key, TASK)).toBeDefined();
    forgetKeptTasks(() => false);
    expect(readKeptTask(session.hostId, session.key, TASK)).toBeDefined();
  });

  it("is put in memory when the task is picked (a press), so the page's first frame reads memory alone", async () => {
    const lines = task(300);
    const { session } = await seen(lines);
    forgetTasks();
    expect(entryOf(session)).toBeUndefined();
    primeTask(session, TASK);
    expect(entryOf(session)).toMatchObject({ cached: true, phase: "ready", brief });
    // memory is not read over again: the entry stays the one that stands
    const stood = entryOf(session);
    primeTask(session, TASK);
    expect(entryOf(session)).toBe(stood);
  });

  it("keeps the heights its rows were drawn at, and a page opened after a relaunch finds them on its shelf as if it had drawn the rows itself", async () => {
    const { session } = await seen(task(300));
    const thread = threadOf(session.key, TASK);
    noteTaskRow(shelfOf(thread, 390, 1), "e0-0\u0000first", 120);
    noteTaskRow(shelfOf(thread, 390, 1), "299-0", 50.5);
    keepSizes(session, TASK, { w: 390, f: 1, h: { "e0-0\u0000first": 120, "299-0": 50.5 } });
    await flush();
    const kept = readKeptTask(session.hostId, session.key, TASK);
    expect(kept?.sizes).toEqual({ w: 390, f: 1, h: { "e0-0\u0000first": 120, "299-0": 50.5 } });
    // the app is opened again: memory holds nothing of the task, and the heights are not on its shelf either
    forgetTasks();
    forgetTaskSizes();
    expect(knownTaskRow(shelfOf(thread, 390, 1), "299-0")).toBeUndefined();
    primeTask(session, TASK);
    expect(knownTaskRow(shelfOf(thread, 390, 1), "299-0")).toBe(50.5);
    expect(knownTaskRow(shelfOf(thread, 390, 1), "e0-0\u0000first")).toBe(120);
    // another window width, or another text size, has its own: nothing is known there
    expect(knownTaskRow(shelfOf(thread, 768, 1), "299-0")).toBeUndefined();
    expect(knownTaskRow(shelfOf(thread, 390, 1.3), "299-0")).toBeUndefined();
    // the words of the task are still sealed, and the heights hold none
    expect(where.everything()).not.toContain("line 250");
  });

  it("lets go of heights of a shape it does not know, and keeps the task with its lines", async () => {
    const { session } = await seen(task(300));
    // a slot another version of the app wrote: the heights have another shape (no text size)
    keepSizes(session, TASK, { w: 390, h: { "299-0": 50 } } as unknown as KeptSizes);
    await flush();
    const kept = readKeptTask(session.hostId, session.key, TASK);
    expect(kept?.lines.length).toBeGreaterThan(0);
    expect(kept?.sizes).toBeUndefined();
    forgetTasks();
    forgetTaskSizes();
    primeTask(session, TASK);
    expect(keptEntry(session, TASK)?.window?.lines.length).toBeGreaterThan(0);
    expect(knownTaskRow(shelfOf(threadOf(session.key, TASK), 390, 1), "299-0")).toBeUndefined();
  });

  it("is not painted when it is more than a week old", async () => {
    const { session } = await seen(task(300));
    expect(readKeptTask(session.hostId, session.key, TASK, Date.now() + 8 * 24 * 60 * 60 * 1000)).toBeUndefined();
  });

  it("is never written for what the cache painted: only a read settles it", async () => {
    const lines = task(300);
    const { session } = await seen(lines);
    forgetTasks();
    useTasks.setState({ entries: { [entryKey(session, TASK)]: keptEntry(session, TASK) } });
    const at = readKeptTask(session.hostId, session.key, TASK)?.at;
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS * 3);
    expect(readKeptTask(session.hostId, session.key, TASK)?.at).toBe(at);
  });
});

describe("what a slot keeps", () => {
  it("is the newest lines that fit, from a page boundary, with where they begin and what reads the page above, and says lines lie above them", () => {
    const lines = Array.from({ length: KEEP_TASK_LINES + 50 }, (_, i) => `says: ${i}`);
    // pages of 25 lines joined as the host gave them: a boundary every 25 lines, each the host's own `before`
    const cuts = Array.from({ length: Math.ceil(lines.length / 25) }, (_, i) => ({ at: i * 25, before: 1000 + i * 100 }));
    const kept = boundedTask({ top: 1, lines, hasEarlier: false, cursor: 9000, cuts });
    // 50 lines over the limit, cut at the first boundary at or after them
    expect(kept.lines).toHaveLength(KEEP_TASK_LINES);
    expect(kept.top).toBe(51);
    expect(kept.hasEarlier).toBe(true);
    expect(kept.cursor).toBe(9000);
    expect(kept.cuts[0]).toEqual({ at: 0, before: 1000 + 2 * 100 });
    const wide = Array.from({ length: 10 }, () => "x".repeat(KEEP_TASK_CHARS / 4));
    const wideCuts = wide.map((_, i) => ({ at: i, before: 10 + i }));
    expect(boundedTask({ top: 5, lines: wide, hasEarlier: false, cursor: 50, cuts: wideCuts }).lines.length).toBeLessThan(10);
    const only = { top: 5, lines: ["only"], hasEarlier: false, cursor: 7, cuts: [{ at: 0, before: 5 }] };
    expect(boundedTask(only)).toEqual(only);
  });

  it("reads back only a value of its own shape, and names its slot from the computer, the session and the task", () => {
    const own = { v: 2, host: "h", session: "s", task: "t", lines: ["a"], top: 3, earlier: true, cursor: 40, cuts: [{ at: 0, before: 3 }], at: 1 };
    expect(isKeptTask(own)).toBe(true);
    expect(isKeptTask({ ...own, lines: [1] })).toBe(false);
    expect(isKeptTask({ ...own, lines: [], cuts: [] })).toBe(false);
    // a window paged above its first line has a key at or below 0: that is a real place
    expect(isKeptTask({ ...own, top: -57 })).toBe(true);
    expect(isKeptTask({ ...own, top: 1.5 })).toBe(false);
    // a slot of the first shape numbered its lines by their count: it paints nothing; one with no cursor, or cuts that do not begin at the first line or lie beyond its lines, is no slot of this
    expect(isKeptTask({ v: 1, host: "h", session: "s", task: "t", lines: ["a"], top: 3, earlier: true, at: 1 })).toBe(false);
    expect(isKeptTask({ ...own, cursor: undefined })).toBe(false);
    expect(isKeptTask({ ...own, cuts: [{ at: 1, before: 3 }] })).toBe(false);
    expect(
      isKeptTask({
        ...own,
        cuts: [
          { at: 0, before: 3 },
          { at: 2, before: 9 },
        ],
      }),
    ).toBe(false);
    const base = own;
    // the heights of its rows are a hint: a set of any shape does not make the task another (it is let go on reading, below)
    expect(isKeptTask({ ...base, sizes: { w: 390, h: { "e0-0": "tall" } } })).toBe(true);
    expect(isKeptSizes({ w: 390, f: 1, h: { "e0-0": 120 } })).toBe(true);
    // a width, a text size and a height each, and nothing else
    expect(isKeptSizes({ w: 390, h: { "e0-0": 120 } })).toBe(false);
    expect(isKeptSizes({ w: 390, f: 1, h: { "e0-0": "tall" } })).toBe(false);
    expect(isKeptSizes({ w: 0, f: 1, h: {} })).toBe(false);
    expect(isKeptSizes({ w: 390, f: 0, h: {} })).toBe(false);
    expect(isKeptSizes({ w: 390, f: 1, h: { "e0-0": -4 } })).toBe(false);
    expect(slotOfTask("host-bison", "abc", "c4e9")).toBe("code-task:host-bison:abc.c4e9");
    expect(slotOfTask("h", "a/b c", "t")).toMatch(/^code-task:h:[A-Za-z0-9_./-]+$/);
  });
});
