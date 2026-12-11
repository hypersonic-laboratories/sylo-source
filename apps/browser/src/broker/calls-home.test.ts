// The home's line (the browser-box spec, rule 172): its calls one at a time among themselves, beside the task's, the views' and the computer's
// lines, waiting for none of them, nor they for it.
import { decodeFromBox, encodeFromSylo, type FromBoxFrame } from "@sylo/protocol/box/frames";
import { HOME_MINOR } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { type BoxOps, Calls, type RunningCall } from "./calls.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const RUN_ARGS = { language: "shell", seconds: 60, part: 1, parts: 1, size: 8, data: "c2xlZXAgNjA" };
// biome-ignore lint/security/noSecrets: a made-up key and token of the test's own, not secrets.
const BACKUP_ARGS = { kem: 32, pk: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", token: "home-call-token" };
// biome-ignore lint/security/noSecrets: a made-up backup id, not a secret.
const BEGUN = '{"backup":"AAECAwQFBgcICQoLDA0ODw"}';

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
function heldOps(held: Record<string, PromiseWithResolvers<string>>): BoxOps & { readonly runs: string[] } {
  const runs: string[] = [];
  return {
    ops: ["observe", "click", "logins_load", "view_open", "computer_run", "home_backup", "home_status"],
    runs,
    run: async (running: RunningCall) => {
      runs.push(running.callId);
      return held[running.callId]?.promise ?? `{"ran":"${running.op}"}`;
    },
    overlaps: () => false,
  };
}

function opened(ops: BoxOps, minor = HOME_MINOR): { calls: Calls; socket: FakeSocket; id: number } {
  const calls = new Calls({ start: START, ops, log: () => undefined });
  const socket = new FakeSocket();
  const id = calls.opened(socket);
  calls.receive(id, encodeFromSylo({ type: "welcome", minor }));
  return { calls, socket, id };
}

describe("the home's line", () => {
  it("runs beside a task's call, a view call, logins_load and a computer run that are running, and none of them waits for it", async () => {
    const load = Promise.withResolvers<string>();
    const run = Promise.withResolvers<string>();
    const backup = Promise.withResolvers<string>();
    const ops = heldOps({ l1: load, r1: run, h1: backup });
    const { calls, socket, id } = opened(ops);
    calls.receive(id, call("l1", "logins_load", { part: 1, parts: 1, size: 3, format: "tar-v1", data: "YWJj" }));
    calls.receive(id, call("r1", "computer_run", RUN_ARGS));
    calls.receive(id, call("h1", "home_backup", BACKUP_ARGS));
    calls.receive(id, call("v1", "view_open", { view: "v1" }));
    await settle();
    // Nothing of the views' line runs beside logins_load, but the home's call starts beside it and the run.
    expect(ops.runs).toEqual(["l1", "r1", "h1"]);
    load.resolve('{"loaded":3}');
    await settle();
    calls.receive(id, call("c1", "observe"));
    await settle();
    expect(socket.answered()).toEqual(["l1", "v1", "c1"]);
    backup.resolve(BEGUN);
    run.resolve('{"exit":0,"ms":1,"stopped":false,"size":0,"parts":0}');
    await settle();
    expect(socket.answered()).toEqual(["l1", "v1", "c1", "h1", "r1"]);
    expect(calls.busy).toBe(false);
  });

  it("carries out the home's calls one at a time, in the order they came, and is busy while one runs", async () => {
    const backup = Promise.withResolvers<string>();
    const ops = heldOps({ h1: backup });
    const { calls, socket, id } = opened(ops);
    calls.receive(id, call("h1", "home_backup", BACKUP_ARGS));
    calls.receive(id, call("h2", "home_status"));
    calls.receive(id, call("c1", "observe"));
    await settle();
    expect(ops.runs).toEqual(["h1", "c1"]);
    expect(calls.busy).toBe(true);
    backup.resolve(BEGUN);
    await settle();
    expect(ops.runs).toEqual(["h1", "c1", "h2"]);
    expect(socket.answered()).toEqual(["c1", "h1", "h2"]);
  });

  it("refuses the home's ops on a connection of an earlier minor, as ops it doesn't list", async () => {
    const ops = heldOps({});
    const { socket, calls, id } = opened(ops, HOME_MINOR - 1);
    calls.receive(id, call("h1", "home_status"));
    await settle();
    expect(ops.runs).toEqual([]);
    expect(socket.frames.at(-1)).toMatchObject({ type: "host_result", callId: "h1", outcome: "refused", code: "unsupported" });
  });
});
