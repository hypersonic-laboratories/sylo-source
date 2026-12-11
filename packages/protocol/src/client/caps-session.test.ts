// What the session says of capabilities (rule 10): `hello.caps` as `zone` is sent, and what its connection speaks once the `welcome` has settled them.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR, type Cap, speaks } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const idle: ServerFrame = { type: "presence", state: "idle", since: 1 };
const pong: ServerFrame = { type: "pong" };
const welcomeAt = (minor: number, caps?: string[]): ServerFrame => ({
  type: "welcome",
  minor,
  latestSeq: 0,
  serverMinor: minor,
  ...(caps === undefined ? {} : { caps }),
});

function chatWith(caps?: readonly Cap[]): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    ...(caps === undefined ? {} : { caps }),
  });
}

function hello(step: Step): ClientFrame {
  const decoded = decodeClientFrame(step.frames[0] ?? "");
  if (!decoded.ok) {
    throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
  }
  return decoded.frame;
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): void {
  for (const frame of frames) {
    chat.received(encodeServerFrame(frame));
  }
}

describe("hello.caps", () => {
  it("names the capabilities the build has code for on a first connection", () => {
    expect(hello(chatWith(["tapped"]).connected())).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0, caps: ["tapped"] });
  });

  it("names every capability that has no minor when the build is not given a list, and none for an empty list", () => {
    // `signin_answers` is a fact of the device and is said only while it can answer (below)
    expect(hello(chatWith().connected())).toEqual({
      type: "hello",
      minor: SESSION_MINOR,
      afterSeq: 0,
      caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers"),
    });
    expect(hello(chatWith([]).connected())).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
  });

  it("names signin_answers only while the device can answer a sign-in, and asks for a new connection when that changes under an open one", () => {
    const chat = chatWith(["tapped", "signin_answers"]);
    expect(hello(chat.connected())).toMatchObject({ caps: ["tapped"] });
    // the open connection said no: saying yes needs another one
    expect(chat.setSigninAnswers(true)).toBe(true);
    chat.disconnected();
    expect(hello(chat.connected())).toMatchObject({ caps: ["tapped", "signin_answers"] });
    expect(chat.setSigninAnswers(true)).toBe(false);
    expect(chat.setSigninAnswers(false)).toBe(true);
    chat.disconnected();
    // nothing open: nothing to remake
    expect(chat.setSigninAnswers(true)).toBe(false);
    expect(hello(chat.connected())).toMatchObject({ caps: ["tapped", "signin_answers"] });
  });

  it("is left out for a Sylo whose latest welcome said it speaks less than CAPS_MINOR, and sent again to one that speaks it", () => {
    const chat = chatWith(["tapped"]);
    chat.connected();
    feed(chat, welcomeAt(CAPS_MINOR, []), idle, pong);
    chat.disconnected();
    expect(hello(chat.connected())).toMatchObject({ caps: ["tapped"] });
    feed(chat, welcomeAt(CAPS_MINOR - 1), idle, pong);
    chat.disconnected();
    expect(hello(chat.connected())).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
    feed(chat, welcomeAt(CAPS_MINOR, []), idle, pong);
    chat.disconnected();
    expect(hello(chat.connected())).toMatchObject({ caps: ["tapped"] });
  });

  it("is left out after a hello was refused, until a welcome names CAPS_MINOR again", () => {
    const chat = chatWith(["tapped"]);
    chat.connected();
    feed(chat, { type: "error", code: "invalid_frame", version: "1.18" });
    chat.disconnected();
    expect(hello(chat.connected())).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
    feed(chat, welcomeAt(CAPS_MINOR, []), idle, pong);
    chat.disconnected();
    expect(hello(chat.connected())).toMatchObject({ caps: ["tapped"] });
  });
});

describe("the connection's speech", () => {
  it("is the welcome's minor and its caps, and speaks a capability exactly when the welcome named it", () => {
    const chat = chatWith(["tapped"]);
    expect(chat.speech).toEqual({ minor: 0, caps: new Set() });
    chat.connected();
    feed(chat, welcomeAt(CAPS_MINOR, ["tapped"]), idle, pong);
    expect(chat.speech).toEqual({ minor: CAPS_MINOR, caps: new Set(["tapped"]) });
    expect(speaks(chat.speech, "tapped")).toBe(true);
  });

  it("holds no capability from a welcome that names none, and forgets the last connection's on the next welcome", () => {
    const chat = chatWith(["tapped"]);
    chat.connected();
    feed(chat, welcomeAt(CAPS_MINOR, ["activity"]), idle, pong);
    expect(chat.speech.caps).toEqual(new Set(["activity"]));
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAt(CAPS_MINOR - 1), idle, pong);
    expect(chat.speech).toEqual({ minor: CAPS_MINOR - 1, caps: new Set() });
  });
});
