// The desktop window's own path: this window's computer is read over IPC and every other over the edge; a path that fails is mended from the cursor on the edge, and a
// send goes on its stream's path and is asked again through the edge, under the same key, when the window's path did not answer.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { blockN } from "./fixture";
import { IPC_CHAN_BASE, type IpcLink } from "./ipc-link";
import { createTransport, type SendAnswer, type StreamLink } from "./transport";
import type { BlocksFrame, DataFrame } from "./wire";

const HERE = { hostId: "mine", session: "a" };
const ELSEWHERE = { hostId: "theirs", session: "b" };

function rig(words: IpcLink["words"] = async () => ({ state: "written" }), begin: IpcLink["begin"] = async () => ({ state: "written" })) {
  const edge: Record<string, unknown>[] = [];
  const ipc: Record<string, unknown>[] = [];
  let edgeEmit: (f: DataFrame) => void = () => undefined;
  let ipcEmit: (f: DataFrame) => void = () => undefined;
  let reconnect: () => void = () => undefined;
  let fail: () => void = () => undefined;
  let ready = true;
  const link: StreamLink = {
    send: (f) => {
      edge.push(f);
      return true;
    },
    onFrame: (l) => {
      edgeEmit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    onReconnect: (l) => {
      reconnect = l;
      return () => undefined;
    },
    takesStream: () => true,
  };
  const local: IpcLink = {
    send: (f) => {
      ipc.push(f);
      return true;
    },
    onFrame: (l) => {
      ipcEmit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    takesStream: () => ready,
    ready: () => ready,
    hostId: () => "mine",
    tryAttach: () => undefined,
    onFail: (l) => {
      fail = l;
      return () => undefined;
    },
    words,
    begin,
    dispose: () => undefined,
  };
  const sent: string[] = [];
  const sendVia = async (_key: unknown, args: { key: string }): Promise<SendAnswer> => {
    sent.push(args.key);
    return { state: "written" };
  };
  return {
    transport: createTransport(link, sendVia, local),
    edge,
    ipc,
    sent,
    emitEdge: (f: DataFrame) => edgeEmit(f),
    emitIpc: (f: DataFrame) => ipcEmit(f),
    reconnect: () => reconnect(),
    fail: () => {
      ready = false;
      fail();
    },
  };
}

const opens = (frames: Record<string, unknown>[]) => frames.filter((f) => f.type === "data_open" && f.kind === "remote_session");

describe("the window's own path", () => {
  it("serves this window's computer over IPC, on channel numbers of their own, and every other computer through the edge", () => {
    const { transport, edge, ipc } = rig();
    transport.watch(HERE, undefined, () => undefined);
    transport.watch(ELSEWHERE, undefined, () => undefined);
    expect(opens(ipc)).toHaveLength(1);
    expect(opens(ipc)[0]?.chan as number).toBeGreaterThanOrEqual(IPC_CHAN_BASE);
    expect(opens(edge)).toHaveLength(1);
    expect(opens(edge)[0]?.session).toBe("b");
    expect(opens(edge)[0]?.chan as number).toBeLessThan(IPC_CHAN_BASE);
  });

  it("a stream is not moved by the edge's reconnect", () => {
    const { transport, edge, ipc, reconnect } = rig();
    transport.watch(HERE, undefined, () => undefined);
    reconnect();
    expect(opens(ipc)).toHaveLength(1);
    expect(opens(edge)).toHaveLength(0);
  });

  // guard 8
  it("a path that fails opens the stream again on the edge from its last cursor, and no block is lost or drawn twice", () => {
    const { transport, edge, ipc, emitIpc, emitEdge, fail } = rig();
    const heard: BlocksFrame[] = [];
    transport.watch(HERE, undefined, (f) => heard.push(f));
    const chan = opens(ipc)[0]?.chan as number;
    emitIpc({ type: "data_blocks", chan, epoch: 3, seq: 2, blocks: [blockN(1), blockN(2)] });
    expect(opens(edge)).toHaveLength(0);
    fail();
    const again = opens(edge);
    expect(again).toHaveLength(1);
    expect(again[0]?.have).toEqual({ epoch: 3, seq: 2 });
    expect(again[0]?.chan as number).toBeLessThan(IPC_CHAN_BASE);
    // the edge answers with the gap only
    emitEdge({ type: "data_blocks", chan: again[0]?.chan as number, epoch: 3, seq: 3, blocks: [blockN(3)] });
    expect(heard.flatMap((f) => f.blocks.map((b) => b.id))).toEqual([blockN(1).id, blockN(2).id, blockN(3).id]);
  });

  it("a send on a stream of the window's path is answered there, and one that path could not answer is asked again through the edge under the same key", async () => {
    const first = rig();
    first.transport.watch(HERE, undefined, () => undefined);
    expect(await first.transport.send(HERE, { key: "k1", text: "hi" })).toEqual({ state: "written" });
    expect(first.sent).toEqual([]);
    const lost = rig(async () => undefined);
    lost.transport.watch(HERE, undefined, () => undefined);
    expect(await lost.transport.send(HERE, { key: "k2", text: "hi" })).toEqual({ state: "written" });
    expect(lost.sent).toEqual(["k2"]);
    // another computer's session, and one with files, go through the edge
    const other = rig();
    other.transport.watch(ELSEWHERE, undefined, () => undefined);
    await other.transport.send(ELSEWHERE, { key: "k3", text: "hi" });
    other.transport.watch(HERE, undefined, () => undefined);
    await other.transport.send(HERE, { key: "k4", text: "hi", attached: ["f"] });
    expect(other.sent).toEqual(["k3", "k4"]);
  });

  it("the first words of a new session go over the window's path for this computer only, and a start it could not answer is left to the edge", async () => {
    const asked: string[] = [];
    const here = rig(undefined, async (args) => {
      asked.push(args.key);
      return { state: "written" };
    });
    const spec = { key: "k1", session: "s".repeat(36), folder: "~/work", text: "go" };
    expect(await here.transport.start({ hostId: "mine", ...spec })).toEqual({ state: "written" });
    expect(asked).toEqual(["k1"]);
    expect(await here.transport.start({ hostId: "theirs", ...spec })).toBeUndefined();
    expect(await here.transport.start({ hostId: "mine", ...spec, attached: ["f"] })).toBeUndefined();
    expect(asked).toEqual(["k1"]);
    const lost = rig(undefined, async () => undefined);
    expect(await lost.transport.start({ hostId: "mine", ...spec })).toBeUndefined();
    const unreachable = rig(undefined, async () => ({ state: "unreachable" }));
    expect(await unreachable.transport.start({ hostId: "mine", ...spec })).toBeUndefined();
  });
});
