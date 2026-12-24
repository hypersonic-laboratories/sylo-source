// What your Sylo learned about working with the person (client protocol, rules 815 to 818), past what the vectors say: the lines at their limits, the
// one-of-two forget, where each frame is taken, and a device's ask answered once.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, clientFrameSchema, DEVICE_ONLY_TYPES, type ServerFrame, typeMinors } from "./frames.ts";
import {
  KNOW_HOW_CLIENT_TYPES,
  KNOW_HOW_MAX_LINES,
  KNOW_HOW_MAX_TOLD,
  KNOW_HOW_MINOR,
  KNOW_HOW_SERVER_TYPES,
  KNOW_LINE_POINTS,
  KNOW_TOLD_POINTS,
  knowHowFrameSchema,
  knowHowRecordSchema,
  newKnowHow,
  wireKnowHow,
} from "./know-how.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 22, 12, 0, 0);
const STAMP = "2026-10-22T09:00:00.000Z";
const line = (id: number, text = `Keep replies short ${id}.`) => ({ id, kind: "way" as const, text, at: STAMP });

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(minor: number, role?: "companion"): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", ...(role === undefined ? {} : { companion: true }) });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, KNOW_HOW_MINOR));
  }
  return chat;
}

describe("the frames of 1.82", () => {
  it("are of minor 82, and only a full device sends the two it sends", () => {
    for (const type of [...KNOW_HOW_CLIENT_TYPES, ...KNOW_HOW_SERVER_TYPES]) {
      expect(typeMinors.get(type)).toBe(KNOW_HOW_MINOR);
    }
    for (const type of KNOW_HOW_CLIENT_TYPES) {
      expect(DEVICE_ONLY_TYPES.has(type)).toBe(true);
    }
    // the session offers the highest minor of all the frames it carries, this one's among them
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(KNOW_HOW_MINOR);
  });

  it("forget one line or all of them, never both and never neither", () => {
    expect(clientFrameSchema.safeParse({ type: "know_how_forget", opId: "a", id: 3 }).success).toBe(true);
    expect(clientFrameSchema.safeParse({ type: "know_how_forget", opId: "a", all: true }).success).toBe(true);
    expect(clientFrameSchema.safeParse({ type: "know_how_forget", opId: "a" }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ type: "know_how_forget", opId: "a", id: 3, all: true }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ type: "know_how_forget", opId: "a", id: 0 }).success).toBe(false);
  });

  it("hold a line of 140 code points and no more, with no link, address, angle bracket or line break", () => {
    const frame = (text: string) => knowHowFrameSchema.safeParse({ type: "know_how", opId: "a", lines: [line(1, text)] }).success;
    expect(frame("é".repeat(KNOW_LINE_POINTS))).toBe(true);
    expect(frame("é".repeat(KNOW_LINE_POINTS + 1))).toBe(false);
    for (const bad of ["See https://example.com now.", "Open //evil now.", "Use www.example.com.", "Say <b>hi</b>.", "Two\nlines.", " padded ", ""]) {
      expect(frame(bad), bad).toBe(false);
    }
  });

  it("hold at most 24 lines, none twice, and a code alone", () => {
    const lines = (n: number) => Array.from({ length: n }, (_, k) => line(k + 1));
    const frame = (value: Record<string, unknown>) => knowHowFrameSchema.safeParse({ type: "know_how", opId: "a", ...value }).success;
    expect(frame({ lines: lines(KNOW_HOW_MAX_LINES) })).toBe(true);
    expect(frame({ lines: lines(KNOW_HOW_MAX_LINES + 1) })).toBe(false);
    expect(frame({ lines: [line(1), line(1)] })).toBe(false);
    expect(frame({ lines: [], code: "no_keys" })).toBe(true);
    expect(frame({ lines: [line(1)], code: "busy" })).toBe(false);
    expect(frame({ lines: [], reflected: STAMP, code: "busy" })).toBe(false);
  });

  it("show the record newest first with nothing but what a screen draws", () => {
    const record = {
      ...newKnowHow(),
      next: 3,
      lines: [
        { ...line(1), last: STAMP, seen: 4 },
        { ...line(2), last: STAMP, seen: 1 },
      ],
      reflected: STAMP,
    };
    expect(knowHowRecordSchema.safeParse(record).success).toBe(true);
    expect(wireKnowHow(record)).toEqual({ lines: [line(2), line(1)], reflected: STAMP });
    expect(wireKnowHow(newKnowHow())).toEqual({ lines: [] });
  });
});

describe("a device and what was learned", () => {
  it("sends nothing below the minor that added it", () => {
    const chat = opened(75);
    expect(chat.takesKnowHow).toBe(false);
    const step = chat.readKnowHow("k-1");
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "journal_result", opId: "k-1", outcome: "unsupported" }]);
  });

  it("asks, and has each answer once; an answer it did not ask for is dropped", () => {
    const chat = opened(82);
    expect(chat.takesKnowHow).toBe(true);
    expect(sent(chat.readKnowHow("k-1"))).toEqual([{ type: "know_how_get", opId: "k-1" }]);
    const answer = encodeServerFrame({ type: "know_how", opId: "k-1", lines: [line(1)], reflected: STAMP }, KNOW_HOW_MINOR);
    expect(chat.received(answer).events).toEqual([{ kind: "know_how", opId: "k-1", lines: [line(1)], reflected: STAMP }]);
    expect(chat.received(answer).events).toEqual([]);
    expect(chat.received(encodeServerFrame({ type: "know_how", opId: "k-9", lines: [] }, KNOW_HOW_MINOR)).events).toEqual([]);
  });

  it("has a line, or all of them, forgotten and is told the lines left, or why not", () => {
    const chat = opened(82);
    expect(sent(chat.forgetKnowHow("k-2", 4))).toEqual([{ type: "know_how_forget", opId: "k-2", id: 4 }]);
    expect(chat.received(encodeServerFrame({ type: "know_how", opId: "k-2", lines: [], code: "not_found" }, KNOW_HOW_MINOR)).events).toEqual([
      { kind: "know_how", opId: "k-2", lines: [], code: "not_found" },
    ]);
    expect(sent(chat.forgetKnowHow("k-3", "all"))).toEqual([{ type: "know_how_forget", opId: "k-3", all: true }]);
  });

  it("says it was not answered when the connection closes first", () => {
    const chat = opened(82);
    chat.readKnowHow("k-1");
    expect(chat.disconnected().events).toContainEqual({ kind: "journal_result", opId: "k-1", outcome: "offline" });
  });

  it("does not offer it on a companion's connection", () => {
    const chat = opened(82, "companion");
    expect(chat.takesKnowHow).toBe(false);
  });
});

describe("the person's standing instructions (capability know_how_told)", () => {
  const told = (id: number, text = `Never book before 9am ${id}.`) => ({ id, text, at: STAMP });
  const frame = (value: Record<string, unknown>) => knowHowFrameSchema.safeParse({ type: "know_how", opId: "a", lines: [], ...value }).success;
  const answer = { type: "know_how", opId: "k-1", lines: [line(1)], told: [told(7)] } as unknown as ServerFrame;

  it("are lines of the person's own words, a link allowed, none twice and none beside a code", () => {
    expect(frame({ told: [] })).toBe(true);
    expect(frame({ told: [told(2, "Send receipts to https://example.com/r <like this>.")] })).toBe(true);
    expect(frame({ told: [told(2, "é".repeat(KNOW_TOLD_POINTS))] })).toBe(true);
    for (const bad of ["é".repeat(KNOW_TOLD_POINTS + 1), "Two\nlines.", " padded ", ""]) {
      expect(frame({ told: [told(2, bad)] }), bad).toBe(false);
    }
    expect(frame({ told: Array.from({ length: KNOW_HOW_MAX_TOLD + 1 }, (_, k) => told(k + 1)) })).toBe(false);
    expect(frame({ told: [told(2), told(2, "Another.")] })).toBe(false);
    expect(frame({ told: [], code: "busy" })).toBe(false);
  });

  it("reach a connection that speaks it, and are left out for one that does not", () => {
    const chat = opened(82);
    chat.readKnowHow("k-1");
    const speaking = encodeServerFrame(answer, { minor: CAPS_MINOR, caps: new Set(["know_how_told"]) });
    expect(chat.received(speaking).events).toEqual([{ kind: "know_how", opId: "k-1", lines: [line(1)], told: [told(7)] }]);
    for (const speech of [KNOW_HOW_MINOR, { minor: CAPS_MINOR, caps: new Set<string>() }]) {
      const old = JSON.parse(encodeServerFrame(answer, speech));
      expect(old).not.toHaveProperty("told");
      expect(old).toMatchObject({ lines: [line(1)] });
    }
  });
});
