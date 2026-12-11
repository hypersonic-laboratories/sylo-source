// A task names the turn that started it (client protocol, rule 172, capability `reply_tasks`): `turn` is on `run_start`, `run_detail` and the messages a run wrote
// for a connection that said the capability, and lowered away for one that did not, so an older client never meets a member, or a turn beside a run, that it refuses.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 7, 12, 0, 0);
const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Heat pump or gas furnace", at: AT, turn: "t-1" };
const reply: ServerFrame = {
  type: "message",
  seq: 9,
  at: AT,
  from: "sylo",
  text: "The heat pump wins.",
  messageId: "reply-run-1",
  runId: "run-1",
  turn: "t-1",
};
const opener: ServerFrame = { type: "message", seq: 8, at: AT, from: "sylo", text: "On it.", messageId: "m-1", turn: "t-1" };
const detail: ServerFrame = {
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Heat pump or gas furnace",
  steps: [],
  outcome: "done",
  startedAt: AT,
  endedAt: AT,
  turn: "t-1",
};
const page: ServerFrame = {
  type: "messages_page",
  requestId: "r-1",
  messages: [
    { seq: 8, at: AT, from: "sylo", text: "On it.", messageId: "m-1", turn: "t-1" },
    { seq: 9, at: AT, from: "sylo", text: "The heat pump wins.", messageId: "reply-run-1", runId: "run-1", turn: "t-1" },
  ],
  found: true,
  moreBefore: false,
  moreAfter: false,
};
const SPEAKS = { minor: 273, caps: new Set(["reply_tasks", "page_turns"]) };
const SILENT = { minor: 273, caps: new Set(["page_turns"]) };

describe("reply_tasks", () => {
  it("is a named capability with a lowering and no minor", () => {
    expect(CAPS.reply_tasks).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("reply_tasks");
  });

  it("names the starting turn on a run and its messages for a connection that speaks it, and round-trips", () => {
    for (const frame of [start, reply, page]) {
      const wire = encodeServerFrame(frame, SPEAKS);
      expect(wire).toContain('"turn":"t-1"');
      expect(decodeServerFrame(wire)).toEqual({ ok: true, frame });
    }
  });

  it("leaves the turn off a run and a run's message for a connection that does not, and keeps a turn's own", () => {
    for (const frame of [start, reply]) {
      const wire = encodeServerFrame(frame, SILENT);
      expect(wire).not.toContain('"turn"');
      expect(decodeServerFrame(wire).ok).toBe(true);
    }
    expect(encodeServerFrame(opener, SILENT)).toContain('"turn":"t-1"');
    const lowered = JSON.parse(encodeServerFrame(page, SILENT));
    expect(lowered.messages.map((message: { turn?: string }) => message.turn)).toEqual(["t-1", undefined]);
    expect(lowered.messages[1]).toMatchObject({ runId: "run-1", messageId: "reply-run-1" });
  });

  it("lowers a run_detail, and nothing else", () => {
    expect(forCaps(detail, new Set())).not.toHaveProperty("turn");
    expect(forCaps(opener, new Set())).toBe(opener);
    const plain: ServerFrame = { type: "run_start", runId: "run-2", title: "Routine", at: AT };
    expect(forCaps(plain, new Set())).toBe(plain);
  });

  it("a connection of any minor without the capability is sent a strict-schema-safe frame", () => {
    for (const speech of [SILENT, 273, 30]) {
      expect(encodeServerFrame(reply, speech)).not.toMatch(/"runId":"run-1".*"turn"|"turn".*"runId":"run-1"/);
    }
  });
});

describe("the clients' session and a run's turn", () => {
  it("keeps the turn a run's start named, and drops it when the server did not say reply_tasks", () => {
    for (const [caps, turn] of [
      [new Set(["reply_tasks"]), "t-1"],
      [new Set<string>(), undefined],
    ] as const) {
      const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
      chat.connected();
      const speech = { minor: SESSION_MINOR, caps };
      const feed = (...frames: ServerFrame[]) => frames.flatMap((frame) => chat.received(encodeServerFrame(frame, speech)).events);
      feed(
        { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
        { type: "presence", state: "idle", since: AT },
        { type: "pong" },
      );
      const [started] = feed(start);
      expect(started).toMatchObject({ kind: "run_start", run: { runId: "run-1" } });
      expect((started as { run: { turn?: string } }).run.turn).toBe(turn);
      const [waiting] = feed({ type: "run_update", runId: "run-1", state: "waiting", label: "Waiting" });
      expect((waiting as { run: { turn?: string } }).run.turn).toBe(turn);
    }
  });
});
