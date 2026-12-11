// A tap starts the session's read at once: `warm` opens the stream with no listener, holds what comes, and the thread's `watch` joins it without a second open.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { blockN } from "./fixture";
import { createTransport, type StreamLink, WARM_MS } from "./transport";
import type { BlocksFrame, DataFrame } from "./wire";

const A = { hostId: "h1", session: "a" };
const B = { hostId: "h1", session: "b" };

function rig(takes = true) {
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
    takesStream: () => takes,
  };
  const of = (type: string) => sent.filter((f) => f.type === type);
  return { transport: createTransport(link, async () => ({ state: "written" })), sent, of, emit: (f: DataFrame) => emit(f) };
}

afterEach(() => vi.useRealTimers());

describe("a stream opened at the tap", () => {
  it("sends one open, which the thread's watch joins without another, and hands it what came in between", () => {
    const { transport, of, emit } = rig();
    transport.warm(A, { epoch: 1, seq: 4 });
    expect(of("data_open")).toHaveLength(1);
    expect(of("data_open")[0]?.have).toEqual({ epoch: 1, seq: 4 });
    const chan = of("data_open")[0]?.chan as number;
    emit({ type: "data_blocks", chan, epoch: 1, seq: 5, blocks: [blockN(1)] });
    emit({ type: "data_blocks", chan, epoch: 1, seq: 6, blocks: [blockN(2)], state: { state: "idle" } as never });
    const heard: BlocksFrame[] = [];
    transport.watch(A, { epoch: 1, seq: 4 }, (f) => heard.push(f));
    expect(of("data_open")).toHaveLength(1);
    expect(heard).toHaveLength(1);
    expect(heard[0]?.blocks.map((b) => b.id)).toEqual([blockN(1).id, blockN(2).id]);
    expect(heard[0]?.seq).toBe(6);
    // after the join frames go straight to the listener
    emit({ type: "data_blocks", chan, epoch: 1, seq: 7, blocks: [blockN(3)] });
    expect(heard).toHaveLength(2);
  });

  it("holds a reset in place of what came before it", () => {
    const { transport, of, emit } = rig();
    transport.warm(A, undefined);
    const chan = of("data_open")[0]?.chan as number;
    emit({ type: "data_blocks", chan, epoch: 1, seq: 5, blocks: [blockN(1)] });
    emit({ type: "data_blocks", chan, epoch: 2, seq: 1, blocks: [blockN(9)], reset: true });
    const heard: BlocksFrame[] = [];
    transport.watch(A, undefined, (f) => heard.push(f));
    expect(heard).toHaveLength(1);
    expect(heard[0]?.reset).toBe(true);
    expect(heard[0]?.blocks.map((b) => b.id)).toEqual([blockN(9).id]);
  });

  it("is closed when nobody joins it in time, and when another is warmed", () => {
    vi.useFakeTimers();
    const { transport, of } = rig();
    transport.warm(A, undefined);
    const chanA = of("data_open")[0]?.chan;
    transport.warm(B, undefined);
    expect(of("data_close").map((f) => f.chan)).toEqual([chanA]);
    vi.advanceTimersByTime(WARM_MS + 1);
    expect(of("data_close")).toHaveLength(2);
    // nothing is left to close, and a later watch opens its own stream
    vi.advanceTimersByTime(WARM_MS * 2);
    expect(of("data_close")).toHaveLength(2);
  });

  it("is not closed after it was joined", () => {
    vi.useFakeTimers();
    const { transport, of } = rig();
    transport.warm(A, undefined);
    transport.watch(A, undefined, () => undefined);
    vi.advanceTimersByTime(WARM_MS * 2);
    expect(of("data_close")).toHaveLength(0);
  });

  it("does nothing while the connection does not speak the data plane, or when the session is already watched", () => {
    const off = rig(false);
    off.transport.warm(A, undefined);
    expect(off.sent).toHaveLength(0);
    const on = rig();
    on.transport.watch(A, undefined, () => undefined);
    on.transport.warm(A, undefined);
    expect(on.of("data_open")).toHaveLength(1);
  });
});
