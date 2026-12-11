import type { CallRecordFrame, CallSettingsFrame, EnvelopeFrame, VoiceCloneFrame } from "@sylo/protocol/client/call";
import { DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import type { HeldCall } from "@sylo/protocol/client/call-held";
import type { CallRecord, VoiceCloneTake } from "@sylo/protocol/client/call-kept";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { CallSigned, CallsDevice } from "../../core/calls/device";
import type { CallEvent, KeptCallsEvent } from "../../core/chat/store";
import { type KeptCallsChat, linkKeptCalls } from "./link";
import { DELETE_UNDO_MS, useCalls } from "./store";

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);

/** A chat as the link reads it: what it was asked to send, and a way to say what your Sylo sent. */
function fakeChat() {
  const sent: unknown[] = [];
  const kept = new Set<(event: KeptCallsEvent) => void>();
  const callListeners = new Set<(event: CallEvent) => void>();
  const watchers = new Set<() => void>();
  const state = {
    settings: undefined as CallSettingsFrame | undefined,
    voice: undefined as VoiceCloneFrame | undefined,
    envelope: undefined as EnvelopeFrame | undefined,
    calls: new Map<string, HeldCall>(),
    open: true,
  };
  const chat: KeptCallsChat = {
    get callSettings() {
      return state.settings;
    },
    takesAllowedLines: true,
    get voiceClone() {
      return state.voice;
    },
    get envelope() {
      return state.envelope;
    },
    get calls() {
      return state.calls;
    },
    listCalls: (before?: number) => sent.push(["list", before]),
    getCall: (callId: string, from?: number) => sent.push(["get", callId, from]),
    deleteCall: (callId: string) => sent.push(["delete", callId]),
    setCallSettings: (version: number, settings: unknown) => sent.push(["settings", version, settings]),
    putVoiceClone: (take: VoiceCloneTake) => sent.push(["voice", take.ms, take.consent]),
    deleteVoiceClone: () => sent.push(["voice_delete"]),
    restoreVoiceClone: () => sent.push(["voice_restore"]),
    setEnvelope: (envelope: string | undefined) => sent.push(["envelope", envelope]),
    onKeptCalls: (listener) => {
      kept.add(listener);
      return () => kept.delete(listener);
    },
    onCalls: (listener) => {
      callListeners.add(listener);
      return () => callListeners.delete(listener);
    },
    subscribe: (listener) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    getSnapshot: () => ({ isOpen: state.open }),
  } as KeptCallsChat;
  return {
    chat,
    sent,
    state,
    tell: (event: KeptCallsEvent) => {
      for (const listener of kept) listener(event);
    },
    tellCall: (event: CallEvent) => {
      for (const listener of callListeners) listener(event);
    },
    moved: () => {
      for (const watcher of watchers) watcher();
    },
  };
}

function fakeDevice(signed: CallSigned = { ok: true, signed: "c2lnbmVk" }) {
  const asked: string[] = [];
  const device: CallsDevice = {
    signVoiceConsent: async (take) => {
      asked.push(`consent ${take.ms} ${take.passage.slice(0, 9)}`);
      return signed;
    },
    signEnvelope: async (caps) => {
      asked.push(`envelope ${caps.perDay} ${caps.minutes}`);
      return signed;
    },
    recording: {
      readBlob: async () => ({ ok: false, code: "blob_not_found" }),
      openBlob: () => undefined,
      openPart: () => ({ ok: false, code: "unused" }),
    },
  };
  return { source: { device: async () => device }, asked };
}

const record = (more: Partial<CallRecordFrame> = {}): CallRecord => {
  const {
    type: _type,
    opId: _opId,
    ...rest
  }: CallRecordFrame = {
    type: "call_record",
    opId: "op",
    callId: "call-1",
    name: "BlueWave Pool Service",
    number: "+14165550187",
    topic: "Pool cleaning",
    voice: "aster",
    opened: NOW,
    seconds: 0,
    outcome: "no_answer",
    lines: [],
    more: false,
    parts: [],
    ...more,
  };
  return rest;
};

beforeEach(() => useCalls.getState().reset());
afterEach(() => vi.useRealTimers());

describe("the kept calls linked to the chat", () => {
  test("reads the list, merges what comes, and asks again once the connection comes back", () => {
    const fake = fakeChat();
    const unlink = linkKeptCalls(fake.chat, undefined);
    useCalls.getState().refresh();
    expect(fake.sent).toEqual([["list", undefined]]);
    fake.tell({ kind: "call_kept_op", op: "list", opId: "o1", outcome: "offline" });
    expect(useCalls.getState().list.status).toBe("offline");
    fake.state.open = false;
    fake.moved();
    fake.state.open = true;
    fake.moved();
    expect(fake.sent).toEqual([
      ["list", undefined],
      ["list", undefined],
    ]);
    fake.tell({
      kind: "calls_page",
      opId: "o2",
      calls: [{ callId: "call-1", name: "A", topic: "B", opened: NOW, seconds: 3, outcome: "done", audio: false }],
      more: false,
    });
    expect(useCalls.getState().list).toMatchObject({ status: "ready", more: false });
    unlink();
    expect(useCalls.getState().driver).toBeNull();
  });

  test("reads a record page after page until the transcript is whole", () => {
    const fake = fakeChat();
    linkKeptCalls(fake.chat, undefined);
    useCalls.getState().open("call-1");
    const line = (id: number) => ({ id, speaker: "them" as const, kind: "said" as const, text: `L${id}`, at: id * 1000 });
    fake.tell({ kind: "call_record", opId: "o1", record: record({ lines: [line(1), line(2)], more: true }) });
    expect(fake.sent).toEqual([
      ["get", "call-1", undefined],
      ["get", "call-1", 3],
    ]);
    fake.tell({ kind: "call_record", opId: "o2", record: record({ lines: [line(3)], more: false }) });
    const view = useCalls.getState().records["call-1"];
    expect(view?.whole).toBe(true);
    expect(view?.record?.lines.map((each) => each.id)).toEqual([1, 2, 3]);
    // no parts: nothing to open, and the player says it wasn't recorded
    expect(useCalls.getState().recordings["call-1"]).toEqual({ status: "none" });
  });

  test("a call not kept is gone, and a call deleted anywhere leaves the list and its record", () => {
    const fake = fakeChat();
    linkKeptCalls(fake.chat, undefined);
    useCalls.getState().open("call-9");
    fake.tell({ kind: "call_kept_op", op: "get", opId: "o1", callId: "call-9", outcome: "refused", code: "not_found" });
    expect(useCalls.getState().records["call-9"]?.status).toBe("gone");
    fake.tell({
      kind: "calls_page",
      opId: "o2",
      calls: [{ callId: "call-2", name: "A", topic: "B", opened: NOW, seconds: 3, outcome: "done", audio: false }],
      more: false,
    });
    fake.tellCall({ kind: "call_gone", callId: "call-2" });
    expect(useCalls.getState().list.calls).toEqual([]);
  });

  test("a call that ended joins a list already read", () => {
    const fake = fakeChat();
    linkKeptCalls(fake.chat, undefined);
    fake.tell({ kind: "calls_page", opId: "o1", calls: [], more: false });
    fake.state.calls.set("call-5", {
      call: {
        type: "call",
        callId: "call-5",
        state: "ended",
        opened: NOW,
        name: "Bloor Dental",
        number: "+14165550118",
        topic: "Cleaning",
        voice: "aster",
        recording: true,
        minutes: 10,
        placed: "approval",
        answered: NOW + 4000,
        ended: NOW + 64_000,
        seconds: 60,
        outcome: "booked",
      },
      lines: [],
    });
    fake.tellCall({ kind: "call", callId: "call-5" });
    expect(useCalls.getState().list.calls.map((call) => [call.callId, call.audio])).toEqual([["call-5", true]]);
  });

  test("holds a delete for Undo, sends it when the time is up, and sends nothing after Undo", () => {
    vi.useFakeTimers();
    const fake = fakeChat();
    linkKeptCalls(fake.chat, undefined);
    useCalls.getState().remove("call-1");
    useCalls.getState().undoRemove();
    vi.advanceTimersByTime(DELETE_UNDO_MS + 1);
    expect(fake.sent).toEqual([]);
    useCalls.getState().remove("call-1");
    useCalls.getState().commitRemove();
    expect(fake.sent).toEqual([["delete", "call-1"]]);
    useCalls.getState().remove("call-2");
    vi.advanceTimersByTime(DELETE_UNDO_MS + 1);
    expect(fake.sent).toEqual([
      ["delete", "call-1"],
      ["delete", "call-2"],
    ]);
  });

  test("sends a setting at the version read, and shows the settings your Sylo sends", () => {
    const fake = fakeChat();
    fake.state.settings = { type: "call_settings", version: 4, at: NOW, settings: DEFAULT_CALL_SETTINGS };
    linkKeptCalls(fake.chat, undefined);
    useCalls.getState().change({ hold: 8 });
    expect(fake.sent).toEqual([["settings", 4, { ...DEFAULT_CALL_SETTINGS, hold: 8 }]]);
    fake.state.settings = { type: "call_settings", version: 5, at: NOW, settings: { ...DEFAULT_CALL_SETTINGS, hold: 8 } };
    fake.tell({ kind: "call_settings" });
    fake.tell({ kind: "call_kept_op", op: "settings", opId: "o1", outcome: "done" });
    expect(useCalls.getState().settings).toEqual({ held: fake.state.settings });
  });

  test("signs the consent over the take with the passage before it sends both, and nothing when the check is cancelled", async () => {
    const fake = fakeChat();
    const device = fakeDevice();
    linkKeptCalls(fake.chat, device.source);
    expect(await useCalls.getState().putVoice({ bytes: new Uint8Array(10), format: "m4a", ms: 31_000 })).toEqual({ ok: true });
    expect(device.asked).toEqual(["consent 31000 Hi, it’s "]);
    expect(fake.sent).toEqual([["voice", 31_000, "c2lnbmVk"]]);
    fake.tell({ kind: "call_kept_op", op: "voice_put", opId: "o1", outcome: "refused", code: "passage" });
    expect(useCalls.getState().voiceOp.problem).toBe("That didn’t match the passage. Read it as written and try again.");

    const cancelled = fakeChat();
    linkKeptCalls(cancelled.chat, fakeDevice({ ok: false, reason: "cancelled" }).source);
    expect(await useCalls.getState().putVoice({ bytes: new Uint8Array(10), format: "m4a", ms: 31_000 })).toEqual({ ok: false, reason: "cancelled" });
    expect(cancelled.sent).toEqual([]);
  });

  test("signs an envelope with its caps and sets it, and withdraws it without signing", async () => {
    const fake = fakeChat();
    const device = fakeDevice();
    linkKeptCalls(fake.chat, device.source);
    await useCalls.getState().signEnvelope({ perDay: 3, minutes: 10, own: false, share: false });
    await useCalls.getState().withdrawEnvelope();
    expect(device.asked).toEqual(["envelope 3 10"]);
    expect(fake.sent).toEqual([
      ["envelope", "c2lnbmVk"],
      ["envelope", undefined],
    ]);
    // a device that can't sign (a companion, or not this account's) signs nothing and sends nothing
    const noDevice = fakeChat();
    linkKeptCalls(noDevice.chat, { device: async () => undefined });
    expect(await useCalls.getState().signEnvelope({ perDay: 3, minutes: 10, own: false, share: false })).toEqual({ ok: false, reason: "no_device" });
    expect(noDevice.sent).toEqual([]);
  });
});
