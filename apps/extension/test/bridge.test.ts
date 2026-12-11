import { decodeFromBox, encodeFromSylo, type FromBoxFrame, type FromSyloFrame } from "@sylo/protocol/box/frames";
import { describe, expect, it } from "vitest";
import { type BoxOps, Calls } from "../../browser/src/broker/calls.ts";
import { Wire } from "../src/bridge.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const HOST_END = '{"v":1,"type":"host_end"';
const BOX_OPEN = '{"v":1,"type":"box_open"}';
const BOX_CLOSE = '{"v":1,"type":"box_close"}';

/** The WebSocket to the edge: what the extension sent, and how it was closed. */
class Socket {
  readonly sent: FromBoxFrame[] = [];
  closedWith: number | undefined;
  send(text: string): void {
    const decoded = decodeFromBox(text);
    if (decoded.ok) {
      this.sent.push(decoded.frame);
    }
  }
  close(code: number): void {
    this.closedWith = code;
  }
  types(): string[] {
    return this.sent.map((frame) => frame.type);
  }
}

const wire = (frame: FromSyloFrame): string => encodeFromSylo(frame);
const welcome = wire({ type: "welcome", minor: 11 });
const call = (callId: string, op = "observe"): string => wire({ type: "host_call", callId, op, args: {}, budgetMs: 10_000, origin: "task", work: "run1" });
const settle = async (): Promise<void> => {
  for (let index = 0; index < 5; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function ops(): BoxOps & { release: () => void; ended: number[] } {
  let release: () => void = () => undefined;
  const ended: number[] = [];
  return {
    ops: ["observe", "health"],
    ended,
    release: () => release(),
    run: (running) =>
      running.op === "observe"
        ? new Promise<string>((resolve) => {
            release = () => resolve("done waiting");
          })
        : Promise.resolve(`ran ${running.op}`),
    connectionEnded: (id: number) => void ended.push(id),
  };
}

describe("the edge opening the box again on a socket that is still up", () => {
  it("keeps the socket, says hello on the new connection, and lets a running call answer on it", async () => {
    const socket = new Socket();
    const box = ops();
    const calls = new Calls({ start: START, ops: box, log: () => undefined });
    const link = new Wire(() => calls, socket, HOST_END);
    link.route(BOX_OPEN);
    link.route(welcome);
    link.route(call("c1"));
    await settle();
    expect(socket.types()).toEqual(["hello"]);
    // The object woke: it opens the box again, with no close before.
    link.route(BOX_OPEN);
    expect(socket.closedWith).toBeUndefined();
    expect(socket.types()).toEqual(["hello", "hello"]);
    expect(link.open).toBe(true);
    // The first connection is over for the box; the call goes on and its answer is kept for the new one's welcome.
    expect(box.ended).toEqual([1]);
    box.release();
    await settle();
    expect(socket.sent.some((frame) => frame.type === "host_result")).toBe(false);
    link.route(welcome);
    await settle();
    expect(socket.sent.filter((frame) => frame.type === "host_result")).toHaveLength(1);
    expect(socket.closedWith).toBeUndefined();
    // And a call on the new connection runs.
    link.route(call("c2", "health"));
    await settle();
    expect(socket.sent.filter((frame) => frame.type === "host_result")).toHaveLength(2);
  });

  it("does not let the replaced connection's late words out, nor close the socket for it", async () => {
    const socket = new Socket();
    const box = ops();
    const calls = new Calls({ start: START, ops: box, log: () => undefined });
    const link = new Wire(() => calls, socket, HOST_END);
    link.route(BOX_OPEN);
    link.route(BOX_OPEN);
    link.route(BOX_OPEN);
    expect(socket.closedWith).toBeUndefined();
    expect(socket.types()).toEqual(["hello", "hello", "hello"]);
  });
});

describe("the edge closing the box", () => {
  it("is the end of the connection of the calls, and the socket stays up for the next open", async () => {
    const socket = new Socket();
    const box = ops();
    const calls = new Calls({ start: START, ops: box, log: () => undefined });
    const link = new Wire(() => calls, socket, HOST_END);
    link.route(BOX_OPEN);
    link.route(BOX_CLOSE);
    expect(link.open).toBe(false);
    expect(socket.closedWith).toBeUndefined();
    expect(box.ended).toEqual([1]);
    link.route(BOX_OPEN);
    expect(socket.types()).toEqual(["hello", "hello"]);
  });

  it("closes the socket when the calls end it for a frame they refuse, with a code the edge reads", () => {
    const socket = new Socket();
    const calls = new Calls({ start: START, ops: ops(), log: () => undefined });
    const link = new Wire(() => calls, socket, HOST_END);
    link.route(BOX_OPEN);
    link.route("not a frame");
    expect(socket.closedWith).toBeGreaterThanOrEqual(4000);
  });

  it("tells the owner of the link when the cloud ends it", () => {
    let ended = 0;
    const calls = new Calls({ start: START, ops: ops(), log: () => undefined });
    const link = new Wire(() => calls, new Socket(), HOST_END, { ended: () => (ended += 1) });
    link.route(`${HOST_END},"x":1}`);
    expect(ended).toBe(1);
  });
});

describe("a link that ends", () => {
  it("leaves nothing for the next one: a fresh set of calls has none of the answers the first kept", async () => {
    const box = ops();
    let calls = new Calls({ start: START, ops: box, log: () => undefined });
    const socket = new Socket();
    const first = new Wire(() => calls, socket, HOST_END);
    first.route(BOX_OPEN);
    first.route(welcome);
    first.route(call("c1", "health"));
    await settle();
    expect(socket.sent.filter((frame) => frame.type === "host_result")).toHaveLength(1);
    // The link ends: the calls are made again. The first socket's close reaches its own calls, not the new ones.
    calls = new Calls({ start: START, ops: box, log: () => undefined });
    first.closed(1006);
    const next = new Socket();
    const second = new Wire(() => calls, next, HOST_END);
    second.route(BOX_OPEN);
    second.route(welcome);
    await settle();
    expect(next.sent.filter((frame) => frame.type === "host_result")).toHaveLength(0);
  });
});

describe("a call the link was carrying when it dropped", () => {
  it("is answered from the kept answer when the edge asks it again by its id on the link that came back, and the op does not act twice", async () => {
    const box = ops();
    let ran = 0;
    const counted: BoxOps = {
      ...box,
      run: (running) => {
        ran += 1;
        return box.run(running);
      },
    };
    // one worker: its calls live through the drop of the link
    const calls = new Calls({ start: START, ops: counted, log: () => undefined });
    const first = new Socket();
    const link = new Wire(() => calls, first, HOST_END);
    link.route(BOX_OPEN);
    link.route(welcome);
    link.route(call("c1"));
    await settle();
    expect(ran).toBe(1);
    // the link drops under the running call (a socket that closed, or went silent and was closed)
    link.closed(1006);
    box.release();
    await settle();
    expect(first.sent.some((frame) => frame.type === "host_result")).toBe(false);
    // it comes back as a new socket of the same worker; the edge opens the box on it and asks the same call again by its id
    const second = new Socket();
    const again = new Wire(() => calls, second, HOST_END);
    again.route(BOX_OPEN);
    again.route(welcome);
    await settle();
    // the kept answer goes out on the welcome, for the first ask
    expect(second.sent.filter((frame) => frame.type === "host_result")).toHaveLength(1);
    again.route(call("c1"));
    await settle();
    // a repeated id gets its kept answer again and runs nothing
    expect(second.sent.filter((frame) => frame.type === "host_result")).toHaveLength(2);
    expect(ran).toBe(1);
  });

  it("is answered once it ends when it is still running as the edge asks it again", async () => {
    const box = ops();
    let ran = 0;
    const counted: BoxOps = {
      ...box,
      run: (running) => {
        ran += 1;
        return box.run(running);
      },
    };
    const calls = new Calls({ start: START, ops: counted, log: () => undefined });
    const first = new Socket();
    const link = new Wire(() => calls, first, HOST_END);
    link.route(BOX_OPEN);
    link.route(welcome);
    link.route(call("c1"));
    await settle();
    link.closed(1006);
    const second = new Socket();
    const again = new Wire(() => calls, second, HOST_END);
    again.route(BOX_OPEN);
    again.route(welcome);
    again.route(call("c1"));
    await settle();
    expect(ran).toBe(1);
    expect(second.sent.some((frame) => frame.type === "host_result")).toBe(false);
    box.release();
    await settle();
    expect(second.sent.filter((frame) => frame.type === "host_result")).toHaveLength(1);
  });
});
