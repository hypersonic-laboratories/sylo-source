// The person's ideas on the clients' shared side (client protocol, rules 493 to 503): what a session sends for a screen that lists the ideas and
// for the two ops, what it holds of every frame your Sylo sends, and what it does across connections, keys and older Sylos.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, IDEAS_MINOR, type ServerFrame } from "./frames.ts";
import type { IdeaWire } from "./ideas.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 16, 12, 0, 0);

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `id-${next}`;
    },
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame.type === "ping" ? [] : [decoded.frame];
  });
}

function hear(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

const ID_A = "01HZZZZZZZZZZZZZZZZZZZZZZA";
const ID_B = "01HZZZZZZZZZZZZZZZZZZZZZZB";

function idea(id: string, title = "I can draft your reply to Kunwar"): IdeaWire {
  return {
    id,
    section: "time",
    icon: "newspaper",
    title,
    body: "His follow-up is still unanswered.",
    why: "I picked this because you wrote that Kunwar is waiting.",
    does: [{ name: "A draft reply", line: "Short, in your voice." }],
    basis: [{ kind: "note", line: "From Mepedia: Kunwar is waiting" }],
    createdAt: AT,
    expiresAt: AT + 86_400_000,
  };
}

function onMinor(minor: number, chat = session()): ChatSession {
  chat.connected();
  hear(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: Math.max(minor, 10) }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return chat;
}

/** The request id of the `ideas_list` the session sent last. */
function requestOf(step: Step): string {
  const frame = sent(step).find((each) => each.type === "ideas_list");
  if (frame?.type !== "ideas_list") {
    throw new Error("no list was asked for");
  }
  return frame.requestId;
}

describe("the person's ideas on a session", () => {
  it("speaks the minor that added the ideas, and takes them only on a connection of it", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(IDEAS_MINOR);
    const chat = session();
    expect(chat.takesIdeas).toBe(false);
    expect(onMinor(IDEAS_MINOR, chat).takesIdeas).toBe(true);
    expect(onMinor(IDEAS_MINOR - 1).takesIdeas).toBe(false);
  });

  it("asks for the list when a screen shows it, holds what comes, and lets it go with the screen", () => {
    const chat = onMinor(IDEAS_MINOR);
    expect(chat.ideas.status).toBe("idle");
    const asked = chat.listIdeas();
    const requestId = requestOf(asked);
    expect(chat.ideas.status).toBe("loading");
    const told = hear(chat, { type: "ideas", requestId, store: "store-a", generating: true, ideas: [idea(ID_A), idea(ID_B, "I can plan your trip")] });
    expect(told.events).toContainEqual({ kind: "ideas" });
    expect(chat.ideas).toMatchObject({ status: "ready", generating: true, readAt: AT });
    expect(chat.ideas.ideas.map((each) => each.id)).toEqual([ID_A, ID_B]);
    chat.forgetIdeas();
    expect(chat.ideas).toMatchObject({ status: "idle", ideas: [] });
  });

  it("drops an answer to a list it did not ask for, and takes a telling only while a screen wants the ideas", () => {
    const chat = onMinor(IDEAS_MINOR);
    const requestId = requestOf(chat.listIdeas());
    hear(chat, { type: "ideas", requestId: "other", store: "store-a", generating: false, ideas: [idea(ID_A)] });
    expect(chat.ideas.ideas).toEqual([]);
    hear(chat, { type: "ideas", requestId, store: "store-a", generating: false, ideas: [idea(ID_A)] });
    hear(chat, { type: "ideas", store: "store-a", generating: false, ideas: [] });
    expect(chat.ideas.ideas).toEqual([]);
    chat.forgetIdeas();
    hear(chat, { type: "ideas", store: "store-a", generating: false, ideas: [idea(ID_B)] });
    expect(chat.ideas.ideas).toEqual([]);
  });

  it("drops what it holds when the store changes under it", () => {
    const chat = onMinor(IDEAS_MINOR);
    const requestId = requestOf(chat.listIdeas());
    hear(chat, { type: "ideas", requestId, store: "store-a", generating: false, ideas: [idea(ID_A)] });
    hear(chat, { type: "ideas", store: "store-b", generating: false, ideas: [idea(ID_B)] });
    expect(chat.ideas.ideas.map((each) => each.id)).toEqual([ID_B]);
  });

  it("reads a list refused for want of keys as locked, and asks again when your Sylo wakes", () => {
    const chat = onMinor(IDEAS_MINOR);
    const requestId = requestOf(chat.listIdeas());
    hear(chat, { type: "ideas", requestId, generating: false, ideas: [], code: "no_keys" });
    expect(chat.ideas.status).toBe("locked");
    hear(chat, { type: "presence", state: "sleeping", since: AT });
    const woke = hear(chat, { type: "presence", state: "idle", since: AT });
    expect(sent(woke).some((frame) => frame.type === "ideas_list")).toBe(true);
    expect(chat.ideas.status).toBe("loading");
  });

  it("reads any other refusal as busy, and Try again asks once more", () => {
    const chat = onMinor(IDEAS_MINOR);
    const requestId = requestOf(chat.listIdeas());
    hear(chat, { type: "ideas", requestId, generating: false, ideas: [], code: "busy" });
    expect(chat.ideas.status).toBe("busy");
    const retry = requestOf(chat.listIdeas());
    expect(retry).not.toBe(requestId);
    expect(chat.ideas.status).toBe("loading");
  });

  it("sends a state change once and an answer to it once, and tells the screen each", () => {
    const chat = onMinor(IDEAS_MINOR);
    chat.listIdeas();
    const step = chat.setIdeaState("op-1", ID_A, "dismissed");
    expect(sent(step)).toEqual([{ type: "idea_state", opId: "op-1", idea: ID_A, state: "dismissed" }]);
    expect(chat.ideas.ops.has("op-1")).toBe(true);
    expect(sent(chat.setIdeaState("op-1", ID_A, "dismissed"))).toEqual([]);
    const done = hear(chat, { type: "idea_result", opId: "op-1", outcome: "done" });
    expect(done.events).toContainEqual({ kind: "idea_result", opId: "op-1", outcome: "done" });
    expect(chat.ideas.ops.has("op-1")).toBe(false);
    expect(hear(chat, { type: "idea_result", opId: "op-1", outcome: "done" }).events).toEqual([]);
  });

  it("sends a thumb, and a refusal carries its code", () => {
    const chat = onMinor(IDEAS_MINOR);
    chat.listIdeas();
    expect(sent(chat.rateIdea("op-2", ID_A, "up"))).toEqual([{ type: "idea_rate", opId: "op-2", idea: ID_A, rating: "up" }]);
    const refused = hear(chat, { type: "idea_result", opId: "op-2", outcome: "refused", code: "not_found" });
    expect(refused.events).toContainEqual({ kind: "idea_result", opId: "op-2", outcome: "refused", code: "not_found" });
  });

  it("answers an op offline when nothing is open or the connection closes first, and unsupported on an older Sylo", () => {
    const closed = session();
    expect(closed.rateIdea("op-3", ID_A, "up").events).toContainEqual({ kind: "idea_result", opId: "op-3", outcome: "offline" });
    const old = onMinor(IDEAS_MINOR - 1);
    expect(old.setIdeaState("op-4", ID_A, "open").events).toContainEqual({ kind: "idea_result", opId: "op-4", outcome: "unsupported" });
    const chat = onMinor(IDEAS_MINOR);
    chat.setIdeaState("op-5", ID_A, "chatted");
    const gone = chat.disconnected();
    expect(gone.events).toContainEqual({ kind: "idea_result", opId: "op-5", outcome: "offline" });
  });

  it("asks for the list again on a new connection while a screen wants it, and shows an older Sylo nothing", () => {
    const chat = onMinor(IDEAS_MINOR);
    const requestId = requestOf(chat.listIdeas());
    hear(chat, { type: "ideas", requestId, store: "store-a", generating: false, ideas: [idea(ID_A)] });
    chat.disconnected();
    expect(chat.ideas.status).toBe("offline");
    expect(chat.ideas.ideas).toHaveLength(1);
    chat.connected();
    const welcomed = hear(chat, { type: "welcome", minor: IDEAS_MINOR, latestSeq: 0, serverMinor: IDEAS_MINOR });
    expect(sent(welcomed).some((frame) => frame.type === "ideas_list")).toBe(true);
    const older = onMinor(IDEAS_MINOR - 1);
    older.listIdeas();
    expect(older.ideas).toMatchObject({ status: "unavailable", ideas: [] });
  });
});

describe("the ideas on a sealed Sylo whose keys went", () => {
  const signer = { session: (activationKey: string) => ({ type: "session" as const, intent: activationKey, sealedKeys: "AA" }) };
  const clock = { at: AT };

  function sealed(): ChatSession {
    let next = 0;
    clock.at = AT;
    const chat = new ChatSession({ afterSeq: 0, now: () => clock.at, signer, newId: () => `id-${++next}` });
    chat.connected();
    hear(
      chat,
      { type: "welcome", minor: IDEAS_MINOR, latestSeq: 0, serverMinor: IDEAS_MINOR, activationKey: "key-1" },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
      { type: "pong" },
    );
    return chat;
  }

  const types = (step: Step): string[] => sent(step).map((frame) => frame.type);

  it("sends a state change or a rating again once the session it asked for is signed, and tells the person nothing of the refusal", () => {
    const chat = sealed();
    expect(types(chat.setIdeaState("op-1", ID_A, "dismissed"))).toEqual(["idea_state"]);
    expect(hear(chat, { type: "idea_result", opId: "op-1", outcome: "refused", code: "no_keys" }).events).toEqual([]);
    expect(types(hear(chat, { type: "rekey", activationKey: "key-1" }))).toEqual(["session", "idea_state"]);
    expect(hear(chat, { type: "idea_result", opId: "op-1", outcome: "done" }).events).toContainEqual({ kind: "idea_result", opId: "op-1", outcome: "done" });
    chat.rateIdea("op-2", ID_A, "up");
    hear(chat, { type: "idea_result", opId: "op-2", outcome: "refused", code: "no_keys" });
    expect(types(hear(chat, { type: "rekey", activationKey: "key-1" }))).toEqual(["session", "idea_rate"]);
    // A second refusal, or a refusal for another reason, is told as it is.
    expect(hear(chat, { type: "idea_result", opId: "op-2", outcome: "refused", code: "no_keys" }).events).toContainEqual({
      kind: "idea_result",
      opId: "op-2",
      outcome: "refused",
      code: "no_keys",
    });
  });

  it("sends the op again at once when the rekey and its session came before the refusal, and gives it up after thirty seconds of waiting", () => {
    const chat = sealed();
    hear(chat, { type: "presence", state: "sleeping", since: AT });
    expect(types(chat.setIdeaState("op-1", ID_A, "dismissed"))).toEqual(["session", "idea_state"]);
    expect(types(hear(chat, { type: "rekey", activationKey: "key-2" }))).toEqual(["session"]);
    const refused = hear(chat, { type: "idea_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(refused.events).toEqual([]);
    expect(types(refused)).toEqual(["idea_state"]);
    hear(chat, { type: "idea_result", opId: "op-1", outcome: "done" });
    chat.rateIdea("op-2", ID_A, "down");
    hear(chat, { type: "idea_result", opId: "op-2", outcome: "refused", code: "no_keys" });
    clock.at += 30_000;
    expect(hear(chat, { type: "pong" }).events).toContainEqual({ kind: "idea_result", opId: "op-2", outcome: "refused", code: "no_keys" });
    hear(chat, { type: "presence", state: "sleeping", since: AT });
    expect(types(hear(chat, { type: "presence", state: "idle", since: AT }))).toEqual([]);
  });
});
