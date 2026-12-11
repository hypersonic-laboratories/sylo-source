// Your Sylo's personality as a client holds it (rules 615 to 617): set whole, reset with null, sent again after a sync that doesn't show it, and
// told on each change of the profile.
import { describe, expect, it } from "vitest";
import { estimateTokens } from "../tokens.ts";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, forMinor, MAX_PERSONALITY, MAX_PERSONALITY_TOKENS, PERSONALITY_MINOR, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, personalityProblem, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);
const DEFAULT = "You're warm, friendly and genuinely helpful.";

function session(): ChatSession {
  return new ChatSession({ afterSeq: 0, client: "test-client/1.0", now: () => AT, newId: () => "id-1" });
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
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return {
    frames: steps.flatMap((step) => step.frames),
    events: steps.flatMap((step) => step.events),
    shouldReconnect: steps.some((step) => step.shouldReconnect),
  };
}

const welcomeAt = (minor: number): ServerFrame => ({ type: "welcome", minor, latestSeq: 0, serverMinor: minor });
const idle: ServerFrame = { type: "presence", state: "idle", since: AT };
const pong: ServerFrame = { type: "pong" };
const profile: ServerFrame = { type: "profile", name: "Pip", character: "hedgehog", personality: DEFAULT, at: AT };

function opened(minor = PERSONALITY_MINOR): ChatSession {
  const chat = session();
  chat.connected();
  feed(chat, welcomeAt(minor), idle, pong);
  return chat;
}

describe("your Sylo's personality in the profile", () => {
  it("reads the personality in effect, and whether it is the person's own", () => {
    const chat = opened();
    expect(chat.personality).toBeUndefined();
    feed(chat, profile);
    expect(chat.personality).toEqual({ text: DEFAULT, default: DEFAULT, edited: false });
    feed(chat, { ...profile, personality: "Very terse.", personalityDefault: DEFAULT });
    expect(chat.personality).toEqual({ text: "Very terse.", default: DEFAULT, edited: true });
  });

  it("sends the text with the name and character your Sylo holds, and null to return to the default", () => {
    const chat = opened();
    feed(chat, profile);
    expect(sent(chat.setPersonality("Very terse.\nOne sentence."))).toEqual([
      { type: "profile", name: "Pip", character: "hedgehog", personality: "Very terse.\nOne sentence." },
    ]);
    expect(sent(chat.setPersonality(null))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personality: null }]);
  });

  it("sends it again after a sync that does not show it, until your Sylo does, and null until the default is back", () => {
    const chat = opened();
    feed(chat, profile);
    chat.setPersonality("Very terse.");
    chat.disconnected();
    chat.connected();
    const again = sent(feed(chat, welcomeAt(PERSONALITY_MINOR), profile, idle, pong));
    expect(again).toContainEqual({ type: "profile", name: "Pip", character: "hedgehog", personality: "Very terse." });
    feed(chat, { ...profile, personality: "Very terse.", personalityDefault: DEFAULT });
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomeAt(PERSONALITY_MINOR), { ...profile, personality: "Very terse.", personalityDefault: DEFAULT }, idle, pong))).toEqual([]);

    chat.setPersonality(null);
    chat.disconnected();
    chat.connected();
    const reset = sent(feed(chat, welcomeAt(PERSONALITY_MINOR), { ...profile, personality: "Very terse.", personalityDefault: DEFAULT }, idle, pong));
    expect(reset).toContainEqual({ type: "profile", name: "Pip", character: "hedgehog", personality: null });
    feed(chat, profile);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomeAt(PERSONALITY_MINOR), profile, idle, pong))).toEqual([]);
  });

  describe("a change made while offline joins the others still waiting, in either order", () => {
    const resync = (chat: ChatSession): ClientFrame[] => {
      chat.connected();
      return sent(feed(chat, welcomeAt(PERSONALITY_MINOR), profile, idle, pong));
    };
    const offline = (): ChatSession => {
      const chat = opened();
      feed(chat, profile);
      chat.disconnected();
      return chat;
    };

    it("a personality, then a rename", () => {
      const chat = offline();
      chat.setPersonality("Very terse.");
      chat.setProfile("Maple", "hedgehog");
      expect(resync(chat)).toContainEqual({ type: "profile", name: "Maple", character: "hedgehog", personality: "Very terse." });
    });

    it("a rename, then a personality: the rename is not reverted to the name your Sylo holds", () => {
      const chat = offline();
      chat.setProfile("Maple", "hedgehog");
      chat.setPersonality("Very terse.");
      expect(resync(chat)).toContainEqual({ type: "profile", name: "Maple", character: "hedgehog", personality: "Very terse." });
    });

    it("keeps what it calls the person and the custom words alongside, whichever came first", () => {
      const words = [{ word: "Sylo", heard: ["sylo"] }];
      const first = offline();
      first.setProfile("Maple", "hedgehog", "Jack");
      first.setWords(words);
      first.setPersonality(null);
      expect(resync(first)).toContainEqual({ type: "profile", name: "Maple", character: "hedgehog", personName: "Jack", words, personality: null });
      const second = offline();
      second.setPersonality("Very terse.");
      second.setWords(words);
      second.setProfile("Maple", "fox");
      expect(resync(second)).toContainEqual({ type: "profile", name: "Maple", character: "fox", words, personality: "Very terse." });
    });
  });

  it("takes the longest text that fits its estimated tokens in any script, and refuses a phrase more", () => {
    const edge = (unit: string): { fits: string; over: string } => {
      let fits = "";
      for (;;) {
        const next = `${fits}${unit}`.trimEnd();
        if (personalityProblem(next) !== undefined) {
          return { fits, over: next };
        }
        fits = next;
      }
    };
    const chat = opened();
    feed(chat, profile);
    for (const unit of [
      "Warm and kind. ",
      "Don\u2019t overthink it, it\u2019s fine. ",
      "Sois chaleureux et tr\u00e8s gentil, \u00e0 l\u2019\u00e9coute. ",
      "가나다 ",
      "\u{1F994} ",
    ]) {
      const { fits, over } = edge(unit);
      expect(estimateTokens(fits)).toBeLessThanOrEqual(MAX_PERSONALITY_TOKENS);
      expect(estimateTokens(over)).toBeGreaterThan(MAX_PERSONALITY_TOKENS);
      expect(sent(chat.setPersonality(fits))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personality: fits }]);
      expect(decodeClientFrame(JSON.stringify({ v: 1, type: "profile", name: "Pip", character: "hedgehog", personality: over }))).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
      expect(chat.setPersonality(over).events).toEqual([{ kind: "not_sent", problem: "too_long" }]);
    }
  });

  it("is a standing instruction only a full device gives: a browser companion's is refused, its rename is not", () => {
    const wire = (members: object): string => JSON.stringify({ v: 1, type: "profile", name: "Pip", character: "hedgehog", ...members });
    const onCompanion = { role: "companion", minor: PERSONALITY_MINOR } as const;
    for (const members of [{ personality: "Very terse." }, { personality: null }]) {
      expect(receiveClientFrame("open", wire(members), onCompanion)).toEqual({ ok: false, code: "device_required", close: false });
      expect(receiveClientFrame("open", wire(members), { role: "client", minor: PERSONALITY_MINOR })).toMatchObject({ ok: true });
    }
    expect(receiveClientFrame("open", wire({}), onCompanion)).toMatchObject({ ok: true });
  });

  it("sends nothing on a connection below the minor that added it, and nothing before your Sylo has told its profile", () => {
    const older = opened(PERSONALITY_MINOR - 1);
    feed(older, { type: "profile", name: "Pip", character: "hedgehog", at: AT });
    expect(sent(older.setPersonality("Very terse."))).toEqual([]);
    const early = opened();
    expect(early.setPersonality("Very terse.").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("refuses a text the wire would", () => {
    const chat = opened();
    feed(chat, profile);
    expect(chat.setPersonality("").events).toEqual([{ kind: "not_sent", problem: "empty" }]);
    expect(chat.setPersonality("x".repeat(MAX_PERSONALITY + 1)).events).toEqual([{ kind: "not_sent", problem: "too_long" }]);
    expect(chat.setPersonality(" padded").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.setPersonality("tab\there").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(personalityProblem("x".repeat(MAX_PERSONALITY))).toBeUndefined();
    expect(personalityProblem("two\nlines")).toBeUndefined();
  });

  it("is written to a connection below the minor that added it without it, and to one of the minor with it", () => {
    const told: ServerFrame = { ...profile, personality: "Very terse.", personalityDefault: DEFAULT };
    expect(forMinor(told, PERSONALITY_MINOR - 1)).toEqual({ type: "profile", name: "Pip", character: "hedgehog", at: AT });
    expect(forMinor(told, PERSONALITY_MINOR)).toEqual(told);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(PERSONALITY_MINOR);
    expect(decodeServerFrame(encodeServerFrame(told))).toEqual({ ok: true, frame: told });
  });
});
