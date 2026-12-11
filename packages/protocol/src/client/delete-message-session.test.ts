// The clients' session and deleting one message (client protocol, rules 643 to 648): the hello speaks the minor that added it, a deletion is sent on an
// open connection of a full device that takes it and again after each welcome until the server's `message_deleted` comes, and what the server tells
// comes out as an event that takes the deletion's seq.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, MESSAGE_DELETE_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);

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
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

function welcome(minor: number, latestSeq = 0): ServerFrame {
  return { type: "welcome", minor, latestSeq, serverMinor: minor };
}

function opened(minor: number, companion?: true): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", ...(companion === undefined ? {} : { companion }) });
  chat.connected();
  feed(chat, welcome(minor), { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return chat;
}

const deleted = (seq: number, message: number): ServerFrame => ({ type: "message_deleted", seq, at: AT + seq, message });

describe("deleting a message in the session", () => {
  it("says the minor that added it in its hello", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(MESSAGE_DELETE_MINOR);
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    expect(sent(chat.connected())[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
  });

  it("asks at once on an open connection, and tells when the deletion comes, taking its seq", () => {
    const chat = opened(MESSAGE_DELETE_MINOR);
    expect(chat.canDeleteMessages).toBe(true);
    expect(sent(chat.deleteMessage(2))).toEqual([{ type: "delete_message", seq: 2 }]);
    expect(chat.deleting).toEqual([2]);
    const step = feed(chat, deleted(5, 2));
    expect(step.events).toEqual([{ kind: "message_deleted", message: 2, seq: 5 }]);
    expect(chat.deleting).toEqual([]);
    expect(chat.highestSeq).toBe(5);
  });

  it("asks again after each welcome until the deletion comes", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.deleteMessage(2);
    chat.deleteMessage(3);
    chat.connected();
    expect(sent(feed(chat, welcome(MESSAGE_DELETE_MINOR)))).toEqual([
      { type: "delete_message", seq: 2 },
      { type: "delete_message", seq: 3 },
    ]);
    chat.disconnected();
    feed(chat, deleted(6, 2));
    chat.connected();
    expect(sent(feed(chat, welcome(MESSAGE_DELETE_MINOR, 6)))).toEqual([{ type: "delete_message", seq: 3 }]);
  });

  it("passes on a deletion another device asked for, or the replay brings, and takes the reaction pending on the message with it", () => {
    const chat = opened(MESSAGE_DELETE_MINOR);
    chat.react(4, "👍");
    expect(chat.reacting.has(4)).toBe(true);
    expect(feed(chat, deleted(9, 4)).events).toEqual([{ kind: "message_deleted", message: 4, seq: 9 }]);
    expect(chat.reacting.has(4)).toBe(false);
    expect(chat.highestSeq).toBe(9);
  });

  it("keeps the request without sending it on a connection of minor 51, and sends nothing from a browser under a grant", () => {
    const older = opened(MESSAGE_DELETE_MINOR - 1);
    expect(older.canDeleteMessages).toBe(false);
    expect(older.deleteMessage(2).frames).toEqual([]);
    expect(older.deleting).toEqual([2]);
    const browser = opened(MESSAGE_DELETE_MINOR, true);
    expect(browser.canDeleteMessages).toBe(false);
    expect(browser.deleteMessage(2).frames).toEqual([]);
  });

  it("names a message by a seq of 1 or more", () => {
    const chat = opened(MESSAGE_DELETE_MINOR);
    expect(chat.deleteMessage(0).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.deleting).toEqual([]);
  });
});
