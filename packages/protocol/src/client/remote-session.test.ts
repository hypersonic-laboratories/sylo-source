// What a device does with Remote's frames (client protocol, rule 844): it sends the five requests on an open connection of minor 85 or more and never later,
// hears the three answers as events, and a browser's companion, which cannot speak, is refused in the codec's table (remote.test.ts).
import { describe, expect, it } from "vitest";

import { APPS_MINOR } from "./apps.ts";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, PROTOCOL_MINOR, REMOTE_TAIL_MINOR, REMOTE_TASKS_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 24, 12, 0, 0);
const RUN = "r0000000000000001";

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(minor = APPS_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, APPS_MINOR));
  }
  return chat;
}

describe("Remote's requests", () => {
  it("go out at once on an open connection of minor 85, each with the id the answer will repeat", () => {
    const chat = opened();
    expect(chat.takesRemote).toBe(true);
    const frames = [
      { type: "remote_list", requestId: "a1" },
      { type: "remote_read", requestId: "a2", hostId: "host-1", run: RUN, after: 3 },
      { type: "remote_send", requestId: "a3", hostId: "host-1", run: RUN, text: "Add tests." },
      { type: "remote_start", requestId: "a4", hostId: "host-1", folder: "~/Developer/app", text: "Fix it.", mode: "default" },
      { type: "remote_interrupt", requestId: "a5", hostId: "host-1", run: RUN },
    ] as const;
    for (const frame of frames) {
      expect(sent(chat.remote(frame))).toEqual([frame]);
    }
  });

  it("read a session from its end only on a connection of minor 229, and below it are not sent, so the caller reads on as it always did", () => {
    const session = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
    const last = { type: "remote_read", requestId: "a1", hostId: "host-1", session, last: true } as const;
    const before = { type: "remote_read", requestId: "a2", hostId: "host-1", session, before: 4001 } as const;
    const tail = opened(REMOTE_TAIL_MINOR);
    expect(tail.takesRemoteTail).toBe(true);
    expect(sent(tail.remote(last))).toEqual([last]);
    expect(sent(tail.remote(before))).toEqual([before]);
    const older = opened(REMOTE_TAIL_MINOR - 1);
    expect(older.takesRemote).toBe(true);
    expect(older.takesRemoteTail).toBe(false);
    expect(older.remote(last).frames).toEqual([]);
    expect(older.remote(last).events).toEqual([{ kind: "remote_not_sent", requestId: "a1" }]);
    expect(older.remote(before).events).toEqual([{ kind: "remote_not_sent", requestId: "a2" }]);
    const plain = { type: "remote_read", requestId: "a3", hostId: "host-1", session, after: 0 } as const;
    expect(sent(older.remote(plain))).toEqual([plain]);
  });

  it("name a background task only on a connection of the minor that brought them, and below it are not sent", () => {
    const session = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
    const one = { type: "remote_read", requestId: "a1", hostId: "host-1", session, task: "bn62g2bmx", last: true } as const;
    const ofRun = { type: "remote_read", requestId: "a2", hostId: "host-1", run: RUN, task: "a7f3c91e2b", last: true } as const;
    const current = opened(REMOTE_TASKS_MINOR);
    expect(current.takesRemoteTasks).toBe(true);
    expect(sent(current.remote(one))).toEqual([one]);
    expect(sent(current.remote(ofRun))).toEqual([ofRun]);
    const older = opened(REMOTE_TASKS_MINOR - 1);
    expect(older.takesRemote).toBe(true);
    expect(older.takesRemoteTasks).toBe(false);
    expect(older.remote(one).frames).toEqual([]);
    expect(older.remote(one).events).toEqual([{ kind: "remote_not_sent", requestId: "a1" }]);
    expect(older.remote(ofRun).events).toEqual([{ kind: "remote_not_sent", requestId: "a2" }]);
    // a plain read still goes
    const plain = { type: "remote_read", requestId: "a3", hostId: "host-1", session, after: 0 } as const;
    expect(sent(older.remote(plain))).toEqual([plain]);
  });

  it("are not sent below minor 85, nor on a connection that isn't open, and are never kept to send later", () => {
    const old = opened(APPS_MINOR - 1);
    expect(old.takesRemote).toBe(false);
    const step = old.remote({ type: "remote_list", requestId: "a1" });
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "remote_not_sent", requestId: "a1" }]);
    const closed = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    expect(closed.remote({ type: "remote_list", requestId: "a2" }).events).toEqual([{ kind: "remote_not_sent", requestId: "a2" }]);
    // the connection opens afterwards: nothing waits to go
    expect(sent(closed.connected()).some((frame) => frame.type === "remote_list")).toBe(false);
    const welcomed = closed.received(
      encodeServerFrame({ type: "welcome", minor: APPS_MINOR, latestSeq: 0, serverMinor: APPS_MINOR } as ServerFrame, APPS_MINOR),
    );
    expect(sent(welcomed).some((frame) => frame.type === "remote_list")).toBe(false);
  });

  it("hear the three answers as events, whatever the request they answer", () => {
    const chat = opened();
    const answers: ServerFrame[] = [
      {
        type: "remote_sessions",
        requestId: "a1",
        sessions: [{ hostId: "host-1", run: RUN, runId: "run-1", folder: "~/a", title: "Fix it", state: "working", at: AT }],
      },
      { type: "remote_lines", requestId: "a2", lines: ["says: Found it."], cursor: 4, state: "working", more: false },
      { type: "remote_result", requestId: "a3", outcome: "ok", runId: "run-1" },
    ];
    for (const frame of answers) {
      expect(chat.received(encodeServerFrame(frame, APPS_MINOR)).events).toEqual([{ kind: "remote", frame }]);
    }
  });

  it("hears a remote_moved (capability remote_follow) as a remote event, and does not drop it", () => {
    const chat = opened();
    const moved = { type: "remote_moved", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f" } as ServerFrame;
    const wire = encodeServerFrame(moved, { minor: PROTOCOL_MINOR, caps: new Set(["remote_follow"]) });
    expect(chat.received(wire).events).toEqual([{ kind: "remote", frame: moved }]);
  });

  it("hears remote_marks (capability remote_marks) as a remote event that answers no request, and does not drop it", () => {
    const chat = opened();
    const marks = { type: "remote_marks", marks: [{ hostId: "host-1", key: RUN, name: "Billing fix", at: 5 }] } as ServerFrame;
    const wire = encodeServerFrame(marks, { minor: PROTOCOL_MINOR, caps: new Set(["remote_marks"]) });
    expect(chat.received(wire).events).toEqual([{ kind: "remote", frame: marks }]);
  });

  it("keeps the latest remote_marks for a listener that starts after it, and lets it go with the connection", () => {
    const marks = { type: "remote_marks", marks: [{ hostId: "host-1", key: RUN, name: "Billing fix", at: 5 }] } as ServerFrame;
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    for (const frame of [
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["remote_marks"] },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["remote_marks"]) }));
    }
    expect(chat.remoteMarksHeard).toBeUndefined();
    chat.received(encodeServerFrame(marks, { minor: PROTOCOL_MINOR, caps: new Set(["remote_marks"]) }));
    expect(chat.remoteMarksHeard).toEqual(marks);
    chat.disconnected();
    expect(chat.remoteMarksHeard).toBeUndefined();
  });

  it("sends a remote_mark only on a connection whose welcome named remote_marks, never kept to send later", () => {
    const mark = { type: "remote_mark", hostId: "host-1", key: RUN, archived: true } as const;
    const open = (caps: string[]): ChatSession => {
      const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
      chat.connected();
      for (const frame of [
        { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps },
        { type: "presence", state: "idle", since: AT },
        { type: "pong" },
      ] as ServerFrame[]) {
        chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
      }
      return chat;
    };
    const speaking = open(["remote_marks"]);
    expect(speaking.takesRemoteMarks).toBe(true);
    expect(sent(speaking.remoteMark(mark))).toEqual([mark]);
    const silent = open([]);
    expect(silent.takesRemoteMarks).toBe(false);
    expect(sent(silent.remoteMark(mark))).toEqual([]);
    speaking.disconnected();
    expect(speaking.takesRemoteMarks).toBe(false);
    expect(sent(speaking.remoteMark(mark))).toEqual([]);
  });

  it("give up the requests still waiting when the connection closes, at once and each once, and not the ones answered", () => {
    const chat = opened();
    chat.remote({ type: "remote_read", requestId: "a1", hostId: "host-1", run: RUN, after: 0 });
    chat.remote({ type: "remote_list", requestId: "a2" });
    chat.remote({ type: "remote_send", requestId: "a3", hostId: "host-1", run: RUN, text: "Add tests." });
    chat.received(encodeServerFrame({ type: "remote_result", requestId: "a3", outcome: "ok" } as ServerFrame, APPS_MINOR));
    const events = chat.disconnected().events.filter((event) => event.kind === "remote_not_sent");
    expect(events).toEqual([
      { kind: "remote_not_sent", requestId: "a1" },
      { kind: "remote_not_sent", requestId: "a2" },
    ]);
    // a connection that closes again says nothing more
    expect(chat.disconnected().events.filter((event) => event.kind === "remote_not_sent")).toEqual([]);
  });

  it("keep at most 256 waiting requests for the close, the oldest forgotten", () => {
    const chat = opened();
    for (let i = 0; i < 300; i++) {
      chat.remote({ type: "remote_list", requestId: `q${i}` });
    }
    const given = chat.disconnected().events.filter((event) => event.kind === "remote_not_sent");
    expect(given).toHaveLength(256);
    expect(given[0]).toEqual({ kind: "remote_not_sent", requestId: "q44" });
  });
});

describe("Remote's requests on a companion connection", () => {
  const Session = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
  function companionOpened(): ChatSession {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", companion: true });
    chat.connected({ proven: true });
    for (const frame of [
      { type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      chat.received(encodeServerFrame(frame, APPS_MINOR));
    }
    return chat;
  }

  it("say why words, a start and a stop were not sent when the connection cannot carry them, and a read or a list say nothing more", () => {
    const send = { type: "remote_send", requestId: "w1", hostId: "h1", session: "00000000-0000-4000-8000-0000000000b1", text: "hi" } as const;
    const start = { type: "remote_start", requestId: "w2", hostId: "h1", folder: "~/a", text: "hi" } as const;
    const stop = { type: "remote_interrupt", requestId: "w3", hostId: "h1", run: "r0000000000000a1" } as const;
    const closed = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    for (const frame of [send, start, stop]) {
      expect(closed.remote(frame).events).toEqual([{ kind: "remote_not_sent", requestId: frame.requestId, code: "unavailable" }]);
    }
    const old = opened(APPS_MINOR - 1);
    expect(old.remote(send).events).toEqual([{ kind: "remote_not_sent", requestId: "w1", code: "unavailable" }]);
    // open at the Remote minor, but too old for the frame's newer members
    const older = opened(APPS_MINOR);
    expect(older.remote({ ...send, requestId: "w4", model: "opus" } as never).events).toEqual([
      { kind: "remote_not_sent", requestId: "w4", code: "unsupported" },
    ]);
  });

  it("settle each refused request in the same step: remote_not_sent with device_required, nothing sent", () => {
    const chat = companionOpened();
    const refused = [
      { type: "remote_send", requestId: "c1", hostId: "host-1", run: RUN, text: "Add tests." },
      { type: "remote_start", requestId: "c2", hostId: "host-1", folder: "~/Developer/app", text: "Fix it.", mode: "default" },
      { type: "remote_interrupt", requestId: "c3", hostId: "host-1", run: RUN },
      { type: "remote_file", requestId: "c4", hostId: "host-1", session: Session, path: "~/a.txt", part: 1 },
      { type: "remote_models", requestId: "c5", hostId: "host-1" },
      { type: "remote_setup", requestId: "c6", hostId: "host-1", do: "look" },
    ] as unknown as Parameters<ChatSession["remote"]>[0][];
    for (const frame of refused) {
      const step = chat.remote(frame);
      expect(step.frames).toEqual([]);
      expect(step.events).toContainEqual({ kind: "remote_not_sent", requestId: frame.requestId, code: "device_required" });
    }
  });

  it("still carry a list and a read", () => {
    const chat = companionOpened();
    expect(sent(chat.remote({ type: "remote_list", requestId: "c7" }))).toEqual([{ type: "remote_list", requestId: "c7" }]);
  });
});
