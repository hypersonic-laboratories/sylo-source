// Why a view ended, and the shape a viewer asks in (client protocol 1.152, rules 338 and 343): the two reasons a connection below the minor is written
// as `ended` and `expired`, and a `view_open` shape a server below it neither takes nor is sent.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame, VIEW_SHAPE_MAX, VIEW_SHAPE_MIN, VIEW_WHY_MINOR, viewEndReasons } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 1, 12, 0, 0);
const REQUEST = "req-1";
const open = (shape?: unknown): string =>
  JSON.stringify({ v: 1, type: "view_open", requestId: REQUEST, runId: "run-1", ...(shape === undefined ? {} : { shape }) });
const ended = (reason: string): ServerFrame => ({ type: "view_end", view: "view-1", reason }) as ServerFrame;

function opened(minor: number): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame));
  }
  return chat;
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`refused: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

describe("why a view ended (rule 343)", () => {
  it("names the window the person closed and the Chrome that was closed, from the minor that added them", () => {
    expect(VIEW_WHY_MINOR).toBe(152);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(VIEW_WHY_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(VIEW_WHY_MINOR);
    expect([...viewEndReasons]).toEqual(["closed", "ended", "expired", "window_gone", "chrome_exit"]);
  });

  it("is written whole to a connection of the minor", () => {
    for (const reason of ["window_gone", "chrome_exit"]) {
      const wire = encodeServerFrame(ended(reason), VIEW_WHY_MINOR);
      expect(decodeServerFrame(wire)).toEqual({ ok: true, frame: ended(reason) });
    }
  });

  it("is written to a connection below it as the task's end and a lapsed session, which is what such a client does for them", () => {
    for (const minor of [VIEW_WHY_MINOR - 1, 147, 36]) {
      expect(decodeServerFrame(encodeServerFrame(ended("window_gone"), minor))).toEqual({ ok: true, frame: ended("ended") });
      expect(decodeServerFrame(encodeServerFrame(ended("chrome_exit"), minor))).toEqual({ ok: true, frame: ended("expired") });
    }
  });

  it("leaves the reasons it already had as they were, for every minor", () => {
    for (const reason of ["closed", "ended", "expired"]) {
      for (const minor of [36, 147, VIEW_WHY_MINOR]) {
        expect(decodeServerFrame(encodeServerFrame(ended(reason), minor))).toEqual({ ok: true, frame: ended(reason) });
      }
    }
  });

  it("is told to the session as a reason it keeps", () => {
    const chat = opened(VIEW_WHY_MINOR);
    chat.openView(REQUEST, "run-1");
    chat.received(
      encodeServerFrame({
        type: "view_offer",
        requestId: REQUEST,
        runId: "run-1",
        view: "view-1",
        session: "s".repeat(43),
        expires: AT + 60_000,
        ice: [{ urls: ["turns:relay.example.com:443?transport=tcp"], username: "viewer", credential: "secret" }],
        iceExpires: AT + 7_200_000,
      }),
    );
    const step = chat.received(encodeServerFrame(ended("window_gone")));
    expect(step.events).toEqual([{ kind: "view_end", view: "view-1", reason: "window_gone" }]);
  });
});

describe("the shape a viewer asks in (rule 338)", () => {
  it("is a member of view_open: two whole numbers from the smallest to the largest side", () => {
    const frame = { type: "view_open", requestId: REQUEST, runId: "run-1", shape: { width: 390, height: 780 } } as const;
    expect(decodeClientFrame(encodeClientFrame(frame))).toEqual({ ok: true, frame });
    for (const side of [VIEW_SHAPE_MIN, VIEW_SHAPE_MAX]) {
      expect(decodeClientFrame(open({ width: side, height: side })).ok).toBe(true);
    }
    for (const bad of [
      { width: VIEW_SHAPE_MIN - 1, height: 780 },
      { width: 390, height: VIEW_SHAPE_MAX + 1 },
      { width: 0, height: 780 },
      { width: -390, height: 780 },
      { width: "390", height: 780 },
      { width: 390 },
      { width: 390, height: 780, depth: 1 },
      [390, 780],
      null,
    ]) {
      expect(decodeClientFrame(open(bad)), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_frame" });
    }
  });

  it("is not read when a side is not a whole number, which no frame of this protocol carries (rule 2)", () => {
    expect(decodeClientFrame(open({ width: 390.5, height: 780 }))).toEqual({ ok: false, code: "malformed" });
  });

  it("is taken from a connection of the minor and refused below it, like any member the minor doesn't know", () => {
    const shaped = open({ width: 390, height: 780 });
    expect(receiveClientFrame("open", shaped, { role: "client", minor: VIEW_WHY_MINOR })).toMatchObject({ ok: true, frame: { type: "view_open" } });
    expect(receiveClientFrame("open", shaped, { role: "client", minor: VIEW_WHY_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", open(), { role: "client", minor: VIEW_WHY_MINOR - 1 })).toMatchObject({ ok: true, frame: { type: "view_open" } });
  });

  it("is sent by the session only to a server of the minor, and the view is asked for either way", () => {
    const shape = { width: 390, height: 780 };
    const modern = opened(VIEW_WHY_MINOR);
    expect(sent(modern.openView(REQUEST, "run-1", shape))).toEqual([{ type: "view_open", requestId: REQUEST, runId: "run-1", shape }]);
    for (const minor of [VIEW_WHY_MINOR - 1, 147, 36]) {
      expect(sent(opened(minor).openView(REQUEST, "run-1", shape)), String(minor)).toEqual([{ type: "view_open", requestId: REQUEST, runId: "run-1" }]);
    }
    expect(sent(opened(VIEW_WHY_MINOR).openView(REQUEST, "run-1"))).toEqual([{ type: "view_open", requestId: REQUEST, runId: "run-1" }]);
  });

  it("leaves out a shape the server would refuse and still asks for the view", () => {
    const chat = opened(VIEW_WHY_MINOR);
    expect(sent(chat.openView(REQUEST, "run-1", { width: 12, height: 780 }))).toEqual([{ type: "view_open", requestId: REQUEST, runId: "run-1" }]);
    expect(sent(chat.openView("req-2", "run-1", { width: 390.5, height: 780 }))).toEqual([{ type: "view_open", requestId: "req-2", runId: "run-1" }]);
  });
});
