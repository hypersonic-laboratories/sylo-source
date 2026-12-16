// What the app's log keeps of the chat's connection, through the real store and connection over a fake socket: sockets opened and closed,
// the minors each side named, frames the app couldn't read (reported to GlitchTip as codes too), cards received, settled and answered. Never
// a word of what a frame says.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type CardFrame, DIAGNOSTICS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "../chat/connection.ts";
import { ChatStore } from "../chat/store.ts";
import { AppLog, type LogEntry } from "./app-log.ts";
import { ChatObserver, frameTypeOf, UnreadableFrame } from "./chat-observer.ts";
import { LinkWatch } from "./link-facts.ts";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const SECRET = "Lunch with Ana at Casa Paco";

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    if (!decodeClientFrame(data).ok) {
      throw new Error("the app wrote a frame the server would refuse");
    }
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

  receiveText(text: string): void {
    this.onmessage?.({ data: text });
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

/** The store on a fake socket, welcomed at `minor`: from the minor that says so on, the welcome names the server's highest minor too. */
async function setup(minor = 8) {
  const log = new AppLog();
  const link = new LinkWatch();
  const reported: [unknown, string, unknown][] = [];
  const observer = new ChatObserver(log, link, (error, site, details) => reported.push([error, site, details]));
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
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => AT,
    observer,
  });
  store.start();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0] as FakeSocket;
  socket.accept();
  socket.receive({ type: "welcome", minor, latestSeq: 0, ...(minor >= DIAGNOSTICS_MINOR ? { serverMinor: minor } : {}) }, { type: "pong" });
  return { log, link, reported, store, socket, events: () => log.getSnapshot().toReversed() };
}

function eventsOf(entries: readonly LogEntry[]): string[] {
  return entries.map((entry) => entry.event);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ChatObserver", () => {
  it("logs the socket opening, the hello and the welcome with their minors, and says the connection is open since then", async () => {
    const t = await setup();
    expect(eventsOf(t.events())).toEqual(["connection.open", "hello", "welcome", "sync.done"]);
    expect(t.events()[1]?.fields).toEqual({ minor: SESSION_MINOR });
    // the sync's length, in time, frames and bytes, for a launch's phases on a tester's own phone
    expect(Object.keys(t.events()[3]?.fields ?? {}).sort()).toEqual(["bytes", "frames", "ms"]);
    // A Sylo that doesn't say its highest minor speaks the connection's.
    expect(t.events()[2]?.fields).toEqual({ minor: 8, sylo_minor: 8, sealed: false });
    expect(t.link.getSnapshot()).toMatchObject({ state: "open", since: Date.now(), helloMinor: SESSION_MINOR, welcomeMinor: 8 });
  });

  it("logs a close with its code and who closed it", async () => {
    const t = await setup();
    t.socket.drop(1006);
    expect(t.events().at(-1)).toMatchObject({ event: "connection.close", fields: { code: 1006, opened: true, by_app: false } });
    expect(t.link.getSnapshot()).toMatchObject({ state: "closed", closeCode: 1006, closedByApp: false });
    t.store.stop();
  });

  it("logs a reply's words that stop part way, and a socket that goes while one is being written, as times and never words", async () => {
    const t = await setup();
    t.socket.receive({ type: "delta", messageId: "m-1", text: SECRET });
    await vi.advanceTimersByTimeAsync(400);
    t.socket.receive({ type: "delta", messageId: "m-1", text: ` ${SECRET}` });
    await vi.advanceTimersByTimeAsync(1_600);
    t.socket.receive({ type: "delta", messageId: "m-1", text: ` ${SECRET}` });
    expect(
      t
        .events()
        .filter((entry) => entry.event === "stream.gap")
        .map((entry) => entry.fields),
    ).toEqual([{ ms: 1_600 }]);
    // written whole: a socket that goes after it has nothing cut
    t.socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", text: SECRET, messageId: "m-1" });
    t.socket.receive({ type: "delta", messageId: "m-2", text: SECRET });
    await vi.advanceTimersByTimeAsync(700);
    t.socket.drop(1006);
    expect(
      t
        .events()
        .filter((entry) => entry.event === "stream.cut")
        .map((entry) => entry.fields),
    ).toEqual([{ streams: 1, silent_ms: 700 }]);
    expect(JSON.stringify(t.events())).not.toContain("Ana");
    t.store.stop();
  });

  it("logs and reports a frame it couldn't read, with the refusal's code and the type it named, and nothing else of it", async () => {
    const t = await setup();
    t.socket.receiveText(JSON.stringify({ v: 1, type: "presence", state: "dreaming", label: SECRET }));
    t.socket.receiveText(JSON.stringify({ v: 1, type: "mystery_frame", text: SECRET }));
    t.socket.receiveText(`not json ${SECRET}`);
    const refused = t.events().filter((entry) => entry.event === "frame.refused");
    expect(refused.map((entry) => entry.fields)).toEqual([
      { code: "invalid_frame", type: "presence" },
      { code: "unknown_frame", type: "mystery_frame" },
      { code: "malformed" },
    ]);
    expect(t.reported.map(([error, site, details]) => [(error as UnreadableFrame).code, site, details])).toEqual([
      ["invalid_frame", "chat.frame", { frameType: "presence" }],
      ["unknown_frame", "chat.frame", { frameType: "mystery_frame" }],
      ["malformed", "chat.frame", {}],
    ]);
    expect(t.reported[0]?.[0]).toBeInstanceOf(UnreadableFrame);
    expect(JSON.stringify(t.events())).not.toContain("Ana");
  });

  it("logs a card received, its answer sent, and how it settled, by its id and kind alone", async () => {
    const t = await setup();
    const card: CardFrame = {
      type: "card",
      cardId: "card-1",
      kind: "choice",
      state: "open",
      title: SECRET,
      options: [{ id: "a", label: SECRET }],
      multiple: false,
    };
    t.socket.receive(card, card);
    t.store.answer("card-1", ["a"]);
    t.socket.receive({ ...card, state: "answered", chosen: ["a"] });
    const cards = t.events().filter((entry) => entry.event.startsWith("card."));
    expect(cards.map((entry) => [entry.event, entry.fields])).toEqual([
      ["card.received", { kind: "choice", card: "card-1" }],
      ["card.answer_sent", { kind: "choice", card: "card-1", answer: "chosen", count: 1 }],
      ["card.settled", { kind: "choice", card: "card-1", state: "answered" }],
    ]);
    expect(JSON.stringify(t.events())).not.toContain("Ana");
  });

  it("names a decline by the kind of card it answers", async () => {
    const t = await setup();
    t.socket.receive({
      type: "card",
      cardId: "routine-1",
      kind: "routine",
      state: "open",
      schedule: { tz: "Europe/Madrid", at: [420] },
      scopes: ["core"],
      expires: AT + 600_000,
    });
    t.store.declineRoutine("routine-1");
    expect(t.events().at(-1)).toMatchObject({ event: "card.answer_sent", fields: { kind: "routine", card: "routine-1", answer: "decline" } });
  });

  it("keeps nothing of a turn's name, of the store's marker or of a note's words: the frames that carry them leave no entry", async () => {
    const turn = "turn-7c1e9b2f";
    const marker = "store-4d5e6f";
    const t = await setup(SESSION_MINOR);
    const before = t.events().length;
    t.socket.receive(
      { type: "notes", store: marker, count: 0, changed: 1 },
      { type: "keeping", version: 0, remember: true, say: true, leaveOut: [], store: marker },
      { type: "delta", messageId: "m-1", text: SECRET, turn },
      { type: "note", note: 1, version: 1, at: AT, by: "sylo", text: SECRET, cause: "turn", turn },
      { type: "notes", store: marker, count: 1, changed: 2, after: 1 },
      { type: "message", seq: 1, at: AT, from: "sylo", text: SECRET, messageId: "m-1", turn },
      { type: "delta", messageId: "m-2", text: SECRET, runId: "run-8a1b" },
      { type: "notes", store: marker, count: 0, changed: 3, after: 2, removed: { through: 1 } },
    );
    // a change of the setting under the marker, refused as stale: an op and its answer are no entry either
    expect(t.store.setKeeping("op-1", { remember: false, say: true, leaveOut: [] }, 0, marker)).toBe(true);
    t.socket.receive({ type: "keeping_result", opId: "op-1", outcome: "refused", code: "stale" });
    expect(t.events().length).toBe(before);
    // a frame of these the app refuses is logged by its code and its type alone
    t.socket.receiveText(JSON.stringify({ v: 1, type: "note", note: 2, version: 1, at: AT, by: "you", text: SECRET, cause: "device", turn }));
    expect(t.events().at(-1)).toMatchObject({ event: "frame.refused", fields: { code: "invalid_frame", type: "note" } });
    const kept = JSON.stringify([t.events(), t.link.getSnapshot(), t.reported.map(([, site, details]) => [site, details])]);
    for (const told of [turn, marker, "run-8a1b", "Ana", "Casa Paco"]) {
      expect(kept).not.toContain(told);
    }
  });

  it("says your Sylo is newer when it speaks another major version", async () => {
    const t = await setup();
    t.socket.receiveText(JSON.stringify({ v: 2, type: "presence", state: "idle", since: AT }));
    expect(eventsOf(t.events()).slice(-2)).toEqual(["outdated", "connection.close"]);
    expect(t.events().at(-1)?.fields).toEqual({ code: 1000, opened: true, by_app: true });
    expect(t.link.getSnapshot().isOutdated).toBe(true);
  });
});

describe("frameTypeOf", () => {
  it("reads the type only of a frame refused after its JSON was read, and only as the protocol spells types", () => {
    expect(frameTypeOf('{"v":1,"type":"note"}', "invalid_frame")).toBe("note");
    expect(frameTypeOf('{"v":1,"type":"Hello there"}', "unknown_frame")).toBeUndefined();
    expect(frameTypeOf('{"v":1,"type":"note"}', "frame_too_large")).toBeUndefined();
    expect(frameTypeOf(new ArrayBuffer(2), "malformed")).toBeUndefined();
  });
});

describe("a pinned server's frame its proof didn't prove", () => {
  it("is logged by which frame it was and the core's code, and by nothing of the frame", () => {
    const log = new AppLog();
    const observer = new ChatObserver(log, new LinkWatch(), () => undefined);
    observer.received('{"v":1,"type":"rekey","activationKey":"a2V5"}', [{ kind: "server_unproven", frame: "rekey", code: "wrong_audience" }]);
    const [last] = log.getSnapshot().toReversed().slice(-1);
    expect(last).toMatchObject({ level: "error", event: "connection.unproven", fields: { type: "rekey", code: "wrong_audience" } });
    expect(JSON.stringify(log.getSnapshot())).not.toContain("a2V5");
  });
});
