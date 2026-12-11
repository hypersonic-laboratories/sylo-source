/**
 * Your voice, as Settings › Phone calls › Your voice makes and shows it (client protocol, rules 716 to 718): a take of the person reading
 * the passage, recorded live on this device, 10 to 60 seconds, sent with the consent their device signs; then your Sylo checks it,
 * makes the voice, and keeps it until they delete it, with ten seconds to undo. Pure, so each limit and each state's words are tested here.
 *
 *   takeProblem(recorded)          // too short, too long, nothing heard: why a take can't go
 *   voicePhase(frame, sending)     // what the screen shows: none · sending · checking · making · ready · failed · deleting
 *   voiceRefusedWords(code)        // why a take or a delete didn't go, in one line
 */
import { t } from "@lingui/core/macro";
import { MAX_VOICE_TAKE_MS, MIN_VOICE_TAKE_MS, type VoiceCloneFrame } from "@sylo/protocol/client/call";

import type { Recorded } from "../voice/recording";

/** The loudest reading a take that heard someone reaches (the meter's 0 to 1): below it, the microphone heard no one. */
const HEARD_PEAK = 0.08;

/** Why a take can't be sent, or undefined for one that can. */
export function takeProblem(recorded: Pick<Recorded, "bytes" | "ms" | "peak" | "metered">): string | undefined {
  if (recorded.bytes.length === 0) return t`Nothing was recorded. Try again.`;
  if (recorded.ms < MIN_VOICE_TAKE_MS) {
    const seconds = MIN_VOICE_TAKE_MS / 1000;
    return t`A bit longer: at least ${seconds} seconds.`;
  }
  if (recorded.ms > MAX_VOICE_TAKE_MS) {
    const seconds = MAX_VOICE_TAKE_MS / 1000;
    return t`Keep it under ${seconds} seconds.`;
  }
  if (recorded.metered && recorded.peak < HEARD_PEAK) return t`We couldn’t hear you. Check your microphone and try again.`;
  return undefined;
}

/** A take's length as the server takes it: whole milliseconds within 10 to 60 seconds (rule 716). */
export function takeMs(ms: number): number {
  return Math.min(MAX_VOICE_TAKE_MS, Math.max(MIN_VOICE_TAKE_MS, Math.round(ms)));
}

/**
 * What the screen shows of the person's voice: none made, a take on its way from here (signing and sending), your Sylo checking it, making
 * the voice, ready, failed (record again), or being deleted until `until`. `unknown` before your Sylo has said.
 */
export type VoicePhase = "unknown" | "none" | "sending" | "checking" | "making" | "ready" | "failed" | "deleting";

export function voicePhase(frame: VoiceCloneFrame | undefined, sending: boolean): VoicePhase {
  if (sending) return "sending";
  return frame?.state ?? "unknown";
}

/** The status line under Your voice in Phone calls: one short line for each phase. */
export function voiceLine(phase: VoicePhase, madeAt: string | undefined): string {
  switch (phase) {
    case "unknown":
      return t`About 30 seconds of you, reading aloud`;
    case "none":
      return t`About 30 seconds of you, reading aloud`;
    case "sending":
      return t`Sending your recording…`;
    case "checking":
      return t`Checking your recording…`;
    case "making":
      return t`Making your voice…`;
    case "ready":
      return madeAt ?? t`Ready`;
    case "failed":
      return t`Couldn’t be made. Record again.`;
    case "deleting":
      return t`Deleting…`;
  }
}

/** Why a take, a delete or an undo didn't go, in one line (rules 716 and 718), or why it was never sent. */
export function voiceRefusedWords(outcome: string, code?: string): string {
  if (outcome === "offline") return t`Not connected. Try again once you are.`;
  if (outcome === "unsupported") return t`Your Sylo can’t take this yet.`;
  if (outcome === "device_required") return t`Make your voice on your phone.`;
  if (outcome === "malformed") return t`That recording can’t be sent. Record again.`;
  switch (code) {
    case "busy":
      return t`That’s enough tries for today. Try again tomorrow.`;
    case "consent":
      return t`Your yes didn’t check out. Record again.`;
    case "passage":
      return t`That didn’t match the passage. Read it as written and try again.`;
    case "exists":
      return t`You already have a voice. Delete it first.`;
    case "incomplete":
    case "device":
      return t`Your recording didn’t all arrive. Try again.`;
    case "too_large":
      return t`That recording is too long. Keep it under a minute.`;
    case "no_voice":
      return t`There’s no voice to change.`;
    case "no_keys":
      return t`Your Sylo is asleep. Open the app on your phone.`;
    case "unavailable":
      return t`Calls aren’t available here yet.`;
    default:
      return t`That didn’t work. Try again.`;
  }
}

/** Why the consent couldn't be signed here, in one line. */
export function consentWords(reason: "cancelled" | "unavailable" | "keys_moving" | "refused" | "no_device"): string | undefined {
  switch (reason) {
    case "cancelled":
      return undefined;
    case "unavailable":
      return t`Set up Face ID, a fingerprint or a passcode to agree.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    case "no_device":
      return t`This device can’t sign. Use your phone.`;
    case "refused":
      return t`That recording can’t be used. Record again.`;
  }
}

/** Seconds left of a delete's undo (rule 718), from `until` read at `now`. */
export function undoLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000));
}
