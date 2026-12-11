// The takes a client sent and has not seen acknowledged, and the clips it asked for, held by a chat session (rules 521 to 534).
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, type ServerFrame, TRANSCRIBE_MINOR, VOICE_MINOR, type VoiceFrame } from "./frames.ts";
import { type ChatEvent, ChatSession, type Step } from "./session.ts";
import { MAX_VOICE_BYTES, MAX_VOICE_MS } from "./voice.ts";
import { MAX_RESENDS } from "./voice-held.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    client: "test-client/1.0",
    now: () => AT,
    newId: () => {
      next += 1;
      return `id-${next}`;
    },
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

function opened(minor = VOICE_MINOR): ChatSession {
  const chat = session();
  chat.connected();
  feed(chat, welcomeAt(minor), idle, pong);
  return chat;
}

const take = (size: number) => ({ bytes: Uint8Array.from({ length: size }, (_, at) => at & 0xff), format: "webm" as const, ms: 4200, peak: 0.62 });
const voices = (frames: readonly ClientFrame[]): VoiceFrame[] => frames.filter((frame): frame is VoiceFrame => frame.type === "voice");
const kinds = (step: Step): ChatEvent["kind"][] => step.events.map((event) => event.kind);

describe("sending a take", () => {
  it("cuts it into the parts of one take, every member the same but the part and its bytes", () => {
    const chat = opened();
    expect(chat.takesVoice).toBe(true);
    const { clientMessageId, step } = chat.sendVoice(take(150_000), { thread: "side-1" });
    const parts = voices(sent(step));
    expect(parts.map((part) => part.part)).toEqual([1, 2, 3]);
    for (const part of parts) {
      expect(part).toMatchObject({ clientMessageId, parts: 3, format: "webm", ms: 4200, level: 62, thread: "side-1" });
    }
    expect([...chat.voicesSending]).toEqual([clientMessageId]);
  });

  it("sends nothing, and says why, for a take that is empty, too long, too large, or for a Sylo below minor 42", () => {
    const chat = opened();
    const problems = [
      chat.sendVoice({ ...take(1), bytes: new Uint8Array(0) }),
      chat.sendVoice({ ...take(10), ms: MAX_VOICE_MS + 1 }),
      chat.sendVoice(take(MAX_VOICE_BYTES + 1)),
    ];
    expect(problems.map(({ step }) => step.events)).toEqual([
      [{ kind: "voice_not_sent", problem: "empty" }],
      [{ kind: "voice_not_sent", problem: "too_long" }],
      [{ kind: "voice_not_sent", problem: "too_large" }],
    ]);
    expect(problems.every(({ clientMessageId, step }) => clientMessageId === undefined && step.frames.length === 0)).toBe(true);
    const older = opened(VOICE_MINOR - 1);
    expect(older.takesVoice).toBe(false);
    expect(older.sendVoice(take(10)).step.events).toEqual([{ kind: "voice_not_sent", problem: "unsupported" }]);
  });

  it("holds a take made offline and sends it, whole, once the connection is welcomed", () => {
    const chat = session();
    const { clientMessageId, step } = chat.sendVoice(take(70_000));
    expect(sent(step)).toEqual([]);
    chat.connected();
    const afterWelcome = voices(sent(feed(chat, welcomeAt(VOICE_MINOR), idle, pong)));
    expect(afterWelcome.map((part) => [part.clientMessageId, part.part])).toEqual([
      [clientMessageId, 1],
      [clientMessageId, 2],
    ]);
  });

  it("sends the parts again after every welcome until the take is acknowledged, then never", () => {
    const chat = opened();
    const { clientMessageId } = chat.sendVoice(take(70_000));
    chat.disconnected();
    chat.connected();
    expect(voices(sent(feed(chat, welcomeAt(VOICE_MINOR), idle, pong)))).toHaveLength(2);
    feed(chat, { type: "ack", clientMessageId: clientMessageId ?? "", seq: 1, at: AT });
    expect(chat.voicesSending.size).toBe(0);
    chat.disconnected();
    chat.connected();
    expect(voices(sent(feed(chat, welcomeAt(VOICE_MINOR), idle, pong)))).toEqual([]);
  });

  it("lets go of a take whose connection turns out to be older than voice", () => {
    const chat = session();
    chat.sendVoice(take(10));
    chat.connected();
    const step = feed(chat, welcomeAt(VOICE_MINOR - 1), idle, pong);
    expect(voices(sent(step))).toEqual([]);
    expect(step.events).toContainEqual({ kind: "voice_refused", clientMessageId: "id-1", code: "unavailable" });
    expect(chat.voicesSending.size).toBe(0);
  });
});

describe("what comes back about a take", () => {
  it("tells a refusal under the take's id and sends the take no more", () => {
    const chat = opened();
    const { clientMessageId } = chat.sendVoice(take(10));
    const step = feed(chat, { type: "voice_result", clientMessageId: clientMessageId ?? "", code: "nothing_heard" });
    expect(step.events).toEqual([{ kind: "voice_refused", clientMessageId, code: "nothing_heard" }]);
    expect(chat.voicesSending.size).toBe(0);
  });

  it("keeps a take that your Sylo had no keys for and sends it again when this device signs a session", () => {
    const chat = opened();
    const { clientMessageId } = chat.sendVoice(take(10));
    const step = feed(chat, { type: "voice_result", clientMessageId: clientMessageId ?? "", code: "no_keys" });
    expect(step.events).toEqual([]);
    expect(chat.voicesSending.has(clientMessageId ?? "")).toBe(true);
  });

  it("sends the whole take again when your Sylo lost its parts, a few times, then calls it unavailable", () => {
    const chat = opened();
    const { clientMessageId } = chat.sendVoice(take(70_000));
    const id = clientMessageId ?? "";
    for (let again = 0; again < MAX_RESENDS; again += 1) {
      const step = feed(chat, { type: "voice_result", clientMessageId: id, code: "resend" });
      expect(voices(sent(step)).map((frame) => frame.part)).toEqual([1, 2]);
      expect(step.events).toEqual([]);
    }
    const last = feed(chat, { type: "voice_result", clientMessageId: id, code: "resend" });
    expect(voices(sent(last))).toEqual([]);
    expect(last.events).toEqual([{ kind: "voice_refused", clientMessageId: id, code: "unavailable" }]);
    expect(chat.voicesSending.size).toBe(0);
  });

  it("counts the resends afresh after a welcome", () => {
    const chat = opened();
    const { clientMessageId } = chat.sendVoice(take(10));
    const id = clientMessageId ?? "";
    for (let again = 0; again < MAX_RESENDS; again += 1) {
      feed(chat, { type: "voice_result", clientMessageId: id, code: "resend" });
    }
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAt(VOICE_MINOR), idle, pong);
    expect(voices(sent(feed(chat, { type: "voice_result", clientMessageId: id, code: "resend" })))).toHaveLength(1);
  });

  it("ignores a result for a take it never sent", () => {
    const chat = opened();
    expect(feed(chat, { type: "voice_result", clientMessageId: "other", code: "busy" }).events).toEqual([]);
  });

  it("is done with a take when the message shows under its id, even with no acknowledgement", () => {
    const chat = opened();
    const { clientMessageId } = chat.sendVoice(take(10));
    feed(chat, { type: "message", seq: 1, at: AT, from: "person", text: "hi", clientMessageId: clientMessageId ?? "", voice: { ms: 4200, clip: "clip-1" } });
    expect(chat.voicesSending.size).toBe(0);
  });
});

describe("playing a clip back", () => {
  const audio = (requestId: string, part: number, parts: number, data: string): ServerFrame => ({
    type: "voice_audio",
    requestId,
    clip: "clip-1",
    part,
    parts,
    format: "webm",
    data,
  });

  it("asks once and puts the parts together, whatever order they come in", () => {
    const chat = opened();
    const { requestId, step } = chat.getVoice("clip-1");
    expect(sent(step)).toEqual([{ type: "voice_get", requestId, clip: "clip-1" }]);
    expect(feed(chat, audio(requestId ?? "", 2, 2, "BAU")).events).toEqual([]);
    const done = feed(chat, audio(requestId ?? "", 1, 2, "AQID"));
    expect(done.events).toEqual([{ kind: "voice_clip", requestId, clip: "clip-1", format: "webm", bytes: Uint8Array.from([1, 2, 3, 4, 5]) }]);
    expect(feed(chat, audio(requestId ?? "", 1, 2, "AQID")).events).toEqual([]);
  });

  it("says why there is no clip, and when the connection drops first", () => {
    const chat = opened();
    const { requestId } = chat.getVoice("clip-1");
    expect(feed(chat, { type: "voice_audio", requestId: requestId ?? "", clip: "clip-1", code: "not_found" }).events).toEqual([
      { kind: "voice_clip_missing", requestId, clip: "clip-1", code: "not_found" },
    ]);
    const second = chat.getVoice("clip-2");
    expect(kinds(chat.disconnected())).toContain("voice_clip_missing");
    expect(second.requestId).toBeDefined();
  });

  it("asks for nothing of a Sylo below minor 42, and says the clip is offline", () => {
    const chat = opened(VOICE_MINOR - 1);
    const { requestId, step } = chat.getVoice("clip-1");
    expect(requestId).toBeUndefined();
    expect(sent(step)).toEqual([]);
    expect(step.events).toMatchObject([{ kind: "voice_clip_missing", clip: "clip-1", code: "offline" }]);
  });

  it("drops a part for a request it never made, or for another clip", () => {
    const chat = opened();
    expect(feed(chat, audio("nobody", 1, 1, "AQID")).events).toEqual([]);
    const { requestId } = chat.getVoice("clip-1");
    expect(feed(chat, { type: "voice_audio", requestId: requestId ?? "", clip: "clip-9", part: 1, parts: 1, format: "webm", data: "AQID" }).events).toEqual([]);
  });
});

describe("custom words in the profile", () => {
  const profile: ServerFrame = { type: "profile", name: "Pip", character: "hedgehog", at: AT };

  it("sends the words whole with the name and character your Sylo holds, and tells a change of them", () => {
    const chat = opened();
    feed(chat, profile);
    const words = [{ word: "Sylo", heard: ["silo"] }];
    expect(sent(chat.setWords(words))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", words }]);
    const changed = feed(chat, { ...profile, words });
    expect(chat.words).toEqual(words);
    expect(kinds(changed)).toContain("profile");
  });

  it("sends them again after a sync that does not show them, and not on a connection below minor 42", () => {
    const chat = opened();
    feed(chat, profile);
    chat.setWords([{ word: "quoll" }]);
    chat.disconnected();
    chat.connected();
    const again = sent(feed(chat, welcomeAt(VOICE_MINOR), profile, idle, pong));
    expect(again).toContainEqual({ type: "profile", name: "Pip", character: "hedgehog", words: [{ word: "quoll" }] });
    const older = opened(VOICE_MINOR - 1);
    feed(older, profile);
    expect(sent(older.setWords([{ word: "quoll" }]))).toEqual([]);
  });

  it("sends nothing for words it can't keep, or before your Sylo has told its profile", () => {
    const early = opened();
    expect(early.setWords([{ word: "quoll" }]).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    const chat = opened();
    feed(chat, profile);
    expect(chat.setWords([{ word: "Sylo" }, { word: "sylo" }]).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(sent(chat.setWords([]))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", words: [] }]);
  });
});

describe("a take written down and not sent (rule 789)", () => {
  it("is cut into parts that all carry draft, and is not a take being sent", () => {
    const chat = opened(TRANSCRIBE_MINOR);
    expect(chat.transcribesVoice).toBe(true);
    const { clientMessageId, step } = chat.draftVoice(take(150_000), { thread: "side-1" });
    const parts = voices(sent(step));
    expect(parts).toHaveLength(3);
    for (const part of parts) {
      expect(part).toMatchObject({ clientMessageId, parts: 3, draft: true, thread: "side-1", level: 62 });
    }
    expect(chat.voicesSending.size).toBe(0);
  });

  it("sends a take as a message without draft", () => {
    const chat = opened(TRANSCRIBE_MINOR);
    const parts = voices(sent(chat.sendVoice(take(10)).step));
    expect(parts.every((part) => part.draft === undefined)).toBe(true);
  });

  it("tells the words under the take's id, once, and sends the take no more", () => {
    const chat = opened(TRANSCRIBE_MINOR);
    const { clientMessageId } = chat.draftVoice(take(10));
    const id = clientMessageId ?? "";
    expect(feed(chat, { type: "voice_text", clientMessageId: id, text: "Call the dentist" }).events).toEqual([
      { kind: "voice_text", clientMessageId: id, text: "Call the dentist" },
    ]);
    expect(feed(chat, { type: "voice_text", clientMessageId: id, text: "Call the dentist" }).events).toEqual([]);
    chat.disconnected();
    chat.connected();
    expect(voices(sent(feed(chat, welcomeAt(TRANSCRIBE_MINOR), idle, pong)))).toEqual([]);
  });

  it("tells a refusal as a refused take", () => {
    const chat = opened(TRANSCRIBE_MINOR);
    const { clientMessageId } = chat.draftVoice(take(10));
    const step = feed(chat, { type: "voice_result", clientMessageId: clientMessageId ?? "", code: "unavailable" });
    expect(step.events).toEqual([{ kind: "voice_refused", clientMessageId, code: "unavailable" }]);
  });

  it("is sent again after a welcome until it is answered, and not once the person let it go", () => {
    const chat = opened(TRANSCRIBE_MINOR);
    const kept = chat.draftVoice(take(70_000)).clientMessageId ?? "";
    const dropped = chat.draftVoice(take(10)).clientMessageId ?? "";
    chat.dropVoiceDraft(dropped);
    chat.disconnected();
    chat.connected();
    const again = voices(sent(feed(chat, welcomeAt(TRANSCRIBE_MINOR), idle, pong)));
    expect(new Set(again.map((part) => part.clientMessageId))).toEqual(new Set([kept]));
    expect(again.every((part) => part.draft === true)).toBe(true);
    expect(feed(chat, { type: "voice_text", clientMessageId: dropped, text: "late" }).events).toEqual([]);
  });

  it("is kept when the Sylo had no keys, and goes again after the next welcome", () => {
    const chat = opened(TRANSCRIBE_MINOR);
    const { clientMessageId } = chat.draftVoice(take(10));
    expect(feed(chat, { type: "voice_result", clientMessageId: clientMessageId ?? "", code: "no_keys" }).events).toEqual([]);
    chat.disconnected();
    chat.connected();
    expect(voices(sent(feed(chat, welcomeAt(TRANSCRIBE_MINOR), idle, pong))).map((part) => part.clientMessageId)).toEqual([clientMessageId]);
  });

  it("is not sent to a Sylo below minor 76, which still takes a voice message", () => {
    const older = opened(TRANSCRIBE_MINOR - 1);
    expect(older.takesVoice).toBe(true);
    expect(older.transcribesVoice).toBe(false);
    const step = older.draftVoice(take(10)).step;
    expect(step.events).toEqual([{ kind: "voice_not_sent", problem: "unsupported" }]);
    expect(voices(sent(step))).toEqual([]);
  });

  it("lets go of a draft whose connection turns out to be older than minor 76", () => {
    const chat = session();
    const { clientMessageId } = chat.draftVoice(take(10));
    chat.connected();
    const step = feed(chat, welcomeAt(TRANSCRIBE_MINOR - 1), idle, pong);
    expect(voices(sent(step))).toEqual([]);
    expect(step.events).toContainEqual({ kind: "voice_refused", clientMessageId, code: "unavailable" });
  });
});
