import { describe, expect, it } from "vitest";
import {
  ALLOWED_LINES_MINOR,
  allowedLine,
  answerWithoutCalls,
  CALL_CLIENT_TYPES,
  CALL_MINOR,
  CALL_SERVER_TYPES,
  CALL_VOICES_MINOR,
  type CallPart,
  type CallRecordFrame,
  type CallSettings,
  type CallSettingsFrame,
  type ClientCallFrame,
  callLineMinor,
  callPartsInOrder,
  callSettingsSchema,
  callVoiceFamilies,
  callVoiceMinor,
  callVoices,
  codePoints,
  DEFAULT_CALL_SETTINGS,
  DEVICE_ONLY_CALL_TYPES,
  isClientCallFrame,
  MAX_RECORD_TEXT,
  type RecordLine,
  recordLinesFit,
  settingsForMinor,
  settingsFromMinor,
  voiceFamilyFirst,
  voiceForMinor,
  voiceFromMinor,
} from "./call.ts";
import { decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { clientFrameSchema, DEVICE_ONLY_TYPES, frameMinor, PROTOCOL_MAJOR, PROTOCOL_MINOR, type ServerFrame, typeMinors } from "./frames.ts";

describe("phone calls on the client protocol", () => {
  it("registers every call frame at the calls' minor, and the device-only ones as such", () => {
    for (const type of [...CALL_CLIENT_TYPES, ...CALL_SERVER_TYPES]) {
      expect(typeMinors.get(type)).toBe(CALL_MINOR);
    }
    for (const type of DEVICE_ONLY_CALL_TYPES) {
      expect(DEVICE_ONLY_TYPES.has(type)).toBe(true);
    }
    expect(DEVICE_ONLY_TYPES.has("call_end")).toBe(false);
    expect(DEVICE_ONLY_TYPES.has("call_listen")).toBe(false);
  });

  it("starts the person on the defaults rule 714 names, which the settings' schema takes", () => {
    expect(callSettingsSchema.parse(DEFAULT_CALL_SETTINGS)).toEqual(DEFAULT_CALL_SETTINGS);
    expect(DEFAULT_CALL_SETTINGS).toMatchObject({ voice: "aster", voicemail: "standard", hold: 5, askWait: 2, record: true, autoDelete: 0 });
  });

  it("answers each op of a server that offers no calls unavailable on its family's result, and nothing to a listen-in close", () => {
    const frames: ClientCallFrame[] = [
      { type: "call_note", opId: "op-1", callId: "call-1", text: "Not before 9." },
      { type: "calls_list", opId: "op-2" },
      { type: "call_settings_set", opId: "op-3", version: 0, settings: DEFAULT_CALL_SETTINGS },
      { type: "voice_clone_restore", opId: "op-4" },
      { type: "envelope_set", opId: "op-5" },
      { type: "call_listen_close", listen: "listen-1" },
    ];
    expect(frames.map(answerWithoutCalls)).toEqual([
      { type: "call_result", opId: "op-1", outcome: "refused", code: "unavailable" },
      { type: "call_result", opId: "op-2", outcome: "refused", code: "unavailable" },
      { type: "call_settings_result", opId: "op-3", outcome: "refused", code: "unavailable" },
      { type: "voice_clone_result", opId: "op-4", outcome: "refused", code: "unavailable" },
      { type: "envelope_result", opId: "op-5", outcome: "refused", code: "unavailable" },
      undefined,
    ]);
    for (const answer of frames.map(answerWithoutCalls)) {
      if (answer !== undefined) {
        expect(frameMinor(answer)).toBe(CALL_MINOR);
        expect(decodeServerFrame(encodeServerFrame(answer, CALL_MINOR))).toEqual({ ok: true, frame: answer });
      }
    }
  });

  it("has twelve voices of your Sylo's in four even families, the first of each the four of minor 69, and the person's own", () => {
    expect(callVoiceFamilies.map((family) => family.length)).toEqual([3, 3, 3, 3]);
    expect(callVoiceFamilies.map((family) => family[0])).toEqual(["aster", "rowan", "sage", "wren"]);
    expect(callVoices).toEqual([...callVoiceFamilies.flat(), "own"]);
    expect(new Set(callVoices).size).toBe(13);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CALL_VOICES_MINOR);
    for (const voice of callVoices) {
      expect(callSettingsSchema.safeParse({ ...DEFAULT_CALL_SETTINGS, voice }).success, voice).toBe(true);
    }
    for (const voice of ["Hazel", "maeve", "ember"]) {
      expect(callSettingsSchema.safeParse({ ...DEFAULT_CALL_SETTINGS, voice }).success, voice).toBe(false);
    }
  });

  it("tells a connection below minor 100 each new voice as its family's first, and only minor 100 a call's card in one", () => {
    expect(callVoices.map((voice) => voiceForMinor(voice, CALL_VOICES_MINOR - 1))).toEqual([
      ...["aster", "aster", "aster", "rowan", "rowan", "rowan", "sage", "sage", "sage", "wren", "wren", "wren"],
      "own",
    ]);
    expect(callVoices.map((voice) => voiceForMinor(voice, CALL_VOICES_MINOR))).toEqual(callVoices);
    expect(voiceFamilyFirst("heron")).toBe("wren");
    expect(voiceFamilyFirst("own")).toBe("own");
    expect(callVoices.map(callVoiceMinor)).toEqual([69, 100, 100, 69, 100, 100, 69, 100, 100, 69, 100, 100, 69]);
    expect(callVoiceMinor("ember")).toBe(CALL_VOICES_MINOR);
  });

  it("keeps the person's voice when an older device sends back the voice it was told, and takes any other voice it sends", () => {
    expect(voiceFromMinor("aster", "hazel", CALL_VOICES_MINOR - 1)).toBe("hazel");
    expect(voiceFromMinor("wren", "heron", CALL_MINOR)).toBe("heron");
    expect(voiceFromMinor("rowan", "hazel", CALL_VOICES_MINOR - 1)).toBe("rowan");
    expect(voiceFromMinor("own", "hazel", CALL_VOICES_MINOR - 1)).toBe("own");
    expect(voiceFromMinor("aster", "hazel", CALL_VOICES_MINOR)).toBe("aster");
    expect(voiceFromMinor("aster", "aster", CALL_VOICES_MINOR - 1)).toBe("aster");
  });

  it("writes call_settings, call and call_record for a connection below minor 100 with the family's first voice, and nothing else changed", () => {
    const settings: CallSettingsFrame = { type: "call_settings", version: 4, at: 1_792_620_000_000, settings: { ...DEFAULT_CALL_SETTINGS, voice: "moss" } };
    const call: ServerFrame = {
      type: "call",
      callId: "call-1",
      state: "approving",
      opened: 1_792_620_000_000,
      name: "Rosa's Dental",
      number: "+14155550123",
      topic: "Move my cleaning",
      voice: "finch",
      recording: true,
      minutes: 10,
    };
    const record: CallRecordFrame = {
      type: "call_record",
      opId: "op-1",
      callId: "call-1",
      name: "Rosa's Dental",
      number: "+14155550123",
      topic: "Move my cleaning",
      voice: "alder",
      opened: 1_792_620_000_000,
      seconds: 0,
      outcome: "no_answer",
      lines: [],
      more: false,
      parts: [],
    };
    const older = (frame: ServerFrame): unknown => decodeServerFrame(encodeServerFrame(frame, CALL_VOICES_MINOR - 1));
    expect(older(settings)).toEqual({ ok: true, frame: { ...settings, settings: { ...settings.settings, voice: "sage" } } });
    expect(older(call)).toEqual({ ok: true, frame: { ...call, voice: "rowan" } });
    expect(older(record)).toEqual({ ok: true, frame: { ...record, voice: "wren" } });
    for (const frame of [settings, call, record]) {
      expect(decodeServerFrame(encodeServerFrame(frame, CALL_VOICES_MINOR))).toEqual({ ok: true, frame });
    }
    const unavailable: CallSettingsFrame = { type: "call_settings", version: 4, unavailable: true };
    expect(older(unavailable)).toEqual({ ok: true, frame: unavailable });
  });

  it("tells a call frame from any other", () => {
    expect(isClientCallFrame(clientFrameSchema.parse({ type: "call_end", opId: "op-1", callId: "call-1" }))).toBe(true);
    expect(isClientCallFrame(clientFrameSchema.parse({ type: "sparks_get", requestId: "r-1" }))).toBe(false);
  });

  it("takes recording parts in order and refuses ones that overlap the next", () => {
    const part = (offsetMs: number, lengthMs: number): CallPart => ({ id: `p-${offsetMs}`, blob: `b-${offsetMs}`, scope: "conversation", offsetMs, lengthMs });
    expect(callPartsInOrder([])).toBe(true);
    expect(callPartsInOrder([part(0, 60_000), part(60_000, 1_000)])).toBe(true);
    expect(callPartsInOrder([part(0, 60_000), part(63_200, 1_000)])).toBe(true);
    expect(callPartsInOrder([part(0, 60_001), part(60_000, 1_000)])).toBe(false);
    expect(callPartsInOrder([part(60_000, 1_000), part(0, 1_000)])).toBe(false);
  });

  it("fits a page of lines in increasing number within its text, counted in code points", () => {
    const line = (id: number, text: string): RecordLine => ({ id, speaker: "them", kind: "said", text, at: id * 1000 });
    expect(codePoints("🦔é")).toBe(2);
    expect(recordLinesFit([line(1, "a"), line(2, "b")])).toBe(true);
    expect(recordLinesFit([line(2, "a"), line(1, "b")])).toBe(false);
    expect(recordLinesFit([line(1, "🦔".repeat(MAX_RECORD_TEXT))])).toBe(true);
    expect(recordLinesFit([line(1, "🦔".repeat(MAX_RECORD_TEXT)), line(2, "a")])).toBe(false);
    expect(recordLinesFit([{ id: 1, speaker: "sylo", kind: "gap", at: 0, lengthMs: 3_000 }])).toBe(true);
  });

  it("keeps up to five numbers a person allows, each North American, once, with their own label and when they agreed (rule 919)", () => {
    const mum = { number: "+14165550118", label: "Mum", agreed: 1_792_620_000_000 };
    const five = Array.from({ length: 5 }, (_, at) => ({ ...mum, number: `+1416555011${at}` }));
    expect(callSettingsSchema.safeParse({ ...DEFAULT_CALL_SETTINGS, allowed: [mum] }).success).toBe(true);
    expect(callSettingsSchema.safeParse({ ...DEFAULT_CALL_SETTINGS, allowed: five }).success).toBe(true);
    const refused = [
      [],
      [...five, { ...mum, number: "+14165550119" }],
      [mum, mum],
      // biome-ignore lint/security/noSecrets: the tests' phone numbers, not a secret
      [{ ...mum, number: "+442071234567" }],
      [{ ...mum, number: "+11165550118" }],
      [{ ...mum, label: "" }],
      [{ ...mum, label: "a".repeat(41) }],
      [{ ...mum, label: "Mum\nand Dad" }],
      [{ ...mum, label: " Mum" }],
      [{ number: mum.number, label: mum.label }],
      [{ ...mum, agreed: -1 }],
      [{ ...mum, note: "extra" }],
    ];
    for (const allowed of refused) {
      expect(callSettingsSchema.safeParse({ ...DEFAULT_CALL_SETTINGS, allowed }).success, JSON.stringify(allowed)).toBe(false);
    }
    expect(allowedLine({ ...DEFAULT_CALL_SETTINGS, allowed: [mum] }, mum.number)).toEqual(mum);
    expect(allowedLine(DEFAULT_CALL_SETTINGS, mum.number)).toBeUndefined();
  });

  it("tells an older connection the settings without the list, and keeps the list when it sets the others (rule 920)", () => {
    const mum = { number: "+14165550118", label: "Mum", agreed: 1_792_620_000_000 };
    const kept: CallSettings = { ...DEFAULT_CALL_SETTINGS, allowed: [mum] };
    const older = ALLOWED_LINES_MINOR - 1;
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(ALLOWED_LINES_MINOR);
    expect(settingsForMinor(kept, older)).toEqual(DEFAULT_CALL_SETTINGS);
    expect(settingsForMinor(kept, ALLOWED_LINES_MINOR)).toEqual(kept);
    // From an older connection: the kept list stands in, whatever it sent; with none kept, none.
    expect(settingsFromMinor({ ...DEFAULT_CALL_SETTINGS, hold: 9 }, kept, older)).toEqual({ ...kept, hold: 9 });
    expect(settingsFromMinor({ ...DEFAULT_CALL_SETTINGS, hold: 9 }, DEFAULT_CALL_SETTINGS, older)).toEqual({ ...DEFAULT_CALL_SETTINGS, hold: 9 });
    // From a connection that carries it: as sent, so leaving it out empties it.
    expect(settingsFromMinor({ ...DEFAULT_CALL_SETTINGS, hold: 9 }, kept, ALLOWED_LINES_MINOR)).toEqual({ ...DEFAULT_CALL_SETTINGS, hold: 9 });

    const frame = { type: "call_settings" as const, version: 2, at: 1_792_620_000_000, settings: kept };
    expect(JSON.parse(encodeServerFrame(frame, older)).settings).toEqual(DEFAULT_CALL_SETTINGS);
    expect(JSON.parse(encodeServerFrame(frame, ALLOWED_LINES_MINOR)).settings).toEqual(kept);
    const set = JSON.stringify({ v: PROTOCOL_MAJOR, type: "call_settings_set", opId: "op-1", version: 2, settings: kept });
    expect(receiveClientFrame("open", set, { role: "client", minor: older })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", set, { role: "client", minor: ALLOWED_LINES_MINOR })).toMatchObject({ ok: true });
  });

  it("cards a call to a number the person allowed only to a connection that reads it (rule 921)", () => {
    expect(callLineMinor("allowed")).toBe(ALLOWED_LINES_MINOR);
    for (const line of ["fixed", "toll_free", "voip", undefined]) {
      expect(callLineMinor(line)).toBe(CALL_MINOR);
    }
  });
});
