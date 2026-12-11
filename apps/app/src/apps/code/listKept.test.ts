// The list of sessions Remote last saw, kept in the app's sealed cache and drawn before any source is attached: what is kept, how it is bounded and checked on
// read, how it is forgotten, and what the store makes of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, readCached, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { setLocale } from "@/i18n";
import { createFixture } from "./fixture";
import { forgetKeptList, isKeptList, KEEP_HOSTS, KEEP_SESSIONS, type KeptList, keepList, LIST_KEEP_MS, LIST_SLOT, listToKeep, useListKept } from "./listKept";
import type { Host, Session } from "./model";
import { type CodeSource, EMPTY, type Snapshot } from "./source";
import { isKeptView, resetCode, shownSnapshot, useCode } from "./store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const NOW = 1_800_000_000_000;
const session = (key: string, at = NOW, over: Partial<Session> = {}): Session => ({
  key,
  hostId: "h1",
  run: undefined,
  session: key,
  folder: "~/work",
  title: `title ${key}`,
  state: "waiting",
  at,
  harness: "claude",
  ...over,
});
const host = (id = "h1", over: Partial<Host> = {}): Host => ({ id, label: "Bison", online: true, harnesses: [{ id: "claude" }], ...over });

function shelf(): CacheShelf {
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
  };
}
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

describe("what is kept of the list", () => {
  it("keeps the computers and the newest sessions of the last week, only in the shape it reads back", () => {
    const sessions = [session("old", NOW - LIST_KEEP_MS - 1), ...Array.from({ length: KEEP_SESSIONS + 10 }, (_, i) => session(`s${i}`, NOW - i * 1000))];
    const kept = listToKeep({ hosts: Array.from({ length: KEEP_HOSTS + 3 }, (_, i) => host(`h${i}`)), sessions }, NOW);
    expect(kept.sessions).toHaveLength(KEEP_SESSIONS);
    expect(kept.sessions[0]?.key).toBe("s0");
    expect(kept.sessions.map((s) => s.key)).not.toContain("old");
    expect(kept.hosts).toHaveLength(KEEP_HOSTS);
    expect(isKeptList(JSON.parse(JSON.stringify(kept)))).toBe(true);
  });

  it("keeps a computer with no name of its own with no name, never the fallback word in the language shown at the time", () => {
    const kept = listToKeep({ hosts: [host("h1"), host("h2", { label: "Your Mac", unnamed: true })], sessions: [] }, NOW);
    expect(kept.hosts.map((h) => h.label)).toEqual(["Bison", ""]);
    expect(isKeptList(JSON.parse(JSON.stringify(kept)))).toBe(true);
  });

  it("cuts a long title and folder, and leaves out what a list does not carry", () => {
    const kept = listToKeep({ hosts: [host()], sessions: [session("a", NOW, { title: "t".repeat(2000), folder: "f".repeat(2000) })] }, NOW);
    expect(kept.sessions[0]?.title).toHaveLength(300);
    expect(kept.sessions[0]?.folder).toHaveLength(300);
    expect(isKeptList(kept)).toBe(true);
  });

  it("reads only a list of the shape it wrote", () => {
    const good: KeptList = { v: 2, at: NOW, hosts: [host()], sessions: [session("a"), session("r1", NOW, { run: "r1", session: undefined })] };
    expect(isKeptList(good)).toBe(true);
    const bad: unknown[] = [
      null,
      [],
      "x",
      { ...good, v: 1 },
      { ...good, at: "now" },
      { ...good, hosts: "none" },
      { ...good, hosts: [{ ...host(), online: "yes" }] },
      { ...good, hosts: [{ ...host(), harnesses: [{ id: "gemini" }] }] },
      { ...good, hosts: Array.from({ length: KEEP_HOSTS + 1 }, (_, i) => host(`h${i}`)) },
      { ...good, sessions: [{ ...session("a"), state: "sleeping" }] },
      { ...good, sessions: [{ ...session("a"), harness: "emacs" }] },
      { ...good, sessions: [{ ...session("a"), key: "other" }] },
      { ...good, sessions: [{ ...session("a"), title: 5 }] },
      { ...good, sessions: [{ ...session("a"), title: "x".repeat(301) }] },
      { ...good, sessions: [{ ...session("a"), access: "root" }] },
      { ...good, sessions: Array.from({ length: KEEP_SESSIONS + 1 }, (_, i) => session(`s${i}`)) },
    ];
    for (const value of bad) expect(isKeptList(value), JSON.stringify(value)?.slice(0, 80)).toBe(false);
  });
});

describe("kept in the cache", () => {
  let stop: () => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useListKept.getState().clear();
  });
  afterEach(() => {
    stop();
    resetCode();
    closeCache({ wipe: true });
    useListKept.getState().clear();
    vi.useRealTimers();
  });

  it("brings the list back after a restart, and a change is written a moment after", () => {
    const given = shelf();
    openCache(sealer, given);
    stop = keepList();
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a"), session("b", NOW - 5)] });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    expect(readCached(LIST_SLOT, isKeptList)?.sessions.map((s) => s.key)).toEqual(["a", "b"]);
    stop();
    closeCache({ wipe: false });
    useListKept.getState().clear();
    openCache(sealer, given);
    stop = keepList();
    expect(useListKept.getState().list.sessions.map((s) => s.key)).toEqual(["a", "b"]);
    expect(useListKept.getState().list.hosts[0]?.label).toBe("Bison");
  });

  it("drops a session older than a week by its own time when the list is read back, whatever the list's", () => {
    const given = shelf();
    openCache(sealer, given);
    stop = keepList();
    // a list seen just now that still holds a session of eight days ago (as one written a week back and read again would)
    useListKept.setState({ list: { v: 2, at: NOW, hosts: [host()], sessions: [session("a"), session("old", NOW - LIST_KEEP_MS - 1000)] } });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    stop();
    closeCache({ wipe: false });
    useListKept.getState().clear();
    openCache(sealer, given);
    stop = keepList();
    expect(useListKept.getState().list.sessions.map((s) => s.key)).toEqual(["a"]);
  });

  it("draws nothing from a slot that no longer reads as a list", () => {
    const given = shelf();
    openCache(sealer, given);
    stop = keepList();
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    stop();
    closeCache({ wipe: false });
    useListKept.getState().clear();
    // the same shelf, read by a build that knows another version
    openCache(sealer, given);
    stop = keepList();
    expect(useListKept.getState().list.at).toBe(NOW);
    stop();
    closeCache({ wipe: false });
    useListKept.getState().clear();
    vi.setSystemTime(NOW + LIST_KEEP_MS + 1000);
    openCache(sealer, given);
    stop = keepList();
    // a week on, the list is read back but is too old to draw
    expect(useCode.getState().snapshot.sessions).toEqual([]);
  });

  it("is forgotten when Remote is turned off, and a write that was waiting does not bring it back", () => {
    const given = shelf();
    openCache(sealer, given);
    stop = keepList();
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a"), session("b")] });
    forgetKeptList();
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    expect(readCached(LIST_SLOT, isKeptList)).toBeUndefined();
    expect(useListKept.getState().list.sessions).toEqual([]);
    // and the keeper still works for a Remote turned on again
    useListKept.getState().keep({ hosts: [host()], sessions: [session("c")] });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    expect(readCached(LIST_SLOT, isKeptList)?.sessions.map((s) => s.key)).toEqual(["c"]);
  });

  it("is forgotten once the cache opens when Remote was found off at launch, unless Remote was turned on meanwhile", () => {
    const given = shelf();
    openCache(sealer, given);
    stop = keepList();
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    stop();
    closeCache({ wipe: false });
    useListKept.getState().clear();
    forgetKeptList(() => true);
    openCache(sealer, given);
    expect(readCached(LIST_SLOT, isKeptList)).toBeUndefined();
    // turned on again before the cache opened: nothing is dropped
    closeCache({ wipe: true });
    const again = shelf();
    openCache(sealer, again);
    stop = keepList();
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    vi.advanceTimersByTime(WRITE_AFTER_MS + 5);
    stop();
    closeCache({ wipe: false });
    forgetKeptList(() => false);
    openCache(sealer, again);
    expect(readCached(LIST_SLOT, isKeptList)?.sessions).toHaveLength(1);
  });

  it("is wiped with the cache (sign-out)", () => {
    openCache(sealer, shelf());
    stop = keepList();
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    closeCache({ wipe: true });
    expect(useListKept.getState().list.sessions).toEqual([]);
  });
});

describe("what the store draws from it", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useListKept.getState().clear();
  });
  afterEach(() => {
    resetCode();
    useListKept.getState().clear();
    vi.useRealTimers();
  });

  const waiting = (over: Partial<Snapshot> = {}): Snapshot => ({ ...EMPTY, ...over });

  it("draws the kept sessions and computers as the first frame, with no source, and none of it is live", () => {
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a"), session("b", NOW - 9)] });
    const snap = useCode.getState().snapshot;
    expect(useCode.getState().source).toBeUndefined();
    expect(snap.sessions.map((s) => s.key)).toEqual(["a", "b"]);
    expect(snap.hosts.map((h) => [h.label, h.online])).toEqual([["Bison", false]]);
    expect(snap.loaded).toBe(false);
    expect(snap.asks).toEqual([]);
    expect(isKeptView(snap)).toBe(true);
  });

  it("says a computer kept with no name in the language shown now, not the one it was kept in", () => {
    useListKept.getState().keep({ hosts: [host("h1", { label: "Your Mac", unnamed: true })], sessions: [session("a")] });
    expect(useCode.getState().snapshot.hosts.map((h) => h.label)).toEqual(["Your Mac"]);
    try {
      setLocale("es");
      expect(shownSnapshot({ ...EMPTY }, useListKept.getState().list).hosts.map((h) => [h.label, h.unnamed])).toEqual([["Tu Mac", true]]);
      setLocale("ko");
      expect(shownSnapshot({ ...EMPTY }, useListKept.getState().list).hosts.map((h) => h.label)).toEqual(["내 Mac"]);
    } finally {
      setLocale("en");
    }
  });

  it("draws a session that was working or asking as waiting: a picture is no claim, so no spinner, no needs-you dot, nothing to stop or answer", () => {
    useListKept.getState().keep({
      hosts: [host()],
      sessions: [
        session("w", NOW, { state: "working" }),
        session("q", NOW - 1, { state: "asking" }),
        session("c", NOW - 2, { state: "needs_computer" }),
        session("e", NOW - 3, { state: "ended" }),
        session("o", NOW - 4, { state: "offline" }),
      ],
    });
    expect(useCode.getState().snapshot.sessions.map((s) => [s.key, s.state])).toEqual([
      ["w", "waiting"],
      ["q", "waiting"],
      ["c", "waiting"],
      ["e", "ended"],
      ["o", "offline"],
    ]);
    // what is kept stays as it was seen
    expect(useListKept.getState().list.sessions[0]?.state).toBe("working");
  });

  it("draws nothing before a list is kept, and nothing once it is forgotten", () => {
    expect(useCode.getState().snapshot).toBe(EMPTY);
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    expect(useCode.getState().snapshot.sessions).toHaveLength(1);
    useListKept.getState().clear();
    expect(useCode.getState().snapshot).toBe(EMPTY);
  });

  it("keeps the kept sessions under a source that has not listed yet, with its computers idle, and replaces them with its first list", () => {
    useListKept.getState().keep({ hosts: [host("h1", { label: "Bison" })], sessions: [session("a")] });
    const kept = useCode.getState().snapshot;
    const quiet = shownSnapshot(waiting(), useListKept.getState().list);
    expect(quiet.sessions.map((s) => s.key)).toEqual(["a"]);
    // a computer nothing told of yet is shown, and shown idle: no setup, no folders, no start is asked of it
    expect(quiet.hosts.map((h) => [h.label, h.online])).toEqual([["Bison", false]]);
    expect(isKeptView(quiet)).toBe(true);
    expect(isKeptView(kept)).toBe(true);
    // the source's computers win over the kept ones
    const told = shownSnapshot(waiting({ hosts: [host("h1", { label: "Bison", online: true })] }), useListKept.getState().list);
    expect(told.hosts).toHaveLength(1);
    expect(told.hosts[0]?.online).toBe(true);
    // the first list ends it
    const listed = waiting({ loaded: true, sessions: [session("z")] });
    expect(shownSnapshot(listed, useListKept.getState().list)).toBe(listed);
  });

  it("draws the kept sessions while Remote can't be reached, and the same object for the same inputs", () => {
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    const out = waiting({ loaded: true, unavailable: true });
    const a = shownSnapshot(out, useListKept.getState().list);
    expect(a.sessions).toHaveLength(1);
    expect(a.unavailable).toBe(true);
    expect(shownSnapshot(out, useListKept.getState().list)).toBe(a);
  });

  it("acts on none of it: words wait in the outbox and go nowhere, and nothing is read from a source's computers", async () => {
    useListKept.getState().keep({ hosts: [host()], sessions: [session("a")] });
    const sent = vi.fn();
    const source = {
      ...createFixture("few", { hold: true }),
      snapshot: () => EMPTY,
      refresh: async () => {},
      send: sent,
      kind: "live",
    } as unknown as CodeSource;
    useCode.getState().attach(source);
    expect(isKeptView(useCode.getState().snapshot)).toBe(true);
    useCode.getState().open("a");
    await useCode.getState().send("hello");
    expect(sent).not.toHaveBeenCalled();
    expect(useCode.getState().threads.a?.sent.map((m) => [m.text, m.state.kind])).toEqual([["hello", "queued"]]);
  });

  it("draws every kept computer idle under a source that has not listed, and with none attached", () => {
    useListKept.getState().keep({ hosts: [host("h1"), host("h2")], sessions: [session("a")] });
    expect(useCode.getState().snapshot.hosts.every((h) => !h.online)).toBe(true);
    expect(shownSnapshot(waiting(), useListKept.getState().list).hosts.every((h) => !h.online)).toBe(true);
  });

  it("keeps the list a source gave, once for each change of it", async () => {
    const source = createFixture("few", { hold: true });
    useCode.getState().attach(source);
    await vi.advanceTimersByTimeAsync(10);
    const first = useListKept.getState().list;
    expect(first.sessions.length).toBeGreaterThan(0);
    expect(first.at).toBe(NOW);
    vi.setSystemTime(NOW + 5000);
    // the same snapshot again is not news
    await useCode.getState().refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect(useListKept.getState().list).toBe(first);
  });
});
