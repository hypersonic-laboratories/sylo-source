// A device whose key signs off the thread (the phone's hardware key) answers its session later: the client holds everything else back behind it,
// so the keys still come first, and sends the answer only on the connection and activation key it was asked for.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame, SessionFrame } from "./frames.ts";
import { ChatSession, type SessionSigner, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 12, 12, 0, 0);

function sent(step: Step): ClientFrame[] {
  return step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    return decoded.ok ? [decoded.frame] : [];
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step[] {
  return frames.map((frame) => chat.received(encodeServerFrame(frame)));
}

const frameFor = (what: string): SessionFrame => ({ type: "session", intent: what, sealedKeys: "AA" });
const welcomeOf = (activationKey: string): ServerFrame => ({ type: "welcome", minor: 3, latestSeq: 0, activationKey });
const idle: ServerFrame = { type: "presence", state: "idle", since: AT };

/** A signer whose every signature is a promise the test settles by hand, in the order asked. */
function slowSigner() {
  const asked: { kind: string; key: string; scope?: string; settle: (frame: SessionFrame | undefined) => void; fail: () => void }[] = [];
  const ask = (kind: string, key: string, scope?: string): Promise<SessionFrame | undefined> =>
    new Promise((resolve, reject) => {
      asked.push({ kind, key, ...(scope === undefined ? {} : { scope }), settle: resolve, fail: () => reject(new Error("key gone")) });
    });
  const signer: SessionSigner = {
    session: (key) => ask("session", key),
    subIntent: (key, scope) => ask("sub", key, scope),
  };
  return { signer, asked };
}

function token(step: Step, at = 0): number {
  const one = step.signing?.[at];
  if (one === undefined) {
    throw new Error("the step asked for no signature");
  }
  return one.token;
}

describe("a session signed off the thread", () => {
  it("sends nothing of its own at the welcome, holds the person's message behind the session, and sends the session first once it is signed", () => {
    const { signer, asked } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.send("Sent while away");
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"));
    expect(welcomed).toBeDefined();
    // The welcome's step answers at once: no session yet, and the message that waited is held, not sent ahead of it.
    expect(sent(welcomed as Step).map((frame) => frame.type)).toEqual([]);
    expect(asked.map((one) => [one.kind, one.key])).toEqual([["session", "key-1"]]);
    const held = chat.send("While it signs");
    expect(sent(held)).toEqual([]);
    const done = chat.signed(token(welcomed as Step), frameFor("key-1"));
    expect(sent(done).map((frame) => frame.type)).toEqual(["session", "ping", "send", "send"]);
    expect(sent(done)[0]).toMatchObject({ intent: "key-1" });
    // And what goes after goes straight out again.
    expect(sent(chat.send("After")).map((frame) => frame.type)).toEqual(["send"]);
  });

  it("asks for one signature only while it is on its way, however many ops would sign first", () => {
    const { signer, asked } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"), idle);
    chat.setThread("t-1", { title: "A" });
    expect(asked).toHaveLength(1);
    chat.signed(token(welcomed as Step), frameFor("key-1"));
    expect(asked).toHaveLength(1);
  });

  it("answers each signature once: a second answer for the same token sends nothing", () => {
    const { signer } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"));
    const once = token(welcomed as Step);
    expect(sent(chat.signed(once, frameFor("key-1"))).map((frame) => frame.type)).toContain("session");
    expect(sent(chat.signed(once, frameFor("key-1")))).toEqual([]);
  });

  it("drops a signature that comes after its connection closed, and sends nothing of it on the next one", () => {
    const { signer, asked } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.send("Waiting");
    chat.connected();
    const [first] = feed(chat, welcomeOf("key-1"));
    chat.disconnected();
    expect(sent(chat.signed(token(first as Step), frameFor("key-1")))).toEqual([]);
    chat.connected();
    const [second] = feed(chat, welcomeOf("key-1"));
    expect(asked.map((one) => one.key)).toEqual(["key-1", "key-1"]);
    // The late answer for the first connection, again, still sends nothing; the second's own answer does.
    expect(sent(chat.signed(token(first as Step), frameFor("old")))).toEqual([]);
    const frames = sent(chat.signed(token(second as Step), frameFor("new")));
    expect(frames.filter((frame) => frame.type === "session")).toEqual([frameFor("new")]);
  });

  it("drops a signature that comes after the connection began again before its welcome, with nothing held from the one before", () => {
    const { signer } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [first] = feed(chat, welcomeOf("key-1"));
    chat.connected();
    expect(sent(chat.signed(token(first as Step), frameFor("key-1")))).toEqual([]);
  });

  it("drops a signature for an activation key that is no longer the connection's, and sends only the one for the key it has now", () => {
    const { signer, asked } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [first] = feed(chat, welcomeOf("key-1"));
    const [second] = feed(chat, welcomeOf("key-2"));
    expect(asked.map((one) => one.key)).toEqual(["key-1", "key-2"]);
    expect(sent(chat.signed(token(first as Step), frameFor("key-1")))).toEqual([]);
    expect(sent(chat.signed(token(second as Step), frameFor("key-2"))).filter((frame) => frame.type === "session")).toEqual([frameFor("key-2")]);
  });

  it("goes on without a session when the key can't sign, releasing what was held", () => {
    const { signer } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.send("Waiting");
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"), idle);
    const failed = chat.signed(token(welcomed as Step), undefined);
    expect(sent(failed).map((frame) => frame.type)).toEqual(["send"]);
  });

  it("sends the sub-intent and its connect_account only once it is signed, and not on another connection", () => {
    const { signer, asked } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"));
    chat.signed(token(welcomed as Step), frameFor("key-1"));
    feed(chat, idle, { type: "pong" });
    const asking = chat.connectAccount("connect-1", "gmail", "draft", "web");
    expect(sent(asking)).toEqual([]);
    expect(asked.at(-1)).toMatchObject({ kind: "sub", scope: "connectors" });
    const done = chat.signed(token(asking), frameFor("key-1-sub"));
    expect(sent(done)).toEqual([frameFor("key-1-sub"), { type: "connect_account", connectId: "connect-1", provider: "gmail", level: "draft", return: "web" }]);

    const second = chat.disconnectAccount("remove-1", "conn-1");
    // The connection ends with the sub-intent still on its way: told as not sent, so nothing waits on it for ever.
    expect(chat.disconnected().events).toContainEqual({ kind: "account_not_sent", connectId: "remove-1" });
    expect(sent(chat.signed(token(second), frameFor("late")))).toEqual([]);
  });

  it("tells account_not_sent when the sub-intent can't be signed", () => {
    const { signer } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"));
    chat.signed(token(welcomed as Step), frameFor("key-1"));
    feed(chat, idle, { type: "pong" });
    const asking = chat.connectAccount("connect-1", "gmail", "draft", "web");
    const done = chat.signed(token(asking), undefined);
    expect(sent(done)).toEqual([]);
    expect(done.events).toEqual([{ kind: "account_not_sent", connectId: "connect-1" }]);
  });

  it("answers a request for a scope with a sub-intent once signed, and not twice for a request told again meanwhile", () => {
    const { signer, asked } = slowSigner();
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    const [welcomed] = feed(chat, welcomeOf("key-1"));
    chat.signed(token(welcomed as Step), frameFor("key-1"));
    const request: ServerFrame = { type: "intent_request", requestId: "r-1", state: "open", scope: "connectors", reason: "use" };
    const [first] = feed(chat, request);
    feed(chat, request);
    expect(asked.filter((one) => one.kind === "sub")).toHaveLength(1);
    expect(sent(chat.signed(token(first as Step), frameFor("sub-1")))).toEqual([frameFor("sub-1")]);
  });
  it("keeps the logins lease's sub-intent between the session and the rest, as the synchronous signer does: session, lease, barrier, then what was held", () => {
    const { signer, asked } = slowSigner();
    const caps = new Set(["vault_pod"]);
    const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => "msg-1" });
    chat.send("Waiting");
    chat.holdLoginsLease(true);
    chat.connected();
    const welcome: ServerFrame = { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["vault_pod"], activationKey: "key-1" };
    const welcomed = chat.received(encodeServerFrame(welcome, { minor: CAPS_MINOR, caps }));
    expect(asked.map((one) => one.kind)).toEqual(["session"]);
    const afterSession = chat.signed(token(welcomed), frameFor("key-1"));
    expect(asked.map((one) => [one.kind, one.scope])).toEqual([
      ["session", undefined],
      ["sub", "logins"],
    ]);
    // The session has gone; the lease is still being signed, so the barrier and the message wait behind it.
    expect(sent(afterSession)).toEqual([frameFor("key-1")]);
    const lease = chat.signed(token(afterSession), frameFor("logins-1"));
    expect(sent(lease).map((frame) => frame.type)).toEqual(["session", "ping", "send"]);
    expect(sent(lease)[0]).toEqual(frameFor("logins-1"));
  });
  it("sends nothing when the connection ends or begins again while the lease's sub-intent is still being signed, not even the barrier", () => {
    const { signer } = slowSigner();
    const caps = new Set(["vault_pod"]);
    const welcome: ServerFrame = { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: ["vault_pod"], activationKey: "key-1" };
    for (const how of ["disconnected", "connected"] as const) {
      const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => "msg-1" });
      chat.holdLoginsLease(true);
      chat.connected();
      const welcomed = chat.received(encodeServerFrame(welcome, { minor: CAPS_MINOR, caps }));
      const afterSession = chat.signed(token(welcomed), frameFor("key-1"));
      expect(sent(afterSession)).toEqual([frameFor("key-1")]);
      const lease = token(afterSession);
      const ended = how === "disconnected" ? chat.disconnected() : chat.connected();
      expect(sent(ended).map((frame) => frame.type)).toEqual(how === "disconnected" ? [] : ["hello", "ping"]);
      expect(sent(chat.signed(lease, frameFor("logins-1")))).toEqual([]);
    }
  });
});
