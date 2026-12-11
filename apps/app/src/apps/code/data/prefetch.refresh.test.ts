// A kept session the list says is working is read again ahead of a tap: from the cursor of the blocks held for it (only what is new comes), a few a pass, each at
// most once in a while, and never one a thread is streaming, never with Remote out of the front.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { setForeground } from "../store";
import { cachedThread, closeCodeCache, flushThreads, heldBlocks, keepBlocks, openCodeCache, saveThreadSoon } from "./cache";
import { blockN } from "./fixture";
import { PREFETCH_AFTER_MS, REFRESH_EVERY_MS, REFRESH_TOP } from "./prefetch";
import { blocksToRows } from "./rows";
import { resetSessions } from "./sessions";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type StreamLink } from "./transport";
import type { DataFrame, SessionEntry } from "./wire";

const HOST = "h1";
const entry = (n: number, state: SessionEntry["state"]): SessionEntry =>
  ({ session: `s${n}`, folder: "/f", title: `t${n}`, state, lastActivityAt: 1000 - n }) as SessionEntry;

function rig() {
  const sent: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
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
    takesStream: () => true,
    hostIds: () => [HOST],
  };
  const transport = createTransport(link, async () => ({ state: "written" }));
  const opens = () => sent.filter((f) => f.type === "data_open" && f.kind === "remote_session");
  const listChan = sent.find((f) => f.type === "data_open" && f.kind === "remote_list")?.chan as number;
  const list = (entries: SessionEntry[]) => emit({ type: "data_sessions", chan: listChan, full: true, upserts: entries, removes: [] } as DataFrame);
  const answer = (open: Record<string, unknown> | undefined, seq: number, blocks: ReturnType<typeof blockN>[]) =>
    emit({ type: "data_blocks", chan: open?.chan as number, epoch: 7, seq, blocks, state: { state: "working" } } as DataFrame);
  return { transport, opens, list, answer };
}

/** A session read before: its rows on the shelf and its three blocks held, at cursor 7/3. */
const kept = (n: number) => {
  const blocks = [blockN(0), blockN(1), blockN(2)];
  keepBlocks(`${HOST}.s${n}`, { blocks, cursor: { epoch: 7, seq: 3 }, hasOlder: false });
  saveThreadSoon(`${HOST}.s${n}`, blocksToRows(blocks), { cursor: { epoch: 7, seq: 3 }, hasOlder: false });
  flushThreads();
};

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

describe("a kept session that is working", () => {
  it("is read again from its held cursor, and the new line is folded into its blocks and its kept rows", async () => {
    kept(0);
    const r = rig();
    r.list([entry(0, "working")]);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens()).toHaveLength(1);
    expect(r.opens()[0]).toMatchObject({ session: "s0", have: { epoch: 7, seq: 3 } });
    r.answer(r.opens()[0], 4, [blockN(3)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(heldBlocks(`${HOST}.s0`)?.blocks.map((b) => b.id)).toEqual([0, 1, 2, 3].map((n) => blockN(n).id));
    expect(heldBlocks(`${HOST}.s0`)?.cursor).toEqual({ epoch: 7, seq: 4 });
    flushThreads();
    expect(cachedThread(`${HOST}.s0`)?.rows.length).toBeGreaterThanOrEqual(4);
    expect(cachedThread(`${HOST}.s0`)?.cursor).toEqual({ epoch: 7, seq: 4 });
  });

  it("is not read again within its interval, and an idle one is not read at all", async () => {
    kept(0);
    kept(1);
    const r = rig();
    r.list([entry(0, "working"), entry(1, "idle")]);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    r.answer(r.opens()[0], 3, []);
    await vi.advanceTimersByTimeAsync(0);
    r.list([entry(0, "working"), entry(1, "idle")]);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens().map((f) => f.session)).toEqual(["s0"]);
    await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS);
    r.list([entry(0, "working"), entry(1, "idle")]);
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens().map((f) => f.session)).toEqual(["s0", "s0"]);
  });

  it("reads at most a few a pass, and none while Remote is not in front", async () => {
    for (let n = 0; n < 5; n++) kept(n);
    const r = rig();
    setForeground({ active: () => false, onActive: () => () => undefined });
    r.list([0, 1, 2, 3, 4].map((n) => entry(n, "working")));
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    expect(r.opens()).toHaveLength(0);
    setForeground(undefined);
    r.list([0, 1, 2, 3, 4].map((n) => entry(n, "working")));
    await vi.advanceTimersByTimeAsync(PREFETCH_AFTER_MS);
    for (let i = 0; i < 5; i++) {
      r.answer(r.opens().at(-1), 3, []);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(r.opens()).toHaveLength(REFRESH_TOP);
  });
});
