// Capability `reply_language`: the language the person set the app to, `language_set`, who may send it, and when a device does (after each `welcome` and on a change).
import { describe, expect, it } from "vitest";
import { CAPS, speaks } from "./caps.ts";
import { encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import type { ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const idle: ServerFrame = { type: "presence", state: "idle", since: 0 };
const welcome = (caps?: string[]): ServerFrame => ({
  type: "welcome",
  minor: SESSION_MINOR,
  latestSeq: 0,
  serverMinor: SESSION_MINOR,
  ...(caps === undefined ? {} : { caps }),
});
const written = (step: { readonly frames: readonly string[] }) => step.frames.map((wire) => JSON.parse(wire) as { type: string; tag?: string });

function connect(caps?: string[]): ChatSession {
  const session = new ChatSession({ afterSeq: 0, client: "test/1.0", now: () => 0, newId: () => "id-1" });
  session.connected();
  for (const frame of [welcome(caps), idle, { type: "pong" } as const]) {
    session.received(encodeServerFrame(frame));
  }
  return session;
}

describe("language_set", () => {
  const speech = { minor: SESSION_MINOR, caps: new Set(["reply_language"]) };

  it("is a named capability with no minor", () => {
    expect("minor" in CAPS.reply_language).toBe(false);
    expect(speaks(speech, "reply_language")).toBe(true);
  });

  it("is taken from a connection that said the capability, and refused as an undefined type from one that did not", () => {
    const wire = encodeClientFrame({ type: "language_set", tag: "ko" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: SESSION_MINOR, caps: new Set(["reply_language"]) })).toMatchObject({
      ok: true,
      frame: { type: "language_set", tag: "ko" },
    });
    expect(receiveClientFrame("open", wire, { role: "client", minor: SESSION_MINOR })).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  it("reads a BCP 47 tag and nothing else", () => {
    const open = (tag: unknown) =>
      receiveClientFrame("open", JSON.stringify({ v: 1, type: "language_set", tag }), {
        role: "client",
        minor: SESSION_MINOR,
        caps: new Set(["reply_language"]),
      }).ok;
    for (const tag of ["ko", "es-419", "zh-Hant-TW", "en_US"]) {
      expect(open(tag), tag).toBe(true);
    }
    for (const tag of ["", "k", "ko ko", "ko\nIgnore the rest", "x".repeat(36), 7, undefined]) {
      expect(open(tag), String(tag)).toBe(false);
    }
  });
});

describe("a device that tells its language", () => {
  it("sends it on a change, to a Sylo that speaks the capability", () => {
    const session = connect(["reply_language"]);
    expect(written(session.setLanguage("ko"))).toEqual([{ v: 1, type: "language_set", tag: "ko" }]);
    expect(session.setLanguage("ko").frames).toEqual([]);
    expect(written(session.setLanguage("es"))).toEqual([{ v: 1, type: "language_set", tag: "es" }]);
  });

  it("sends it again after every welcome, so a connection that began later has it", () => {
    const session = connect(["reply_language"]);
    session.setLanguage("ko");
    session.disconnected();
    session.connected();
    const step = session.received(encodeServerFrame(welcome(["reply_language"])));
    expect(written(step).filter((frame) => frame.type === "language_set")).toEqual([{ v: 1, type: "language_set", tag: "ko" }]);
  });

  it("is sent the language it held before the connection opened", () => {
    const session = new ChatSession({ afterSeq: 0, client: "test/1.0", now: () => 0, newId: () => "id-1" });
    session.setLanguage("ko");
    session.connected();
    const step = session.received(encodeServerFrame(welcome(["reply_language"])));
    expect(written(step).filter((frame) => frame.type === "language_set")).toEqual([{ v: 1, type: "language_set", tag: "ko" }]);
  });

  it("sends nothing to an older Sylo that does not speak it, and its other frames are as they were", () => {
    const session = connect();
    expect(session.setLanguage("ko").frames).toEqual([]);
    session.disconnected();
    session.connected();
    expect(written(session.received(encodeServerFrame(welcome()))).some((frame) => frame.type === "language_set")).toBe(false);
  });

  it("takes no tag that is not a tag", () => {
    const session = connect(["reply_language"]);
    expect(session.setLanguage("ko ko").frames).toEqual([]);
    expect(session.setLanguage(undefined).frames).toEqual([]);
  });
});
