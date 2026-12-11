// A task that holds a key of its own (client protocol, rules 1022 to 1025), through the real chat store and the run book linked to it: the held map the
// task's card reads, cleared when the task ends, and a Stop that still stops the task.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, type ServerFrame, TASK_KEY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "../../core/chat/store";
import { keepsGoingWords } from "../background/keeps-going";
import { linkRuns, stopRun, useRuns } from "./run-link";

const AT = Date.UTC(2026, 10, 4, 9, 41, 0);
const UNTIL = Date.UTC(2026, 10, 30, 9, 41, 0);
const TASK = "AAECAwQFBgcICQoLDA0ODw";

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }

  close(): void {
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }
}

let unlink: (() => void) | undefined;

afterEach(() => {
  unlink?.();
  unlink = undefined;
});

async function signIn() {
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => "msg-1",
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor: TASK_KEY_MINOR, serverMinor: TASK_KEY_MINOR, latestSeq: 0 },
    { type: "presence", state: "idle", since: AT },
    { type: "run_start", runId: "run-1", title: "Watch the flight price", at: AT },
    { type: "task_key", state: "held", task: TASK, run: "run-1", until: UNTIL },
    { type: "pong" },
  );
  unlink = linkRuns(store, () => AT);
  return { store, socket };
}

describe("a task that keeps going while the person is away", () => {
  test("is known to the run book by its run, with when its key ends, from the sync on", async () => {
    await signIn();
    expect(useRuns.getState().held).toEqual(new Map([["run-1", UNTIL]]));
    expect(useRuns.getState().book.going.map((run) => run.runId)).toEqual(["run-1"]);
  });

  test("says so in one line, with the end as a short date", () => {
    expect(keepsGoingWords(UNTIL, AT)).toBe("Keeps going while you’re away, until Nov 30");
    // another year's end names the year, as every date in the app does
    expect(keepsGoingWords(Date.UTC(2027, 0, 3, 9, 0, 0), AT)).toBe("Keeps going while you’re away, until Jan 3, 2027");
  });

  test("is let go of the moment its key ends, and the book forgets it with the link", async () => {
    const { socket } = await signIn();
    socket.receive({ type: "task_key", state: "ended", task: TASK, run: "run-1", intent: "i".repeat(43) });
    expect(useRuns.getState().held.size).toBe(0);
  });

  test("is stopped by the card's Stop, as any task is, with the run's id", async () => {
    const { socket } = await signIn();
    expect(stopRun("run-1")).toBe("asked");
    expect(socket.sent.at(-1)).toEqual({ type: "stop", runId: "run-1" });
  });

  test("forgets what it held when the chat is unlinked", async () => {
    await signIn();
    unlink?.();
    unlink = undefined;
    expect(useRuns.getState().held.size).toBe(0);
  });
});
