// Your Sylo's side of the developer screen, through the real store and connection over a fake socket: the highest minor it speaks from its
// `welcome`, its record asked for a page at a time with how it stands, older pages added below, and what the screen says when your Sylo is
// older than its record or the app isn't connected.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, DiagnosticsEntry, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "../chat/connection.ts";
import { ChatStore } from "../chat/store.ts";
import { AppLog } from "./app-log.ts";
import { ChatObserver } from "./chat-observer.ts";
import { LinkWatch } from "./link-facts.ts";
import { SyloRecord } from "./sylo-side.ts";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);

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
    if (!decoded.ok) {
      throw new Error("the app wrote a frame the server would refuse");
    }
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
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame) });
    }
  }
}

function entry(n: number, event: string, fields: DiagnosticsEntry["fields"] = {}): DiagnosticsEntry {
  return { n, at: AT + n * 1000, event, fields };
}

async function setup(welcome: ServerFrame) {
  const link = new LinkWatch();
  const observer = new ChatObserver(new AppLog(), link, () => undefined);
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => `msg-${++next}`,
    random: () => 0.5,
    now: () => AT,
    observer,
  });
  store.start();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0] as FakeSocket;
  socket.accept();
  socket.receive(welcome, { type: "pong" });
  let request = 0;
  const record = new SyloRecord(store, () => `diag-${++request}`);
  return { store, socket, link, record };
}

function answer(requestId: string, entries: DiagnosticsEntry[], more: boolean): ServerFrame {
  return {
    type: "diagnostics",
    requestId,
    serverMinor: 10,
    version: "c0ffee",
    model: true,
    keys: "awake",
    approvals: 1,
    routineCards: 0,
    routines: 2,
    entries,
    more,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SyloRecord", () => {
  it("asks for the newest page with how your Sylo stands, then the older ones below it", async () => {
    const t = await setup({ type: "welcome", minor: 10, latestSeq: 0, serverMinor: 11 });
    expect(t.link.getSnapshot().syloMinor).toBe(11);
    t.record.refresh();
    expect(t.socket.sent.at(-1)).toEqual({ type: "diagnostics_list", requestId: "diag-1" });
    expect(t.record.getSnapshot().isAsking).toBe(true);
    t.socket.receive(answer("diag-1", [entry(42, "turn.end", { outcome: "done", commands_ran: 1 }), entry(41, "command.ran", { name: "test send" })], true));
    const first = t.record.getSnapshot();
    expect([first.state, first.isAsking, first.more, first.entries.map((each) => each.n)]).toEqual(["answered", false, true, [42, 41]]);
    expect(first.summary).toEqual({ serverMinor: 10, version: "c0ffee", model: true, keys: "awake", approvals: 1, routineCards: 0, routines: 2 });
    t.record.older();
    expect(t.socket.sent.at(-1)).toEqual({ type: "diagnostics_list", requestId: "diag-2", before: 41 });
    t.socket.receive(answer("diag-2", [entry(40, "session.taken")], false));
    expect(t.record.getSnapshot().entries.map((each) => each.n)).toEqual([42, 41, 40]);
    t.record.refresh();
    t.socket.receive(answer("diag-3", [entry(43, "card.opened", { kind: "approval" })], true));
    expect(t.record.getSnapshot().entries.map((each) => each.n)).toEqual([43]);
  });

  it("holds how your Sylo stands from an answer with no entries yet", async () => {
    const t = await setup({ type: "welcome", minor: 10, latestSeq: 0, serverMinor: 10 });
    t.record.refresh();
    t.socket.receive(answer("diag-1", [], false));
    const view = t.record.getSnapshot();
    expect([view.state, view.entries, view.more, view.summary?.keys]).toEqual(["answered", [], false, "awake"]);
  });

  it("drops an answer to an ask it didn't make, and asks once at a time", async () => {
    const t = await setup({ type: "welcome", minor: 10, latestSeq: 0, serverMinor: 10 });
    t.record.refresh();
    t.record.refresh();
    expect(t.socket.sent.filter((frame) => frame.type === "diagnostics_list")).toHaveLength(1);
    t.socket.receive(answer("someone-else", [entry(9, "turn.end")], false));
    expect(t.record.getSnapshot().state).toBe("asking");
  });

  it("says your Sylo is older than its record, and that it couldn't ask while the app isn't connected", async () => {
    const t = await setup({ type: "welcome", minor: 9, latestSeq: 0 });
    expect(t.link.getSnapshot().syloMinor).toBe(9);
    t.record.refresh();
    expect(t.record.getSnapshot().state).toBe("unsupported");
    t.store.stop();
    t.record.refresh();
    expect(t.record.getSnapshot().state).toBe("offline");
  });
});
