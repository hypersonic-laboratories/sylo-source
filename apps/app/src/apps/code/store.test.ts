// Remote's state over the scripted host: opening a session reads it, words sent show at once, and a decision answers the card.
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { ATTACHED_ALONE } from "@sylo/protocol/client/remote-said";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixture } from "./fixture";
import { useListKept } from "./listKept";
import { foldLines, type Host, type Session } from "./model";
import { type CameBack, DOUBT_MS, LOST_CHECKS, PROBE_MS } from "./send-row";
import { type CodeSource, EMPTY, type Outcome, type ReadPlace, type ReadResult, type StartArgs } from "./source";
import { EARLIER_LINES, forgetStartKey, listNames, OFFLINE_NOTE_AFTER_MS, resetCode, setForeground, shownSnapshot, useCode } from "./store";
import { useWords } from "./words";

let counter = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `id-${++counter}` }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  // the words the person said are kept on this device, for every session: one test's are not the next one's
  useWords.getState().clear();
  // what a test's source listed is kept as the list last seen (./listKept.ts): one test's is not the next one's
  useListKept.getState().clear();
  forgetStartKey();
  setForeground(undefined);
  vi.useRealTimers();
});

describe("Remote's state", () => {
  it("lists what the source holds and reads the session that is opened", async () => {
    const host = createFixture("finished", { hold: true });
    useCode.getState().attach(host);
    expect(useCode.getState().snapshot.sessions.length).toBeGreaterThan(0);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(10);
    const thread = useCode.getState().threads[host.focus ?? ""];
    expect(thread?.loaded).toBe(true);
    expect((thread?.lines.length ?? 0) > 0).toBe(true);
    expect(useCode.getState().seen[host.focus ?? ""]).toBeTypeOf("number");
  });

  it("opens a run that carries a session on with that session's earlier conversation in front, read once from the session's end", async () => {
    const host = createFixture("resumed", { hold: true });
    useCode.getState().attach(host);
    const run = useCode.getState().snapshot.sessions.find((x) => x.resumes !== undefined);
    if (!run) throw new Error("no carried-on run");
    const read = vi.spyOn(host, "read");
    const readTail = vi.spyOn(host, "readTail");
    useCode.getState().open(run.key);
    await vi.advanceTimersByTimeAsync(50);
    const thread = useCode.getState().threads[run.key];
    expect(thread?.earlierDone).toBe(true);
    expect(thread?.earlier[0]).toMatch(/^you said: Fix the sync bug/);
    // the run's own lines are only what it did since
    expect(thread?.lines[0]).toMatch(/^says: Ran the new test/);
    // read once, from the session's own transcript, from its end
    expect(readTail.mock.calls.filter(([target]) => target.session === run.resumes).map(([, place]) => place)).toEqual([{ last: true }]);
    expect(read.mock.calls.filter(([target]) => target.session === run.resumes)).toHaveLength(0);
    // opening it again does not read the earlier conversation again
    useCode.getState().open(undefined);
    useCode.getState().open(run.key);
    await vi.advanceTimersByTimeAsync(50);
    expect(readTail.mock.calls.filter(([target]) => target.session === run.resumes)).toHaveLength(1);
  });

  it("reads a carried-on session in one call, whatever its length, and keeps no more than EARLIER_LINES of it", async () => {
    const host = createFixture("resumed", { hold: true });
    useCode.getState().attach(host);
    const run = useCode.getState().snapshot.sessions.find((x) => x.resumes !== undefined);
    if (!run) throw new Error("no carried-on run");
    const total = EARLIER_LINES + 250;
    const places: ReadPlace[] = [];
    const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `says: line ${from + i}`);
    host.readTail = async (target, place): Promise<ReadResult | undefined> => {
      if (target.session !== run.resumes) return undefined;
      places.push(place);
      const end = "last" in place ? total : place.before - 1;
      const first = Math.max(1, end - EARLIER_LINES - 99);
      return { lines: rows(first, end), cursor: total, state: "ended", more: false, first, earlier: first > 1 };
    };
    useCode.getState().open(run.key);
    await vi.advanceTimersByTimeAsync(50);
    const thread = useCode.getState().threads[run.key];
    expect(places).toEqual([{ last: true }]);
    expect(thread?.earlier).toEqual(rows(total - EARLIER_LINES + 1, total));
    expect(thread?.earlierDone).toBe(true);
  });

  it("reads a carried-on session forward from its first line when it cannot be read from its end, as a connection below REMOTE_TAIL_MINOR does", async () => {
    const host = createFixture("resumed", { hold: true });
    useCode.getState().attach(host);
    const run = useCode.getState().snapshot.sessions.find((x) => x.resumes !== undefined);
    if (!run) throw new Error("no carried-on run");
    host.readTail = async () => undefined;
    const read = vi.spyOn(host, "read");
    useCode.getState().open(run.key);
    await vi.advanceTimersByTimeAsync(50);
    const thread = useCode.getState().threads[run.key];
    expect(thread?.earlierDone).toBe(true);
    expect(thread?.earlier[0]).toMatch(/^you said: Fix the sync bug/);
    expect(read.mock.calls.filter(([target]) => target.session === run.resumes)).toHaveLength(1);
  });

  it("leaves a thread with nothing earlier to read as it was", async () => {
    const host = createFixture("finished", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(10);
    expect(useCode.getState().threads[host.focus ?? ""]).toMatchObject({ earlier: [], earlierDone: true });
  });

  it("shows the words sent at once, delivered when the host takes them", async () => {
    const host = createFixture("streaming", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    const sending = useCode.getState().send("Also run the linter");
    expect(useCode.getState().threads[host.focus ?? ""]?.sent[0]).toMatchObject({
      text: "Also run the linter",
      state: expect.objectContaining({ kind: "sending" }),
    });
    await sending;
    expect(useCode.getState().threads[host.focus ?? ""]?.sent[0]?.state.kind).toBe("delivered");
  });

  it("keeps words the host would not take, marked, so they can be sent again", async () => {
    const host = createFixture("mixed", { hold: true });
    const key = "r000000000000002c";
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await useCode.getState().send("one more thing");
    const sent = useCode.getState().threads[key]?.sent[0];
    expect(sent?.state.kind).toBe("not_sent");
  });

  it("answers a card and the card goes", async () => {
    const host = createFixture("approval", { hold: true });
    useCode.getState().attach(host);
    const ask = useCode.getState().snapshot.asks[0];
    if (!ask) throw new Error("no ask");
    expect(await useCode.getState().answer(ask, "allow")).toEqual({ ok: true });
    expect(useCode.getState().snapshot.asks).toEqual([]);
  });

  it("remembers a Mac whose older host refused a start for its program's sign-in, until a start goes through", async () => {
    // a host before device host 1.50 refused with `claude_login`; one from 1.50 never does, and a computer that says it can't run yet still starts a session
    const host = createFixture("signedout", { hold: true });
    const hostId = host.snapshot().hosts[0]?.id ?? "";
    const refusing = { ...host, start: async () => ({ ok: false as const, code: "needs_permission", detail: "claude_login", refused: true as const }) };
    useCode.getState().attach(refusing);
    const out = await useCode.getState().start({ hostId, harness: "claude", folder: "~/a", text: "hi" });
    expect(out.ok).toBe(false);
    expect(useCode.getState().unsigned[`${hostId}:claude`]).toBe(true);
    useCode.getState().attach(host);
    const started = await useCode.getState().start({ hostId, harness: "claude", folder: "~/a", text: "hi" });
    expect(started.ok).toBe(true);
    expect(useCode.getState().unsigned[`${hostId}:claude`]).toBeUndefined();
  });

  it("lets go of the source when it is detached", () => {
    const host = createFixture("few", { hold: true });
    useCode.getState().attach(host);
    useListKept.getState().clear();
    useCode.getState().detach();
    expect(useCode.getState().snapshot.sessions).toEqual([]);
    expect(useCode.getState().source).toBeUndefined();
  });
});

describe("a start's key", () => {
  const args: StartArgs = { hostId: "h1", harness: "claude", folder: "~/a", text: "go" };
  /** A source whose starts end as the test says, remembering the key each carried. */
  function source(outcomes: Outcome[]): { host: CodeSource; keys: (string | undefined)[] } {
    const keys: (string | undefined)[] = [];
    const host: CodeSource = {
      kind: "live",
      snapshot: () => EMPTY,
      subscribe: () => () => {},
      refresh: async () => {},
      models: async () => undefined,
      read: async () => ({ ok: false, code: "no_answer" }),
      send: async () => ({ ok: true }),
      start: async (a) => {
        keys.push(a.key);
        return outcomes.shift() ?? { ok: true };
      },
      interrupt: async () => ({ ok: true }),
      answer: async () => ({ ok: true }),
      file: async () => ({ ok: false, code: "not_found" }),
      dispose: () => {},
    };
    return { host, keys };
  }
  const tryStart = (a: StartArgs = args) => useCode.getState().start(a);

  it("is the same for the same words however many times the sheet that asks is closed and opened again, until the start goes through", async () => {
    const { host, keys } = source([{ ok: false, code: "no_answer" }, { ok: false, code: "failed" }, { ok: true }, { ok: true }]);
    useCode.getState().attach(host);
    await tryStart();
    await tryStart();
    await tryStart();
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^id-\d+$/);
    // it went through: the same words again are a start of their own
    await tryStart();
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("changes with any word of the start", async () => {
    const { host, keys } = source([{ ok: false, code: "no_answer" }]);
    useCode.getState().attach(host);
    await tryStart();
    await tryStart({ ...args, text: "go on" });
    await tryStart({ ...args, model: "sonnet" });
    expect(new Set(keys).size).toBe(3);
  });

  it("is let go after the edge or host refused it, but kept through a refusal from before the host once an earlier try was unsure", async () => {
    const { host, keys } = source([
      { ok: false, code: "no_answer" },
      { ok: false, code: "offline", refused: true },
      { ok: false, code: "needs_permission", refused: true },
      { ok: true },
    ]);
    useCode.getState().attach(host);
    await tryStart();
    await tryStart();
    expect(keys[1]).toBe(keys[0]);
    await tryStart();
    expect(keys[2]).toBe(keys[0]);
    // a refusal by the host is its answer for that key: the next try has a key of its own
    await tryStart();
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("outlives Remote being closed and opened again, for as long as the host keeps it", async () => {
    const { host, keys } = source([{ ok: false, code: "no_answer" }]);
    useCode.getState().attach(host);
    await tryStart();
    resetCode();
    useCode.getState().attach(host);
    await tryStart();
    expect(keys[1]).toBe(keys[0]);
    // past the host's day it names nothing: another start
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000 + 1000);
    await tryStart();
    expect(keys[2]).not.toBe(keys[0]);
    // a day of polls on fake time: a few thousand turns of the list's poll, slower on a busy machine than the default five seconds
  }, 30_000);

  it("is let go by forgetStartKey", async () => {
    const { host, keys } = source([{ ok: false, code: "no_answer" }]);
    useCode.getState().attach(host);
    await tryStart();
    forgetStartKey();
    await tryStart();
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe("a session whose folder is not turned on", () => {
  const off: Session = {
    key: "00000000-0000-4000-8000-0000000000aa",
    hostId: "h1",
    run: undefined,
    session: "00000000-0000-4000-8000-0000000000aa",
    readable: false,
    folder: "~/other",
    title: "Plan the other thing",
    state: "ended",
    at: 1,
    harness: "claude",
  };

  it("is listed, and opening it asks the computer for no line, so no transcript is shown until the folder is turned on", async () => {
    const read = vi.fn(async (): Promise<ReadResult> => ({ lines: ["you said: secret"], cursor: 1, state: "ended", more: false }));
    const readTail = vi.fn(
      async (): Promise<ReadResult> => ({ lines: ["you said: secret"], cursor: 1, state: "ended", more: false, first: 1, earlier: false }),
    );
    const send = vi.fn(async (): Promise<Outcome> => ({ ok: true }));
    const host: CodeSource = {
      kind: "live",
      snapshot: () => ({ ...EMPTY, loaded: true, sessions: [off] }),
      subscribe: () => () => {},
      refresh: async () => {},
      read,
      readTail,
      send,
      start: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      answer: async () => ({ ok: true }),
      file: async () => ({ ok: false, code: "not_found" }),
      models: async () => undefined,
      dispose: () => {},
    };
    useCode.getState().attach(host);
    expect(useCode.getState().snapshot.sessions.map((x) => x.key)).toEqual([off.key]);
    useCode.getState().open(off.key);
    await vi.advanceTimersByTimeAsync(50);
    expect(read).not.toHaveBeenCalled();
    expect(readTail).not.toHaveBeenCalled();
    expect(useCode.getState().threads[off.key]?.lines ?? []).toEqual([]);
    expect(await useCode.getState().send("hello")).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a session opened at its end", () => {
  const session: Session = {
    key: "00000000-0000-4000-8000-000000000001",
    hostId: "h1",
    run: undefined,
    session: "00000000-0000-4000-8000-000000000001",
    folder: "~/a",
    title: "Fix it",
    state: "waiting",
    at: 1,
    harness: "claude",
  };
  /** A transcript of `total` lines, line n saying `line n`, read from its end a page of `page` at a time by a source that can. */
  function transcript(total: number, page: number, tail = true): { host: CodeSource; places: (ReadPlace | number)[] } {
    const places: (ReadPlace | number)[] = [];
    const lines = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => `line ${from + i}`);
    const host: CodeSource = {
      kind: "live",
      snapshot: () => ({ ...EMPTY, loaded: true, sessions: [session] }),
      subscribe: () => () => {},
      refresh: async () => {},
      read: async (_s, after): Promise<ReadResult> => {
        places.push(after);
        const to = Math.min(total, after + page);
        return { lines: lines(after + 1, to), cursor: to, state: "waiting", more: to < total };
      },
      send: async () => ({ ok: true }),
      start: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      answer: async () => ({ ok: true }),
      file: async () => ({ ok: false, code: "not_found" }),
      models: async () => undefined,
      dispose: () => {},
    };
    if (tail) {
      host.readTail = async (_s, place): Promise<ReadResult> => {
        places.push(place);
        const end = "last" in place ? total : place.before - 1;
        const first = Math.max(1, end - page + 1);
        return { lines: lines(first, end), cursor: total, state: "waiting", more: false, first, earlier: first > 1 };
      };
    }
    return { host, places };
  }
  const thread = () => useCode.getState().threads[session.key];
  const texts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

  it("opens with one read, the newest page, and reads nothing above it by itself however long it waits", async () => {
    const { host, places } = transcript(250, 100);
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(places).toEqual([{ last: true }]);
    expect(thread()?.lines).toEqual(texts(151, 250));
    expect(thread()?.cursor).toBe(250);
    expect(thread()?.hasEarlier).toBe(true);
    expect(thread()?.above).toBe(151);
    expect(thread()?.loaded).toBe(true);
    // nothing walks up: a minute of a quiet session reads after the cursor, never above
    await vi.advanceTimersByTimeAsync(60_000);
    expect(places.filter((place) => typeof place === "object" && "before" in place)).toEqual([]);
  });

  it("keeps the key of every row on screen when a page comes in above, on a transcript with gaps (the host sends only the lines it describes)", async () => {
    // the newest page: 3 described lines out of transcript lines 100 to 400; the page above: 2 out of lines 40 to 99
    const pages = new Map<string, ReadResult>([
      ["last", { lines: ["you said: A", "says: B", "you said: C"], cursor: 400, state: "waiting", more: false, first: 100, earlier: true }],
      ["99", { lines: ["says: X", "you said: Y"], cursor: 400, state: "waiting", more: false, first: 40, earlier: true }],
    ]);
    const { host } = transcript(250, 100);
    host.readTail = async (_s, place) => pages.get("last" in place ? "last" : String(place.before - 1));
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const keys = () => foldLines(thread()?.lines ?? [], { harness: "claude", working: false, from: thread()?.top ?? 0 }).map((row) => row.key);
    const onScreen = keys();
    expect(onScreen).toHaveLength(3);
    expect(await useCode.getState().showEarlier()).toBe(true);
    // the rows that were on screen have the keys they had, and the page above is keyed before them
    expect(keys().slice(2)).toEqual(onScreen);
    expect(new Set(keys()).size).toBe(5);
    // what was history stays history, and a page above is history too
    expect(thread()?.baseline).toBe(3);
    expect(thread()?.top).toBe(-2);
    expect(thread()?.above).toBe(40);
  });

  it("keeps the time of each line with it when a page comes in above (capability remote_line_times)", async () => {
    const pages = new Map<string, ReadResult>([
      [
        "last",
        { lines: ["you said: A", "says: B", "you said: C"], cursor: 400, state: "waiting", more: false, first: 100, earlier: true, times: [3000, 0, 9000] },
      ],
      ["99", { lines: ["says: X", "you said: Y"], cursor: 400, state: "waiting", more: false, first: 40, earlier: true, times: [0, 1000] }],
    ]);
    const { host } = transcript(250, 100);
    host.readTail = async (_s, place) => pages.get("last" in place ? "last" : String(place.before - 1));
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.ats).toEqual([
      { line: 0, at: 3000 },
      { line: 2, at: 9000 },
    ]);
    expect(await useCode.getState().showEarlier()).toBe(true);
    // the page above counts from -2: its second line is -1; the times already held stay with their lines
    expect(thread()?.ats).toEqual([
      { line: -1, at: 1000 },
      { line: 0, at: 3000 },
      { line: 2, at: 9000 },
    ]);
  });

  it("gives no times to a read from a host that sent none", async () => {
    const host = createFixture("finished", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(10);
    expect(useCode.getState().threads[host.focus ?? ""]?.ats ?? []).toEqual([]);
  });

  it("dates the lines of the fixture's day-long session, and the conversation a run carries on by its own count", async () => {
    const host = createFixture("gaps", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    await vi.advanceTimersByTimeAsync(10);
    const held = useCode.getState().threads[host.focus ?? ""];
    // every dated line is one the thread holds, in order, with real times hours apart
    const ats = held?.ats ?? [];
    expect(ats.length).toBeGreaterThan(8);
    expect(ats.every((m) => m.line >= (held?.top ?? 0) && m.line < (held?.top ?? 0) + (held?.lines.length ?? 0))).toBe(true);
    expect(ats.map((m) => m.at)).toEqual([...ats.map((m) => m.at)].sort((a, b) => a - b));
    expect((ats.at(-1)?.at ?? 0) - (ats[0]?.at ?? 0)).toBeGreaterThan(24 * 60 * 60 * 1000);
  });

  it("pages the conversation a run carries on as it pages a session's lines, one page a time, and keeps the keys of the rows on screen", async () => {
    const host = createFixture("resumed", { hold: true });
    useCode.getState().attach(host);
    const run = useCode.getState().snapshot.sessions.find((x) => x.resumes !== undefined);
    if (!run) throw new Error("no carried-on run");
    const was = host.readTail?.bind(host);
    const before: unknown[] = [];
    host.readTail = async (target, place) => {
      if (target.session !== run.resumes || was === undefined) return was?.(target, place);
      if ("last" in place) return { lines: ["you said: A", "says: B", "you said: C"], cursor: 9, state: "ended", more: false, first: 100, earlier: true };
      before.push(place);
      return { lines: ["says: X", "you said: Y"], cursor: 9, state: "ended", more: false, first: 40, earlier: false };
    };
    useCode.getState().open(run.key);
    await vi.advanceTimersByTimeAsync(50);
    const rows = () =>
      foldLines([], {
        harness: "claude",
        working: false,
        earlier: useCode.getState().threads[run.key]?.earlier ?? [],
        earlierFrom: useCode.getState().threads[run.key]?.earlierTop ?? 0,
      }).map((row) => row.key);
    const onScreen = rows();
    expect(onScreen).toEqual(["e0-0", "e1-0", "e2-0"]);
    expect(useCode.getState().threads[run.key]?.earlierHas).toBe(true);
    expect(await useCode.getState().showEarlier()).toBe(true);
    expect(before).toEqual([{ before: 100 }]);
    expect(rows().slice(2)).toEqual(onScreen);
    expect(new Set(rows()).size).toBe(5);
    expect(useCode.getState().threads[run.key]?.earlierHas).toBe(false);
    expect(await useCode.getState().showEarlier()).toBe(false);
    expect(before).toHaveLength(1);
  });

  it("reads the page above one page at a time, when the top is reached, and puts it in front without moving the rest", async () => {
    const { host, places } = transcript(250, 100);
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const baseline = thread()?.baseline;
    expect(await useCode.getState().showEarlier()).toBe(true);
    expect(places).toEqual([{ last: true }, { before: 151 }]);
    expect(thread()?.lines).toEqual(texts(51, 250));
    expect(thread()?.above).toBe(51);
    expect(thread()?.hasEarlier).toBe(true);
    // the line the session held when it opened is where it was: rows are keyed by their line, and what was history stays history
    expect(thread()?.baseline).toBe(baseline);
    expect(await useCode.getState().showEarlier()).toBe(true);
    expect(thread()?.lines).toEqual(texts(1, 250));
    expect(thread()?.hasEarlier).toBe(false);
    // nothing above: no read
    expect(await useCode.getState().showEarlier()).toBe(false);
    expect(places).toEqual([{ last: true }, { before: 151 }, { before: 51 }]);
  });

  it("reads one page above for any number of asks that come while it is on its way", async () => {
    const { host } = transcript(500, 100);
    const readTail = host.readTail;
    let above = 0;
    let release: () => void = () => {};
    host.readTail = async (s, place) => {
      if ("last" in place) return readTail?.(s, place);
      above += 1;
      await new Promise<void>((resolve) => (release = resolve));
      return readTail?.(s, place);
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const first = useCode.getState().showEarlier();
    const second = useCode.getState().showEarlier();
    const third = useCode.getState().showEarlier();
    expect(thread()?.paging).toBe(true);
    release();
    expect(await Promise.all([first, second, third])).toEqual([true, false, false]);
    expect(above).toBe(1);
    expect(thread()?.paging).toBe(false);
    expect(thread()?.lines).toEqual(texts(301, 500));
  });

  it("moves a note of what the person did down with the lines that come in above it, so it stays after the line it was put after", async () => {
    const { host } = transcript(250, 100);
    host.seed = () => ({ markers: [{ id: "m1", text: "You ended this turn.", after: 100 }] });
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.markers).toEqual([{ id: "m1", text: "You ended this turn.", after: 100 }]);
    await useCode.getState().showEarlier();
    // put after the newest page's last line; the 100 lines that came above it moved it down by as many
    expect(thread()?.markers).toEqual([{ id: "m1", text: "You ended this turn.", after: 200 }]);
  });

  it("reads a session on from its first line when the source cannot read from the end", async () => {
    const { host, places } = transcript(120, 100, false);
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(places).toEqual([0, 100]);
    expect(thread()?.lines).toEqual(texts(1, 120));
    expect(thread()?.above).toBeUndefined();
    expect(thread()?.hasEarlier).toBe(false);
  });

  it("reads a session on from its first line when readTail is there but answers nothing, as the live source does on a connection below REMOTE_TAIL_MINOR", async () => {
    const { host, places } = transcript(120, 100);
    // a function that exists and resolves to undefined: deciding on whether it exists, not on what it gave, would show nothing at all
    host.readTail = async (_s, place) => {
      places.push(place);
      return undefined;
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(places).toEqual([{ last: true }, 0, 100]);
    expect(thread()?.lines).toEqual(texts(1, 120));
    expect(thread()?.above).toBeUndefined();
    expect(thread()?.hasEarlier).toBe(false);
  });

  it("reads on from the first line when a source that can read from the end is answered with a page from the start", async () => {
    const { host, places } = transcript(120, 100);
    host.readTail = async (_s, place) => {
      places.push(place);
      return { lines: texts(1, 100), cursor: 100, state: "waiting", more: true };
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(places).toEqual([{ last: true }, 100]);
    expect(thread()?.lines).toEqual(texts(1, 120));
    expect(thread()?.hasEarlier).toBe(false);
  });

  it("keeps what is shown when the page above fails, and asks for it again the next time the top is reached", async () => {
    const { host } = transcript(500, 100);
    const readTail = host.readTail;
    let fail = true;
    let asked = 0;
    host.readTail = async (s, place) => {
      if ("before" in place) {
        asked += 1;
        if (fail) return { ok: false, code: "no_answer" };
      }
      return readTail?.(s, place);
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(await useCode.getState().showEarlier()).toBe(false);
    expect(thread()?.lines).toEqual(texts(401, 500));
    expect(thread()?.hasEarlier).toBe(true);
    expect(thread()?.paging).toBe(false);
    fail = false;
    expect(await useCode.getState().showEarlier()).toBe(true);
    expect(asked).toBe(2);
    expect(thread()?.lines).toEqual(texts(301, 500));
  });

  it("stops at a page that does not move up, whatever the host says is above it", async () => {
    const { host, places } = transcript(500, 100);
    // a host that answers every page above with the same `first` and more above it, for ever
    host.readTail = async (_s, place) => {
      places.push(place);
      if ("last" in place) return { lines: texts(401, 500), cursor: 500, state: "waiting", more: false, first: 401, earlier: true };
      return { lines: texts(301, 400), cursor: 500, state: "waiting", more: false, first: place.before, earlier: true };
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(await useCode.getState().showEarlier()).toBe(false);
    expect(places).toEqual([{ last: true }, { before: 401 }]);
    expect(thread()?.lines).toEqual(texts(401, 500));
    expect(thread()?.hasEarlier).toBe(false);
  });

  it("brings in a page above once, however late a second answer for the same place comes", async () => {
    const { host } = transcript(500, 100);
    const readTail = host.readTail;
    const late: Array<() => void> = [];
    host.readTail = (s, place) => {
      if ("last" in place) return readTail?.(s, place) ?? Promise.resolve(undefined);
      return new Promise((resolve) => late.push(() => resolve(readTail?.(s, place) as never)));
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const again = useCode.getState().showEarlier();
    late[0]?.();
    await again;
    expect(thread()?.lines).toEqual(texts(301, 500));
    expect(new Set(thread()?.lines).size).toBe(thread()?.lines.length);
  });

  it("shows the newest lines of a session too long to follow and does not poll it, with a line that says so", async () => {
    const { host, places } = transcript(300, 100);
    const readTail = host.readTail;
    host.readTail = async (s, place) => {
      const page = await readTail?.(s, place);
      return page === undefined ? page : { ...page, cursor: 1_000_000 };
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.lines).toEqual(texts(201, 300));
    expect(thread()?.final).toBe(true);
    expect(thread()?.markers.map((marker) => marker.text)).toEqual(["This conversation is too long to follow here. Its newest lines are shown."]);
    await vi.advanceTimersByTimeAsync(60_000);
    // no read after a line was made: old lines are not put below the newest page
    expect(places.filter((place) => typeof place === "number")).toEqual([]);
  });

  it("ends a read that keeps saying there is more from the same place", async () => {
    const { host } = transcript(500, 100, false);
    let reads = 0;
    host.read = async () => {
      reads += 1;
      return reads > 50 ? { lines: [], cursor: 0, state: "waiting", more: false } : { lines: ["same"], cursor: 0, state: "waiting", more: true };
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toBeLessThan(5);
  });

  it("makes at most 3 reads in 30 seconds of a quiet session and does not touch the thread once", async () => {
    const { host, places } = transcript(250, 100);
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const opened = thread();
    const reads = places.length;
    let touched = 0;
    const off = useCode.subscribe((now, was) => {
      if (now.threads !== was.threads) touched += 1;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    off();
    expect(places.length - reads).toBeLessThanOrEqual(3);
    expect(places.length - reads).toBeGreaterThanOrEqual(1);
    expect(touched).toBe(0);
    expect(thread()).toBe(opened);
  });

  it("reads every 2 seconds while the session works, every 10 once it waits, and every 30 after six reads that brought nothing", async () => {
    const { host, places } = transcript(250, 100);
    let state: Session["state"] = "working";
    let listener: () => void = () => {};
    host.snapshot = () => ({ ...EMPTY, loaded: true, sessions: [{ ...session, state }] });
    host.subscribe = (l) => {
      listener = l;
      return () => {};
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const count = () => places.filter((place) => typeof place === "number").length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(count()).toBe(5);
    // it stops working: the next read is the one that was due, then every 10 seconds
    state = "waiting";
    listener();
    await vi.advanceTimersByTimeAsync(2_000);
    const waiting = count();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(count() - waiting).toBe(3);
    // six reads in a row brought nothing: every 30 seconds
    await vi.advanceTimersByTimeAsync(30_000);
    const before = count();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(count() - before).toBe(3);
  });

  it("goes back to every 2 seconds at once when the session starts to work, however slowly it was being read", async () => {
    const { host, places } = transcript(250, 100);
    let state: Session["state"] = "waiting";
    let listener: () => void = () => {};
    host.snapshot = () => ({ ...EMPTY, loaded: true, sessions: [{ ...session, state }] });
    host.subscribe = (l) => {
      listener = l;
      return () => {};
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const count = () => places.filter((place) => typeof place === "number").length;
    const before = count();
    state = "working";
    listener();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(count() - before).toBeGreaterThanOrEqual(3);
  });

  it("reads again when something new comes: a line, or a change in what the thread holds", async () => {
    const { host } = transcript(250, 100);
    let total = 250;
    host.read = async (_s, after) => {
      const lines = Array.from({ length: Math.max(0, total - after) }, (_, i) => `line ${after + i + 1}`);
      return { lines, cursor: total, state: "waiting", more: false };
    };
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    total = 252;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.lines).toEqual(texts(151, 252));
  });
});

describe("a session that cannot be read", () => {
  const session: Session = {
    key: "00000000-0000-4000-8000-000000000002",
    hostId: "h1",
    run: undefined,
    session: "00000000-0000-4000-8000-000000000002",
    folder: "~/a",
    title: "Fix it",
    state: "waiting",
    at: 1,
    harness: "claude",
  };
  const thread = () => useCode.getState().threads[session.key];
  function refusing(code: string) {
    let refusal: string | undefined = code;
    const asked: string[] = [];
    const host: CodeSource = {
      kind: "live",
      snapshot: () => ({ ...EMPTY, loaded: true, sessions: [session] }),
      subscribe: () => () => {},
      refresh: async () => {},
      read: async (_s, after) => {
        asked.push(`read ${after}`);
        return refusal === undefined ? { lines: ["says: back"], cursor: 1, state: "waiting", more: false } : { ok: false, code: refusal };
      },
      readTail: async (_s, place) => {
        asked.push(`tail ${"last" in place ? "last" : place.before}`);
        return refusal === undefined
          ? { lines: ["says: back"], cursor: 1, state: "waiting", more: false, first: 1, earlier: false }
          : { ok: false, code: refusal };
      },
      send: async () => ({ ok: true }),
      start: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      answer: async () => ({ ok: true }),
      file: async () => ({ ok: false, code: "not_found" }),
      models: async () => undefined,
      dispose: () => {},
    };
    return {
      host,
      asked,
      back: () => {
        refusal = undefined;
      },
    };
  }

  it("keeps the refusal, with no lines and no bones, as soon as it comes, and asks the end once and not the start", async () => {
    const { host, asked } = refusing("offline");
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()).toMatchObject({ loaded: false, asking: false, refusal: { ok: false, code: "offline" }, lines: [] });
    // a refused read from the end is the answer: the first lines are not read in its place
    expect(asked).toEqual(["tail last"]);
  });

  it("is not touched again by a read that is refused the same way, and is read from the end again by Try again", async () => {
    const { host, asked, back } = refusing("offline");
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const refused = thread();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(thread()).toBe(refused);
    expect(asked.length).toBeGreaterThan(1);
    expect(new Set(asked)).toEqual(new Set(["tail last"]));
    back();
    await useCode.getState().tryAgain();
    expect(thread()).toMatchObject({ loaded: true, refusal: undefined, lines: ["says: back"] });
  });

  it("is read again by itself when the computer is back", async () => {
    const { host, back } = refusing("offline");
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    back();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(thread()).toMatchObject({ loaded: true, refusal: undefined });
  });

  it("keeps the lines it had when a later read is refused, and says so", async () => {
    const { host, back } = refusing("offline");
    back();
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.lines).toEqual(["says: back"]);
    host.read = async () => ({ ok: false, code: "offline" });
    host.readTail = async () => ({ ok: false, code: "offline" });
    // a computer that is unreachable for a few seconds is a restart: said only once it lasts (OFFLINE_NOTE_AFTER_MS)
    await vi.advanceTimersByTimeAsync(10_000 + OFFLINE_NOTE_AFTER_MS - 1000);
    expect(thread()?.refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()).toMatchObject({ loaded: true, lines: ["says: back"], refusal: { code: "offline" } });
  });

  it("never shows a thread with lines as idle for a computer that is unreachable and answers again within the restart window", async () => {
    const { host, asked, back } = refusing("offline");
    back();
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()).toMatchObject({ loaded: true, lines: ["says: back"], refusal: undefined });
    let gone = true;
    const read = host.read;
    host.read = async (...args) => {
      asked.push("while gone");
      return gone ? { ok: false, code: "offline" } : read(...args);
    };
    // the poll finds it gone, and asks again within seconds, saying nothing at any read of the window
    const before = asked.length;
    for (let waited = 0; waited < OFFLINE_NOTE_AFTER_MS - 1000; waited += 1000) {
      await vi.advanceTimersByTimeAsync(1000 + (waited === 0 ? 10_000 : 0));
      expect(thread()?.refusal).toBeUndefined();
      if (waited === 5000) gone = false;
    }
    expect(thread()).toMatchObject({ loaded: true, refusal: undefined });
    // it was asked again within the window, not once at the idle pace
    expect(asked.length).toBeGreaterThanOrEqual(before + 3);
    // and the window starts over for the next time it is gone: it is not the old run that says it
    gone = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(thread()?.refusal).toMatchObject({ code: "offline" });
  });

  it("says nothing of a read that came to nothing for now until three in a row, tries again within seconds, and is quiet again at the first read that brings lines", async () => {
    const { host, asked, back } = refusing("offline");
    back();
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()).toMatchObject({ loaded: true, refusal: undefined });
    let answer: "miss" | "lines" = "miss";
    host.read = async () => {
      asked.push("miss");
      return answer === "miss" ? { ok: false, code: "no_answer" } : { lines: [], cursor: 1, state: "waiting", more: false };
    };
    // the first miss comes at the idle pace (10 s); the next two are three seconds apart, not ten, thirty
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked.filter((each) => each === "miss")).toHaveLength(1);
    expect(thread()?.refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3000);
    expect(asked.filter((each) => each === "miss")).toHaveLength(2);
    expect(thread()?.refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3000);
    expect(thread()).toMatchObject({ loaded: true, lines: ["says: back"], refusal: { code: "no_answer" } });
    // a read that comes back clears the note
    answer = "lines";
    await useCode.getState().tryAgain();
    expect(thread()?.refusal).toBeUndefined();
  });

  describe("when the connection is not there", () => {
    /** A thread read once, then a read that came to nothing before the app left; the app away `awayMs`; the source's reads answer `mode`. */
    async function away(awayMs: number) {
      const { host, back } = refusing("offline");
      back();
      let mode: "no_answer" | "not_sent" | "lines" = "no_answer";
      let front = true;
      let comeBack: () => void = () => {};
      setForeground({
        active: () => front,
        onActive: (listener) => {
          comeBack = listener;
          return () => {};
        },
      });
      useCode.getState().attach(host);
      useCode.getState().open(session.key);
      await vi.advanceTimersByTimeAsync(10);
      expect(thread()).toMatchObject({ loaded: true, refusal: undefined });
      let reads = 0;
      host.read = async () => {
        reads += 1;
        return mode === "lines" ? { lines: ["says: after"], cursor: 2, state: "waiting", more: false } : { ok: false, code: mode };
      };
      host.readTail = async () => undefined;
      // the read in flight when the app left came to nothing: the first miss of a run
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reads).toBe(1);
      front = false;
      await vi.advanceTimersByTimeAsync(awayMs);
      front = true;
      return {
        reads: () => reads,
        mode: (next: typeof mode) => {
          mode = next;
        },
        comeBack: () => comeBack(),
      };
    }

    it("says nothing of reads that never left the device on a return to the app, and reads again once the connection is back", async () => {
      const app = await away(60_000);
      app.mode("not_sent");
      const before = app.reads();
      app.comeBack();
      await vi.advanceTimersByTimeAsync(10);
      // the return, and the retries while the connection is down: three or more reads that went nowhere, none of them a miss of the computer
      await vi.advanceTimersByTimeAsync(10_000);
      expect(app.reads()).toBeGreaterThanOrEqual(before + 3);
      expect(thread()?.refusal).toBeUndefined();
      app.mode("lines");
      await vi.advanceTimersByTimeAsync(5000);
      expect(thread()).toMatchObject({ refusal: undefined, lines: expect.arrayContaining(["says: after"]) });
    });

    it("does not count the time away as a miss of the computer", async () => {
      const app = await away(60_000);
      // the link is up on return and the computer misses once: one miss, not a run that began a minute ago
      app.comeBack();
      await vi.advanceTimersByTimeAsync(10);
      expect(thread()?.refusal).toBeUndefined();
    });

    it("still says a computer that does not answer with the connection up, after three reads", async () => {
      const app = await away(0);
      app.comeBack();
      await vi.advanceTimersByTimeAsync(10 + 3000 + 3000);
      expect(thread()).toMatchObject({ refusal: { code: "no_answer" } });
    });
  });

  it("says a miss that goes on once it is thirty seconds old, and a definite word at once", async () => {
    const { host, back } = refusing("offline");
    back();
    useCode.getState().attach(host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    // every read takes 28 s to come to nothing: the second miss comes 31 s after the first, before a third
    host.read = () => new Promise((resolve) => setTimeout(() => resolve({ ok: false, code: "busy" }), 28_000));
    await vi.advanceTimersByTimeAsync(10_000 + 28_000);
    expect(thread()?.refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3000 + 28_000);
    expect(thread()?.refusal).toMatchObject({ code: "busy" });
  });

  it("is told apart for a read from a line, as a run is", async () => {
    const { host, asked } = refusing("not_found");
    const run: Session = { ...session, key: "r0000000000000001", run: "r0000000000000001", session: undefined };
    host.snapshot = () => ({ ...EMPTY, loaded: true, sessions: [run] });
    useCode.getState().attach(host);
    useCode.getState().open(run.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(asked).toEqual(["read 0"]);
    expect(useCode.getState().threads[run.key]).toMatchObject({ loaded: false, refusal: { code: "not_found" } });
  });
});

describe("a computer that comes back", () => {
  const session: Session = {
    key: "00000000-0000-4000-8000-000000000004",
    hostId: "h1",
    run: undefined,
    session: "00000000-0000-4000-8000-000000000004",
    folder: "~/a",
    title: "Fix it",
    state: "offline",
    at: 1,
    harness: "claude",
  };
  const other: Session = { ...session, key: "00000000-0000-4000-8000-000000000005", session: "00000000-0000-4000-8000-000000000005", hostId: "h2" };
  const thread = () => useCode.getState().threads[session.key];
  const hostOf = (id: string, online: boolean) => ({
    id,
    label: id === "h1" ? "Bison" : "Air",
    online,
    harnesses: [{ id: "claude" as const }],
  });

  /** A live source whose computers come and go: reads are refused `offline` while their computer is not on the edge's socket list, and may be held. */
  function mac() {
    const online = new Map([
      ["h1", false],
      ["h2", true],
    ]);
    const reachable = new Set<string>();
    const asked: string[] = [];
    let held: ((go: () => void) => void) | undefined;
    let refreshes = 0;
    const listeners = new Set<() => void>();
    const returns = new Set<(came: CameBack) => void>();
    const answer = (hostId: string): ReadResult | { ok: false; code: string } =>
      reachable.has(hostId) ? { lines: ["says: back"], cursor: 1, state: "waiting", more: false, first: 1, earlier: false } : { ok: false, code: "offline" };
    const host: CodeSource = {
      kind: "live",
      snapshot: () => ({ ...EMPTY, loaded: true, hosts: [...online].map(([id, up]) => hostOf(id, up)), sessions: [session, other] }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      cameBack: (listener) => {
        returns.add(listener);
        return () => returns.delete(listener);
      },
      refresh: async () => {
        refreshes += 1;
      },
      read: async (s, after) => {
        asked.push(s.hostId);
        const got = answer(s.hostId);
        // as a host does: nothing after the cursor it was given
        return "lines" in got && after >= got.cursor ? { ...got, lines: [] } : got;
      },
      readTail: async (s) => {
        asked.push(s.hostId);
        if (held === undefined) return answer(s.hostId);
        const hold = held;
        held = undefined;
        // the answer of a read that was sent while the computer was gone, given when the test lets it
        return new Promise((resolve) => hold(() => resolve(answer(s.hostId) as ReadResult)));
      },
      send: async () => ({ ok: true }),
      start: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      answer: async () => ({ ok: true }),
      file: async () => ({ ok: false, code: "not_found" }),
      models: async () => undefined,
      dispose: () => {},
    };
    const tell = () => {
      for (const l of [...listeners]) l();
    };
    return {
      host,
      asked,
      refreshes: () => refreshes,
      /** The computer comes back (it is listed online); `socket`: its program has also reconnected, so a read is answered. */
      up: (id: string, socket = true) => {
        online.set(id, true);
        if (socket) reachable.add(id);
        tell();
        // the live source says so once, when a computer goes from off to on the edge (./live.ts)
        for (const l of [...returns]) l({ host: id });
      },
      down: (id: string) => {
        online.set(id, false);
        reachable.delete(id);
        tell();
      },
      /** The next read of the thread is held until `release` is called. */
      hold: () => new Promise<() => void>((resolve) => (held = (go) => resolve(go))),
    };
  }

  it("reads a thread it left refused at once, with no timer, clears the notice when that read answers, and asks the list too", async () => {
    const m = mac();
    useCode.getState().attach(m.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()).toMatchObject({ loaded: false, refusal: { code: "offline" }, lines: [] });
    const lists = m.refreshes();
    m.up("h1");
    await vi.advanceTimersByTimeAsync(0);
    expect(thread()).toMatchObject({ loaded: true, refusal: undefined, lines: ["says: back"] });
    // the list is read again with it, not at its next turn: the sessions of that computer say "idle" until it is
    expect(m.refreshes()).toBe(lists + 1);
  });

  it("asks the list when another computer comes back, and the thread of a computer still gone keeps its notice", async () => {
    const m = mac();
    useCode.getState().attach(m.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    m.down("h2");
    const lists = m.refreshes();
    const reads = m.asked.length;
    m.up("h2");
    await vi.advanceTimersByTimeAsync(0);
    expect(thread()?.refusal).toMatchObject({ code: "offline" });
    expect(m.refreshes()).toBe(lists + 1);
    // only the open thread's own computer is asked for it, and it is still not there
    expect(m.asked.slice(reads).every((host) => host === "h1")).toBe(true);
  });

  it("queues words refused for want of the computer with no note, and keeps the note of a refusal its return does not change", async () => {
    const m = mac();
    let refused: { ok: false; code: string; detail?: string; refused?: true } = { ok: false, code: "not_allowed", detail: "unguarded", refused: true };
    m.host.send = async () => refused;
    useCode.getState().attach(m.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    m.up("h1");
    await vi.advanceTimersByTimeAsync(0);
    // a refusal that the computer's return does not change stays across the flip
    await useCode.getState().send("Run the linter");
    expect(thread()?.problem).toMatchObject({ code: "not_allowed" });
    m.down("h1");
    m.up("h1");
    await vi.advanceTimersByTimeAsync(0);
    expect(thread()?.problem).toMatchObject({ code: "not_allowed", detail: "unguarded" });
    // the computer is away: the words wait in the outbox, with no note (the thread's top bar says why), and the refusal of the others is not said over them
    m.down("h1");
    await vi.advanceTimersByTimeAsync(0);
    refused = { ok: false, code: "offline", refused: true };
    await useCode.getState().send("Run the tests");
    expect(thread()?.sent.map((x) => x.state.kind)).toEqual(["not_sent", "queued"]);
    // and a refusal that came as the words went, from a computer that was listed up, queues them too
    m.up("h1");
    await vi.advanceTimersByTimeAsync(0);
  });

  it("makes one more read, not one for each time it came back, when a read is already on its way", async () => {
    const m = mac();
    useCode.getState().attach(m.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect(m.asked).toEqual(["h1"]);
    const held = m.hold();
    m.up("h1", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.asked).toEqual(["h1", "h1"]);
    // twice more while that read is out: the computer is listed online each time, the read is still the one
    m.down("h1");
    m.up("h1", false);
    m.down("h1");
    m.up("h1", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.asked).toEqual(["h1", "h1"]);
    // its answer comes, the computer's program has reconnected by then: one read follows it, and the notice goes
    const release = await held;
    m.up("h1");
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.asked).toEqual(["h1", "h1", "h1"]);
    expect(thread()).toMatchObject({ loaded: true, refusal: undefined });
  });
});

describe("words sent to a session of the person's own", () => {
  const session: Session = {
    key: "00000000-0000-4000-8000-000000000003",
    hostId: "h1",
    run: undefined,
    session: "00000000-0000-4000-8000-000000000003",
    folder: "~/a",
    title: "Fix it",
    state: "waiting",
    at: 1,
    harness: "claude",
  };
  const thread = () => useCode.getState().threads[session.key];
  /** A session whose transcript is `written`: the program writes the words it takes there as `you said: …`, and `answer` is what the wire says of them. */
  function talking() {
    const written: string[] = ["you said: Hello", "says: Hi, what shall I do?"];
    const talk: { written: string[]; answer: (text: string) => Promise<Outcome>; host: CodeSource } = {
      written,
      answer: async (text: string): Promise<Outcome> => {
        written.push(`you said: ${text}`);
        return { ok: true };
      },
      host: {
        kind: "live",
        snapshot: () => ({ ...EMPTY, loaded: true, sessions: [session] }),
        subscribe: () => () => {},
        refresh: async () => {},
        read: async (_s, after) => ({ lines: written.slice(after), cursor: written.length, state: "waiting", more: false }),
        readTail: async () => ({ lines: [...written], cursor: written.length, state: "waiting", more: false, first: 1, earlier: false }),
        send: (_s, text) => talk.answer(text),
        start: async () => ({ ok: true }),
        interrupt: async () => ({ ok: true }),
        answer: async () => ({ ok: true }),
        file: async () => ({ ok: false, code: "not_found" }),
        models: async () => undefined,
        dispose: () => {},
      },
    };
    return talk;
  }
  /** How many times the thread shows these words as the person's own. */
  const shown = (words: string) => {
    const t = thread();
    return foldLines(t?.lines ?? [], { harness: "claude", working: false, sent: t?.sent ?? [] }).filter((row) => row.kind === "you" && row.text === words)
      .length;
  };
  /** Every state the thread is in as the words go, so a failure that shows for a moment is caught. */
  function watch() {
    const seen: { failed: boolean; problem: boolean }[] = [];
    const off = useCode.subscribe(() =>
      seen.push({ failed: thread()?.sent.some((m) => m.state.kind === "not_sent") ?? false, problem: thread()?.problem !== undefined }),
    );
    return { seen, off };
  }

  it("shows at once as the person's bubble, and once the program writes them into the transcript they are that line, never two", async () => {
    const talk = talking();
    let release: () => void = () => {};
    talk.answer = async (text) => {
      await new Promise<void>((resolve) => (release = resolve));
      talk.written.push(`you said: ${text}`);
      return { ok: true };
    };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const sending = useCode.getState().send("Add a test");
    expect(thread()?.sent[0]).toMatchObject({ text: "Add a test", state: expect.objectContaining({ kind: "sending" }), after: 2 });
    expect(shown("Add a test")).toBe(1);
    release();
    await sending;
    await vi.advanceTimersByTimeAsync(10);
    // the host's line has come: the bubble is that line
    expect(thread()?.lines).toEqual(["you said: Hello", "says: Hi, what shall I do?", "you said: Add a test"]);
    expect(thread()?.sent).toEqual([]);
    expect(shown("Add a test")).toBe(1);
  });

  it("words that went with a picture are the bubble that stays when the session writes them with the host's note: one row, its picture, no note", async () => {
    const talk = talking();
    const note =
      "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/.sylo-attachments/s/a.webp (picture)";
    const photo: AttachmentRef = { id: "p".repeat(22), kind: "image", name: "p.webp", mime: "image/webp", size: 1200, w: 640, h: 480 };
    talk.answer = async (text) => {
      talk.written.push(`you said: ${text}${note}`);
      return { ok: true };
    };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("What is in this?", [photo]);
    await vi.advanceTimersByTimeAsync(10);
    const id = "id-" + counter;
    // the line has come and ended the wait; the thread remembers which line took which send, in the count the rows are keyed by
    expect(thread()?.sent).toEqual([]);
    expect(thread()?.taken).toEqual([{ line: 2, block: 0, id, attachments: [photo] }]);
    const rows = foldLines(thread()?.lines ?? [], {
      harness: "claude",
      working: false,
      sent: thread()?.sent ?? [],
      from: thread()?.top ?? 0,
      taken: thread()?.taken ?? [],
    });
    const you = rows.filter((row) => row.kind === "you");
    expect(you.map((row) => row.key)).toEqual(["0-0", `sent-${id}`]);
    expect(you[1]).toMatchObject({ text: "What is in this?", attachments: [photo], taken: true });
    expect(JSON.stringify(rows)).not.toContain("attached these");
    // a read on from the cursor keeps the mark where it is
    talk.written.push("says: It is a cat.");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.taken).toEqual([{ line: 2, block: 0, id, attachments: [photo] }]);
  });

  it("is not marked as not sent when the host could not say it went and the transcript shows the words with the note", async () => {
    const talk = talking();
    const note = "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/a.webp (picture)";
    const photo: AttachmentRef = { id: "q".repeat(22), kind: "image", name: "q.webp", mime: "image/webp", size: 1200 };
    talk.answer = async (text) => {
      talk.written.push(`you said: ${text}${note}`);
      return { ok: false, code: "no_answer" };
    };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("Look", [photo]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.sent).toEqual([]);
    expect(thread()?.taken).toHaveLength(1);
  });

  it("a picture sent with no words is the bubble that stays when the session writes the lead and the note: one row, its picture, no lead, no note", async () => {
    const talk = talking();
    const photo: AttachmentRef = { id: "r".repeat(22), kind: "image", name: "r.webp", mime: "image/webp", size: 1200, w: 640, h: 480 };
    // the edge gives the computer the lead in the place of the words, and the session writes it with the host's note
    const note =
      "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/.sylo-attachments/s/a.webp (picture)";
    const given: string[] = [];
    talk.host = { ...talk.host, takesAttachmentsAlone: () => true, send: (_s, text) => (given.push(text), Promise.resolve({ ok: true })) };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    expect((await useCode.getState().send("", [photo]))?.ok).toBe(true);
    // the source is given no words: the lead is the edge's to supply, never the app's
    expect(given).toEqual([""]);
    expect(thread()?.sent[0]).toMatchObject({ text: "", state: { kind: "delivered" }, attachments: [photo] });
    talk.written.push(`you said: See what I attached.${note}`);
    await vi.advanceTimersByTimeAsync(10_000);
    const id = "id-" + counter;
    expect(thread()?.sent).toEqual([]);
    expect(thread()?.taken).toEqual([{ line: 2, block: 0, id, attachments: [photo] }]);
    const rows = foldLines(thread()?.lines ?? [], { harness: "claude", working: false, sent: [], from: thread()?.top ?? 0, taken: thread()?.taken ?? [] });
    const you = rows.filter((row) => row.kind === "you");
    expect(you.map((row) => row.key)).toEqual(["0-0", `sent-${id}`]);
    expect(you[1]).toMatchObject({ text: "", attachments: [photo], taken: true });
    expect(JSON.stringify(rows)).not.toMatch(/attached these|See what I attached/u);
  });

  it("a picture sent with no words stays one row, with its picture, before the transcript line and after the host gives back the lead with its own note taken off", async () => {
    const talk = talking();
    const photo: AttachmentRef = { id: "u".repeat(22), kind: "image", name: "u.webp", mime: "image/webp", size: 1200, w: 640, h: 480 };
    talk.host = { ...talk.host, takesAttachmentsAlone: () => true, send: () => Promise.resolve({ ok: true }) };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    const yours = () => {
      const t = thread();
      const rows = foldLines(t?.lines ?? [], { harness: "claude", working: false, sent: t?.sent ?? [], from: t?.top ?? 0, taken: t?.taken ?? [] });
      return { rows: rows.filter((row) => row.kind === "you" && row.text !== "Hello"), all: JSON.stringify(rows) };
    };
    await useCode.getState().send("", [photo]);
    // before: the bubble the person made, once
    expect(yours().rows).toHaveLength(1);
    // the host gives the line back with its own note off it: the lead alone, then the picture's block
    talk.written.push(`you said: ${ATTACHED_ALONE}`, "picture: 3 1 image/webp u.webp");
    await vi.advanceTimersByTimeAsync(10_000);
    // after: still that one row, with the one picture, the transcript's line is that bubble and says no lead
    const { rows, all } = yours();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "", attachments: [photo], taken: true });
    expect(thread()?.sent).toEqual([]);
    expect(all).not.toContain(ATTACHED_ALONE);
  });

  it("a picture sent with no words is not marked as not sent when the host could not say it went and the transcript shows the lead", async () => {
    const talk = talking();
    const note = "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/a.webp (picture)";
    const photo: AttachmentRef = { id: "s".repeat(22), kind: "image", name: "s.webp", mime: "image/webp", size: 1200 };
    talk.host = {
      ...talk.host,
      takesAttachmentsAlone: () => true,
      send: () => {
        talk.written.push(`you said: See what I attached.${note}`);
        return Promise.resolve({ ok: false, code: "no_answer" });
      },
    };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("", [photo]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.sent).toEqual([]);
    expect(thread()?.taken).toHaveLength(1);
  });

  it("a picture sent with no words that the host could not say went is in doubt, not failed, and no timer makes it Not sent", async () => {
    const talk = talking();
    const photo: AttachmentRef = { id: "t".repeat(22), kind: "image", name: "t.webp", mime: "image/webp", size: 1200 };
    talk.host = { ...talk.host, takesAttachmentsAlone: () => true, send: () => Promise.resolve({ ok: false, code: "no_answer" }) };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("", [photo]);
    expect(thread()?.sent[0]).toMatchObject({ text: "", state: { kind: "unknown" }, attachments: [photo] });
    // past the doubt bound it is offered as "Not sure this went", never as a plain failure
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(thread()?.sent[0]).toMatchObject({ state: { kind: "manual", doubt: true } });
  });

  it("stays one bubble, marked sent, while the host has taken the words and the transcript has not shown them yet", async () => {
    const talk = talking();
    talk.answer = async () => ({ ok: true });
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("Add a test");
    expect(thread()?.sent[0]).toMatchObject({ state: { kind: "delivered" } });
    expect(shown("Add a test")).toBe(1);
    talk.written.push("you said: Add a test");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.sent).toEqual([]);
    expect(shown("Add a test")).toBe(1);
  });

  it("never says it did not go through when the words were delivered, however the answer came", async () => {
    for (const lost of [
      { ok: false, code: "failed" },
      { ok: false, code: "no_answer" },
    ] as const) {
      resetCode();
      const talk = talking();
      talk.answer = async (text) => {
        talk.written.push(`you said: ${text}`);
        return lost;
      };
      useCode.getState().attach(talk.host);
      useCode.getState().open(session.key);
      await vi.advanceTimersByTimeAsync(10);
      const { seen, off } = watch();
      await useCode.getState().send("Run the linter too");
      await vi.advanceTimersByTimeAsync(30_000);
      off();
      expect(seen.some((each) => each.failed || each.problem)).toBe(false);
      expect(thread()?.problem).toBeUndefined();
      expect(thread()?.sent).toEqual([]);
      expect(shown("Run the linter too")).toBe(1);
    }
  });

  it("holds words the answer could not say in doubt, with no problem under the composer and no timer that fails them, until the transcript shows them or a check decides", async () => {
    const talk = talking();
    talk.answer = async () => ({ ok: false, code: "failed" });
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("Run the linter too");
    expect(thread()?.sent[0]?.state.kind).toBe("unknown");
    expect(thread()?.problem).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(thread()?.sent[0]?.state.kind).toBe("manual");
    // the words show in the transcript after all: the line is the bubble, and the row is gone
    talk.written.push("you said: Run the linter too");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(thread()?.sent).toEqual([]);
    expect(shown("Run the linter too")).toBe(1);
  });

  it("says at once that words did not go when the host turned them down, and keeps them as a bubble to send again", async () => {
    const talk = talking();
    talk.answer = async () => ({ ok: false, code: "not_allowed", detail: "unguarded", refused: true });
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send("Run the linter too");
    expect(thread()?.sent[0]).toMatchObject({ state: { kind: "not_sent" } });
    expect(thread()?.problem).toMatchObject({ code: "not_allowed", detail: "unguarded" });
    expect(shown("Run the linter too")).toBe(1);
  });

  it("matches a long turn the host cut short, and gives each line to one send: the same words sent twice are two bubbles, then two lines", async () => {
    const talk = talking();
    const long = `${"please look into the replay of rows after a crash and ".repeat(8)}then tell me`;
    talk.answer = async (text) => {
      const cut = text.slice(0, 120).replace(/\s+\S*$/, "");
      talk.written.push(`you said: ${cut}…`);
      return { ok: true };
    };
    useCode.getState().attach(talk.host);
    useCode.getState().open(session.key);
    await vi.advanceTimersByTimeAsync(10);
    await useCode.getState().send(long);
    await vi.advanceTimersByTimeAsync(10);
    expect(thread()?.sent).toEqual([]);
    talk.answer = async () => ({ ok: true });
    await useCode.getState().send("Same words");
    await useCode.getState().send("Same words");
    expect(thread()?.sent.map((m) => m.text)).toEqual(["Same words", "Same words"]);
    talk.written.push("you said: Same words");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.sent.map((m) => m.text)).toEqual(["Same words"]);
    talk.written.push("you said: Same words");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(thread()?.sent).toEqual([]);
  });
});

describe("words with pictures and files", () => {
  const picture = (id: string): AttachmentRef => ({ id: id.repeat(22), kind: "image", name: `${id}.webp`, mime: "image/webp", size: 1200, w: 640, h: 480 });
  const [A, B] = [picture("a"), picture("b")];

  it("carries the ids to a run in chip order, and keeps the pictures on the bubble the thread draws", async () => {
    const host = createFixture("streaming", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    const key = host.focus ?? "";
    const out = await useCode.getState().send("What is wrong with these?", [B, A]);
    expect(out?.ok).toBe(true);
    expect(host.attached).toEqual([{ key, ids: [B.id, A.id] }]);
    expect(useCode.getState().threads[key]?.sent[0]).toMatchObject({ text: "What is wrong with these?", state: { kind: "delivered" }, attachments: [B, A] });
  });

  it("sends the same pictures again on a try again, and keeps them on the bubble that was not sent", async () => {
    const host = createFixture("streaming", { hold: true, failSends: 1 });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    const key = host.focus ?? "";
    const send = vi.spyOn(host, "send");
    const out = await useCode.getState().send("Look at this", [A]);
    expect(out?.ok).toBe(false);
    const failed = useCode.getState().threads[key]?.sent[0];
    expect(failed).toMatchObject({ state: { kind: "not_sent" }, attachments: [A] });
    expect(host.attached).toEqual([]);
    await useCode.getState().retry(failed?.id ?? "");
    // a check of the first try asks the computer, which never writes; the two sends carry the same pictures
    expect(send.mock.calls.filter(([, , , , , again]) => again !== "check").map(([, text, , ids]) => [text, ids])).toEqual([
      ["Look at this", [A.id]],
      ["Look at this", [A.id]],
    ]);
    expect(host.attached).toEqual([{ key, ids: [A.id] }]);
    expect(useCode.getState().threads[key]?.sent[0]).toMatchObject({ state: { kind: "delivered" }, attachments: [A] });
  });

  it("sends pictures with no words where the source says it takes them, as a row of no words that carries them", async () => {
    const host = createFixture("streaming", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    const key = host.focus ?? "";
    const send = vi.spyOn(host, "send");
    const out = await useCode.getState().send("  ", [A]);
    expect(out?.ok).toBe(true);
    expect(send.mock.calls[0]?.[1]).toBe("");
    expect(host.attached).toEqual([{ key, ids: [A.id] }]);
    expect(useCode.getState().threads[key]?.sent[0]).toMatchObject({ text: "", state: { kind: "delivered" }, attachments: [A] });
  });

  it("still sends nothing for no words and no pictures, and for no words where the source does not say it takes pictures alone", async () => {
    const host = createFixture("streaming", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    const key = host.focus ?? "";
    const send = vi.spyOn(host, "send");
    expect(await useCode.getState().send("", [])).toBeUndefined();
    expect(await useCode.getState().send(" \n ")).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(useCode.getState().threads[key]?.sent ?? []).toEqual([]);
    // a source that does not say it (an older Sylo) is given no empty words, whatever the caller held
    useCode.getState().detach();
    const older = createFixture("streaming", { hold: true });
    Reflect.deleteProperty(older, "takesAttachmentsAlone");
    useCode.getState().attach(older);
    useCode.getState().open(older.focus);
    const olderSend = vi.spyOn(older, "send");
    expect(await useCode.getState().send("", [A])).toBeUndefined();
    expect(olderSend).not.toHaveBeenCalled();
    expect(useCode.getState().threads[older.focus ?? ""]?.sent ?? []).toEqual([]);
  });

  it("sends a plain message to a run exactly as before, with no attachments argument", async () => {
    const host = createFixture("streaming", { hold: true });
    useCode.getState().attach(host);
    useCode.getState().open(host.focus);
    const send = vi.spyOn(host, "send");
    await useCode.getState().send("just words", []);
    // no attachments argument (it is the fourth), and the id the words go under is the fifth
    expect(send.mock.calls[0]?.[3]).toBeUndefined();
    expect(useCode.getState().threads[host.focus ?? ""]?.sent[0]?.attachments).toBeUndefined();
  });

  it("goes to the session it was written in, even when another is open by the time the pictures are up", async () => {
    const host = createFixture("two", { hold: true });
    useCode.getState().attach(host);
    const runs = useCode.getState().snapshot.sessions.filter((x) => x.run !== undefined);
    const [first, second] = runs;
    if (!first || !second) throw new Error("two runs wanted");
    useCode.getState().open(second.key);
    await useCode.getState().send("for the first", [A], first.key);
    expect(host.attached).toEqual([{ key: first.key, ids: [A.id] }]);
    expect(useCode.getState().threads[first.key]?.sent[0]).toMatchObject({ text: "for the first", attachments: [A] });
    expect(useCode.getState().threads[second.key]?.sent ?? []).toEqual([]);
  });

  it("carries the ids to a session of the person's own", async () => {
    const host = createFixture("many", { hold: true });
    useCode.getState().attach(host);
    const own = useCode.getState().snapshot.sessions.find((x) => x.run === undefined && x.session !== undefined);
    if (!own) throw new Error("no session of the person's own");
    useCode.getState().open(own.key);
    expect((await useCode.getState().send("look", [A]))?.ok).toBe(true);
    expect(host.attached).toEqual([{ key: own.key, ids: [A.id] }]);
  });

  it("starts a session with the pictures that went with its first words, and none for a program that takes none", async () => {
    const host = createFixture("many", { hold: true });
    useCode.getState().attach(host);
    const hostId = useCode.getState().snapshot.hosts[0]?.id ?? "";
    const base = { hostId, folder: "~/Developer/app", text: "Look at these" };
    const made = await useCode.getState().start({ ...base, harness: "claude", attachments: [A.id] });
    expect(made.ok).toBe(true);
    expect(host.attached).toContainEqual({ key: expect.any(String), ids: [A.id] });
    const before = host.attached.length;
    expect(await useCode.getState().start({ ...base, harness: "codex", attachments: [A.id] })).toEqual({ ok: false, code: "unsupported", refused: true });
    expect(host.attached).toHaveLength(before);
  });
});

describe("a Remote send is never left sending", () => {
  const person: Session = {
    key: "00000000-0000-4000-8000-0000000000a1",
    hostId: "h1",
    run: undefined,
    session: "00000000-0000-4000-8000-0000000000a1",
    folder: "~/a",
    title: "Fix it",
    state: "waiting",
    at: 1,
    harness: "claude",
  };
  const run: Session = { ...person, key: "r0000000000000a1", run: "r0000000000000a1", session: undefined };
  type Sends = {
    readonly text: string;
    readonly key: string | undefined;
    readonly again: "send" | "check" | undefined;
    readonly run?: string | undefined;
    readonly session?: string | undefined;
  }[];
  /** A source whose words are answered as `answer` says, with the transcript it reads in `written`; every send and every check is kept in `sends`, and the computer is up unless `net.up` says not. */
  function source(
    which: Session,
    answer: (text: string, key: string | undefined, again: "send" | "check" | undefined) => Promise<Outcome>,
  ): {
    host: CodeSource;
    written: string[];
    sends: Sends;
    net: { up: boolean; listed: boolean; linked: boolean };
    go: (up: boolean) => void;
    came: (came: CameBack) => void;
  } {
    const written: string[] = ["you said: Hello"];
    const sends: Sends = [];
    const net = { up: true, listed: true, linked: true };
    const returns = new Set<(came: CameBack) => void>();
    const listeners = new Set<() => void>();
    const host: CodeSource = {
      kind: "live",
      snapshot: () => ({ ...EMPTY, loaded: true, sessions: net.listed ? [which] : [], hosts: [{ id: "h1", label: "Mac", online: net.up, harnesses: [] }] }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      cameBack: (listener) => {
        returns.add(listener);
        return () => returns.delete(listener);
      },
      welcomed: () => net.linked,
      refresh: async () => {},
      read: async (_s, after) => ({ lines: written.slice(after), cursor: written.length, state: "waiting", more: false }),
      readTail: async () => ({ lines: [...written], cursor: written.length, state: "waiting", more: false, first: 1, earlier: false }),
      send: (to, text, _c, _a, key, again) => {
        sends.push({ text, key, again, run: to.run, session: to.session });
        return answer(text, key, again);
      },
      start: async () => ({ ok: true }),
      interrupt: async () => ({ ok: true }),
      answer: async () => ({ ok: true }),
      file: async () => ({ ok: false, code: "not_found" }),
      models: async () => undefined,
      dispose: () => {},
    };
    return {
      host,
      written,
      sends,
      net,
      /** The computer goes away or comes back: the list changes (and tells), as the live source does. */
      go: (up: boolean) => {
        net.up = up;
        for (const l of [...listeners]) l();
      },
      came: (c) => [...returns].forEach((l) => l(c)),
    };
  }
  const rows = (key = person.key) => useCode.getState().threads[key]?.sent ?? [];
  const kind = (key = person.key) => rows(key)[0]?.state.kind;
  const open = async (host: CodeSource, which = person) => {
    useCode.getState().attach(host);
    useCode.getState().open(which.key);
    await vi.advanceTimersByTimeAsync(10);
  };
  const settle = () => vi.advanceTimersByTimeAsync(10);
  const checks = (sends: Sends) => sends.filter((send) => send.again === "check");

  it("is not sent at once, with the reason, when the connection refused it outright (a browser's companion): nothing is checked", async () => {
    const talk = source(person, async () => ({ ok: false, code: "device_required", refused: true }));
    await open(talk.host);
    await useCode.getState().send("Hello again");
    await settle();
    expect(kind()).toBe("not_sent");
    expect(useCode.getState().threads[person.key]?.problem).toMatchObject({ code: "device_required" });
    expect(talk.sends).toHaveLength(1);
  });

  it("leaves 'sending' with the answer: taken is delivered, refused is not sent, an answer that cannot say is checked and the check decides", async () => {
    let talk = source(person, async () => ({ ok: true }));
    await open(talk.host);
    await useCode.getState().send("one");
    expect(kind()).toBe("delivered");
    resetCode();
    useWords.getState().clear();
    talk = source(person, async () => ({ ok: false, code: "not_allowed", refused: true }));
    await open(talk.host);
    await useCode.getState().send("two");
    expect(kind()).toBe("not_sent");
    // no answer, and the computer has the words: delivered by the check, with one write
    resetCode();
    useWords.getState().clear();
    talk = source(person, async (_t, _k, again) => (again === "check" ? { ok: true } : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("three");
    await settle();
    expect(kind()).toBe("delivered");
    expect(talk.sends.map((send) => send.again)).toEqual([undefined, "check"]);
    expect(talk.sends[1]?.key).toBe(talk.sends[0]?.key);
    // no answer, and the computer has nothing under the key: not sent, never a "maybe"
    resetCode();
    useWords.getState().clear();
    talk = source(person, async (_t, _k, again) => (again === "check" ? { ok: false, code: "not_sent", refused: true } : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("four");
    await settle();
    expect(kind()).toBe("not_sent");
  });

  it("is delivered by the transcript's line when the words show up before the check answers: the bubble is that line", async () => {
    const talk = source(person, async (_t, _k, again) => (again === "check" ? new Promise<Outcome>(() => {}) : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("three");
    await settle();
    expect(kind()).toBe("checking");
    talk.written.push("you said: three");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rows()).toEqual([]);
  });

  it("keeps the row in doubt, kept, when its source goes while the answer is out: a swap leaves no row sending, and a late answer is not the row's", async () => {
    let answer: (outcome: Outcome) => void = () => {};
    const talk = source(run, () => new Promise<Outcome>((resolve) => (answer = resolve)));
    await open(talk.host, run);
    const sending = useCode.getState().send("five", undefined, run.key);
    expect(rows(run.key)[0]?.state.kind).toBe("sending");
    expect(useWords.getState().runs[run.key]?.sent[0]?.state.kind).toBe("sending");
    // another source is attached: this one's wait is over, and what is kept of the words is in doubt (checked when the computer is next reached), never sending
    useCode.getState().attach(source(run, async () => ({ ok: true })).host);
    expect(useWords.getState().runs[run.key]?.sent[0]?.state.kind).toBe("unknown");
    answer({ ok: true });
    await sending;
    expect(useWords.getState().runs[run.key]?.sent[0]?.state.kind).toBe("unknown");
    useWords.getState().clear();
  });

  it("Retry on words still being checked sends them again under the row's own key, once, and a check that proves they went turns the row to delivered", async () => {
    const talk = source(person, async (_t, _k, again) => (again === "check" ? new Promise<Outcome>(() => {}) : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("six");
    await settle();
    expect(kind()).toBe("checking");
    const first = talk.sends.find((s) => s.again === undefined)?.key;
    await useCode.getState().retry(rows()[0]?.id ?? "");
    await settle();
    const goes = talk.sends.filter((s) => s.again === undefined);
    expect(goes).toHaveLength(2);
    expect(goes[1]?.key).toBe(first);
  });

  it("a retried row has its own clock: its doubt counts from the Retry, so it says Not sent again five seconds later, not at once and not never", async () => {
    const talk = source(person, async (_t, _k, again) => (again === "check" ? new Promise<Outcome>(() => {}) : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("again please");
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    const retriedAt = Date.now();
    await useCode.getState().retry(rows()[0]?.id ?? "");
    await settle();
    const state = rows()[0]?.state;
    expect(state && "at" in state ? state.at : 0).toBeGreaterThanOrEqual(retriedAt);
  });

  it("a Retry and a check go to the session's CURRENT run, never the dead run id the row first went to", async () => {
    const live: Session = { ...person, run: "rOld0000000000001" };
    const talk = source(live, async (_t, _k, again) => (again === "check" ? { ok: false, code: "not_sent" } : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("to the old run");
    await settle();
    expect(talk.sends[0]?.run).toBe("rOld0000000000001");
    // the computer was rebuilt: the same session is now carried by a new run, and the list says so
    const before = talk.sends.length;
    Object.assign(live, { run: "rNew0000000000002" });
    talk.go(true);
    await settle();
    await useCode.getState().retry(rows()[0]?.id ?? "");
    await settle();
    const after = talk.sends.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((send) => send.run === "rNew0000000000002")).toBe(true);
  });

  it("Delete under Not sent takes the row away on this device", async () => {
    const talk = source(person, async (_t, _k, again) => (again === "check" ? new Promise<Outcome>(() => {}) : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("gone");
    await settle();
    expect(rows()).toHaveLength(1);
    useCode.getState().discard(rows()[0]?.id ?? "");
    expect(rows()).toHaveLength(0);
  });

  it("has no Delete for delivered words", async () => {
    const talk = source(person, async () => ({ ok: true }));
    await open(talk.host);
    await useCode.getState().send("kept");
    useCode.getState().discard(rows()[0]?.id ?? "");
    expect(rows()).toHaveLength(1);
  });

  it("makes a fresh key only from Retry on a definite Not sent, and sends it as a send of its own", async () => {
    let outcome: Outcome = { ok: false, code: "not_allowed", refused: true };
    const talk = source(person, async () => outcome);
    await open(talk.host);
    await useCode.getState().send("ten");
    expect(kind()).toBe("not_sent");
    outcome = { ok: true };
    await useCode.getState().retry(rows()[0]?.id ?? "");
    expect(talk.sends[1]?.key).not.toBe(talk.sends[0]?.key);
    expect(talk.sends[1]?.again).toBeUndefined();
    expect(kind()).toBe("delivered");
  });

  it("asks the check under the id of the send, and when the computer cannot tell it leaves the row to the person: Send again goes under the row's own key", async () => {
    const talk = source(person, async (_t, _k, again) =>
      again === "check" ? { ok: false, code: "failed", detail: "unconfirmed" } : { ok: false, code: "no_answer" },
    );
    await open(talk.host);
    await useCode.getState().send("eleven");
    await settle();
    const first = talk.sends[0]?.key;
    expect(talk.sends[1]).toMatchObject({ key: first, again: "check" });
    expect(kind()).toBe("manual");
    // it is never asked again by itself
    talk.came({ link: true });
    await settle();
    expect(checks(talk.sends)).toHaveLength(1);
    // the person looked and sends it again: an id of its own, and a plain send
    await useCode.getState().retry(rows()[0]?.id ?? "");
    // the same key, so a computer that did get the words answers from its record instead of writing them again
    expect(talk.sends[2]?.key).toBe(first);
    expect(talk.sends[2]?.again).toBeUndefined();
  });

  it("says under the composer what a check learned the words met, as a send's own refusal is said: the computer answered failed, and the row turns to not sent with the reason", async () => {
    const talk = source(person, async (_t, _k, again) =>
      again === "check" ? { ok: false, code: "not_allowed", detail: "running_elsewhere" } : { ok: false, code: "no_answer" },
    );
    await open(talk.host);
    await useCode.getState().send("Carry on");
    await settle();
    expect(checks(talk.sends)).toHaveLength(1);
    expect(kind()).toBe("not_sent");
    expect(useCode.getState().threads[person.key]?.problem).toMatchObject({ code: "not_allowed", detail: "running_elsewhere" });
  });

  it("tells a missing picture or file as the pictures' own when a check or a send found nothing, and leaves a not_found of words with none as it is", async () => {
    const photo: AttachmentRef = { id: "q".repeat(22), kind: "image", name: "q.webp", mime: "image/webp", size: 1200, w: 640, h: 480 };
    const problem = () => useCode.getState().threads[person.key]?.problem;
    // a check
    let talk = source(person, async (_t, _k, again) => (again === "check" ? { ok: false, code: "not_found" } : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("Look", [photo]);
    await settle();
    expect(kind()).toBe("not_sent");
    expect(problem()).toMatchObject({ code: "not_found", detail: "attached" });
    // a send, with and without them
    resetCode();
    talk = source(person, async () => ({ ok: false, code: "not_found", refused: true }));
    await open(talk.host);
    await useCode.getState().send("Look", [photo]);
    expect(problem()).toMatchObject({ code: "not_found", detail: "attached" });
    await useCode.getState().send("Look again");
    expect(problem()?.code).toBe("not_found");
    expect(problem()?.detail).toBeUndefined();
  });

  it("sends an older computer's words again once under the same key inside nine minutes, and leaves it to the person after", async () => {
    const talk = source(person, async (_t, _k, again) =>
      again === "check" ? { ok: false, code: "unsupported", refused: true } : { ok: false, code: "no_answer" },
    );
    await open(talk.host);
    await useCode.getState().send("twelve");
    await settle();
    expect(kind()).toBe("manual");
    // one resend, under the key of the first try: the computer answers a repeat of the call from its results, so the words run once
    const goes = talk.sends.filter((send) => send.again === undefined);
    expect(goes).toHaveLength(2);
    expect(goes[1]?.key).toBe(goes[0]?.key);
    expect(rows()[0]?.state).toMatchObject({ kind: "manual" });
    expect(rows()[0]?.state).not.toHaveProperty("late");
  });

  it("does not send an older computer's words again past nine minutes of the try: 'Not sure this went. Send again?'", async () => {
    const talk: ReturnType<typeof source> = source(person, async (_t, _k, again) => {
      if (again === "check") return { ok: false, code: "unsupported", refused: true };
      talk.go(false);
      return { ok: false, code: "no_answer" };
    });
    await open(talk.host);
    await useCode.getState().send("fourteen");
    await settle();
    expect(kind()).toBe("unknown");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    talk.go(true);
    talk.came({ host: "h1" });
    await settle();
    expect(talk.sends.filter((send) => send.again === undefined)).toHaveLength(1);
    expect(rows()[0]?.state).toMatchObject({ kind: "manual", late: true });
  });

  it("sends words that certainly never left at any age, once the computer is back", async () => {
    const talk = source(person, async () => ({ ok: true }));
    await open(talk.host);
    talk.go(false);
    await settle();
    await useCode.getState().send("old");
    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends.map((x) => x.text)).toEqual(["old"]);
    expect(rows().map((m) => m.state.kind)).toEqual(["delivered"]);
  });

  it("caps the outbox at twenty: the oldest of more become Not sent and are never sent", async () => {
    const talk = source(person, async () => ({ ok: true }));
    await open(talk.host);
    talk.go(false);
    await settle();
    for (let i = 0; i < 22; i++) await useCode.getState().send(`m${i}`);
    expect(rows().filter((m) => m.state.kind === "queued")).toHaveLength(20);
    expect(
      rows()
        .slice(0, 2)
        .map((m) => m.state.kind),
    ).toEqual(["not_sent", "not_sent"]);
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(talk.sends).toHaveLength(20);
    expect(talk.sends[0]?.text).toBe("m2");
  });

  it("gives up words that waited seven days for the computer", async () => {
    const talk = source(person, async () => ({ ok: true }));
    await open(talk.host);
    talk.go(false);
    await settle();
    await useCode.getState().send("stale");
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60_000);
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends).toHaveLength(0);
    expect(rows()[0]?.state.kind).toBe("not_sent");
  });

  it("waits for the computer when it was away at the answer, and checks once when it comes back, never sending the words", async () => {
    // the computer is there when the words go and gone when the answer should come: the words may have gone
    const talk: ReturnType<typeof source> = source(person, async (_t, _k, again) => {
      if (again === "check") return { ok: true };
      talk.go(false);
      return { ok: false, code: "no_answer" };
    });
    await open(talk.host);
    await useCode.getState().send("thirteen");
    await settle();
    expect(kind()).toBe("unknown");
    expect(talk.sends).toHaveLength(1);
    // another computer, and the same computer while it is still away: no check
    talk.came({ host: "h2" });
    talk.came({ host: "h1" });
    await settle();
    expect(talk.sends).toHaveLength(1);
    // it comes back: exactly one check, under the id, and it says it has them
    talk.go(true);
    talk.came({ host: "h1" });
    await settle();
    expect(talk.sends.slice(1)).toMatchObject([{ key: talk.sends[0]?.key, again: "check" }]);
    expect(kind()).toBe("delivered");
    talk.came({ host: "h1" });
    await settle();
    expect(talk.sends).toHaveLength(2);
  });

  it("asks no check while the connection to Sylo is closed, whatever the last list said of the computer, and checks once when it is welcomed again", async () => {
    const talk: ReturnType<typeof source> = source(person, async (_t, _k, again) => {
      if (again === "check") return { ok: true };
      talk.go(false);
      return { ok: false, code: "no_answer" };
    });
    await open(talk.host);
    await useCode.getState().send("fifteen");
    await settle();
    expect(kind()).toBe("unknown");
    // the list still says the computer is on (it was, at the last list), but the connection is closed: the ticks and the return of the computer ask nothing
    talk.net.linked = false;
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(checks(talk.sends)).toHaveLength(0);
    // in doubt for good measure: the person is offered "Not sure this went", and the return of the link still settles it
    expect(kind()).toBe("manual");
    talk.net.linked = true;
    talk.came({ link: true });
    await settle();
    expect(checks(talk.sends)).toHaveLength(1);
    expect(kind()).toBe("delivered");
  });

  it("checks again on the ticks when a check was lost with the computer up, and the answer that comes settles the row", async () => {
    let lost = true;
    const talk = source(person, async (_t, _k, again) =>
      again === "check"
        ? lost
          ? { ok: false, code: "busy", refused: true }
          : { ok: false, code: "not_sent", refused: true }
        : { ok: false, code: "no_answer" },
    );
    await open(talk.host);
    await useCode.getState().send("fourteen");
    await settle();
    // the check was lost with the computer up: nothing was learned, so the row is in doubt again, and the next tick asks again with no return to wake it
    expect(kind()).toBe("unknown");
    lost = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checks(talk.sends)).toHaveLength(2);
    expect(kind()).toBe("not_sent");
    // and Not sent is retried under a key of its own
    await useCode.getState().retry(rows()[0]?.id ?? "");
    expect(talk.sends.at(-1)?.key).not.toBe(talk.sends[0]?.key);
  });

  it("a check lost every time with the computer up is asked a few times and then the person is asked to look", async () => {
    const talk = source(person, async (_t, _k, again) => (again === "check" ? { ok: false, code: "busy", refused: true } : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("fourteen");
    await settle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(kind()).toBe("manual");
    // handed over after the doubt bound, the row is still asked about, but only every PROBE_MS: never a loop
    const asked = checks(talk.sends).length;
    expect(asked).toBeLessThanOrEqual(LOST_CHECKS + Math.ceil((10 * 60_000) / PROBE_MS) + 1);
    // a return of the link asks once more
    talk.came({ link: true });
    await settle();
    expect(checks(talk.sends).length).toBeLessThanOrEqual(asked + 1);
  });

  it("a send from a thread the list does not name while its computer is off still makes its row, where the thread's own words were going", async () => {
    const talk = source(person, async () => ({ ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("first");
    await settle();
    expect(rows()).toHaveLength(1);
    // the computer goes off and the list no longer names the session: the thread stays, and a send is still taken, as a row that waits for the computer
    talk.net.listed = false;
    talk.go(false);
    await settle();
    await useCode.getState().send("second");
    await settle();
    expect(rows()).toHaveLength(2);
    expect(rows()[1]?.to).toMatchObject({ host: "h1" });
  });

  it("a row whose checks never reach the computer is handed over after the doubt bound, and a later check that proves delivery turns it to delivered", async () => {
    let answered = false;
    const talk = source(person, async (_t, _k, again) => (again === "check" && answered ? { ok: true } : { ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("stuck");
    await settle();
    // checks are refused offline: the no-count loop of old
    talk.net.linked = false;
    await vi.advanceTimersByTimeAsync(DOUBT_MS + 40_000);
    expect(kind()).toBe("manual");
    answered = true;
    talk.net.linked = true;
    talk.came({ link: true });
    await settle();
    expect(kind()).toBe("delivered");
    expect(talk.sends.filter((s) => s.again !== "check")).toHaveLength(1);
  });

  it("Send again on a row in doubt goes under the row's own key, and Retry on a Not sent row takes a key of its own", async () => {
    const talk = source(person, async () => ({ ok: false, code: "no_answer" }));
    await open(talk.host);
    await useCode.getState().send("same words");
    await settle();
    talk.net.linked = false;
    await vi.advanceTimersByTimeAsync(DOUBT_MS + 40_000);
    expect(kind()).toBe("manual");
    const first = talk.sends.find((s) => s.again === undefined)?.key;
    await useCode.getState().retry(rows()[0]?.id ?? "");
    await settle();
    const goes = talk.sends.filter((s) => s.again === undefined);
    expect(goes.length).toBeGreaterThan(1);
    expect(goes.at(-1)?.key).toBe(first);
  });

  it("does not check past the time the computer keeps an id: nothing is asked, and the person is asked to look", async () => {
    const talk: ReturnType<typeof source> = source(person, async () => {
      talk.go(false);
      return { ok: false, code: "no_answer" };
    });
    await open(talk.host);
    await useCode.getState().send("seven");
    await settle();
    expect(kind()).toBe("unknown");
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    talk.go(true);
    talk.came({ host: "h1" });
    await settle();
    // the first try is old: the computer no longer holds its id, and a new one could deliver the words twice
    expect(checks(talk.sends)).toHaveLength(0);
    expect(kind()).toBe("manual");
  });

  it("keeps words written while the computer is away in an outbox that asks nothing, and sends them oldest first, one at a time, each under its own key, when it is back", async () => {
    let release: (() => void) | undefined;
    const talk = source(person, (text) => {
      if (text !== "first") return Promise.resolve({ ok: true });
      return new Promise<Outcome>((resolve) => {
        release = () => resolve({ ok: true });
      });
    });
    await open(talk.host);
    talk.go(false);
    await settle();
    await useCode.getState().send("first");
    await useCode.getState().send("second");
    await settle();
    expect(rows().map((m) => [m.text, m.state.kind])).toEqual([
      ["first", "queued"],
      ["second", "queued"],
    ]);
    expect(talk.sends).toHaveLength(0);
    expect(useCode.getState().threads[person.key]?.problem).toBeUndefined();
    // back: the first goes, and the second waits behind it until the first is taken
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends.map((x) => x.text)).toEqual(["first"]);
    expect(rows().map((m) => m.state.kind)).toEqual(["sending", "queued"]);
    release?.();
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends.map((x) => [x.text, x.again])).toEqual([
      ["first", undefined],
      ["second", undefined],
    ]);
    expect(new Set(talk.sends.map((x) => x.key)).size).toBe(2);
    expect(rows().map((m) => m.state.kind)).toEqual(["delivered", "delivered"]);
    // coming back again sends nothing twice
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends).toHaveLength(2);
  });

  it("puts words that meet the connection down again back in the outbox with the rest behind them, and sends them under the same key later", async () => {
    let refuse = true;
    const talk = source(person, async () => (refuse ? { ok: false, code: "no_answer", refused: true } : { ok: true }));
    await open(talk.host);
    talk.go(false);
    await settle();
    await useCode.getState().send("first");
    await useCode.getState().send("second");
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    // the link was not there after all: only the first was asked, and both wait
    expect(talk.sends.map((x) => x.text)).toEqual(["first"]);
    expect(rows().map((m) => m.state.kind)).toEqual(["queued", "queued"]);
    refuse = false;
    talk.came({ link: true });
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends.map((x) => x.text)).toEqual(["first", "first", "second"]);
    expect(talk.sends[1]?.key).toBe(talk.sends[0]?.key);
    expect(rows().map((m) => m.state.kind)).toEqual(["delivered", "delivered"]);
  });

  it("puts words written behind queued ones in the outbox even when the computer is back, so the order holds", async () => {
    const talk = source(person, async () => ({ ok: true }));
    await open(talk.host);
    talk.go(false);
    await settle();
    await useCode.getState().send("first");
    // the computer is listed up again, and "second" is written before the outbox has gone: it goes behind "first", not past it
    talk.go(true);
    await useCode.getState().send("second");
    // the listing alone wakes the outbox now: "second" is never ahead of "first"
    expect(talk.sends.map((x) => x.text)[0]).not.toBe("second");
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(talk.sends.map((x) => x.text)).toEqual(["first", "second"]);
  });

  it("holds words behind an earlier row still in doubt: B never goes before A, which is checked and sent again first", async () => {
    let calls = 0;
    const talk: ReturnType<typeof source> = source(person, async (text, _k, again) => {
      if (again === "check") {
        // the edge's line is slow: B's turn would come first if nothing held it
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { ok: false, code: "unsupported", refused: true };
      }
      calls += 1;
      if (calls === 1) {
        talk.go(false);
        return { ok: false, code: "no_answer" };
      }
      return { ok: true };
    });
    await open(talk.host);
    await useCode.getState().send("A");
    await settle();
    expect(rows().map((m) => m.state.kind)).toEqual(["unknown"]);
    await useCode.getState().send("B");
    expect(rows().map((m) => m.state.kind)).toEqual(["unknown", "queued"]);
    talk.go(true);
    talk.came({ host: "h1" });
    await vi.advanceTimersByTimeAsync(3000);
    const plain = talk.sends.filter((x) => x.again === undefined).map((x) => x.text);
    expect(plain).toEqual(["A", "A", "B"]);
    expect(rows().map((m) => m.state.kind)).toEqual(["delivered", "delivered"]);
  });
});

describe("sessions seen running in another program", () => {
  const person = {
    key: "elsewhere-1",
    hostId: "mac",
    run: undefined,
    session: "elsewhere-1",
    folder: "~/work",
    title: "Tidy up",
    state: "waiting",
    at: 1,
    harness: "claude",
  } as Session;
  const hosting = (list: () => Session[]): CodeSource => {
    const listeners = new Set<() => void>();
    const source = createFixture("finished", { hold: true });
    source.snapshot = () => ({ ...EMPTY, loaded: true, sessions: list() });
    source.subscribe = (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    };
    return Object.assign(source, { push: () => listeners.forEach((l) => l()) });
  };

  it("keeps the record per session in the store, shows it after the mark is gone, and forgets it when the person carries on", () => {
    let list: Session[] = [{ ...person, elsewhere: { program: "terminal" } }];
    const source = hosting(() => list) as CodeSource & { push: () => void };
    useCode.getState().attach(source);
    expect(useCode.getState().elsewhere).toEqual({ [person.key]: { program: "terminal" } });
    list = [person];
    source.push();
    expect(useCode.getState().elsewhere).toEqual({ [person.key]: { program: "terminal" } });
    useCode.getState().carryOn(person.key);
    expect(useCode.getState().elsewhere).toEqual({});
  });

  it("names a session only when the computer's own list names that very session", () => {
    const running = { ...person, elsewhere: { program: "terminal" as const } };
    const other = { ...person, key: "other", session: "other" };
    const host = { id: "mac", label: "Mac", online: true, harnesses: [] } as unknown as Host;
    const snap = { ...EMPTY, loaded: true, hosts: [host], sessions: [running, other] };
    expect(listNames(snap, running)).toBe(true);
    expect(listNames(snap, { ...running })).toBe(false);
    expect(listNames({ ...snap, unavailable: true }, running)).toBe(false);
    expect(listNames({ ...snap, loaded: false }, running)).toBe(false);
    expect(listNames({ ...snap, hosts: [{ ...host, online: false }] }, running)).toBe(false);
    expect(listNames({ ...snap, hosts: [{ ...host, away: "no_answer" }] }, running)).toBe(false);
    expect(listNames(shownSnapshot({ ...EMPTY }, { v: 2, at: Date.now(), hosts: [], sessions: [running] } as never), running)).toBe(false);
  });

  it("drops the record of a session the list no longer names, and of every session when the source goes", () => {
    let list: Session[] = [{ ...person, elsewhere: { program: "ide" } }];
    const source = hosting(() => list) as CodeSource & { push: () => void };
    useCode.getState().attach(source);
    list = [];
    source.push();
    expect(useCode.getState().elsewhere).toEqual({});
    list = [{ ...person, elsewhere: {} }];
    source.push();
    expect(useCode.getState().elsewhere).toEqual({ [person.key]: {} });
    useCode.getState().detach();
    expect(useCode.getState().elsewhere).toEqual({});
  });
});
