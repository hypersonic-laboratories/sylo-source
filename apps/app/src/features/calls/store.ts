/**
 * The person's kept calls and the call choices around them, for every screen that shows them: the Calls list and a call's detail, Settings ›
 * Phone calls, Your voice, and the Transcendence part of Autonomy. ONE store, fed by whoever drives calls: your Sylo over the live chat's
 * connection (./link.ts), or, in a dev build and behind dev routes alone, the sample (./sample.ts). The screens read it and call its actions;
 * they never ask which driver they have.
 *
 *   useCalls.getState().refresh()               // the first page of the history
 *   useCalls.getState().open(callId)            // one call's record, read whole, then its recording opened on this device
 *   useCalls.getState().remove(callId)          // Delete: held for the undo, then sent
 *   useCalls.getState().change({ hold: 7 })     // a setting, sent at the version read (features/settings/phone-settings.ts)
 *
 * Everything here is in memory and one session's: a sign-out or another account lets it go (`reset`).
 */
import type { CallCaps } from "@sylo/crypto";
import type { CallPart, CallRef, CallSettings, CallSettingsFrame, EnvelopeFrame, VoiceCloneFrame } from "@sylo/protocol/client/call";
import type { VoiceFormat } from "@sylo/protocol/client/voice";
import { create } from "zustand";

import type { OpenedRecording, RecordingRefusal } from "@/core/calls/recording";

import { answered, edit, heard, type SettingsEdit, type SettingsSync, settingsSync } from "../settings/phone-settings";
import { type CallsList, EMPTY_LIST, LOADING_RECORD, nextBefore, type ReadStatus, type RecordView, withoutCall, withPage } from "./history";
import { buildPlayback, type Playback } from "./sync";

/**
 * The longest a deleted call waits for Undo before its delete is sent: the Undo toast sends it as it goes (6 s, longer under a screen
 * reader), and this sends it if the toast never says (the screen left).
 */
export const DELETE_UNDO_MS = 30_000;

/** A take of the person's voice as this device recorded it, before its consent is signed. */
export interface RecordedTake {
  readonly bytes: Uint8Array;
  readonly format: VoiceFormat;
  readonly ms: number;
}

/** What came of asking for something that signs first: sent, the person cancelled the check, or why it couldn't be signed or sent. */
export type SignedSend = { readonly ok: true } | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "keys_moving" | "refused" | "no_device" };

/** What acts on calls for one driver. Each answer comes back through the store's `heard*` actions. */
export interface CallsDriver {
  list(before?: number): void;
  get(callId: string): void;
  delete(callId: string): void;
  /** Reads and opens a kept call's recording on this device. */
  openRecording(
    callId: string,
    parts: readonly CallPart[],
  ): Promise<{ readonly ok: true; readonly recording: OpenedRecording } | { readonly ok: false; readonly refusal: RecordingRefusal | "no_device" }>;
  setSettings(version: number, settings: CallSettings): void;
  /** Signs the consent over the take with the background key, then sends both. */
  putVoice(take: RecordedTake): Promise<SignedSend>;
  deleteVoice(): void;
  restoreVoice(): void;
  /** Signs an envelope with `caps` with a presence key and sets it, or withdraws the one held when `caps` is undefined. */
  setEnvelope(caps: CallCaps | undefined): Promise<SignedSend>;
}

/** A kept call's recording on this device: not opened yet, opening, ready to play, none kept, or not opened. */
export type RecordingView =
  | { readonly status: "opening" }
  | { readonly status: "ready"; readonly playback: Playback; readonly missing: number }
  | { readonly status: "none" }
  | { readonly status: "failed"; readonly why: RecordingRefusal | "no_device" | "unopened" };

/** An op on the voice or the envelope on its way, and the last word on one that didn't go. */
export interface OpState {
  readonly busy: boolean;
  readonly problem?: string;
}

type CallsState = {
  driver: CallsDriver | null;
  list: CallsList;
  records: Readonly<Record<string, RecordView>>;
  recordings: Readonly<Record<string, RecordingView>>;
  /** The call deleted and waiting for Undo, and when its delete goes. */
  pendingDelete: { readonly callId: string; readonly until: number } | null;
  settings: SettingsSync;
  /** Whether the connection carries the numbers the person allows (client protocol, rules 919 to 921), which Settings offers only then. */
  allowedLines: boolean;
  voice: VoiceCloneFrame | undefined;
  voiceOp: OpState;
  /** A take on its way from here: its consent being signed, or its parts going. */
  voiceSending: boolean;
  envelope: EnvelopeFrame | undefined;
  envelopeOp: OpState;
};

type CallsActions = {
  /** Makes `driver` the one calls go to, or none; the state of the one before is let go. */
  drive(driver: CallsDriver | null): void;
  refresh(): void;
  more(): void;
  open(callId: string): void;
  remove(callId: string): void;
  undoRemove(): void;
  /** Sends the delete waiting for Undo now: its toast went. */
  commitRemove(): void;
  change(change: SettingsEdit): void;
  putVoice(take: RecordedTake): Promise<SignedSend>;
  deleteVoice(): void;
  restoreVoice(): void;
  signEnvelope(caps: CallCaps): Promise<SignedSend>;
  withdrawEnvelope(): Promise<SignedSend>;
  // what a driver tells
  heardPage(page: { readonly calls: readonly CallRef[]; readonly more: boolean }): void;
  heardListProblem(status: ReadStatus): void;
  heardRecord(view: RecordView): void;
  heardRecordProblem(callId: string, status: RecordView["status"]): void;
  heardGone(callId: string): void;
  /** The settings as your Sylo sent them, and whether the connection carries the numbers the person allows (left as it was when not said). */
  heardSettings(frame: CallSettingsFrame | undefined, allowedLines?: boolean): void;
  heardSettingsAnswer(outcome: Parameters<typeof answered>[1], code?: string): void;
  heardVoice(frame: VoiceCloneFrame | undefined): void;
  heardVoiceProblem(problem: string | undefined): void;
  heardEnvelope(frame: EnvelopeFrame | undefined): void;
  heardEnvelopeProblem(problem: string | undefined): void;
  reset(): void;
};

const INITIAL: CallsState = {
  driver: null,
  list: EMPTY_LIST,
  records: {},
  recordings: {},
  pendingDelete: null,
  settings: {},
  allowedLines: false,
  voice: undefined,
  voiceOp: { busy: false },
  voiceSending: false,
  envelope: undefined,
  envelopeOp: { busy: false },
};

let deleteTimer: ReturnType<typeof setTimeout> | undefined;
/** Counts the drivers: what an old one answers after it was let go is dropped. */
let drives = 0;

export const useCalls = create<CallsState & CallsActions>()((set, get) => {
  /** Sends the delete held for Undo now: its time ran out, or another delete took its place. */
  const flushDelete = () => {
    clearTimeout(deleteTimer);
    deleteTimer = undefined;
    const pending = get().pendingDelete;
    if (pending === null) return;
    set({ pendingDelete: null });
    get().driver?.delete(pending.callId);
  };

  const openRecording = async (callId: string, view: RecordView) => {
    const driver = get().driver;
    const record = view.record;
    if (driver === null || record === undefined || get().recordings[callId] !== undefined) return;
    if (record.parts.length === 0) {
      set((s) => ({ recordings: { ...s.recordings, [callId]: { status: "none" } } }));
      return;
    }
    set((s) => ({ recordings: { ...s.recordings, [callId]: { status: "opening" } } }));
    const turn = drives;
    const opened = await driver.openRecording(callId, record.parts).catch(() => ({ ok: false as const, refusal: "invalid" as const }));
    if (turn !== drives || get().records[callId] === undefined) return;
    const next: RecordingView = !opened.ok
      ? { status: "failed", why: opened.refusal }
      : opened.recording.missing === opened.recording.parts.length
        ? { status: "failed", why: "unopened" }
        : { status: "ready", playback: buildPlayback(opened.recording.parts), missing: opened.recording.missing };
    set((s) => ({ recordings: { ...s.recordings, [callId]: next } }));
  };

  return {
    ...INITIAL,

    drive: (driver) => {
      if (get().driver === driver) return;
      flushDelete();
      drives += 1;
      set({ ...INITIAL, driver });
    },

    refresh: () => {
      const driver = get().driver;
      if (driver === null) return;
      set((s) => ({ list: { ...s.list, asking: true, status: s.list.calls.length === 0 ? "loading" : s.list.status } }));
      driver.list();
    },

    more: () => {
      const { driver, list } = get();
      const before = nextBefore(list);
      if (driver === null || before === undefined || list.asking) return;
      set({ list: { ...list, asking: true } });
      driver.list(before);
    },

    open: (callId) => {
      const { driver, records } = get();
      if (driver === null) return;
      const held = records[callId];
      if (held?.status === "ready" && held.whole) {
        void openRecording(callId, held);
        return;
      }
      set((s) => ({ records: { ...s.records, [callId]: held?.status === "ready" ? held : LOADING_RECORD } }));
      driver.get(callId);
    },

    remove: (callId) => {
      // one delete waits for Undo at a time: one before it goes now
      flushDelete();
      set({ pendingDelete: { callId, until: Date.now() + DELETE_UNDO_MS } });
      deleteTimer = setTimeout(flushDelete, DELETE_UNDO_MS);
    },

    commitRemove: () => flushDelete(),

    undoRemove: () => {
      clearTimeout(deleteTimer);
      deleteTimer = undefined;
      set({ pendingDelete: null });
    },

    change: (change) => {
      const step = edit(get().settings, change);
      set({ settings: step.sync });
      if (step.send) get().driver?.setSettings(step.send.version, step.send.settings);
    },

    putVoice: async (take) => {
      const driver = get().driver;
      if (driver === null) return { ok: false, reason: "no_device" };
      set({ voiceSending: true, voiceOp: { busy: true } });
      const sent = await driver.putVoice(take).catch((): SignedSend => ({ ok: false, reason: "refused" }));
      // the take is on its way: `voice_clone` says `checking` once every part arrived, or the op's answer says why not
      set(sent.ok ? { voiceSending: false } : { voiceSending: false, voiceOp: { busy: false } });
      return sent;
    },

    deleteVoice: () => {
      set({ voiceOp: { busy: true } });
      get().driver?.deleteVoice();
    },

    restoreVoice: () => {
      set({ voiceOp: { busy: true } });
      get().driver?.restoreVoice();
    },

    signEnvelope: async (caps) => {
      const driver = get().driver;
      if (driver === null) return { ok: false, reason: "no_device" };
      set({ envelopeOp: { busy: true } });
      const sent = await driver.setEnvelope(caps).catch((): SignedSend => ({ ok: false, reason: "refused" }));
      if (!sent.ok) set({ envelopeOp: { busy: false } });
      return sent;
    },

    withdrawEnvelope: async () => {
      const driver = get().driver;
      if (driver === null) return { ok: false, reason: "no_device" };
      set({ envelopeOp: { busy: true } });
      const sent = await driver.setEnvelope(undefined).catch((): SignedSend => ({ ok: false, reason: "refused" }));
      if (!sent.ok) set({ envelopeOp: { busy: false } });
      return sent;
    },

    heardPage: (page) => set((s) => ({ list: withPage(s.list, page.calls, page.more) })),

    heardListProblem: (status) => set((s) => ({ list: { ...s.list, status, asking: false } })),

    heardRecord: (view) => {
      const callId = view.record?.callId;
      if (callId === undefined) return;
      set((s) => ({ records: { ...s.records, [callId]: view } }));
      if (view.whole) void openRecording(callId, view);
    },

    heardRecordProblem: (callId, status) =>
      set((s) => {
        const held = s.records[callId];
        // a call read whole keeps what it showed when a later read fails; only `gone` takes it away
        if (held?.status === "ready" && status !== "gone") return {};
        return { records: { ...s.records, [callId]: { status, whole: false } } };
      }),

    heardGone: (callId) =>
      set((s) => {
        const { [callId]: _record, ...records } = s.records;
        const { [callId]: _recording, ...recordings } = s.recordings;
        return {
          list: withoutCall(s.list, callId),
          records: _record === undefined ? records : { ...records, [callId]: { status: "gone", whole: false } },
          recordings,
          pendingDelete: s.pendingDelete?.callId === callId ? null : s.pendingDelete,
        };
      }),

    heardSettings: (frame, allowedLines) =>
      set((s) => ({
        settings: frame === undefined ? settingsSync(undefined) : heard(s.settings, frame),
        allowedLines: frame !== undefined && (allowedLines ?? s.allowedLines),
      })),

    heardSettingsAnswer: (outcome, code) => {
      const step = answered(get().settings, outcome, code);
      set({ settings: step.sync });
      if (step.send) get().driver?.setSettings(step.send.version, step.send.settings);
    },

    heardVoice: (frame) => set({ voice: frame, voiceOp: { busy: false } }),
    heardVoiceProblem: (problem) => set({ voiceOp: { busy: false, ...(problem === undefined ? {} : { problem }) }, voiceSending: false }),
    heardEnvelope: (frame) => set({ envelope: frame, envelopeOp: { busy: false } }),
    heardEnvelopeProblem: (problem) => set({ envelopeOp: { busy: false, ...(problem === undefined ? {} : { problem }) } }),

    reset: () => {
      clearTimeout(deleteTimer);
      deleteTimer = undefined;
      drives += 1;
      set({ ...INITIAL });
    },
  };
});

/** The kept calls the list shows: without the one waiting for Undo. */
export function useShownCalls() {
  const list = useCalls((s) => s.list);
  const pending = useCalls((s) => s.pendingDelete?.callId);
  return pending === undefined ? list : withoutCall(list, pending);
}
