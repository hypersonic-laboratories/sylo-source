// The clients' session and signing in from a device (client protocol, rules 591 to 600): the requests it holds while open or filling, a
// reconnect's sync naming them again, and a full device's answer or decline sent once; a companion and an older Sylo take none.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, CODEC_MINOR, type ServerFrame, SIGNIN_CODE_MINOR, SIGNIN_LINK_MINOR, SIGNIN_MINOR, type SigninFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 19, 12, 0, 0);

function session(companion = false): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    ...(companion ? { companion: true } : {}),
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
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, CODEC_MINOR)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

/** A device's connection of `minor`, its sync over, with `synced` frames in the sync. */
function opened(chat = session(), minor = SESSION_MINOR, ...synced: ServerFrame[]): ChatSession {
  chat.connected();
  feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, ...synced, { type: "pong" });
  return chat;
}

const request = (requestId: string, state: SigninFrame["state"] = "open", more: Partial<SigninFrame> = {}): SigninFrame => ({
  type: "signin",
  requestId,
  state,
  runId: "run-7",
  fill: "AAECAwQFBgcICQoLDA0ODw",
  key: "A".repeat(136),
  origin: "https://login.example.com",
  top: "https://www.example.com",
  field: "password",
  username: true,
  expires: AT + 540_000,
  ...more,
});
const SEAL = "B".repeat(1368);

describe("sign-in requests in the session", () => {
  it("holds a request while it is open or filling, and tells each change", () => {
    const chat = opened();
    expect(chat.takesSignins).toBe(true);
    expect(feed(chat, request("req-1")).events).toEqual([{ kind: "signin", request: request("req-1") }]);
    expect(chat.signins.get("req-1")?.state).toBe("open");
    feed(chat, request("req-1", "filling", { mine: true }));
    expect(chat.signins.get("req-1")).toMatchObject({ state: "filling", mine: true });
    expect(feed(chat, request("req-1", "filled", { mine: true })).events).toEqual([{ kind: "signin", request: request("req-1", "filled", { mine: true }) }]);
    expect(chat.signins.has("req-1")).toBe(false);
  });

  it("answers an open request once from the person, and sends it again after a sync that still shows the request open", () => {
    const chat = opened();
    feed(chat, request("req-1"));
    const answered = chat.answerSignin("req-1", SEAL);
    expect(sent(answered)).toEqual([{ type: "signin_answer", requestId: "req-1", sealed: SEAL }]);
    expect(answered.events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "sent" }]);
    const again = chat.answerSignin("req-1", SEAL);
    expect(again.frames).toEqual([]);
    expect(again.events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "closed" }]);
    // The answer went into a socket that was already dead: the reconnect's sync names the request open, so the same answer goes again.
    chat.disconnected();
    chat.connected();
    const welcome = feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-1"));
    expect(sent(welcome)).toEqual([]);
    const synced = feed(chat, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(sent(synced)).toEqual([{ type: "signin_answer", requestId: "req-1", sealed: SEAL }]);
    expect(chat.signins.get("req-1")?.state).toBe("open");
    // The person cannot answer a second time, and a decline sent this way is held the same.
    expect(chat.answerSignin("req-1", SEAL).frames).toEqual([]);
    expect(chat.declineSignin("req-1").frames).toEqual([]);
  });

  it("keeps an answer or a decline given while the connection is down as queued, and sends it once, after the first sync that shows that request open", () => {
    const chat = opened();
    feed(chat, request("req-1"), request("req-2"));
    chat.disconnected();
    const answered = chat.answerSignin("req-1", SEAL);
    const declined = chat.declineSignin("req-2");
    expect(answered.frames).toEqual([]);
    expect(declined.frames).toEqual([]);
    expect(answered.events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "queued" }]);
    expect(declined.events).toEqual([{ kind: "signin_sent", requestId: "req-2", outcome: "queued" }]);
    expect(chat.signinReplyOf("req-1")).toBe("answer");
    expect(chat.signinReplyOf("req-2")).toBe("decline");
    // a second word for the same request is refused, whatever the connection
    expect(chat.declineSignin("req-1").events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "closed" }]);
    chat.connected();
    // nothing goes before the sync is over, and then each goes once
    expect(sent(feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-1"), request("req-2")))).toEqual(
      [],
    );
    expect(sent(feed(chat, { type: "presence", state: "idle", since: AT }, { type: "pong" }))).toEqual([
      { type: "signin_answer", requestId: "req-1", sealed: SEAL },
      { type: "signin_decline", requestId: "req-2" },
    ]);
  });

  it("never sends a queued word for a request the sync does not show open: filled, declined elsewhere, or not named", () => {
    const chat = opened();
    feed(chat, request("req-1"), request("req-2"), request("req-3"));
    chat.disconnected();
    chat.answerSignin("req-1", SEAL);
    chat.declineSignin("req-2");
    chat.answerSignin("req-3", SEAL);
    chat.connected();
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-1", "filling"), request("req-2", "declined"));
    expect(sent(feed(chat, { type: "presence", state: "idle", since: AT }, { type: "pong" }))).toEqual([]);
    expect(chat.signinReplyOf("req-1")).toBeUndefined();
    expect(chat.signinReplyOf("req-2")).toBeUndefined();
    expect(chat.signinReplyOf("req-3")).toBeUndefined();
    // a later sync that shows one open again sends nothing: the word is gone with the request's leaving open
    chat.disconnected();
    chat.connected();
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-3"));
    expect(sent(feed(chat, { type: "presence", state: "idle", since: AT }, { type: "pong" }))).toEqual([]);
  });

  it("keeps a word across a restart: restored replies go after the first sync that shows the request open, and only those that are this device's own", () => {
    const first = opened();
    feed(first, request("req-1"), request("req-2"));
    first.disconnected();
    first.answerSignin("req-1", SEAL);
    first.declineSignin("req-2");
    const kept = first.signinReplies;
    expect(Object.keys(kept)).toEqual(["req-1", "req-2"]);
    const wires = Object.values(kept).map((reply) => reply.wire);
    const second = session();
    second.restoreSigninReplies({
      ...kept,
      // another request's wire, a wire of the other kind, and garbage are all ignored
      "req-3": { kind: "decline", wire: wires.at(0) ?? "" },
      "req-4": { kind: "answer", wire: wires.at(1) ?? "" },
      "req-5": { kind: "answer", wire: "nonsense" },
    });
    expect(Object.keys(second.signinReplies)).toEqual(["req-1", "req-2"]);
    second.connected();
    feed(second, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-1"));
    expect(sent(feed(second, { type: "presence", state: "idle", since: AT }, { type: "pong" }))).toEqual([
      { type: "signin_answer", requestId: "req-1", sealed: SEAL },
    ]);
    // req-2 was not named: its word is dropped
    expect(second.signinReplyOf("req-2")).toBeUndefined();
    expect(second.signinReplyOf("req-1")).toBe("answer");
    // the restored word counts as given: a second one is refused
    expect(second.declineSignin("req-1").events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "closed" }]);
  });

  it("settles a word that comes back after the first sync as a sync does: sends the one whose request shows open, says so, and drops the rest", () => {
    const first = opened();
    feed(first, request("req-1"), request("req-2"));
    first.disconnected();
    first.answerSignin("req-1", SEAL, "saved");
    first.declineSignin("req-2");
    const kept = first.signinReplies;
    // how it was given is kept beside the frame, and nothing else of it
    expect(kept["req-1"]).toEqual({ kind: "answer", how: "saved", wire: expect.any(String), request: request("req-1") });
    // this launch is connected and synced, with only req-1 open, before its cache gives the words back
    const second = opened(session(), SESSION_MINOR, request("req-1"), request("req-2", "declined"));
    // the kind it comes back with is the one the cache holds
    const given = Object.fromEntries(Object.entries(kept).map(([id, reply]) => [id, id === "req-1" ? { ...reply, how: "typed" as const } : reply]));
    const step = second.restoreSigninReplies(given);
    expect(sent(step)).toEqual([{ type: "signin_answer", requestId: "req-1", sealed: SEAL }]);
    expect(step.events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "sent" }]);
    expect(second.signinReplyOf("req-1")).toBe("answer");
    expect(second.signinHowOf("req-1")).toBe("typed");
    expect(second.signinReplyOf("req-2")).toBeUndefined();
  });

  it("keeps the request beside the word, and draws it back before the connection says anything: a signin event each, held apart from what the server named", () => {
    const first = opened();
    feed(first, request("req-1"), request("req-2"));
    first.disconnected();
    first.answerSignin("req-1", SEAL, "saved");
    first.declineSignin("req-2");
    const kept = first.signinReplies;
    expect(kept["req-2"]).toEqual({ kind: "decline", wire: expect.any(String), request: request("req-2") });
    const second = session();
    const step = second.restoreSigninReplies(kept);
    expect(step.events).toEqual([
      { kind: "signin", request: request("req-1") },
      { kind: "signin", request: request("req-2") },
    ]);
    expect([...second.keptSignins.keys()]).toEqual(["req-1", "req-2"]);
    // what the server has not said is not the server's: nothing is held as named, and nothing goes out before a sync
    expect([...second.signins.keys()]).toEqual([]);
    expect(step.frames).toEqual([]);
    // the first frame the server sends for a request replaces it
    second.connected();
    feed(second, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-1"));
    expect([...second.keptSignins.keys()]).toEqual(["req-2"]);
  });

  it("ends a request drawn from what was kept when the sync does not name it, and when it names it otherwise says how it ended", () => {
    const first = opened();
    feed(first, request("req-1"), request("req-2"), request("req-3"));
    first.disconnected();
    first.answerSignin("req-1", SEAL);
    first.answerSignin("req-2", SEAL);
    first.declineSignin("req-3");
    const second = session();
    second.restoreSigninReplies(first.signinReplies);
    second.connected();
    feed(second, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-1"), request("req-3", "declined"));
    const synced = feed(second, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(synced.events.filter((event) => event.kind === "signin_gone")).toEqual([{ kind: "signin_gone", requestId: "req-2" }]);
    expect(second.keptSignins.size).toBe(0);
    expect(Object.keys(second.signinReplies)).toEqual(["req-1"]);
  });

  it("draws nothing for a kept request that is not the open signin of that very request, or on a companion's connection, and the word stands", () => {
    const first = opened();
    feed(first, request("req-1"));
    first.disconnected();
    first.answerSignin("req-1", SEAL);
    const reply = first.signinReplies["req-1"] as NonNullable<(typeof first.signinReplies)[string]>;
    for (const wrong of [request("req-9"), request("req-1", "filling", { mine: true }), { ...request("req-1"), nonsense: true }, "text"]) {
      const second = session();
      second.restoreSigninReplies({ "req-1": { ...reply, request: wrong as never } });
      expect(second.signinReplyOf("req-1")).toBe("answer");
      expect(second.keptSignins.size).toBe(0);
      expect(second.signinReplies["req-1"]).toEqual({ kind: "answer", wire: reply.wire });
    }
    const companion = session(true);
    companion.restoreSigninReplies({ "req-1": reply });
    expect(companion.keptSignins.size).toBe(0);
  });

  it("drops a held answer once the request shows any other state, or the sync no longer names it", () => {
    const chat = opened();
    feed(chat, request("req-1"), request("req-2"), request("req-3"));
    chat.answerSignin("req-1", SEAL);
    chat.answerSignin("req-2", SEAL);
    expect(sent(chat.declineSignin("req-3"))).toEqual([{ type: "signin_decline", requestId: "req-3" }]);
    feed(chat, request("req-1", "filling", { mine: true }));
    chat.disconnected();
    chat.connected();
    // req-1 is filling, req-2 is not named by the sync, req-3 is still open: only the open one's decline goes again.
    feed(
      chat,
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      request("req-1", "filling", { mine: true }),
      request("req-3"),
    );
    const synced = feed(chat, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    expect(sent(synced)).toEqual([{ type: "signin_decline", requestId: "req-3" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-3", "declined"));
    expect(sent(feed(chat, { type: "presence", state: "idle", since: AT }, { type: "pong" }))).toEqual([]);
  });

  it("declines an open request, and sends nothing for one that isn't open or that it never held", () => {
    const chat = opened();
    feed(chat, request("req-1"), request("req-2", "filling"));
    expect(sent(chat.declineSignin("req-1"))).toEqual([{ type: "signin_decline", requestId: "req-1" }]);
    expect(chat.answerSignin("req-2", SEAL).events).toEqual([{ kind: "signin_sent", requestId: "req-2", outcome: "closed" }]);
    expect(chat.answerSignin("req-9", SEAL).events).toEqual([{ kind: "signin_sent", requestId: "req-9", outcome: "closed" }]);
    expect(chat.answerSignin("not a request id", SEAL).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("refuses a seal the codec wouldn't send, and counts it as no answer", () => {
    const chat = opened();
    feed(chat, request("req-1"));
    expect(chat.answerSignin("req-1", "not base64url!").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(sent(chat.answerSignin("req-1", SEAL))).toEqual([{ type: "signin_answer", requestId: "req-1", sealed: SEAL }]);
  });

  it("says a request the sync no longer names ended while the device was away, and keeps those it names", () => {
    const chat = opened();
    feed(chat, request("req-1"), request("req-2"));
    chat.disconnected();
    // the person's word is kept for the connection, not lost to its being down
    const queued = chat.answerSignin("req-2", SEAL);
    expect(queued.frames).toEqual([]);
    expect(queued.events).toEqual([{ kind: "signin_sent", requestId: "req-2", outcome: "queued" }]);
    chat.connected();
    const welcome = feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, request("req-2"));
    expect(welcome.events.filter((event) => event.kind === "signin_gone")).toEqual([]);
    const synced = feed(chat, { type: "pong" });
    expect(sent(synced)).toEqual([{ type: "signin_answer", requestId: "req-2", sealed: SEAL }]);
    expect(synced.events.filter((event) => event.kind === "signin_gone")).toEqual([{ kind: "signin_gone", requestId: "req-1" }]);
    expect([...chat.signins.keys()]).toEqual(["req-2"]);
  });

  it("takes none on a companion's connection or on an older Sylo's", () => {
    const companion = session(true);
    const key = "A".repeat(40);
    const challenge = "c".repeat(43);
    companion.connected();
    feed(companion, { type: "welcome", minor: SESSION_MINOR, serverMinor: SESSION_MINOR, activationKey: key, challenge });
    companion.prove(challenge, { grant: "g".repeat(200), proof: "p".repeat(100) });
    feed(companion, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, activationKey: key }, { type: "pong" });
    expect(companion.takesSignins).toBe(false);
    expect(feed(companion, request("req-1")).events.filter((event) => event.kind === "signin")).toEqual([]);
    expect(companion.answerSignin("req-1", SEAL).events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "unsupported" }]);
    const older = opened(session(), SIGNIN_MINOR - 1);
    expect(older.takesSignins).toBe(false);
    expect(older.declineSignin("req-1").frames).toEqual([]);
  });

  it("asks for the emailed code of an open code request that has mail, and tells how your Sylo's look goes", () => {
    const chat = opened(session(), SIGNIN_CODE_MINOR);
    const code = request("req-1", "open", { field: "code", username: false, parts: 6, mail: true });
    expect(feed(chat, code).events).toEqual([{ kind: "signin", request: code }]);
    expect(chat.takesSigninMail).toBe(true);
    const asked = chat.askSigninMail("req-1");
    expect(sent(asked)).toEqual([{ type: "signin_mail", requestId: "req-1" }]);
    expect(asked.events).toEqual([{ kind: "signin_mail_sent", requestId: "req-1", outcome: "sent" }]);
    expect(feed(chat, { type: "signin_mail", requestId: "req-1", state: "looking" }).events).toEqual([
      { kind: "signin_mail", requestId: "req-1", state: "looking" },
    ]);
    expect(feed(chat, { type: "signin_mail", requestId: "req-1", state: "none" }).events).toEqual([{ kind: "signin_mail", requestId: "req-1", state: "none" }]);
    // The request stays open after none was found: asking again looks again within the same window (rule 739).
    expect(sent(chat.askSigninMail("req-1"))).toEqual([{ type: "signin_mail", requestId: "req-1" }]);
    // A look this device holds no request for is dropped.
    expect(feed(chat, { type: "signin_mail", requestId: "req-9", state: "looking" }).events).toEqual([]);
  });

  it("sends no emailed-code ask for a request without mail, one not open, one answered, or on an older Sylo's connection", () => {
    const chat = opened(session(), SIGNIN_CODE_MINOR);
    feed(chat, request("req-1", "open", { field: "code", username: false }), request("req-2", "filling", { field: "code", username: false, mail: true }));
    feed(chat, request("req-3", "open", { field: "code", username: false, mail: true }));
    expect(chat.askSigninMail("req-1").events).toEqual([{ kind: "signin_mail_sent", requestId: "req-1", outcome: "closed" }]);
    expect(chat.askSigninMail("req-2").frames).toEqual([]);
    chat.answerSignin("req-3", SEAL);
    expect(chat.askSigninMail("req-3").events).toEqual([{ kind: "signin_mail_sent", requestId: "req-3", outcome: "closed" }]);
    expect(chat.askSigninMail("not a request id").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    const older = opened(session(), SIGNIN_CODE_MINOR - 1, request("req-4", "open", { field: "code", username: false }));
    expect(older.takesSignins).toBe(true);
    expect(older.takesSigninMail).toBe(false);
    expect(older.askSigninMail("req-4").events).toEqual([{ kind: "signin_mail_sent", requestId: "req-4", outcome: "unsupported" }]);
    chat.disconnected();
    expect(chat.askSigninMail("req-3").events).toEqual([{ kind: "signin_mail_sent", requestId: "req-3", outcome: "offline" }]);
  });

  it("says `signin_clear` for an open request with mail on a connection of 1.190, once it can, and never keeps it for later", () => {
    const chat = opened(session(), SIGNIN_LINK_MINOR);
    feed(chat, request("req-1", "open", { field: "code", username: false, mail: true }));
    feed(chat, request("req-2", "open", { field: "code", username: false }), request("req-3", "filling", { field: "code", username: false, mail: true }));
    feed(chat, request("req-4", "open", { field: "code", username: false, mail: true }));
    chat.answerSignin("req-4", SEAL);
    expect(chat.takesSigninClear).toBe(true);
    expect(chat.signinClearable("req-1")).toBe(true);
    expect(sent(chat.clearSignin("req-1"))).toEqual([{ type: "signin_clear", requestId: "req-1" }]);
    for (const requestId of ["req-2", "req-3", "req-4", "req-9", "not a request id"]) {
      expect(chat.signinClearable(requestId), requestId).toBe(false);
      expect(chat.clearSignin(requestId).frames, requestId).toEqual([]);
    }
    // a connection that is not open sends nothing and keeps nothing: the word is said again once it is
    chat.disconnected();
    expect(chat.signinClearable("req-1")).toBe(false);
    expect(chat.clearSignin("req-1").frames).toEqual([]);
  });

  it("says no `signin_clear` on a connection below 1.190, whose server has no such word", () => {
    const older = opened(session(), SIGNIN_LINK_MINOR - 1, request("req-1", "open", { field: "code", username: false, mail: true }));
    expect(older.takesSignins).toBe(true);
    expect(older.takesSigninClear).toBe(false);
    expect(older.signinClearable("req-1")).toBe(false);
    expect(older.clearSignin("req-1").frames).toEqual([]);
  });
});
