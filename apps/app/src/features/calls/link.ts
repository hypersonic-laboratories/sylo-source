/**
 * The person's kept calls and call choices, from their Sylo: what the linked chat reads (client protocol, rules 708 to 720) copied into the
 * calls store as it changes, and what the person does sent back over the chat's connection. The voice consent (signed with the background key)
 * and the Transcendence envelope (with a presence key) are signed on this device first (core/calls/device.ts), and a call's recording is read
 * with the person's own session
 * and opened here.
 *
 *   const unlink = linkKeptCalls(chat, device);   // session/SessionBridge.tsx, beside the live calls
 *
 * Nothing here is kept on the device, and nothing is logged: a call's words, its recording and the person's number are their content.
 */
import type { CallFrame, CallRef } from "@sylo/protocol/client/call";
import type { ChatStore, KeptCallsEvent } from "@/core/chat/store";
import type { CallsSource } from "@/core/device/this-device";
import { openRecording } from "../../core/calls/recording";

import { envelopeRefusedWords } from "../autonomy/envelope";
import { PASSAGE } from "../settings/voice";
import { voiceRefusedWords } from "../settings/voice-clone";
import { type ReadStatus, withRecordPage } from "./history";
import { type CallsDriver, useCalls } from "./store";

/** What this link needs of the chat: src/core's chat store has it. */
export type KeptCallsChat = Pick<
  ChatStore,
  | "callSettings"
  | "takesAllowedLines"
  | "voiceClone"
  | "envelope"
  | "calls"
  | "listCalls"
  | "getCall"
  | "deleteCall"
  | "setCallSettings"
  | "putVoiceClone"
  | "deleteVoiceClone"
  | "restoreVoiceClone"
  | "setEnvelope"
  | "onKeptCalls"
  | "onCalls"
  | "subscribe"
> & { getSnapshot(): { readonly isOpen: boolean } };

/** What a read that didn't come to anything says: not connected, an older Sylo, asleep, or refused. */
function readStatus(outcome: string, code: string | undefined): ReadStatus {
  if (outcome === "offline") return "offline";
  if (outcome === "unsupported" || code === "unavailable") return "unsupported";
  if (code === "no_keys") return "locked";
  return "refused";
}

/** A call that just ended, as the list would read it: so the list has it without asking again (rule 710 keeps ended calls alone). */
function refOf(call: CallFrame): CallRef | undefined {
  if (call.state !== "ended" || call.outcome === undefined) return undefined;
  return {
    callId: call.callId,
    name: call.name,
    topic: call.topic,
    opened: call.opened,
    seconds: call.seconds ?? 0,
    outcome: call.outcome,
    audio: call.recording,
  };
}

/** Links `chat`'s kept calls into the calls store, with `device` signing and opening; returns the unlink. */
export function linkKeptCalls(chat: KeptCallsChat, device: CallsSource | undefined): () => void {
  const store = useCalls.getState;
  const driver: CallsDriver = {
    list: (before) => chat.listCalls(before),
    get: (callId) => chat.getCall(callId),
    delete: (callId) => chat.deleteCall(callId),
    openRecording: async (callId, parts) => {
      const calls = await device?.device();
      if (calls === undefined) return { ok: false, refusal: "no_device" };
      return openRecording(calls.recording, callId, parts);
    },
    setSettings: (version, settings) => chat.setCallSettings(version, settings),
    putVoice: async (take) => {
      const calls = await device?.device();
      if (calls === undefined) return { ok: false, reason: "no_device" };
      const signed = await calls.signVoiceConsent({ bytes: take.bytes, ms: take.ms, passage: PASSAGE });
      if (!signed.ok) return signed;
      chat.putVoiceClone({ bytes: take.bytes, format: take.format, ms: take.ms, consent: signed.signed });
      return { ok: true };
    },
    deleteVoice: () => chat.deleteVoiceClone(),
    restoreVoice: () => chat.restoreVoiceClone(),
    setEnvelope: async (caps) => {
      if (caps === undefined) {
        chat.setEnvelope(undefined);
        return { ok: true };
      }
      const calls = await device?.device();
      if (calls === undefined) return { ok: false, reason: "no_device" };
      const signed = await calls.signEnvelope(caps);
      if (!signed.ok) return signed;
      chat.setEnvelope(signed.signed);
      return { ok: true };
    },
  };
  store().drive(driver);
  store().heardSettings(chat.callSettings, chat.takesAllowedLines);
  store().heardVoice(chat.voiceClone);
  store().heardEnvelope(chat.envelope);

  const heard = (event: KeptCallsEvent) => {
    const calls = store();
    switch (event.kind) {
      case "calls_page":
        calls.heardPage({ calls: event.calls, more: event.more });
        return;
      case "call_record": {
        const held = calls.records[event.record.callId];
        const page = withRecordPage(held ?? { status: "loading", whole: false }, event.record);
        calls.heardRecord(page.view);
        if (page.from !== undefined) chat.getCall(event.record.callId, page.from);
        return;
      }
      case "call_settings":
        calls.heardSettings(chat.callSettings, chat.takesAllowedLines);
        return;
      case "voice_clone":
        calls.heardVoice(chat.voiceClone);
        return;
      case "envelope":
        calls.heardEnvelope(chat.envelope);
        return;
      case "call_kept_op":
        if (event.outcome === "sent") return;
        switch (event.op) {
          case "list":
            if (event.outcome !== "done") calls.heardListProblem(readStatus(event.outcome, event.code));
            return;
          case "get":
            if (event.outcome !== "done" && event.callId !== undefined) {
              calls.heardRecordProblem(event.callId, event.code === "not_found" ? "gone" : readStatus(event.outcome, event.code));
            }
            return;
          case "delete":
            // a delete that didn't go brings the call back: the list asks again, and the detail still holds it
            if (event.outcome !== "done") calls.refresh();
            return;
          case "settings":
            calls.heardSettingsAnswer(event.outcome, event.code);
            return;
          case "voice_put":
          case "voice_delete":
          case "voice_restore":
            calls.heardVoiceProblem(event.outcome === "done" ? undefined : voiceRefusedWords(event.outcome, event.code));
            return;
          case "envelope":
            calls.heardEnvelopeProblem(event.outcome === "done" ? undefined : envelopeRefusedWords(event.outcome, event.code));
            return;
        }
    }
  };
  const unhearKept = chat.onKeptCalls(heard);
  const unhearCalls = chat.onCalls((event) => {
    if (event.kind === "call_gone") {
      store().heardGone(event.callId);
      return;
    }
    if (event.kind !== "call") return;
    // a call that ended while the list is read joins it at once
    const call = chat.calls.get(event.callId)?.call;
    const ref = call === undefined ? undefined : refOf(call);
    const list = store().list;
    if (ref !== undefined && list.status === "ready" && !list.calls.some((call) => call.callId === ref.callId)) {
      store().heardPage({ calls: [ref], more: list.more });
    }
  });
  // reconnected: what didn't come for want of a connection is asked again (the settings, the voice and the envelope come in the sync)
  let wasOpen = chat.getSnapshot().isOpen;
  const unwatch = chat.subscribe(() => {
    const isOpen = chat.getSnapshot().isOpen;
    if (isOpen === wasOpen) return;
    wasOpen = isOpen;
    if (!isOpen) return;
    const calls = store();
    if (calls.list.status === "offline" || calls.list.asking) calls.refresh();
    for (const [callId, view] of Object.entries(calls.records)) {
      if (view.status === "offline" || view.status === "loading") calls.open(callId);
    }
  });
  return () => {
    unhearKept();
    unhearCalls();
    unwatch();
    if (store().driver === driver) store().drive(null);
  };
}
