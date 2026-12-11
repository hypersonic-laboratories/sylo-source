// The clients' session and phone calls (client protocol, rules 697 to 724): each call held as its latest `call` said it, its lines replaced by
// id and taken back by `gone`, a live call a sync no longer names let go, the person's note sent once, End held and sent again after each
// welcome until its result, and the one listen-in a connection holds; below `CALL_MINOR` nothing of it is sent.
import { describe, expect, it } from "vitest";
import type { CallFrame, CallLineFrame } from "./call.ts";
import { CALL_MINOR } from "./call.ts";
import { MAX_HELD_LINES, withLine } from "./call-held.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 21, 15, 0, 0);

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `op-${next}`;
    },
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, CALL_MINOR)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

// The session offers calls once your Sylo carries them out; a welcome of `CALL_MINOR` opens a connection that carries them.
function connect(chat: ChatSession, minor = CALL_MINOR, ...synced: ServerFrame[]): Step {
  chat.connected();
  return feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, ...synced, { type: "pong" });
}

function opened(chat = session(), ...synced: ServerFrame[]): ChatSession {
  connect(chat, CALL_MINOR, ...synced);
  return chat;
}

const call = (state: CallFrame["state"] = "live", more: Partial<CallFrame> = {}): CallFrame => ({
  type: "call",
  callId: "call-1",
  state,
  opened: AT,
  name: "BlueWave Pool Service",
  number: "+14165550187",
  topic: "Pool cleaning",
  voice: "aster",
  recording: true,
  minutes: 10,
  runId: "run-1",
  ...(state === "approving" || state === "declined" || state === "expired" || state === "refused" ? {} : { placed: "approval" as const }),
  ...(state === "live" || state === "hold" || state === "voicemail" || state === "asking" ? { answered: AT + 4000 } : {}),
  ...more,
});
const ICE = [{ urls: ["turn:turn.example.com:3478"], username: "listener", credential: "relay-pass" }];
const line = (id: number, text: string, more: Partial<CallLineFrame> = {}): CallLineFrame => ({
  type: "call_line",
  callId: "call-1",
  id,
  speaker: "them",
  kind: "said",
  text,
  at: id * 1000,
  final: true,
  ...more,
});

describe("phone calls in the session", () => {
  it("holds each call as its latest frame said it, on a connection of the calls minor", () => {
    const chat = opened();
    expect(chat.takesCalls).toBe(true);
    expect(feed(chat, call("ringing")).events).toEqual([{ kind: "call", callId: "call-1" }]);
    feed(chat, call("live"));
    expect(chat.calls.get("call-1")?.call.state).toBe("live");
  });

  it("replaces a line by its id, orders lines by id, and drops one taken back for good", () => {
    const chat = opened(session(), call());
    feed(chat, line(2, "Let me look…"), line(1, "BlueWave, this is Dana."));
    feed(chat, line(3, "Every other", { speaker: "sylo", final: false }), line(3, "Every other week, please.", { speaker: "sylo" }));
    expect(chat.calls.get("call-1")?.lines.map((each) => [each.id, each.text, each.final])).toEqual([
      [1, "BlueWave, this is Dana.", true],
      [2, "Let me look…", true],
      [3, "Every other week, please.", true],
    ]);
    feed(chat, { type: "call_line", callId: "call-1", id: 2, gone: true }, line(2, "Back again"));
    expect(chat.calls.get("call-1")?.lines.map((each) => each.id)).toEqual([1, 3]);
  });

  it("drops lines of a call it doesn't hold, and bounds the lines it holds", () => {
    const chat = opened();
    expect(feed(chat, line(1, "Hello")).events).toEqual([]);
    let lines: ReturnType<typeof withLine> = [];
    for (let id = 1; id <= MAX_HELD_LINES + 5; id += 1) {
      lines = withLine(lines, line(id, "x"));
    }
    expect(lines).toHaveLength(MAX_HELD_LINES);
    expect(lines[0]?.id).toBe(6);
  });

  it("sends a note once for a call that is up, and tells its result", () => {
    const chat = opened(session(), call());
    const step = chat.noteCall("call-1", "Ask if they do saltwater pools");
    expect(sent(step)).toEqual([{ type: "call_note", opId: "op-1", callId: "call-1", text: "Ask if they do saltwater pools" }]);
    expect(feed(chat, { type: "call_result", opId: "op-1", outcome: "done" }).events).toEqual([
      { kind: "call_op", op: "note", callId: "call-1", opId: "op-1", outcome: "done" },
    ]);
    chat.disconnected();
    expect(sent(connect(chat, CALL_MINOR, call()))).not.toContainEqual(expect.objectContaining({ type: "call_note" }));
  });

  it("refuses a note or End for a call that ended, and sends nothing below the calls minor", () => {
    const chat = opened(session(), call("ended", { ended: AT + 60_000, seconds: 56, outcome: "done", answered: AT + 4000 }));
    expect(chat.endCall("call-1").events).toEqual([{ kind: "call_op", op: "end", callId: "call-1", outcome: "closed" }]);
    const older = session();
    connect(older, CALL_MINOR - 2);
    const step = older.noteCall("call-1", "Hi");
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "call_op", op: "note", callId: "call-1", outcome: "unsupported" }]);
  });

  it("sends End again after each welcome until its result comes, then never", () => {
    const chat = opened(session(), call());
    expect(sent(chat.endCall("call-1"))).toEqual([{ type: "call_end", opId: "op-1", callId: "call-1" }]);
    chat.disconnected();
    expect(sent(connect(chat, CALL_MINOR, call()))).toContainEqual({ type: "call_end", opId: "op-1", callId: "call-1" });
    feed(chat, { type: "call_result", opId: "op-1", outcome: "done" });
    chat.disconnected();
    expect(sent(connect(chat, CALL_MINOR, call()))).not.toContainEqual(expect.objectContaining({ type: "call_end" }));
  });

  it("stops sending End once the call reached a final state", () => {
    const chat = opened(session(), call());
    chat.endCall("call-1");
    feed(chat, call("ended", { ended: AT + 30_000, seconds: 26, outcome: "you", answered: AT + 4000 }));
    chat.disconnected();
    expect(sent(connect(chat, CALL_MINOR))).not.toContainEqual(expect.objectContaining({ type: "call_end" }));
  });

  it("lets go of a live call a sync no longer names, and keeps an ended one until its call_gone", () => {
    const ended = call("ended", { callId: "call-2", ended: AT + 30_000, seconds: 26, outcome: "busy" });
    const chat = opened(session(), call(), ended);
    chat.disconnected();
    expect(connect(chat, CALL_MINOR).events).toContainEqual({ kind: "call_gone", callId: "call-1" });
    expect([...chat.calls.keys()]).toEqual(["call-2"]);
    expect(feed(chat, { type: "call_gone", callId: "call-2" }).events).toEqual([{ kind: "call_gone", callId: "call-2" }]);
    expect(chat.calls.size).toBe(0);
  });

  it("asks to listen, takes the offer, answers it and closes it", () => {
    const chat = opened(session(), call());
    expect(sent(chat.listenCall("call-1"))).toEqual([{ type: "call_listen", opId: "op-1", callId: "call-1" }]);
    const offer = { callId: "call-1", listen: "listen-1", sdp: "v=0\r\n", ice: ICE, iceExpires: AT + 600_000 };
    expect(feed(chat, { type: "call_listen_offer", opId: "op-1", ...offer }).events).toEqual([{ kind: "call_listen", opId: "op-1", callId: "call-1", offer }]);
    expect(chat.callListening).toEqual({ listen: "listen-1", callId: "call-1" });
    expect(sent(chat.answerCallListen("listen-1", "v=0\r\na=recvonly\r\n"))).toEqual([
      { type: "call_listen_answer", opId: "op-2", listen: "listen-1", sdp: "v=0\r\na=recvonly\r\n" },
    ]);
    const closed = chat.closeCallListen();
    expect(sent(closed)).toEqual([{ type: "call_listen_close", listen: "listen-1" }]);
    expect(closed.events).toContainEqual({ kind: "call_listen_end", listen: "listen-1", callId: "call-1", reason: "closed" });
    expect(feed(chat, { type: "call_listen_end", listen: "listen-1", reason: "closed" }).events).toEqual([]);
  });

  it("closes an offer that comes after the listen-in was stopped, and ends a listen-in with its call or connection", () => {
    const chat = opened(session(), call());
    chat.listenCall("call-1");
    chat.closeCallListen();
    const ice = ICE;
    const late = feed(chat, { type: "call_listen_offer", opId: "op-1", callId: "call-1", listen: "listen-1", sdp: "v=0\r\n", ice, iceExpires: AT + 1 });
    expect(sent(late)).toEqual([{ type: "call_listen_close", listen: "listen-1" }]);
    expect(late.events).toEqual([]);
    chat.listenCall("call-1");
    feed(chat, { type: "call_listen_offer", opId: "op-2", callId: "call-1", listen: "listen-2", sdp: "v=0\r\n", ice, iceExpires: AT + 1 });
    expect(feed(chat, call("ended", { ended: AT + 9000, seconds: 5, outcome: "done" })).events).toContainEqual({
      kind: "call_listen_end",
      listen: "listen-2",
      callId: "call-1",
      reason: "ended",
    });
    const again = opened(session(), call());
    again.listenCall("call-1");
    feed(again, { type: "call_listen_offer", opId: "op-1", callId: "call-1", listen: "listen-3", sdp: "v=0\r\n", ice, iceExpires: AT + 1 });
    expect(again.disconnected().events).toContainEqual({ kind: "call_listen_end", listen: "listen-3", callId: "call-1", reason: "unavailable" });
  });
});
