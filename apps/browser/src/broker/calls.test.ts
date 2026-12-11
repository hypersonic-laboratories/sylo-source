import { BOX_MINOR, decodeFromBox, encodeFromSylo, type FromBoxFrame, type FromSyloFrame } from "@sylo/protocol/box/frames";
import { BOX_WINDOW_LINES_MINOR } from "@sylo/protocol/box/ops";
import { describe, expect, it, vi } from "vitest";
import { type BoxOps, type BrokerLog, CallEnded, Calls, cancelled, type RunningCall, refused } from "./calls.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";

/** A socket that keeps what the broker sends it, decoded, and whether it was closed. */
class FakeSocket {
  readonly frames: FromBoxFrame[] = [];
  closedWith: number | undefined;

  send(text: string): void {
    const decoded = decodeFromBox(text);
    if (!decoded.ok) {
      throw new Error(`the broker sent a frame your Sylo refuses: ${decoded.code}`);
    }
    this.frames.push(decoded.frame);
  }

  close(code: number): void {
    this.closedWith = code;
  }

  results(): Extract<FromBoxFrame, { type: "host_result" }>[] {
    return this.frames.flatMap((frame) => (frame.type === "host_result" ? [frame] : []));
  }
}

type Handler = (call: RunningCall) => Promise<string>;

function fakeOps(handlers: Record<string, Handler>): BoxOps & { readonly runs: string[] } {
  const runs: string[] = [];
  return {
    ops: ["observe", "click", "wait", "health"],
    runs,
    run: async (call) => {
      runs.push(call.callId);
      const handler = handlers[call.op];
      return handler === undefined ? `ran ${call.op}` : handler(call);
    },
  };
}

const quiet: BrokerLog = () => undefined;

function wire(value: FromSyloFrame): string {
  return encodeFromSylo(value);
}

const welcome = wire({ type: "welcome", minor: 0 });
const callWire = (callId: string, op = "observe", args: Record<string, string | number | boolean> = {}, budgetMs = 10_000): string =>
  wire({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "run1" });

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function open(calls: Calls): { socket: FakeSocket; id: number } {
  const socket = new FakeSocket();
  const id = calls.opened(socket);
  return { socket, id };
}

describe("Calls", () => {
  it("says hello first, takes nothing but welcome and keepalives until then, then runs calls", async () => {
    const calls = new Calls({ start: START, ops: fakeOps({}), log: quiet });
    const { socket, id } = open(calls);
    expect(socket.frames[0]).toEqual({ type: "hello", minor: BOX_MINOR, start: START, broker: "sylo-box/0.1.0", ops: ["observe", "click", "wait", "health"] });
    calls.receive(id, '{"v":1,"type":"ping"}');
    expect(socket.frames.at(-1)).toEqual({ type: "pong" });
    calls.receive(id, callWire("c1"));
    expect(socket.closedWith).toBe(1002);
  });

  it("answers a call, keeps the answer, and gives it again for the same callId without running it twice", async () => {
    const ops = fakeOps({});
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1"));
    await settle();
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    await settle();
    expect(socket.results()).toEqual([
      { type: "host_result", callId: "c1", outcome: "done", text: "ran observe" },
      { type: "host_result", callId: "c1", outcome: "done", text: "ran observe" },
    ]);
    expect(ops.runs).toEqual(["c1"]);
  });

  it("refuses an op it doesn't run and arguments that fail, before anything runs", async () => {
    const ops = fakeOps({});
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "back"));
    calls.receive(id, callWire("c2", "click", { ref: "e0", role: "button" }));
    await settle();
    expect(socket.results().map((result) => [result.callId, result.outcome, result.code])).toEqual([
      ["c1", "refused", "unsupported"],
      ["c2", "refused", "invalid_args"],
    ]);
    expect(ops.runs).toEqual([]);
  });

  it("takes a window, and the ops that open and close one, only on a connection of minor 7 or more", async () => {
    const ops = { ...fakeOps({}), ops: ["observe", "window_new", "window_close"] };
    const calls = new Calls({ start: START, ops, log: quiet });
    const older = open(calls);
    calls.receive(older.id, wire({ type: "welcome", minor: 6 }));
    calls.receive(older.id, callWire("c1", "window_new"));
    calls.receive(older.id, callWire("c2", "observe", { window: "w1" }));
    calls.receive(older.id, callWire("c3", "observe"));
    await settle();
    expect(older.socket.results().map((result) => [result.callId, result.outcome, result.code])).toEqual([
      ["c1", "refused", "unsupported"],
      ["c2", "refused", "invalid_args"],
      ["c3", "done", undefined],
    ]);
    const current = open(calls);
    calls.receive(current.id, wire({ type: "welcome", minor: 7 }));
    calls.receive(current.id, callWire("c4", "window_new"));
    calls.receive(current.id, callWire("c5", "observe", { window: "w2" }));
    calls.receive(current.id, callWire("c6", "window_close", { window: "w2" }));
    calls.receive(current.id, callWire("c7", "window_close"));
    await settle();
    const answered = current.socket
      .results()
      .filter((result) => result.callId >= "c4")
      .map((result) => [result.callId, result.outcome, result.code]);
    expect(answered.sort(([a], [b]) => String(a).localeCompare(String(b)))).toEqual([
      ["c4", "done", undefined],
      ["c5", "done", undefined],
      ["c6", "done", undefined],
      ["c7", "refused", "invalid_args"],
    ]);
  });

  it("runs one call at a time in the order they arrive, a waiting call's budget running while it waits", async () => {
    const release = Promise.withResolvers<string>();
    const ops = fakeOps({ wait: () => release.promise });
    let now = 0;
    const calls = new Calls({ start: START, ops, log: quiet, now: () => now });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "wait", { seconds: 1 }, 60_000));
    calls.receive(id, callWire("c2", "observe", {}, 1000));
    calls.receive(id, callWire("c3", "observe", {}, 60_000));
    await settle();
    expect(ops.runs).toEqual(["c1"]);
    now = 2000;
    release.resolve("waited");
    await settle();
    expect(socket.results().map((result) => [result.callId, result.outcome, result.code ?? result.text])).toEqual([
      ["c1", "done", "waited"],
      ["c2", "refused", "budget"],
      ["c3", "done", "ran observe"],
    ]);
    expect(ops.runs).toEqual(["c1", "c3"]);
  });

  it("runs a view call beside a task's call, the views one at a time in order among themselves (rule 17)", async () => {
    const task = Promise.withResolvers<string>();
    const firstView = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["wait", "observe", "view_open", "view_close"],
      run: async (call) => {
        runs.push(call.callId);
        if (call.op === "wait") {
          return task.promise;
        }
        return call.callId === "v1" ? firstView.promise : `ran ${call.op}`;
      },
      overlaps: () => true,
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "wait", { seconds: 5 }, 60_000));
    calls.receive(id, callWire("v1", "view_open", { view: "v1" }));
    calls.receive(id, callWire("v2", "view_close", { view: "v1" }));
    calls.receive(id, callWire("c2", "observe"));
    await settle();
    expect(runs).toEqual(["c1", "v1"]);
    firstView.resolve('{"view":"v1"}');
    await settle();
    expect(runs).toEqual(["c1", "v1", "v2"]);
    expect(socket.results().map((result) => result.callId)).toEqual(["v1", "v2"]);
    expect(calls.busy).toBe(true);
    task.resolve("waited");
    await settle();
    expect(socket.results().map((result) => result.callId)).toEqual(["v1", "v2", "c1", "c2"]);
    expect(calls.busy).toBe(false);
  });

  it("runs the calls of different windows at once from minor 28, each window's calls one at a time, in the order they arrived (rule 17)", async () => {
    const waits = new Map<string, PromiseWithResolvers<string>>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["wait", "observe", "window_new", "window_close", "health"],
      run: async (call) => {
        runs.push(call.callId);
        if (call.op === "wait") {
          const held = Promise.withResolvers<string>();
          waits.set(call.callId, held);
          return held.promise;
        }
        return `ran ${call.callId}`;
      },
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, wire({ type: "welcome", minor: BOX_WINDOW_LINES_MINOR }));
    calls.receive(id, callWire("a1", "wait", { seconds: 30, window: "w2" }, 60_000));
    calls.receive(id, callWire("a2", "observe", { window: "w2" }, 60_000));
    calls.receive(id, callWire("b1", "wait", { seconds: 30, window: "w3" }, 60_000));
    calls.receive(id, callWire("b2", "observe", { window: "w3" }, 60_000));
    calls.receive(id, callWire("n1", "window_new", {}, 60_000));
    calls.receive(id, callWire("x1", "window_close", { window: "w9" }, 60_000));
    await settle();
    // both waits run at once, a window opens and another closes beside them, and the next call of a window waits only for its own window
    expect(runs).toEqual(["a1", "b1", "n1", "x1"]);
    waits.get("a1")?.resolve("waited a");
    await settle();
    expect(runs).toEqual(["a1", "b1", "n1", "x1", "a2"]);
    waits.get("b1")?.resolve("waited b");
    await settle();
    expect(runs).toEqual(["a1", "b1", "n1", "x1", "a2", "b2"]);
    expect(socket.results().map((result) => result.callId)).toEqual(["n1", "x1", "a1", "a2", "b1", "b2"]);
    expect(calls.busy).toBe(false);
  });

  it("runs a call that touches more than one window alone: after every window's call, and before the calls that arrived after it (rule 17)", async () => {
    const held = new Map<string, PromiseWithResolvers<string>>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["wait", "observe", "health"],
      run: async (call) => {
        runs.push(call.callId);
        const gate = Promise.withResolvers<string>();
        held.set(call.callId, gate);
        return gate.promise;
      },
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { id } = open(calls);
    calls.receive(id, wire({ type: "welcome", minor: BOX_WINDOW_LINES_MINOR }));
    calls.receive(id, callWire("a1", "wait", { seconds: 5, window: "w2" }, 60_000));
    calls.receive(id, callWire("h1", "health", {}, 60_000));
    calls.receive(id, callWire("b1", "observe", { window: "w3" }, 60_000));
    await settle();
    expect(runs).toEqual(["a1"]);
    held.get("a1")?.resolve("done a");
    await settle();
    expect(runs).toEqual(["a1", "h1"]);
    held.get("h1")?.resolve("done h");
    await settle();
    expect(runs).toEqual(["a1", "h1", "b1"]);
    held.get("b1")?.resolve("done b");
    await settle();
    expect(calls.busy).toBe(false);
  });

  it("starts a view call beside the task's calls only when it may beside every one of them that runs (rule 17)", async () => {
    const held = new Map<string, PromiseWithResolvers<string>>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["wait", "observe", "view_control"],
      run: async (call) => {
        runs.push(call.callId);
        const gate = Promise.withResolvers<string>();
        held.set(call.callId, gate);
        return gate.promise;
      },
      // a hand-over to the person may not run beside a call that changes something, only beside a wait
      overlaps: (_view, task) => task.op === "wait",
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { id } = open(calls);
    calls.receive(id, wire({ type: "welcome", minor: BOX_WINDOW_LINES_MINOR }));
    calls.receive(id, callWire("a1", "wait", { seconds: 30, window: "w2" }, 60_000));
    calls.receive(id, callWire("b1", "wait", { seconds: 30, window: "w3" }, 60_000));
    calls.receive(id, callWire("c1", "observe", { window: "w4" }, 60_000));
    await settle();
    expect(runs).toEqual(["a1", "b1", "c1"]);
    calls.receive(id, callWire("v1", "view_control", { view: "v1", control: "person" }, 60_000));
    await settle();
    expect(runs).toEqual(["a1", "b1", "c1"]);
    held.get("c1")?.resolve("observed");
    await settle();
    expect(runs).toEqual(["a1", "b1", "c1", "v1"]);
    for (const gate of held.values()) {
      gate.resolve("done");
    }
    await settle();
    expect(calls.busy).toBe(false);
  });

  it("keeps every task call in one line on a connection older than minor 28", async () => {
    const release = Promise.withResolvers<string>();
    const ops = fakeOps({ wait: () => release.promise });
    const calls = new Calls({ start: START, ops, log: quiet });
    const { id } = open(calls);
    calls.receive(id, wire({ type: "welcome", minor: BOX_WINDOW_LINES_MINOR - 1 }));
    calls.receive(id, callWire("c1", "wait", { seconds: 30, window: "w2" }, 60_000));
    calls.receive(id, callWire("c2", "observe", { window: "w3" }, 60_000));
    await settle();
    expect(ops.runs).toEqual(["c1"]);
    release.resolve("waited");
    await settle();
    expect(ops.runs).toEqual(["c1", "c2"]);
  });

  it("runs a window's pictures beside a task's page load, one at a time among themselves, and the task's next call after it (rule 17, minor 23)", async () => {
    const task = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["open", "observe", "window_thumb", "window_still", "still_part"],
      run: async (call) => {
        runs.push(call.callId);
        return call.op === "open" ? task.promise : `ran ${call.op}`;
      },
      overlaps: () => true,
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, wire({ type: "welcome", minor: 23 }));
    calls.receive(id, callWire("c1", "open", { url: "https://slow.example.com/" }, 60_000));
    calls.receive(id, callWire("t1", "window_thumb", { window: "w2" }));
    calls.receive(id, callWire("t2", "window_still", { window: "w2" }));
    calls.receive(id, callWire("t3", "still_part", { still: "s1", part: 1 }));
    calls.receive(id, callWire("c2", "observe"));
    await settle();
    // All three pictures ran while the page was still loading; the task's own next call is behind its load.
    expect(runs).toEqual(["c1", "t1", "t2", "t3"]);
    expect(socket.results().map((result) => result.callId)).toEqual(["t1", "t2", "t3"]);
    task.resolve("opened");
    await settle();
    expect(runs).toEqual(["c1", "t1", "t2", "t3", "c2"]);
  });

  it("keeps a window's pictures in the task's own line for an edge older than minor 23, which counts on one call at a time", async () => {
    const task = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["open", "window_thumb"],
      run: async (call) => {
        runs.push(call.callId);
        return call.op === "open" ? task.promise : `ran ${call.op}`;
      },
      overlaps: () => true,
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { id } = open(calls);
    calls.receive(id, wire({ type: "welcome", minor: 22 }));
    calls.receive(id, callWire("c1", "open", { url: "https://slow.example.com/" }, 60_000));
    calls.receive(id, callWire("t1", "window_thumb", { window: "w2" }));
    await settle();
    expect(runs).toEqual(["c1"]);
    task.resolve("opened");
    await settle();
    expect(runs).toEqual(["c1", "t1"]);
  });

  it("holds a view call that may not overlap until the task's call ends, and starts it before the task's next", async () => {
    const asked: string[] = [];
    const task = Promise.withResolvers<string>();
    const view = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["click", "observe", "view_control"],
      run: async (call) => {
        runs.push(call.callId);
        if (call.op === "click") {
          return task.promise;
        }
        return call.op === "view_control" ? view.promise : `ran ${call.op}`;
      },
      overlaps: (beside, running, starting) => {
        asked.push(`${beside.callId}:${running.callId}:${starting}`);
        return running.op === "observe";
      },
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, callWire("c2", "click", { ref: "e2", role: "button" }));
    calls.receive(id, callWire("v1", "view_control", { view: "v1", control: "person" }));
    calls.receive(id, callWire("c3", "observe"));
    await settle();
    expect(runs).toEqual(["c1"]);
    task.resolve("clicked");
    await settle();
    // the view call goes first; the next click may not run beside it, so it waits, and so does the observe behind it in the task's line
    expect(runs).toEqual(["c1", "v1"]);
    view.resolve('{"view":"v1","control":"person"}');
    await settle();
    expect(runs).toEqual(["c1", "v1", "c2", "c3"]);
    expect(socket.results().map((result) => result.callId)).toEqual(["c1", "v1", "c2", "c3"]);
    // asked as the view call would start beside the click, then as the next click would start beside the view call
    expect(asked).toContain("v1:c1:view");
    expect(asked).toContain("v1:c2:task");
  });

  it("lets a take-back overtake a hand-over still waiting for the task's call, which ends cancelled (rule 17)", async () => {
    const task = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["click", "view_control"],
      run: async (call) => {
        runs.push(call.callId);
        return call.op === "click" ? task.promise : `ran ${call.op}`;
      },
      overlaps: (view) => view.args.control === "sylo",
      overtakes: (later, waiting) => later.args.control === "sylo" && waiting.args.control === "person",
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, callWire("v1", "view_control", { view: "v1", control: "person" }));
    await settle();
    expect(runs).toEqual(["c1"]);
    calls.receive(id, callWire("v2", "view_control", { view: "v1", control: "sylo" }));
    await settle();
    expect(runs).toEqual(["c1", "v2"]);
    expect(socket.results().map((result) => [result.callId, result.outcome, result.code ?? result.text])).toEqual([
      ["v1", "cancelled", undefined],
      ["v2", "done", "ran view_control"],
    ]);
    task.resolve("clicked");
    await settle();
    expect(runs).toEqual(["c1", "v2"]);
  });

  it("lets a view call that touches nothing of a waiting hand-over pass it, and leaves the hand-over waiting", async () => {
    const task = Promise.withResolvers<string>();
    const runs: string[] = [];
    const window = (call: { args: Record<string, unknown> }): unknown => call.args.view;
    const ops: BoxOps = {
      ops: ["click", "view_control"],
      run: async (call) => {
        runs.push(call.callId);
        return call.op === "click" ? task.promise : `ran ${call.op}`;
      },
      overlaps: (view) => view.args.control === "sylo",
      overtakes: (later, waiting) => later.args.control === "sylo" && waiting.args.control === "person" && window(later) === window(waiting),
      passes: (later, waiting) => window(later) !== window(waiting),
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, callWire("v1", "view_control", { view: "w1", control: "person" }));
    await settle();
    // another window's hand-back neither waits for the hand-over nor cancels it
    calls.receive(id, callWire("v2", "view_control", { view: "w2", control: "sylo" }));
    await settle();
    expect(runs).toEqual(["c1", "v2"]);
    expect(socket.results().map((result) => result.callId)).toEqual(["v2"]);
    // the same window's hand-back still overtakes it
    calls.receive(id, callWire("v3", "view_control", { view: "w1", control: "sylo" }));
    await settle();
    expect(runs).toEqual(["c1", "v2", "v3"]);
    expect(socket.results().map((result) => [result.callId, result.outcome])).toEqual([
      ["v2", "done"],
      ["v1", "cancelled"],
      ["v3", "done"],
    ]);
    task.resolve("clicked");
    await settle();
  });

  it("starts the view call behind a waiting one that was cancelled, beside the task's call", async () => {
    const task = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["click", "view_control", "view_close"],
      run: async (call) => {
        runs.push(call.callId);
        return call.op === "click" ? task.promise : `ran ${call.op}`;
      },
      overlaps: (view) => view.op === "view_close",
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, callWire("v1", "view_control", { view: "v1", control: "person" }));
    calls.receive(id, callWire("v2", "view_close", { view: "v2" }));
    await settle();
    expect(runs).toEqual(["c1"]);
    calls.receive(id, wire({ type: "host_cancel", callId: "v1", reason: "stopped" }));
    await settle();
    expect(runs).toEqual(["c1", "v2"]);
  });

  it("never overlaps the two lines when the ops say nothing of it", async () => {
    const task = Promise.withResolvers<string>();
    const runs: string[] = [];
    const ops: BoxOps = {
      ops: ["wait", "view_open"],
      run: async (call) => {
        runs.push(call.callId);
        return call.op === "wait" ? task.promise : `ran ${call.op}`;
      },
    };
    const calls = new Calls({ start: START, ops, log: quiet });
    const { id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "wait", { seconds: 5 }, 60_000));
    calls.receive(id, callWire("v1", "view_open", { view: "v1" }));
    await settle();
    expect(runs).toEqual(["c1"]);
    task.resolve("waited");
    await settle();
    expect(runs).toEqual(["c1", "v1"]);
  });

  it("cancels a waiting call at once and asks a running one to stop; a cancel for anything else does nothing", async () => {
    const ops = fakeOps({
      click: (running) => new Promise((_, reject) => running.cancelled.addEventListener("abort", () => reject(cancelled()), { once: true })),
    });
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, callWire("c2"));
    calls.receive(id, wire({ type: "host_cancel", callId: "c2", reason: "stopped" }));
    calls.receive(id, wire({ type: "host_cancel", callId: "c1", reason: "stopped" }));
    calls.receive(id, wire({ type: "host_cancel", callId: "c9", reason: "budget" }));
    await settle();
    expect(socket.results().map((result) => [result.callId, result.outcome])).toEqual([
      ["c2", "cancelled"],
      ["c1", "cancelled"],
    ]);
    expect(ops.runs).toEqual(["c1"]);
  });

  it("answers budget when an op runs past its budget, and runs the next only once it ends", async () => {
    // On virtual time: the budget (1 s and its grace) has run out by the 1.4 s the clock is moved to, whatever the runner's speed.
    vi.useFakeTimers();
    try {
      const stuck = Promise.withResolvers<string>();
      const ops = fakeOps({ wait: () => stuck.promise });
      const calls = new Calls({ start: START, ops, log: quiet });
      const { socket, id } = open(calls);
      calls.receive(id, welcome);
      calls.receive(id, callWire("c1", "wait", { seconds: 1 }, 1000));
      calls.receive(id, callWire("c2"));
      await vi.advanceTimersByTimeAsync(1400);
      expect(socket.results()).toEqual([{ type: "host_result", callId: "c1", outcome: "failed", code: "budget" }]);
      expect(ops.runs).toEqual(["c1"]);
      stuck.resolve("too late");
      await vi.advanceTimersByTimeAsync(50);
      expect(socket.results().map((result) => result.callId)).toEqual(["c1", "c2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes an op's own codes on, and takes anything else it throws as failed", async () => {
    const ops = fakeOps({
      click: () => Promise.reject(refused("stale_ref")),
      wait: () => Promise.reject(new CallEnded("failed", "load_failed", "dns")),
      health: () => Promise.reject(new Error("a bug")),
    });
    const calls = new Calls({ start: START, ops, log: quiet });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, callWire("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, callWire("c2", "wait", { seconds: 1 }));
    calls.receive(id, callWire("c3", "health"));
    await settle();
    expect(socket.results()).toEqual([
      { type: "host_result", callId: "c1", outcome: "refused", code: "stale_ref" },
      { type: "host_result", callId: "c2", outcome: "failed", code: "load_failed", detail: "dns" },
      { type: "host_result", callId: "c3", outcome: "failed", code: "failed" },
    ]);
  });

  it("sends after the next connection's welcome what it answered while no connection was open, and runs nothing twice", async () => {
    const release = Promise.withResolvers<string>();
    const ops = fakeOps({ click: () => release.promise });
    const calls = new Calls({ start: START, ops, log: quiet });
    const first = open(calls);
    calls.receive(first.id, welcome);
    calls.receive(first.id, callWire("c0"));
    await settle();
    calls.receive(first.id, callWire("c1", "click", { ref: "e1", role: "button" }));
    await settle();
    calls.closed(first.id, 1006);
    release.resolve("Clicked e1.");
    await settle();
    const second = open(calls);
    calls.receive(second.id, callWire("c1", "click", { ref: "e1", role: "button" }));
    expect(second.socket.closedWith).toBe(1002);
    const third = open(calls);
    expect(second.socket.closedWith).toBe(1002);
    calls.receive(third.id, welcome);
    calls.receive(third.id, callWire("c1", "click", { ref: "e1", role: "button" }));
    await settle();
    expect(third.socket.results().map((result) => [result.callId, result.text])).toEqual([
      ["c0", "ran observe"],
      ["c1", "Clicked e1."],
      ["c1", "Clicked e1."],
    ]);
    expect(ops.runs).toEqual(["c0", "c1"]);
  });

  it("replaces an older connection with a newer one, closing the older with 1000", () => {
    const calls = new Calls({ start: START, ops: fakeOps({}), log: quiet });
    const first = open(calls);
    open(calls);
    expect(first.socket.closedWith).toBe(1000);
  });

  it("drops a refused frame on an open connection and logs only its code", () => {
    const logged: unknown[] = [];
    const calls = new Calls({ start: START, ops: fakeOps({}), log: (event, fields) => logged.push([event, fields]) });
    const { socket, id } = open(calls);
    calls.receive(id, welcome);
    calls.receive(id, '{"v":1,"type":"host_call","callId":"x","secret":"hunter2"}');
    calls.receive(id, welcome);
    expect(socket.closedWith).toBeUndefined();
    expect(JSON.stringify(logged)).not.toContain("hunter2");
    expect(logged.slice(-2)).toEqual([
      ["box.frame", { result: "refused", code: "invalid_frame", bytes: 58 }],
      ["box.frame", { result: "refused", code: "hello_repeated", bytes: welcome.length }],
    ]);
  });
});
