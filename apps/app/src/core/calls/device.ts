// This device's part in phone calls (client protocol, rules 712 to 720; crypto objects spec, rules 164 to 173): the voice consent and the
// Transcendence envelope it signs with a presence key at the person's yes, never its background key, and a kept call's recording opened with
// the `conversation` scope's keys. The screens never see a key: they hand this the take, the caps or the call, and get back what to send.
import type { CallCaps } from "@sylo/crypto";

import type { RecordingSource } from "./recording.ts";

/** The longest an envelope lives: 90 days (crypto objects spec, rule 166). */
export const ENVELOPE_DAYS = 90;
export const ENVELOPE_MS = ENVELOPE_DAYS * 86_400_000;

/** The envelope's call part as a device signs it by default (rule 167): 3 calls a day of 10 minutes, neither the person's voice nor sharing. */
export const DEFAULT_CALL_CAPS: CallCaps = { perDay: 3, minutes: 10, own: false, share: false };

/**
 * How a signature for calls went: the signed object in base64url, or why there is none: the person cancelled the check (Face ID, a
 * fingerprint, the passcode), no check is set up here, this phone's keys haven't moved into its secure hardware yet, or the core refused it.
 * Nothing is signed unless it's `ok`.
 */
export type CallSigned =
  | { readonly ok: true; readonly signed: string }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "keys_moving" | "refused" };

/** A take of the person's voice, as this device recorded it from its own microphone while they read the passage shown. */
export interface ConsentTake {
  readonly bytes: Uint8Array;
  readonly ms: number;
  readonly passage: string;
}

export interface CallsDevice {
  /** The voice consent over `take` (rule 164), signed with the background key, which asks the person nothing: they read the passage and tapped to make the voice. */
  signVoiceConsent(take: ConsentTake): Promise<CallSigned>;
  /** The Transcendence envelope with `caps` as its call part (rule 167), from this device's clock for 90 days, signed with a presence key. */
  signEnvelope(caps: CallCaps): Promise<CallSigned>;
  /** Reads and opens a kept call's recording parts. */
  readonly recording: RecordingSource;
}
