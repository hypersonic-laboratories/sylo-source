// The person's answer to a sign-in request is kept for as long as the request is open, and sealed again by the device when its seal ran out (rule 594):
// the session never sends a seal the box would refuse, holds the choice behind an answer for that one request alone, and keeps nothing for another.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { CODEC_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 31, 20, 0, 0);
const MINUTE = 60_000;
const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";

function session(clock: { now: number } = { now: AT }): ChatSession {
  return new ChatSession({ afterSeq: 0, now: () => clock.now, newId: () => "msg-1" });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, CODEC_MINOR)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

function welcome(chat: ChatSession, ...synced: ServerFrame[]): Step {
  const opened = chat.connected();
  const synced_ = feed(
    chat,
    { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
    { type: "presence", state: "idle", since: AT },
    ...synced,
    {
      type: "pong",
    },
  );
  return { frames: [...opened.frames, ...synced_.frames], events: [...opened.events, ...synced_.events], shouldReconnect: false };
}

const sentAnswers = (step: Step): string[] =>
  step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    return decoded.ok && decoded.frame.type === "signin_answer" ? [decoded.frame.sealed] : [];
  });

const start: ServerFrame = { type: "run_start", runId: "run-7", title: "Sign in to the shop", at: AT - 60_000, thread: "side-1", kind: "browser" };
type SigninServerFrame = Extract<ServerFrame, { type: "signin" }>;
const open = (requestId: string, runId = "run-7"): SigninServerFrame => ({
  type: "signin",
  requestId,
  state: "open",
  runId,
  fill: "AAECAwQFBgcICQoLDA0ODw",
  key: "A".repeat(136),
  origin: ORIGIN,
  top: TOP,
  field: "password",
  username: true,
  expires: AT + 24 * 60 * MINUTE,
});
const kept = (checked = AT) => ({ item: "login-9", exp: AT + 10 * MINUTE, checked });

describe("an answer whose seal ran out", () => {
  it("is sent at once while its seal is good, and says nothing of being stale", () => {
    const chat = session();
    welcome(chat, start, open("req-1"));
    const step = chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    expect(sentAnswers(step)).toEqual(["c2VhbA"]);
    expect(chat.signinStale("req-1")).toBeUndefined();
  });

  it("is not sent after a sync that names its request open once the seal has run out; it is stale, with its choice", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    clock.now = AT + 12 * MINUTE;
    const step = welcome(chat, start, open("req-1"));
    expect(sentAnswers(step)).toEqual([]);
    expect(chat.signinStale("req-1")).toEqual({ how: "saved", kept: kept(), same: true });
    expect(chat.signinReplyOf("req-1")).toBe("answer");
  });

  it("is sent as it is when the seal is still good after a short wait", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    clock.now = AT + 4 * MINUTE;
    expect(sentAnswers(welcome(chat, start, open("req-1")))).toEqual(["c2VhbA"]);
  });

  it("is replaced by one sealed again, which goes at once on a synced connection, once", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    clock.now = AT + 12 * MINUTE;
    welcome(chat, start, open("req-1"));
    const again = { ...kept(), exp: clock.now + 10 * MINUTE };
    expect(sentAnswers(chat.resealSignin("req-1", "bmV3c2VhbA", again))).toEqual(["bmV3c2VhbA"]);
    expect(chat.signinStale("req-1")).toBeUndefined();
    // a later sync that still names it sends the new seal again, never the old one
    chat.disconnected();
    expect(sentAnswers(welcome(chat, start, open("req-1")))).toEqual(["bmV3c2VhbA"]);
  });

  it("is let go when it cannot be sealed again: the card is told, and the person can answer the open request once more", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    clock.now = AT + 12 * MINUTE;
    welcome(chat, start, open("req-1"));
    const released = chat.releaseSignin("req-1");
    expect(released.events).toContainEqual({ kind: "signin_released", requestId: "req-1" });
    expect(chat.signinReplyOf("req-1")).toBeUndefined();
    expect(sentAnswers(chat.answerSignin("req-1", "YWdhaW4", "saved", kept()))).toEqual(["YWdhaW4"]);
  });

  it("says it is not the same request when the server's frame for it names another page, frame or key than the one the person answered", () => {
    for (const change of [
      { top: "https://evil.example.net" },
      { origin: "https://login.evil.example" },
      { key: "B".repeat(136) },
      { fill: "AAECAwQFBgcICQoLDA0ODx" },
    ]) {
      const clock = { now: AT };
      const chat = session(clock);
      welcome(chat, start, open("req-1"));
      chat.disconnected();
      chat.answerSignin("req-1", "c2VhbA", "saved", kept());
      clock.now = AT + 12 * MINUTE;
      welcome(chat, start, { ...open("req-1"), ...change });
      expect(chat.signinStale("req-1"), JSON.stringify(change)).toMatchObject({ same: false });
    }
  });

  it("is dropped, not resealed, when the sync shows its request in any other state or does not name it", () => {
    for (const state of ["declined", "taken", "filling", "expired", "ended"] as const) {
      const clock = { now: AT };
      const chat = session(clock);
      welcome(chat, start, open("req-1"));
      chat.disconnected();
      chat.answerSignin("req-1", "c2VhbA", "saved", kept());
      clock.now = AT + 12 * MINUTE;
      const step = welcome(chat, start, { ...open("req-1"), state });
      expect(sentAnswers(step), state).toEqual([]);
      expect(chat.signinStale("req-1"), state).toBeUndefined();
      expect(chat.signinReplyOf("req-1"), state).toBeUndefined();
      expect(sentAnswers(chat.resealSignin("req-1", "bmV3c2VhbA", kept())), state).toEqual([]);
    }
    const gone = session();
    welcome(gone, start, open("req-1"));
    gone.disconnected();
    gone.answerSignin("req-1", "c2VhbA", "saved", kept());
    welcome(gone, start);
    expect(gone.signinReplyOf("req-1")).toBeUndefined();
  });

  it("carries nothing to another request: a new request of the same task and page has no answer of its own", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    clock.now = AT + 12 * MINUTE;
    // the first request was declined on another device while away, and the task asked again
    const step = welcome(chat, start, { ...open("req-1"), state: "declined" }, open("req-2"));
    expect(sentAnswers(step)).toEqual([]);
    expect(chat.signinReplyOf("req-2")).toBeUndefined();
    expect(chat.signinStale("req-2")).toBeUndefined();
  });

  it("keeps no choice for a decline, and a decline is never stale", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.declineSignin("req-1");
    expect(chat.signinReplies["req-1"]?.kept).toBeUndefined();
    clock.now = AT + 3 * 60 * MINUTE;
    const step = welcome(chat, start, open("req-1"));
    expect(step.frames.map((wire) => decodeClientFrame(wire)).some((decoded) => decoded.ok && decoded.frame.type === "signin_decline")).toBe(true);
    expect(chat.signinStale("req-1")).toBeUndefined();
  });

  it("is kept across a restart of the app with its choice, and refuses a choice that is not ids and times", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", kept());
    const held = JSON.parse(JSON.stringify(chat.signinReplies)) as Record<string, never>;
    expect(held["req-1"]).toMatchObject({ kind: "answer", how: "saved", kept: kept() });
    clock.now = AT + 25 * MINUTE;
    const again = session(clock);
    again.restoreSigninReplies(held);
    expect(again.signinReplies["req-1"]?.kept).toEqual(kept());
    expect(sentAnswers(welcome(again, start, open("req-1")))).toEqual([]);
    expect(again.signinStale("req-1")).toMatchObject({ how: "saved" });

    const bad = session(clock);
    bad.restoreSigninReplies({ "req-1": { ...(held["req-1"] ?? {}), kept: { item: 7, exp: "x" } } } as never);
    expect(bad.signinReplies["req-1"]?.kept).toBeUndefined();
  });

  it("keeps the mark of an answer made by itself across a restart, and reads nothing but that one mark", () => {
    const clock = { now: AT };
    const chat = session(clock);
    welcome(chat, start, open("req-1"));
    chat.disconnected();
    chat.answerSignin("req-1", "c2VhbA", "saved", { ...kept(), byItself: true });
    const held = JSON.parse(JSON.stringify(chat.signinReplies)) as Record<string, never>;
    const again = session(clock);
    again.restoreSigninReplies(held);
    expect(again.signinStale("req-1")).toBeUndefined();
    expect(again.signinReplies["req-1"]?.kept).toEqual({ ...kept(), byItself: true });
    // a mark that is not `true` is not read as one
    const odd = session(clock);
    odd.restoreSigninReplies({ "req-1": { ...(held["req-1"] ?? {}), kept: { ...kept(), byItself: "yes" } } } as never);
    expect(odd.signinReplies["req-1"]?.kept).toEqual(kept());
  });
});
