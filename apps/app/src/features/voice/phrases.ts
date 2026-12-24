/** The sentences voice messages say, in one place: what the recorder bar hints, what a take that did not go says, and what a bubble reads out. */
import { t } from "@lingui/core/macro";
import type { VoiceResultCode } from "@sylo/protocol/client/voice";
import type { VoiceProblem } from "@/core/chat/store";

import type { StartFailure } from "./recording";

/** Why a take stopped before it was sent. */
export type TakeFailure = StartFailure | "silent" | "empty" | "too_long";

export const micLabel = () => t`Record a voice message`;
export const micHint = () => t`Starts recording. Send it when you are done, or discard it.`;

/** The pill's buttons, as a screen reader reads them. */
export const discardLabel = () => t`Discard recording`;
export const stopLabel = () => t`Stop recording`;
export const sendLabel = () => t`Send voice message`;
/** The pill's ↑ in a composer where a take is only written down (a coding session's). */
export const writeLabel = () => t`Stop and write it down`;
export const writingLabel = () => t`Writing down what you said`;
export const writeAgainLabel = () => t`Try writing it down again`;
export const playLabel = () => t`Play recording`;
export const pauseLabel = () => t`Pause recording`;

/** What the composer says when a take could not be made or was dropped on the device. */
export function failureWords(code: TakeFailure, web: boolean): string {
  switch (code) {
    case "denied":
      return web ? t`Allow the microphone to record a voice message.` : t`Allow the microphone in Settings to record a voice message.`;
    case "blocked":
      return web
        ? t`Your browser is blocking the microphone. Allow it from the address bar, then try again.`
        : t`The microphone is blocked. Allow it in Settings.`;
    case "no_mic":
      return t`No microphone found.`;
    case "silent":
    case "empty":
      return t`Didn’t catch that. Try again`;
    case "too_long":
      return t`That one was too long`;
    case "failed":
      return t`Couldn’t record. Try again`;
  }
}

/** Whether a failure is mended in the system's Settings, where the app can send the person. */
export function opensSettings(code: TakeFailure): boolean {
  return code === "denied" || code === "blocked";
}

/** Why a take that went to your Sylo came back as no message, in the bubble's words. */
export type SentFailure = Exclude<VoiceResultCode, "no_keys" | "resend"> | "offline" | "unsupported" | "too_long";

export function sentFailureWords(code: SentFailure): string {
  switch (code) {
    case "nothing_heard":
      return t`Didn’t catch that`;
    case "too_large":
    case "too_long":
      return t`That one was too long`;
    case "unavailable":
      return t`Voice is unavailable right now`;
    case "busy":
      return t`Try again in a moment`;
    case "day_limit":
      return dayLimitWords();
    case "invalid":
      return t`That one couldn’t be sent`;
    case "offline":
    case "unsupported":
      return t`Couldn’t send. Tap to retry`;
  }
}

/**
 * Said over the composer when a stopped take could not be written down. The recording is kept either way, and the line says so first: it can
 * still be listened to, sent as a voice message or written down again.
 */
export function unwrittenWords(code: SentFailure): string {
  switch (code) {
    case "nothing_heard":
      return t`Didn’t catch any words. Your recording is kept.`;
    case "too_large":
    case "too_long":
      return t`That one is too long to write down. Your recording is kept.`;
    case "busy":
      return t`Too busy to write that down just now. Your recording is kept.`;
    case "day_limit":
      return t`I’ve reached my limit for today, so I can’t write that down. Your recording is kept.`;
    case "offline":
      return t`You’re offline, so I can’t write that down. Your recording is kept.`;
    case "unavailable":
    case "invalid":
    case "unsupported":
      return t`Couldn’t write that down. Your recording is kept.`;
  }
}

/** Whether writing a take down again could work: the same codes a voice message may be sent again for, and the quiet one a second try may hear. */
export function canWriteAgain(code: SentFailure): boolean {
  return code === "unavailable" || code === "busy" || code === "offline" || code === "nothing_heard";
}

/** The same sentence chat says when the day's paid work is used up (the edge's `day_limit` notice). */
export const dayLimitWords = () => t`I’ve reached my limit for today, so I can’t take that on right now. Please send it again tomorrow and I’ll pick it up.`;

/** Under a heard take whose recording your Sylo did not keep (no room, or a password was said in it): the words were sent all the same. */
export const notKeptWords = () => t`The recording wasn’t kept. Your words were sent.`;

/** Which failures a take in hand may be sent again for. */
export function canSendAgain(code: SentFailure): boolean {
  return code === "unavailable" || code === "busy" || code === "day_limit" || code === "offline" || code === "unsupported";
}

/** Maps the session's reasons a take was not sent at all. */
export function notSentCode(problem: VoiceProblem): SentFailure {
  return problem === "unsupported" ? "unsupported" : problem === "empty" ? "nothing_heard" : problem;
}
