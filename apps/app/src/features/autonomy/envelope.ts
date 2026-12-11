/**
 * The Transcendence envelope, as the Autonomy screen signs and shows it (client protocol, rules 719 and 720; crypto objects spec, rules 166
 * and 167): the person's standing yes to calls their Sylo places without asking while their level is Transcendence, within the caps they
 * chose: calls a day, minutes a call, their own voice, and facts beyond their name and the topic. Choosing Transcendence signs one; choosing
 * another level withdraws it. Pure, so each cap and each line is tested here.
 *
 *   levelMove(level, envelope)       // "sign" · "withdraw" · "keep": what choosing a level does to the envelope
 *   capsOf(envelope)                 // the caps shown: the envelope's, else the defaults (3 a day, 10 minutes, neither)
 *   envelopeLine(envelope, now)      // "Until Jan 20 · 1 of 3 used today", "Not set. Calls ask first."
 */
import { t } from "@lingui/core/macro";
import type { CallCaps } from "@sylo/crypto";
import { type EnvelopeFrame, MAX_CALL_MINUTES, MAX_ENVELOPE_PER_DAY } from "@sylo/protocol/client/call";
import { i18n } from "@/i18n";
import type { Autonomy } from "@/state/onboarding";
import { DEFAULT_CALL_CAPS } from "../../core/calls/device";

export const CAP_BOUNDS = { perDay: { min: 1, max: MAX_ENVELOPE_PER_DAY }, minutes: { min: 1, max: MAX_CALL_MINUTES } } as const;

/** What choosing `level` does to the envelope: Transcendence signs one (unless one in force has these caps), any other withdraws one held. */
export function levelMove(level: Autonomy, envelope: EnvelopeFrame | undefined): "sign" | "withdraw" | "keep" {
  const held = envelope !== undefined && envelope.state !== "none";
  if (level === "transcendence") return envelope?.state === "active" ? "keep" : "sign";
  return held ? "withdraw" : "keep";
}

/** The caps drawn: what the envelope held allows, else the defaults a device signs (rule 167). */
export function capsOf(envelope: EnvelopeFrame | undefined): CallCaps {
  return envelope?.call ?? DEFAULT_CALL_CAPS;
}

/** One cap moved by one, kept in its bounds. */
export function stepCap(caps: CallCaps, cap: "perDay" | "minutes", by: 1 | -1): CallCaps {
  const { min, max } = CAP_BOUNDS[cap];
  return { ...caps, [cap]: Math.min(max, Math.max(min, caps[cap] + by)) };
}

/** Whether `caps` differ from what the envelope in force allows: the screen offers to sign them. */
export function capsChanged(envelope: EnvelopeFrame | undefined, caps: CallCaps): boolean {
  const held = envelope?.state === "active" ? envelope.call : undefined;
  return held === undefined || held.perDay !== caps.perDay || held.minutes !== caps.minutes || held.own !== caps.own || held.share !== caps.share;
}

/** The envelope's one line: until when it holds and today's use, or that calls ask first without one. */
export function envelopeLine(envelope: EnvelopeFrame | undefined, now: number): string {
  if (envelope === undefined) return t`Not read yet.`;
  switch (envelope.state) {
    case "none":
      return t`Not set. Calls ask first.`;
    case "expired":
      return t`Ended. Calls ask first until you sign again.`;
    case "active": {
      const on = new Date(envelope.expires ?? now);
      const until =
        i18n.locale === "en" ? on.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : i18n.date(on, { month: "short", day: "numeric" });
      const used = envelope.used ?? 0;
      const perDay = envelope.call?.perDay ?? 0;
      return t`Until ${until} · ${used} of ${perDay} used today`;
    }
  }
}

/** Not a failure: where this build has no calls yet. Shown as a quiet note, never as an error. */
export const callsUnavailable = () => t`Calls aren’t available here yet.`;
const signOnPhone = () => t`Sign this on your phone.`;
const notYet = () => t`Your Sylo needs an update before you can sign this.`;

/** Words that say where the limits can't be signed, not that something went wrong: they are shown as a quiet note, in no error colour. */
export function isCallsNote(words: string): boolean {
  return words === callsUnavailable() || words === signOnPhone() || words === notYet();
}

/** Why the envelope wasn't set or withdrawn, in one line (rule 719), or why it was never sent. */
export function envelopeRefusedWords(outcome: string, code?: string): string {
  if (outcome === "offline") return t`Not connected, so nothing changed.`;
  if (outcome === "unsupported") return notYet();
  if (outcome === "device_required") return signOnPhone();
  switch (code) {
    case "invalid":
      return t`That signature didn’t check out. Sign again.`;
    case "expired":
      return t`That was already out of date. Sign again.`;
    case "busy":
      return t`Too many changes just now. Try again in a moment.`;
    case "no_keys":
      return t`Your Sylo is asleep. Open the app on your phone.`;
    case "unavailable":
      return callsUnavailable();
    default:
      return t`That didn’t save. Try again.`;
  }
}

/** Why the envelope couldn't be signed here, in one line; nothing when the person cancelled the check. */
export function signWords(reason: "cancelled" | "unavailable" | "keys_moving" | "refused" | "no_device"): string | undefined {
  switch (reason) {
    case "cancelled":
      return undefined;
    case "unavailable":
      return t`Set up Face ID, a fingerprint or a passcode to sign.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    case "no_device":
      return signOnPhone();
    case "refused":
      return t`Those limits can’t be signed.`;
  }
}
