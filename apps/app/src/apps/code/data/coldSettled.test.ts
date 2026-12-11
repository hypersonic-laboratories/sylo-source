/**
 * A cold open is finished when the kept rows are drawn: the stream's first answer, when it says nothing new or the same blocks, changes nothing the screen shows
 * (the same rows, whether older history waits above them, the same cursor), so no row, no loader and no scroll position moves under the person's eyes.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { setForeground } from "../store";
import { closeCodeCache, codeCache, openCodeCache } from "./cache";
import { blockN } from "./fixture";
import { blocksToRows } from "./rows";
import { fakeSealer, memoryShelf } from "./test-rig";
import { bindTransport, createTransport, type StreamLink } from "./transport";
import { LIVE_WINDOW_MS, type ThreadState, useThread } from "./useThread";
import type { DataFrame, WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const BLOCKS = [blockN(0), blockN(1), blockN(2)];

function rig() {
  const attempts: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  const link: StreamLink = {
    send: (f) => {
      attempts.push(f);
      return true;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    takesStream: () => true,
  };
  const opens = () => attempts.filter((f) => f.type === "data_open" && f.kind === "remote_session");
  const chan = () => opens()[0]?.chan as number;
  return { link, chan, opens, emit: (f: DataFrame) => emit(f) };
}

let root: HookRoot;
let last: ThreadState | undefined;
function Probe({ transport }: { transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport, live: true });
  return null;
}
const keep = () =>
  codeCache()?.writeThread("h1.s1", blocksToRows(BLOCKS), { hasOlder: true, cursor: { epoch: 7, seq: 42 }, state: { state: "idle" } as never });

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  bindTransport(undefined);
  last = undefined;
  root = hookRoot();
});
afterEach(() => {
  setForeground(undefined);
  root.unmount();
  closeCodeCache(true);
});

describe("the stream's first answer over kept rows", () => {
  it("that says nothing new leaves the rows and the older history above them as they were drawn", () => {
    keep();
    const r = rig();
    root.render(createElement(Probe, { transport: createTransport(r.link, async () => ({ state: "written" })) }));
    const drawn = last as ThreadState;
    expect(drawn.hasOlder).toBe(true);
    r.emit({ type: "data_blocks", chan: r.chan(), epoch: 7, seq: 42, blocks: [], state: { state: "idle" } as never });
    root.flush();
    expect(last?.kept).toBe(false);
    expect(last?.hasOlder).toBe(true);
    expect(last?.rows).toBe(drawn.rows);
  });

  it("that resets to the same blocks keeps every row's object and the older history above them", () => {
    keep();
    const r = rig();
    root.render(createElement(Probe, { transport: createTransport(r.link, async () => ({ state: "written" })) }));
    const drawn = last as ThreadState;
    r.emit({ type: "data_blocks", chan: r.chan(), epoch: 8, seq: 1, blocks: BLOCKS, reset: true, hasMoreBefore: true, state: { state: "idle" } as never });
    root.flush();
    expect(last?.rows).toHaveLength(drawn.rows.length);
    drawn.rows.forEach((row, i) => expect(last?.rows[i]).toBe(row));
    expect(last?.hasOlder).toBe(true);
  });
});

describe("a delta over kept rows", () => {
  it("is not drawn in place of them: the kept rows stay, the stream opens again from scratch, and its tail is drawn over them in place", () => {
    keep();
    const r = rig();
    root.render(createElement(Probe, { transport: createTransport(r.link, async () => ({ state: "written" })) }));
    const drawn = last as ThreadState;
    r.emit({ type: "data_blocks", chan: r.chan(), epoch: 7, seq: 43, blocks: [blockN(3)], state: { state: "idle" } as never });
    root.flush();
    // nothing replaced the rows, and the second open asks for the whole tail
    return Promise.resolve().then(() => {
      expect(last?.rows).toBe(drawn.rows);
      expect(last?.hasOlder).toBe(true);
      const opens = r.opens();
      expect(opens).toHaveLength(2);
      expect(opens[1]).not.toHaveProperty("have");
      r.emit({
        type: "data_blocks",
        chan: opens[1]?.chan as number,
        epoch: 7,
        seq: 43,
        blocks: [...BLOCKS, blockN(3)],
        reset: true,
        hasMoreBefore: true,
        state: { state: "idle" } as never,
      });
      root.flush();
      expect(last?.rows.length).toBe(drawn.rows.length + 1);
      drawn.rows.forEach((row, i) => expect(last?.rows[i]).toBe(row));
      expect(last?.hasOlder).toBe(true);
      // and from then on a pushed block is merged into the held ones
      r.emit({ type: "data_blocks", chan: opens[1]?.chan as number, epoch: 7, seq: 44, blocks: [blockN(4)] });
      // a frame this soon after the last one is drawn when the live window ends
      return new Promise((done) => setTimeout(done, LIVE_WINDOW_MS + 30)).then(() => {
        root.flush();
        expect(last?.rows.length).toBe(drawn.rows.length + 2);
      });
    });
  });
});
