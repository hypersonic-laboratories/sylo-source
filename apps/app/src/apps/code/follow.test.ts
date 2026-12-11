// A followed thread (capability `remote_follow`) is read when the computer tells it moved, and once a minute to keep the follow alive; and a session the cache
// knows is read at once, without waiting for the list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { THREAD_FOLLOW_MS, THREAD_IDLE_MS, THREAD_POLL_MS, threadDelay } from "./cadence";
import { useKept } from "./kept";
import type { Session } from "./model";
import { refusalWords } from "./model";
import type { CodeSource, Moved, ReadAnswer, ReadResult, Snapshot } from "./source";
import { EMPTY } from "./source";
import { forgetStartKey, OFFLINE_NOTE_AFTER_MS, resetCode, setForeground, useCode } from "./store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const listed = (hostId: string, key = SESSION): Session => ({
  key,
  hostId,
  run: undefined,
  session: key,
  folder: "~/a",
  title: "Fix it",
  state: "working",
  at: 1,
  harness: "claude",
});

interface Calls {
  readonly read: { readonly host: string; readonly after: number; readonly follow: true | undefined }[];
  readonly tail: { readonly host: string; readonly follow: true | undefined }[];
}

/** A live host that holds its list until told, answers `last` reads with `follows` as it is set to, and tells when a session moved. */
function host(opts: { readonly follows?: boolean; readonly takes?: boolean; readonly list?: Session[] | "held" } = {}) {
  const calls: Calls = { read: [], tail: [] };
  const written: string[] = ["says: one", "says: two"];
  let sessions: readonly Session[] = opts.list === "held" || opts.list === undefined ? [] : opts.list;
  let loaded = opts.list !== "held" && opts.list !== undefined;
  let follows = opts.follows ?? true;
  let answer: ((cursor: number) => ReadAnswer | Promise<ReadAnswer>) | undefined;
  const listeners = new Set<() => void>();
  const movers = new Set<(moved: Moved) => void>();
  const snap = (): Snapshot => ({ ...EMPTY, sessions, loaded });
  let current = snap();
  const emit = () => {
    current = snap();
    for (const l of listeners) l();
  };
  const result = (cursor: number): ReadResult => ({
    lines: written.slice(cursor),
    cursor: written.length,
    state: "waiting",
    more: false,
    ...(follows ? { follows: true as const } : {}),
  });
  const source: CodeSource = {
    kind: "live",
    snapshot: () => current,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    refresh: () => Promise.resolve(),
    models: () => Promise.resolve(undefined),
    ...(opts.takes === false ? {} : { takesFollow: () => true }),
    moved: (l) => {
      movers.add(l);
      return () => movers.delete(l);
    },
    read: (s, after, follow) => {
      calls.read.push({ host: s.hostId, after, follow });
      return Promise.resolve(answer?.(after) ?? result(after));
    },
    readTail: (s, _place, follow) => {
      calls.tail.push({ host: s.hostId, follow });
      return Promise.resolve(answer?.(0) ?? { ...result(0), first: 1, earlier: false });
    },
    send: () => Promise.resolve({ ok: true }),
    start: () => Promise.resolve({ ok: true }),
    interrupt: () => Promise.resolve({ ok: true }),
    answer: () => Promise.resolve({ ok: true }),
    file: () => Promise.resolve({ ok: false, code: "not_found" }),
    dispose: () => {},
  };
  return {
    source,
    calls,
    written,
    reads: () => calls.read.length + calls.tail.length,
    tell: (moved: Moved) => {
      for (const l of [...movers]) l(moved);
    },
    poke: emit,
    list: (next: Session[]) => {
      sessions = next;
      loaded = true;
      emit();
    },
    setFollows: (value: boolean) => {
      follows = value;
    },
    answerWith: (next: typeof answer) => {
      answer = next;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  forgetStartKey();
  useKept.getState().reset();
  setForeground(undefined);
  vi.useRealTimers();
});

const thread = () => useCode.getState().threads[SESSION];
async function openFollowed(h: ReturnType<typeof host>) {
  useCode.getState().attach(h.source);
  useCode.getState().open(SESSION);
  await vi.advanceTimersByTimeAsync(20);
}

describe("a followed thread", () => {
  it("says it is the host's to tell: no timer of 2, 10 or 30 seconds, one keep-alive read a minute", () => {
    expect(threadDelay({ state: "working", quiet: 0, moving: true, follows: true })).toBe(THREAD_FOLLOW_MS);
    expect(threadDelay({ state: "waiting", quiet: 9, moving: false, follows: true })).toBe(THREAD_FOLLOW_MS);
    expect(threadDelay({ state: "working", quiet: 0, moving: false, follows: false })).toBe(THREAD_POLL_MS);
    expect(threadDelay({ state: "waiting", quiet: 0, moving: false })).toBe(THREAD_IDLE_MS);
  });

  it("asks to follow in its reads, and makes at most one read and no change to the store in 60 s of a quiet open thread", async () => {
    const h = host({ list: [listed("h1")] });
    await openFollowed(h);
    expect(h.calls.tail).toEqual([{ host: "h1", follow: true }]);
    expect(thread()?.loaded).toBe(true);
    const changes = vi.fn();
    const off = useCode.subscribe(changes);
    const before = h.reads();
    await vi.advanceTimersByTimeAsync(THREAD_FOLLOW_MS - 1000);
    expect(h.reads() - before).toBe(0);
    await vi.advanceTimersByTimeAsync(1000 + 20);
    expect(h.reads() - before).toBe(1);
    expect(h.calls.read.at(-1)).toMatchObject({ follow: true });
    expect(changes).not.toHaveBeenCalled();
    off();
  });

  it("is read once for one remote_moved, with what came", async () => {
    const h = host({ list: [listed("h1")] });
    await openFollowed(h);
    const before = h.reads();
    h.written.push("says: three");
    h.tell({ hostId: "h1", session: SESSION });
    await vi.advanceTimersByTimeAsync(20);
    expect(h.reads() - before).toBe(1);
    expect(thread()?.lines).toContain("says: three");
  });

  it("is read once more, not three times, when three come during a read", async () => {
    const h = host({ list: [listed("h1")] });
    await openFollowed(h);
    const before = h.reads();
    let release: (() => void) | undefined;
    h.answerWith(
      (cursor) => new Promise<ReadAnswer>((resolve) => (release = () => resolve({ lines: [], cursor, state: "waiting", more: false, follows: true }))),
    );
    h.tell({ hostId: "h1", session: SESSION });
    await vi.advanceTimersByTimeAsync(5);
    h.tell({ hostId: "h1", session: SESSION });
    h.tell({ hostId: "h1", session: SESSION });
    h.tell({ hostId: "h1", session: SESSION });
    await vi.advanceTimersByTimeAsync(5);
    expect(h.reads() - before).toBe(1);
    release?.();
    await vi.advanceTimersByTimeAsync(5);
    expect(h.reads() - before).toBe(2);
    release?.();
    await vi.advanceTimersByTimeAsync(20);
    expect(h.reads() - before).toBe(2);
  });

  it("does nothing for a session that is not open, nor for the same id on another computer", async () => {
    const h = host({ list: [listed("h1")] });
    await openFollowed(h);
    const before = h.reads();
    h.tell({ hostId: "h1", session: OTHER });
    h.tell({ hostId: "h2", session: SESSION });
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(before);
  });

  it("is not read for a move while the app is behind", async () => {
    const h = host({ list: [listed("h1")] });
    setForeground({ active: () => false, onActive: () => () => {} });
    await openFollowed(h);
    const before = h.reads();
    h.tell({ hostId: "h1", session: SESSION });
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(before);
  });

  it("goes back to the timers when a read says it is no longer followed, or is refused", async () => {
    const h = host({ list: [listed("h1")] });
    await openFollowed(h);
    // followed: ten seconds of nothing
    const before = h.reads();
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS + 100);
    expect(h.reads()).toBe(before);
    // the next move's read says it is not followed: the working session is read every two seconds again
    h.setFollows(false);
    h.tell({ hostId: "h1", session: SESSION });
    await vi.advanceTimersByTimeAsync(20);
    const afterMove = h.reads();
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 2 + 100);
    expect(h.reads() - afterMove).toBeGreaterThanOrEqual(2);
  });

  it("is the old cadence without the capability: no follow asked, the same reads on the same timers", async () => {
    const h = host({ list: [listed("h1")], takes: false, follows: false });
    await openFollowed(h);
    expect(h.calls.tail).toEqual([{ host: "h1", follow: undefined }]);
    const before = h.reads();
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 3 + 100);
    expect(h.reads() - before).toBe(3);
    expect(h.calls.read.every((c) => c.follow === undefined)).toBe(true);
  });

  it("is the old cadence on a connection that takes the follow and an answer that does not say follows", async () => {
    const h = host({ list: [listed("h1")], follows: false });
    await openFollowed(h);
    const before = h.reads();
    await vi.advanceTimersByTimeAsync(THREAD_POLL_MS * 3 + 100);
    expect(h.reads() - before).toBe(3);
  });
});

describe("a session opened that the cache knows", () => {
  it("is read at once with the computer the cache names, before the list answers, and not again when the list agrees", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    expect(h.calls.tail).toEqual([{ host: "h1", follow: true }]);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.reads()).toBe(1);
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(50);
    // one read for one open
    expect(h.reads()).toBe(1);
    expect(thread()).toMatchObject({ loaded: true, lines: ["says: one", "says: two"] });
  });

  it("is one read, not two, when the list comes while the read is on its way", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: one"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(5);
    release?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(1);
    expect(thread()?.lines).toEqual(["says: one"]);
  });

  it("is not read a second time by a change that is not the list while the first read is on its way", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: one"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    h.poke();
    h.poke();
    release?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(1);
  });

  it("waits for the list when the cache names no computer for it", async () => {
    const h = host({ list: "held" });
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.reads()).toBe(0);
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(1);
    expect(h.calls.tail[0]?.host).toBe("h1");
  });

  it("drops what the read painted when the list places the session on another computer, and reads it there", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    h.answerWith(() => ({ lines: ["says: from h1"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false }));
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(thread()?.lines).toEqual(["says: from h1"]);
    h.answerWith(undefined);
    h.list([listed("h2")]);
    // what h1's read painted is gone at once, before the read on h2 answers
    expect(thread()?.lines).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.calls.tail.map((c) => c.host)).toEqual(["h1", "h2"]);
    expect(thread()?.lines).toEqual(["says: one", "says: two"]);
  });

  it("drops an answer that comes after the list placed the session elsewhere", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: from h1"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    h.list([listed("h2")]);
    await vi.advanceTimersByTimeAsync(5);
    h.answerWith(undefined);
    const shown: (readonly string[] | undefined)[] = [];
    const off = useCode.subscribe((state) => shown.push(state.threads[SESSION]?.lines));
    release?.();
    await vi.advanceTimersByTimeAsync(50);
    off();
    // h1's lines were never put on screen after the list had put the session on h2
    expect(shown.some((lines) => lines?.includes("says: from h1"))).toBe(false);
    expect(thread()?.lines).toEqual(["says: one", "says: two"]);
    expect(h.calls.tail.map((c) => c.host)).toEqual(["h1", "h2"]);
  });

  it("shows only the lines of the computer the list names when the person left before the list and came back after it", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    h.answerWith(() => ({ lines: ["says: from h1"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false }));
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(thread()?.lines).toEqual(["says: from h1"]);
    // the person goes back before the list comes; the list puts the session on h2; the person opens it again
    useCode.getState().open(undefined);
    h.answerWith(undefined);
    h.list([listed("h2")]);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(50);
    expect(thread()?.lines).toEqual(["says: one", "says: two"]);
    expect(h.calls.tail.map((c) => c.host)).toEqual(["h1", "h2"]);
    expect(h.calls.read).toEqual([]);
  });

  it("ends with the lines of the computer the list names last when the list flips h1, h2, h1 while the first read is on its way", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: from h1"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    h.answerWith((cursor) => ({
      lines: [cursor === 0 ? "says: from other" : "says: more"],
      cursor: 1,
      first: 1,
      earlier: false,
      state: "waiting",
      more: false,
    }));
    h.list([listed("h2")]);
    await vi.advanceTimersByTimeAsync(5);
    release?.();
    await vi.advanceTimersByTimeAsync(20);
    h.answerWith(() => ({ lines: ["says: h1 again"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false }));
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.calls.tail.map((c) => c.host)).toEqual(["h1", "h2", "h1"]);
    expect(thread()?.lines).toEqual(["says: h1 again"]);
  });

  it("is read on the list when the first read was refused, even if the list agrees with the computer", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    h.answerWith(() => ({ ok: false, code: "offline" }));
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(thread()?.refusal).toMatchObject({ code: "offline" });
    h.answerWith(undefined);
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(2);
    expect(thread()?.lines).toEqual(["says: one", "says: two"]);
  });

  it("is read on the list when a later read before it was refused, though the first one landed", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held", follows: false });
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(thread()?.loaded).toBe(true);
    h.answerWith(() => ({ ok: false, code: "offline" }));
    // a thread with lines says a computer is gone only once it has been for OFFLINE_NOTE_AFTER_MS
    await vi.advanceTimersByTimeAsync(THREAD_IDLE_MS);
    expect(thread()?.refusal).toBeUndefined();
    await vi.advanceTimersByTimeAsync(OFFLINE_NOTE_AFTER_MS + 3000);
    expect(thread()?.refusal).toMatchObject({ code: "offline" });
    const before = h.reads();
    h.answerWith(undefined);
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads() - before).toBe(1);
    expect(thread()?.refusal).toBeUndefined();
  });

  it("reads a second thread opened while the first one's read is on its way as soon as that read ends", async () => {
    useKept.getState().note(SESSION, "h1");
    useKept.getState().note(OTHER, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: a"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    useCode.getState().open(OTHER);
    await vi.advanceTimersByTimeAsync(5);
    h.answerWith(undefined);
    release?.();
    await vi.advanceTimersByTimeAsync(20);
    expect(h.calls.tail.length).toBe(2);
    h.list([listed("h1"), listed("h1", OTHER)]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(2);
    expect(useCode.getState().threads[OTHER]?.loaded).toBe(true);
  });

  it("reads a second thread, not kept, that the list places while the first one's read to the same computer is still on its way", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: a"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    useCode.getState().open(OTHER);
    h.list([listed("h1"), listed("h1", OTHER)]);
    await vi.advanceTimersByTimeAsync(5);
    h.answerWith(undefined);
    release?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(useCode.getState().threads[OTHER]?.loaded).toBe(true);
  });

  it("reads a reopened thread on the list when the source was swapped while the first read was on its way", async () => {
    useKept.getState().note(SESSION, "h1");
    const first = host({ list: "held" });
    let release: (() => void) | undefined;
    first.answerWith(() => new Promise<ReadAnswer>((resolve) => (release = () => resolve({ ok: false, code: "no_answer" }))));
    first.source.dispose = () => release?.();
    useCode.getState().attach(first.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    // the source is swapped, the thread opened and the list answered, all before the old read has been heard of again
    const second = host({ list: "held" });
    useCode.getState().attach(second.source);
    useCode.getState().open(SESSION);
    second.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(100);
    expect(second.reads()).toBe(1);
    expect(useCode.getState().threads[SESSION]?.loaded).toBe(true);
  });

  it("clears the lines at the list when the list names another computer while a read to the old one is on its way", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(thread()?.lines.length).toBeGreaterThan(0);
    let release: (() => void) | undefined;
    h.answerWith(() => new Promise<ReadAnswer>((resolve) => (release = () => resolve({ lines: ["says: late"], cursor: 3, state: "waiting", more: false }))));
    h.tell({ hostId: "h1", session: SESSION });
    await vi.advanceTimersByTimeAsync(5);
    h.list([listed("h2")]);
    // at the list, before any read answers
    expect(thread()?.lines).toEqual([]);
    h.answerWith(undefined);
    release?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(thread()?.lines).toEqual(["says: one", "says: two"]);
  });

  it("clears the lines at the list when the list names another computer and does not read the session there", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(thread()?.lines.length).toBeGreaterThan(0);
    h.list([{ ...listed("h2"), readable: false }]);
    await vi.advanceTimersByTimeAsync(50);
    expect(thread()?.lines).toEqual([]);
  });

  it("is read for a move told while the first read is on its way, as one read after it", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    let release: (() => void) | undefined;
    h.answerWith(
      () =>
        new Promise<ReadAnswer>(
          (resolve) => (release = () => resolve({ lines: ["says: one"], cursor: 1, first: 1, earlier: false, state: "waiting", more: false, follows: true })),
        ),
    );
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(5);
    h.tell({ hostId: "h1", session: SESSION });
    h.tell({ hostId: "h1", session: SESSION });
    h.answerWith(undefined);
    release?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(2);
  });

  it("is not read again by a change that is not the list, after the first read has answered and before the list comes", async () => {
    useKept.getState().note(SESSION, "h1");
    const h = host({ list: "held" });
    useCode.getState().attach(h.source);
    useCode.getState().open(SESSION);
    await vi.advanceTimersByTimeAsync(20);
    expect(h.reads()).toBe(1);
    h.poke();
    h.poke();
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(1);
    h.list([listed("h1")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(h.reads()).toBe(1);
  });
});

describe("words the host would not take", () => {
  it("draw the host's reason, never 'That didn't go through'", async () => {
    const h = host({ list: [listed("h1")] });
    h.source.send = () => Promise.resolve({ ok: false, code: "not_allowed", detail: "unguarded", refused: true });
    await openFollowed(h);
    await useCode.getState().send("Run the linter too");
    const problem = thread()?.problem;
    expect(thread()?.sent[0]).toMatchObject({ state: { kind: "not_sent" } });
    expect(problem).toMatchObject({ code: "not_allowed", detail: "unguarded" });
    const words = refusalWords(problem?.code ?? "", problem?.detail, "Studio", "Claude Code");
    expect(words).toMatch(/uses a folder Sylo can.t change on/);
    expect(words).not.toMatch(/didn.t go through/);
    // the thread draws exactly these words, from the detail the host gave
    const src = readSource("./CodeComposer.tsx");
    expect(src).toContain("refusalWords(problemWords.code, problemWords.detail, hostName, program.label, refusalContext)");
  });

  it("draw 'That session has finished.' for a send to an ended session", async () => {
    const h = host({ list: [listed("h1")] });
    h.source.send = () => Promise.resolve({ ok: false, code: "not_allowed", detail: "ended", refused: true });
    await openFollowed(h);
    await useCode.getState().send("More");
    const problem = thread()?.problem;
    expect(refusalWords(problem?.code ?? "", problem?.detail, "Studio", "Claude Code")).toBe("That session has finished.");
  });
});

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
function readSource(path: string): string {
  return fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
}
