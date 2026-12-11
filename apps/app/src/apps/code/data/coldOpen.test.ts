/**
 * A thread you had open draws from the kept rows before the welcome (marked kept until the stream answers), opens nothing until the welcome, and then opens once
 * from the cursor its rows describe; a cursor with no rows behind it is never sent.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { setForeground } from "../store";
import { closeCodeCache, codeCache, keepPlane, openCodeCache, planeKept } from "./cache";
import { blockN } from "./fixture";
import { blocksToRows } from "./rows";
import { fakeSealer, memoryShelf } from "./test-rig";
import { bindTransport, createTransport, getTransport, onTransportChange, type StreamLink, streamPathFor, transportChanged } from "./transport";
import { LIVENESS_MS, type ThreadState, useThread } from "./useThread";
import type { DataFrame, WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };

function rig(takes = false) {
  const state = { takes };
  const attempts: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  let reconnect: () => void = () => undefined;
  const link: StreamLink = {
    send: (f) => {
      attempts.push(f);
      return state.takes;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    onReconnect: (l) => {
      reconnect = l;
      return () => undefined;
    },
    takesStream: () => state.takes,
  };
  const opens = () => attempts.filter((f) => f.type === "data_open" && f.kind === "remote_session");
  return { link, state, attempts, opens, emit: (f: DataFrame) => emit(f), reconnect: () => reconnect() };
}

let root: HookRoot;
let last: ThreadState | undefined;
function Probe({ live, transport }: { live: boolean; transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport, live });
  return null;
}
const keepRows = (cursor?: { epoch: number; seq: number }) =>
  codeCache()?.writeThread("h1.s1", blocksToRows([blockN(0), blockN(1), blockN(2)]), { hasOlder: false, ...(cursor ? { cursor } : null) });

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  bindTransport(undefined);
  last = undefined;
  root = hookRoot();
});
afterEach(() => {
  vi.useRealTimers();
  setForeground(undefined);
  root.unmount();
  bindTransport(undefined);
  closeCodeCache(true);
});

describe("a thread drawn from the kept rows before the welcome", () => {
  it("draws the rows in its first commit, marked kept, and opens nothing until it is live; then opens once, from the cursor its rows describe", () => {
    keepRows({ epoch: 7, seq: 42 });
    const r = rig(false);
    const transport = createTransport(r.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { live: false, transport }));
    expect(last?.rows.length).toBe(3);
    expect(last?.kept).toBe(true);
    expect(last?.stream).toBeUndefined();
    expect(r.attempts.filter((f) => f.kind === "remote_session")).toHaveLength(0);

    // the welcome came: the same thread goes live and its stream opens, from the kept cursor
    r.state.takes = true;
    root.render(createElement(Probe, { live: true, transport }));
    expect(r.opens()).toHaveLength(1);
    expect(r.opens()[0]?.have).toEqual({ epoch: 7, seq: 42 });

    // until the stream answers, the rows are still the kept ones
    expect(last?.kept).toBe(true);
    r.emit({ type: "data_blocks", chan: r.opens()[0]?.chan as number, epoch: 7, seq: 43, blocks: [blockN(3)], state: { state: "working" } as never });
    root.flush();
    // new blocks over the kept rows are asked for again from scratch (coldSettled.test.ts): the rows stay the kept ones until that answer
    return Promise.resolve().then(() => {
      expect(last?.kept).toBe(true);
      expect(r.opens()).toHaveLength(2);
      r.emit({
        type: "data_blocks",
        chan: r.opens()[1]?.chan as number,
        epoch: 7,
        seq: 43,
        blocks: [blockN(0), blockN(1), blockN(2), blockN(3)],
        reset: true,
        state: { state: "working" } as never,
      });
      root.flush();
      expect(last?.kept).toBe(false);
      expect(last?.stream?.state).toBe("working");
    });
  });

  it("keeps the kept rows when the stream answers with nothing new (no blocks, no reset, only the state)", () => {
    keepRows({ epoch: 7, seq: 42 });
    const r = rig(true);
    root.render(createElement(Probe, { live: true, transport: createTransport(r.link, async () => ({ state: "written" })) }));
    expect(last?.kept).toBe(true);
    r.emit({ type: "data_blocks", chan: r.opens()[0]?.chan as number, epoch: 7, seq: 42, blocks: [], state: { state: "idle" } as never });
    root.flush();
    expect(last?.rows).toHaveLength(3);
    expect(last?.kept).toBe(false);
    expect(last?.stream?.state).toBe("idle");
  });

  it("does not show what the stream said last visit as the session's state", () => {
    codeCache()?.writeThread("h1.s1", blocksToRows([blockN(0)]), { hasOlder: false, state: { state: "working" } as never });
    const r = rig(false);
    root.render(createElement(Probe, { live: false, transport: createTransport(r.link, async () => ({ state: "written" })) }));
    expect(last?.rows.length).toBe(1);
    expect(last?.stream).toBeUndefined();
  });
});

describe("a cursor with no rows behind it", () => {
  it("is not sent when the stream opens again after the connection came back", () => {
    const r = rig(true);
    const transport = createTransport(r.link, async () => ({ state: "written" }));
    transport.watch(KEY, undefined, () => undefined);
    r.emit({ type: "data_blocks", chan: r.opens()[0]?.chan as number, epoch: 3, seq: 267, blocks: [], reset: true });
    r.reconnect();
    expect(r.opens()).toHaveLength(2);
    expect(r.opens()[1]?.have).toBeUndefined();
  });

  it("is not sent by a thread that holds no rows, however many frames moved its cursor", () => {
    vi.useFakeTimers();
    const r = rig(true);
    const transport = createTransport(r.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { live: true, transport }));
    r.emit({ type: "data_blocks", chan: r.opens()[0]?.chan as number, epoch: 3, seq: 267, blocks: [], reset: true });
    root.flush();
    expect(last?.rows).toHaveLength(0);
    vi.advanceTimersByTime(LIVENESS_MS + 1);
    expect(r.opens()).toHaveLength(2);
    expect(r.opens()[1]?.have).toBeUndefined();
  });

  it("is sent when the rows it describes are held", () => {
    keepRows({ epoch: 3, seq: 9 });
    const r = rig(true);
    const transport = createTransport(r.link, async () => ({ state: "written" }));
    transport.watch(KEY, { epoch: 3, seq: 9 }, () => undefined);
    r.reconnect();
    expect(r.opens()[1]?.have).toEqual({ epoch: 3, seq: 9 });
  });
});

describe("which thread a session draws", () => {
  const speaks = (r: ReturnType<typeof rig>, host = "h1") => {
    const t = createTransport(r.link, async () => ({ state: "written" }));
    t.watch({ hostId: host, session: "s" }, undefined, () => undefined);
    r.emit({ type: "data_blocks", chan: r.opens()[0]?.chan as number, epoch: 1, seq: 1, blocks: [blockN(0)], reset: true });
    t.dispose();
  };

  it("keeps that a computer spoke the plane, and draws the kept thread for it before the welcome, never for another computer", () => {
    expect(planeKept("h1")).toBe(false);
    speaks(rig(true));
    expect(planeKept("h1")).toBe(true);
    // the next launch: the connection exists and has not been welcomed, so nothing is live yet
    const next = rig(false);
    bindTransport(next.link, async () => ({ state: "written" }));
    expect(streamPathFor("h1")).toBe(false);
    expect(planeKept("h2")).toBe(false);
  });

  it("goes live when the welcome names the plane, and tells the screen so without a bind", () => {
    keepPlane("h1", true);
    const next = rig(false);
    bindTransport(next.link, async () => ({ state: "written" }));
    const heard = vi.fn();
    const off = onTransportChange(heard);
    next.state.takes = true;
    transportChanged({ speaks: true });
    off();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(streamPathFor("h1")).toBe(true);
    expect(getTransport()).toBeDefined();
  });

  it("is not live when the welcome names no plane, or the computer answers unsupported", () => {
    keepPlane("h1", true);
    const next = rig(false);
    bindTransport(next.link, async () => ({ state: "written" }));
    transportChanged({ speaks: false });
    expect(streamPathFor("h1")).toBe(false);

    const r = rig(true);
    const t = createTransport(r.link, async () => ({ state: "written" }));
    t.watch(KEY, undefined, () => undefined);
    r.emit({ type: "data_refused", chan: r.opens()[0]?.chan as number, code: "unsupported" });
    expect(planeKept("h1")).toBe(false);
  });

  it("is not handed to another account's cache", () => {
    keepPlane("h1", true);
    closeCodeCache(true);
    openCodeCache(fakeSealer("other.acct"), memoryShelf());
    expect(planeKept("h1")).toBe(false);
  });
});
