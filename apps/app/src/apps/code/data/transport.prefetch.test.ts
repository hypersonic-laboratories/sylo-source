// The newest sessions of a heard list are read into the sealed cache ahead of a tap, within bounds: the top few, one at a time, never one a thread has or the shelf
// holds, nothing before the list, never with the shelf closed or Remote out of the front, and never more than the open of that session would read.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { setForeground } from "../store";
import { cachedThread, closeCodeCache, flushThreads, openCodeCache, saveThreadSoon } from "./cache";
import { blockN } from "./fixture";
import { PREFETCH_AFTER_MS, PREFETCH_MAX, PREFETCH_TOP } from "./prefetch";
import { blocksToRows } from "./rows";
import { resetSessions, useSessions } from "./sessions";
import { fakeSealer, memoryShelf } from "./test-rig";
import { CREDIT_BYTES, createTransport, type StreamLink } from "./transport";
import type { DataFrame, SessionEntry } from "./wire";

const entry = (n: number): SessionEntry => ({ session: `s${n}`, folder: "/f", title: `t${n}`, state: "idle", lastActivityAt: 1000 - n }) as SessionEntry;
const HOST = "h1";

function rig(takes = true) {
  const sent: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  let up = takes;
  const link: StreamLink = {
    send: (f) => {
      sent.push(f);
      return true;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    takesStream: () => up,
    hostIds: () => [HOST],
  };
  const transport = createTransport(link, async () => ({ state: "written" }));
  const opens = (kind: string) => sent.filter((f) => f.type === "data_open" && f.kind === kind);
  const listChan = opens("remote_list")[0]?.chan as number;
  const list = (n: number) =>
    emit({ type: "data_sessions", chan: listChan, full: true, upserts: Array.from({ length: n }, (_, i) => entry(i)), removes: [] } as DataFrame);
  const answer = (session: string, text: string) => {
    const open = opens("remote_session").find((f) => f.session === session);
    emit({
      type: "data_blocks",
      chan: open?.chan as number,
      epoch: 7,
      seq: 3,
      blocks: [blockN(0, { text })],
      reset: true,
      state: { state: "idle" },
    } as DataFrame);
  };
  return { transport, sent, opens, list, answer, down: () => (up = false), closes: () => sent.filter((f) => f.type === "data_close") };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSessions();
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
});
afterEach(() => {
  setForeground(undefined);
  vi.useRealTimers();
});

describe("reading the newest sessions ahead of a tap", () => {
  it("opens nothing until the list has been heard and its wait has passed, then reads the top few, one at a time, each as its thread would open it", async () => {
    const r = rig();
    expect(r.opens("remote_session")).toHaveLength(0);
    r.list(8);
    expect(r.opens("remote_session")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens("remote_session").map((f) => f.session)).toEqual(["s0"]);
    expect(r.opens("remote_session")[0]).toMatchObject({ hostId: HOST, credit: CREDIT_BYTES });
    expect(r.opens("remote_session")[0]).not.toHaveProperty("have");
    r.answer("s0", "zero");
    await vi.advanceTimersByTimeAsync(0);
    expect(r.opens("remote_session").map((f) => f.session)).toEqual(["s0", "s1"]);
    r.answer("s1", "one");
    await vi.advanceTimersByTimeAsync(0);
    r.answer("s2", "two");
    await vi.advanceTimersByTimeAsync(0);
    expect(r.opens("remote_session")).toHaveLength(PREFETCH_TOP);
    // each stream was closed at its answer: nothing stays watched
    expect(r.closes()).toHaveLength(PREFETCH_TOP);
    flushThreads();
    expect(cachedThread(`${HOST}.s1`)?.cursor).toEqual({ epoch: 7, seq: 3 });
    expect(cachedThread(`${HOST}.s2`)?.rows.length).toBeGreaterThan(0);
    expect(cachedThread(`${HOST}.s3`)).toBeNull();
  });

  it("skips a session the shelf holds or a thread is already streaming, and the one on show", async () => {
    const r = rig();
    saveThreadSoon(`${HOST}.s0`, blocksToRows([blockN(0, { text: "kept" })]), { hasOlder: false });
    flushThreads();
    r.transport.watch({ hostId: HOST, session: "s1" }, undefined, () => undefined);
    useSessions.setState({ openKey: "s2" });
    r.list(5);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens("remote_session").map((f) => f.session)).toEqual(["s1"]);
    // (s1's one open is the thread's own watch; the other two are skipped)
    expect(r.opens("remote_session")).toHaveLength(1);
  });

  it("a tap during the pass holds the next read until the tapped thread has its first answer", async () => {
    const r = rig();
    r.list(8);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    r.transport.watch({ hostId: HOST, session: "s7" }, undefined, () => undefined);
    r.answer("s0", "zero");
    await vi.advanceTimersByTimeAsync(0);
    expect(r.opens("remote_session").map((f) => f.session)).toEqual(["s0", "s7"]);
  });

  it("does not write a read over a session that a thread opened, or saved, while the read was on its way", async () => {
    const r = rig();
    r.list(8);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    r.transport.watch({ hostId: HOST, session: "s0" }, undefined, () => undefined);
    r.answer("s0", "older");
    await vi.advanceTimersByTimeAsync(0);
    flushThreads();
    expect(cachedThread(`${HOST}.s0`)).toBeNull();

    const q = rig();
    q.list(8);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    saveThreadSoon(`${HOST}.s0`, blocksToRows([blockN(0, { text: "newer" })]), { hasOlder: false });
    flushThreads();
    q.answer("s0", "older");
    await vi.advanceTimersByTimeAsync(0);
    flushThreads();
    expect(JSON.stringify(cachedThread(`${HOST}.s0`)?.rows)).toContain("newer");
    expect(JSON.stringify(cachedThread(`${HOST}.s0`)?.rows)).not.toContain("older");
  });

  it("waits for the thread on show to have its first answer before it reads any other", async () => {
    const r = rig();
    r.transport.watch({ hostId: HOST, session: "s9" }, undefined, () => undefined);
    const own = r.opens("remote_session")[0];
    r.list(4);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS * 2);
    expect(r.opens("remote_session")).toHaveLength(1);
    r.answer("s9", "shown");
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens("remote_session").map((f) => f.session)).toEqual(["s9", "s0"]);
    expect(own?.chan).not.toBe(r.opens("remote_session")[1]?.chan);
  });

  it("makes no more than the connection's bound of reads, however often the list changes", async () => {
    const r = rig();
    for (let round = 0; round < 4; round++) {
      useSessions.setState({ byKey: {}, order: [] });
      r.list(12 + round);
      await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
      for (const o of r.opens("remote_session")) if (!r.closes().some((c) => c.chan === o.chan)) r.answer(o.session as string, `x${o.session}`);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(r.opens("remote_session").length).toBeLessThanOrEqual(PREFETCH_MAX);
  });

  it("reads nothing while the shelf is closed, Remote is out of the front or the connection does not speak the plane", async () => {
    const r = rig();
    closeCodeCache(false);
    r.list(4);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens("remote_session")).toHaveLength(0);
    openCodeCache(fakeSealer(), memoryShelf());
    setForeground({ active: () => false, onActive: () => () => undefined });
    r.list(4);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens("remote_session")).toHaveLength(0);
    setForeground(undefined);
    r.down();
    r.list(4);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens("remote_session")).toHaveLength(0);
  });

  it("keeps nothing from a refusal, and is stopped with its transport", async () => {
    const r = rig();
    r.list(3);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    const first = r.opens("remote_session")[0];
    r.transport.dispose();
    r.list(3);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS * 2);
    expect(r.opens("remote_session")).toHaveLength(1);
    flushThreads();
    expect(cachedThread(`${HOST}.${first?.session}`)).toBeNull();
  });
});
