// The computer's line (the browser-box spec, rule 160): one call at a time among themselves, beside the task's and the views' lines, waiting
// for neither, nor they for it.
import { decodeFromBox, encodeFromSylo, type FromBoxFrame } from "@sylo/protocol/box/frames";
import { COMPUTER_MINOR } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { type BoxOps, Calls, type RunningCall } from "./calls.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const RUN_ARGS = { language: "shell", seconds: 60, part: 1, parts: 1, size: 8, data: "c2xlZXAgNjA" };

class FakeSocket {
  readonly frames: FromBoxFrame[] = [];

  send(text: string): void {
    const decoded = decodeFromBox(text);
    if (!decoded.ok) {
      throw new Error(`the broker sent a frame your Sylo refuses: ${decoded.code}`);
    }
    this.frames.push(decoded.frame);
  }

  close(): void {}

  answered(): string[] {
    return this.frames.flatMap((frame) => (frame.type === "host_result" ? [frame.callId] : []));
  }
}

const call = (callId: string, op: string, args: Record<string, string | number> = {}, budgetMs = 90_000): string =>
  encodeFromSylo({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "run1" });

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Ops whose calls end only when the test says, by call id, and the order they started in. */
function heldOps(held: Record<string, PromiseWithResolvers<string>>, overlaps: BoxOps["overlaps"] = () => false): BoxOps & { readonly runs: string[] } {
  const runs: string[] = [];
  return {
    ops: ["observe", "click", "logins_load", "view_open", "computer_run", "computer_files"],
    runs,
    run: async (running: RunningCall) => {
      runs.push(running.callId);
      return held[running.callId]?.promise ?? `ran ${running.op}`;
    },
    overlaps,
  };
}

function opened(ops: BoxOps): { calls: Calls; socket: FakeSocket; id: number } {
  const calls = new Calls({ start: START, ops, log: () => undefined });
  const socket = new FakeSocket();
  const id = calls.opened(socket);
  calls.receive(id, encodeFromSylo({ type: "welcome", minor: COMPUTER_MINOR }));
  return { calls, socket, id };
}

describe("the computer's line", () => {
  it("runs beside a task's call and a view call that are running, and a browser call made during a long run isn't held up by it", async () => {
    const run = Promise.withResolvers<string>();
    const task = Promise.withResolvers<string>();
    const ops = heldOps({ r1: run, c1: task });
    const { calls, socket, id } = opened(ops);
    calls.receive(id, call("c1", "click", { ref: "e1", role: "button" }));
    calls.receive(id, call("r1", "computer_run", RUN_ARGS));
    calls.receive(id, call("v1", "view_open", { view: "v1" }));
    await settle();
    // overlaps says no view call runs beside the click, yet the run starts beside both.
    expect(ops.runs).toEqual(["c1", "r1"]);
    task.resolve("clicked");
    await settle();
    calls.receive(id, call("c2", "observe"));
    await settle();
    expect(socket.answered()).toEqual(["c1", "v1", "c2"]);
    expect(calls.busy).toBe(true);
    run.resolve('{"exit":0,"ms":60000,"stopped":true,"size":0,"parts":0}');
    await settle();
    expect(socket.answered()).toEqual(["c1", "v1", "c2", "r1"]);
    expect(calls.busy).toBe(false);
  });

  it("runs beside logins_load, which nothing of the other two lines does", async () => {
    const load = Promise.withResolvers<string>();
    const ops = heldOps({ l1: load }, () => true);
    const { calls, socket, id } = opened(ops);
    calls.receive(id, call("l1", "logins_load", { part: 1, parts: 1, size: 3, format: "tar-v1", data: "YWJj" }));
    calls.receive(id, call("f1", "computer_files"));
    await settle();
    expect(socket.answered()).toEqual(["f1"]);
    load.resolve('{"loaded":3}');
    await settle();
    expect(socket.answered()).toEqual(["f1", "l1"]);
  });

  it("carries out the computer's calls one at a time, in the order they came", async () => {
    const first = Promise.withResolvers<string>();
    const ops = heldOps({ r1: first });
    const { calls, socket, id } = opened(ops);
    calls.receive(id, call("r1", "computer_run", RUN_ARGS));
    calls.receive(id, call("f1", "computer_files"));
    calls.receive(id, call("c1", "observe"));
    await settle();
    expect(ops.runs).toEqual(["r1", "c1"]);
    expect(socket.answered()).toEqual(["c1"]);
    first.resolve('{"exit":0,"ms":1,"stopped":false,"size":0,"parts":0}');
    await settle();
    expect(ops.runs).toEqual(["r1", "c1", "f1"]);
    expect(socket.answered()).toEqual(["c1", "r1", "f1"]);
  });

  it("cancels a run that is going: the op reads the cancel and ends the call", async () => {
    let seen: RunningCall | undefined;
    const ops: BoxOps = {
      ops: ["computer_run"],
      run: (running) => {
        seen = running;
        return new Promise((_, reject) => running.cancelled.addEventListener("abort", () => reject(new Error("stopped"))));
      },
    };
    const { calls, socket, id } = opened(ops);
    calls.receive(id, call("r1", "computer_run", RUN_ARGS));
    await settle();
    calls.receive(id, encodeFromSylo({ type: "host_cancel", callId: "r1", reason: "stopped" }));
    await settle();
    expect(seen?.cancelled.aborted).toBe(true);
    expect(socket.answered()).toEqual(["r1"]);
  });

  it("refuses the computer's ops on a connection of an earlier minor, as ops it doesn't list", async () => {
    const ops = heldOps({});
    const calls = new Calls({ start: START, ops, log: () => undefined });
    const socket = new FakeSocket();
    const id = calls.opened(socket);
    calls.receive(id, encodeFromSylo({ type: "welcome", minor: COMPUTER_MINOR - 1 }));
    calls.receive(id, call("r1", "computer_run", RUN_ARGS));
    await settle();
    expect(ops.runs).toEqual([]);
    expect(socket.frames.at(-1)).toMatchObject({ type: "host_result", callId: "r1", outcome: "refused", code: "unsupported" });
  });
});
