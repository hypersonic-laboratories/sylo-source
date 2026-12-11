/**
 * Switching back to a session drawn a moment ago costs one round trip: the blocks behind its rows are still held, so the stream is opened from their cursor and
 * what is new is merged where it lands. Rows alone could not take a delta, and were asked for whole a second time.
 *
 * The rig answers each open one round trip (`RTT_MS`) after it is sent; the time from the switch to the newest line on screen is what the person waits.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, flushThreads, heldBlocks, openCodeCache } from "./cache";
import { blockN } from "./fixture";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type StreamLink } from "./transport";
import { type ThreadState, useThread } from "./useThread";
import type { Block, DataFrame, WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
const RTT_MS = 300;

/** A computer that writes `lines` blocks and answers an open, a round trip later, from `have` (only the blocks after it) or with the whole tail. */
function computer() {
  const opens: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  const lines: Block[] = [blockN(0), blockN(1), blockN(2)];
  const link: StreamLink = {
    send: (f) => {
      if (f.type !== "data_open" || f.kind !== "remote_session") return true;
      opens.push(f);
      const have = f.have as { epoch: number; seq: number } | undefined;
      const chan = f.chan as number;
      setTimeout(() => {
        const from = have?.epoch === 7 ? have.seq : undefined;
        const blocks = from === undefined ? [...lines] : lines.slice(from);
        emit({
          type: "data_blocks",
          chan,
          epoch: 7,
          seq: lines.length,
          blocks,
          ...(from === undefined ? { reset: true } : null),
          state: { state: "working" },
        } as DataFrame);
      }, RTT_MS);
      return true;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    takesStream: () => true,
  };
  return { link, opens, write: (b: Block) => lines.push(b) };
}

let root: HookRoot;
let last: ThreadState | undefined;
function Probe({ transport }: { transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport });
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  last = undefined;
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
  vi.useRealTimers();
});

/** Opens the session, lets it answer, leaves it; the computer writes one more line; then opens it again and times the newest line's arrival. */
async function switchBack(): Promise<{ opens: number; ms: number }> {
  const c = computer();
  const transport = createTransport(c.link, async () => ({ state: "written" }));
  root.render(createElement(Probe, { transport }));
  await vi.advanceTimersByTimeAsync(RTT_MS);
  root.flush();
  expect(last?.rows).toHaveLength(3);
  flushThreads();
  root.unmount();
  root = hookRoot();
  c.write(blockN(3));
  const before = c.opens.length;
  const began = Date.now();
  root.render(createElement(Probe, { transport }));
  // the kept rows are drawn in the first commit, before any answer
  expect(last?.rows).toHaveLength(3);
  let ms = Number.POSITIVE_INFINITY;
  for (let t = 0; t <= 4 * RTT_MS; t += 10) {
    await vi.advanceTimersByTimeAsync(10);
    root.flush();
    if (last?.rows.length === 4 && last.kept === false) {
      ms = Date.now() - began;
      break;
    }
  }
  return { opens: c.opens.length - before, ms };
}

describe("switching back to a session drawn a moment ago", () => {
  it("opens its stream once, from the held blocks' cursor, and draws the new line one round trip after the switch", async () => {
    const { opens, ms } = await switchBack();
    expect(opens).toBe(1);
    expect(ms).toBeLessThanOrEqual(RTT_MS + 20);
    expect(last?.rows.map((r) => r.id)).toEqual(expect.arrayContaining([blockN(0).id, blockN(3).id]));
    expect(heldBlocks("h1.s1")?.cursor).toEqual({ epoch: 7, seq: 4 });
  });

  it("holds no blocks once the cache is closed (signed out): the next open asks for the whole tail", async () => {
    const c = computer();
    const transport = createTransport(c.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport }));
    await vi.advanceTimersByTimeAsync(RTT_MS);
    root.flush();
    expect(heldBlocks("h1.s1")).toBeDefined();
    closeCodeCache(true);
    openCodeCache(fakeSealer(), memoryShelf());
    expect(heldBlocks("h1.s1")).toBeUndefined();
  });
});
