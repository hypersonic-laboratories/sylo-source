// The kept calls and their choices in the clients' session (client protocol, rules 708 to 720): a page of the history and one call read by
// their `opId`, a delete told by its answer, the settings, the voice and the envelope held as the server last sent them, a take sent in
// parts with its consent on the first alone, each op answered once, and none sent below `CALL_MINOR`, from a companion, or kept past its
// connection.
import { describe, expect, it } from "vitest";
import { ALLOWED_LINES_MINOR, CALL_MINOR, type CallRecordFrame, DEFAULT_CALL_SETTINGS } from "./call.ts";
import { type KeptCallEvent, KeptCalls } from "./call-kept.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";
import { VOICE_PART_BYTES } from "./voice.ts";

const AT = Date.UTC(2026, 9, 22, 15, 0, 0);

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `op-${next}`;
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
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, CALL_MINOR)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

function connect(chat: ChatSession, minor = CALL_MINOR, ...synced: ServerFrame[]): Step {
  chat.connected();
  return feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, ...synced, { type: "pong" });
}

function opened(...synced: ServerFrame[]): ChatSession {
  const chat = session();
  connect(chat, CALL_MINOR, ...synced);
  return chat;
}

const record = (more: Partial<CallRecordFrame> = {}): CallRecordFrame => ({
  type: "call_record",
  opId: "op-1",
  callId: "call-1",
  name: "BlueWave Pool Service",
  number: "+14165550187",
  topic: "Pool cleaning",
  voice: "aster",
  opened: AT,
  answered: AT + 4000,
  seconds: 96,
  outcome: "booked",
  lines: [{ id: 1, speaker: "them", kind: "said", text: "BlueWave, this is Dana.", at: 900 }],
  more: false,
  parts: [{ id: "part-1", blob: "blob-1", scope: "conversation", offsetMs: 0, lengthMs: 96_000 }],
  ...more,
});

const keptOf = (step: Step) => step.events.filter((event) => event.kind === "call_kept_op");

describe("the kept calls in the session", () => {
  it("reads a page of the history by its opId, and drops a page it didn't ask for", () => {
    const chat = opened();
    expect(sent(chat.listCalls(AT, 20))).toEqual([{ type: "calls_list", opId: "op-1", before: AT, limit: 20 }]);
    const calls = [{ callId: "call-1", name: "BlueWave", topic: "Pool cleaning", opened: AT - 1000, seconds: 96, outcome: "booked" as const, audio: true }];
    expect(feed(chat, { type: "calls_page", opId: "op-9", calls, more: false }).events).toEqual([]);
    expect(feed(chat, { type: "calls_page", opId: "op-1", calls, more: true }).events).toEqual([{ kind: "calls_page", opId: "op-1", calls, more: true }]);
    // answered once: the same page again is nobody's
    expect(feed(chat, { type: "calls_page", opId: "op-1", calls, more: true }).events).toEqual([]);
  });

  it("reads one call by its opId, and only the call it asked for", () => {
    const chat = opened();
    expect(sent(chat.getCall("call-1", 101))).toEqual([{ type: "call_get", opId: "op-1", callId: "call-1", from: 101 }]);
    expect(feed(chat, record({ callId: "call-2" })).events).toEqual([]);
    const { type: _type, opId: _opId, ...kept } = record();
    expect(feed(chat, record()).events).toEqual([{ kind: "call_record", opId: "op-1", record: kept }]);
  });

  it("tells a refused read by its opId and the call it named, and leaves the live calls' answers to them", () => {
    const chat = opened();
    chat.getCall("call-1");
    expect(feed(chat, { type: "call_result", opId: "op-1", outcome: "refused", code: "not_found" }).events).toEqual([
      { kind: "call_kept_op", op: "get", opId: "op-1", callId: "call-1", outcome: "refused", code: "not_found" },
    ]);
    // a result for an op this holder never sent is the live calls' holder's, which drops one it doesn't know either
    expect(feed(chat, { type: "call_result", opId: "op-7", outcome: "done" }).events).toEqual([]);
  });

  it("deletes a kept call and tells its answer; the call_gone that follows is the live calls' holder's", () => {
    const chat = opened();
    expect(sent(chat.deleteCall("call-1"))).toEqual([{ type: "call_delete", opId: "op-1", callId: "call-1" }]);
    expect(keptOf(feed(chat, { type: "call_result", opId: "op-1", outcome: "done" }))).toEqual([
      { kind: "call_kept_op", op: "delete", opId: "op-1", callId: "call-1", outcome: "done" },
    ]);
  });

  it("holds the settings, the voice and the envelope as the sync and each change send them", () => {
    const settings = { type: "call_settings" as const, version: 3, at: AT, settings: { ...DEFAULT_CALL_SETTINGS, askWait: 4 } };
    const voice = { type: "voice_clone" as const, state: "ready" as const, at: AT };
    const envelope = {
      type: "envelope" as const,
      state: "active" as const,
      version: 1,
      at: AT,
      expires: AT + 86_400_000,
      call: { perDay: 3, minutes: 10, own: false, share: false },
      used: 1,
    };
    const chat = session();
    const step = connect(chat, CALL_MINOR, settings, voice, envelope);
    expect(step.events).toEqual(expect.arrayContaining([{ kind: "call_settings" }, { kind: "voice_clone" }, { kind: "envelope" }]));
    expect(chat.callSettings).toEqual(settings);
    expect(chat.voiceClone).toEqual(voice);
    expect(chat.envelope).toEqual(envelope);
    // a later connection that carries no calls lets what was read go: it isn't that server's word
    chat.disconnected();
    connect(chat, CALL_MINOR - 1);
    expect([chat.callSettings, chat.voiceClone, chat.envelope]).toEqual([undefined, undefined, undefined]);
  });

  it("sets the settings at the version read, and tells changed with the settings as they are", () => {
    const chat = opened({ type: "call_settings", version: 0, settings: DEFAULT_CALL_SETTINGS });
    const next = { ...DEFAULT_CALL_SETTINGS, record: false };
    expect(sent(chat.setCallSettings(0, next))).toEqual([{ type: "call_settings_set", opId: "op-1", version: 0, settings: next }]);
    const step = feed(
      chat,
      { type: "call_settings", version: 1, at: AT, settings: { ...DEFAULT_CALL_SETTINGS, hold: 9 } },
      { type: "call_settings_result", opId: "op-1", outcome: "refused", code: "changed" },
    );
    expect(step.events).toEqual([{ kind: "call_settings" }, { kind: "call_kept_op", op: "settings", opId: "op-1", outcome: "refused", code: "changed" }]);
    expect(chat.callSettings?.settings?.hold).toBe(9);
  });

  it("sends the numbers the person allows only on a connection that carries them, which a client offers only then (rule 920)", () => {
    const mum = { number: "+14165550118", label: "Mum", agreed: AT };
    const listed = { ...DEFAULT_CALL_SETTINGS, allowed: [mum] };
    const older = session();
    connect(older, ALLOWED_LINES_MINOR - 1, { type: "call_settings", version: 0, settings: DEFAULT_CALL_SETTINGS });
    expect(older.takesAllowedLines).toBe(false);
    expect(sent(older.setCallSettings(0, listed))).toEqual([{ type: "call_settings_set", opId: "op-1", version: 0, settings: DEFAULT_CALL_SETTINGS }]);
    const newer = session();
    connect(newer, ALLOWED_LINES_MINOR, { type: "call_settings", version: 0, settings: DEFAULT_CALL_SETTINGS });
    expect(newer.takesAllowedLines).toBe(true);
    expect(sent(newer.setCallSettings(0, listed))).toEqual([{ type: "call_settings_set", opId: "op-1", version: 0, settings: listed }]);
  });

  it("refuses settings the codec would, and sends nothing", () => {
    const chat = opened();
    const step = chat.setCallSettings(0, { ...DEFAULT_CALL_SETTINGS, hold: 11 });
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "call_kept_op", op: "settings", opId: "op-1", outcome: "malformed" }]);
  });

  it("sends a take in parts under one opId, the consent on the first part alone", () => {
    const chat = opened();
    const bytes = new Uint8Array(VOICE_PART_BYTES * 2 + 10).fill(7);
    const frames = sent(chat.putVoiceClone({ bytes, format: "m4a", ms: 31_000, consent: "c29uc2VudA" }));
    expect(frames.map((frame) => frame.type === "voice_clone_put" && [frame.opId, frame.part, frame.parts, frame.consent])).toEqual([
      ["op-1", 1, 3, "c29uc2VudA"],
      ["op-1", 2, 3, undefined],
      ["op-1", 3, 3, undefined],
    ]);
    expect(keptOf(feed(chat, { type: "voice_clone_result", opId: "op-1", outcome: "refused", code: "passage" }))).toEqual([
      { kind: "call_kept_op", op: "voice_put", opId: "op-1", outcome: "refused", code: "passage" },
    ]);
  });

  it("refuses a take too short or empty before anything goes", () => {
    const chat = opened();
    expect(chat.putVoiceClone({ bytes: new Uint8Array(10), format: "m4a", ms: 9_000, consent: "eA" }).events).toEqual([
      { kind: "call_kept_op", op: "voice_put", opId: "op-1", outcome: "malformed" },
    ]);
    expect(chat.putVoiceClone({ bytes: new Uint8Array(), format: "m4a", ms: 20_000, consent: "eA" }).frames).toEqual([]);
  });

  it("deletes the voice and brings it back, each answered", () => {
    const chat = opened();
    expect(sent(chat.deleteVoiceClone())).toEqual([{ type: "voice_clone_delete", opId: "op-1" }]);
    expect(sent(chat.restoreVoiceClone())).toEqual([{ type: "voice_clone_restore", opId: "op-2" }]);
    expect(keptOf(feed(chat, { type: "voice_clone_result", opId: "op-2", outcome: "done" }))).toEqual([
      { kind: "call_kept_op", op: "voice_restore", opId: "op-2", outcome: "done" },
    ]);
  });

  it("sets the envelope and withdraws it", () => {
    const chat = opened();
    expect(sent(chat.setEnvelope("ZW52ZWxvcGU"))).toEqual([{ type: "envelope_set", opId: "op-1", envelope: "ZW52ZWxvcGU" }]);
    expect(sent(chat.setEnvelope(undefined))).toEqual([{ type: "envelope_set", opId: "op-2" }]);
    expect(keptOf(feed(chat, { type: "envelope_result", opId: "op-1", outcome: "refused", code: "expired" }))).toEqual([
      { kind: "call_kept_op", op: "envelope", opId: "op-1", outcome: "refused", code: "expired" },
    ]);
  });

  it("sends nothing below the calls minor or with no connection, and tells each op out as offline when it closes", () => {
    const older = session();
    connect(older, CALL_MINOR - 1);
    expect(older.listCalls().events).toEqual([{ kind: "call_kept_op", op: "list", opId: "op-1", outcome: "unsupported" }]);
    expect(session().setEnvelope(undefined).events).toEqual([{ kind: "call_kept_op", op: "envelope", opId: "op-1", outcome: "offline" }]);
    const chat = opened();
    chat.getCall("call-1");
    expect(keptOf(chat.disconnected())).toEqual([{ kind: "call_kept_op", op: "get", opId: "op-1", callId: "call-1", outcome: "offline" }]);
  });
});

describe("a companion's kept calls", () => {
  function holder(companion: boolean): { kept: KeptCalls; told: KeptCallEvent[]; wires: string[] } {
    const told: KeptCallEvent[] = [];
    const wires: string[] = [];
    let next = 0;
    const kept = new KeptCalls({
      open: () => true,
      minor: () => CALL_MINOR,
      companion: () => companion,
      newId: () => `op-${++next}`,
      send: (wire) => wires.push(wire),
      tell: (event) => told.push(event),
      signIfNeeded: () => undefined,
    });
    return { kept, told, wires };
  }

  it("reads the history, and sends no delete, settings, voice or envelope (rule 723)", () => {
    const { kept, told, wires } = holder(true);
    kept.list();
    kept.delete("call-1");
    kept.setSettings(0, DEFAULT_CALL_SETTINGS);
    kept.deleteVoice();
    kept.setEnvelope(undefined);
    expect(wires.map((wire) => JSON.parse(wire).type)).toEqual(["calls_list"]);
    expect(
      told.filter((event) => event.kind === "call_kept_op" && event.outcome === "device_required").map((event) => event.kind === "call_kept_op" && event.op),
    ).toEqual(["delete", "settings", "voice_delete", "envelope"]);
  });
});
