/**
 * The call settings as Settings › Phone calls changes them (client protocol, rules 714 and 715): the voice, the voicemail, the number a call
 * may give, how long it holds, how long it waits for you, whether it records, and how long calls are kept. One record, the same on every
 * device, set whole at the version it was read at. Pure, so each limit and each answer is tested without a screen; the store keeps a
 * `SettingsSync` and the link sends what `edit` and `answered` say to.
 *
 *   let sync = settingsSync(frame)                    // what your Sylo sent
 *   const step = edit(sync, { hold: 7 })               // shown at once; sent, or queued behind the change on its way
 *   step.send                                          // { version, settings } to send now, if any
 *   answered(sync, "done") · answered(sync, "refused", "changed")
 *
 * WHAT IT WILL NOT DO
 * - Send two changes at once: one goes, and the newest after it once it is answered, at the version your Sylo then holds.
 * - Show as set what your Sylo turned down: a refused change goes, and the settings read as your Sylo holds them, with one line why.
 * - Send settings your Sylo would refuse: the voicemail's words, the number and the minutes are checked here first.
 */

import { t } from "@lingui/core/macro";
import {
  type AllowedLine,
  type CallSettings,
  type CallSettingsFrame,
  callAutoDeleteDays,
  codePoints,
  DEFAULT_CALL_SETTINGS,
  MAX_ALLOWED_LABEL,
  MAX_ALLOWED_LINES,
  MAX_ASK_WAIT_MINUTES,
  MAX_HOLD_MINUTES,
  MAX_VOICEMAIL_TEXT,
  MIN_ASK_WAIT_MINUTES,
  MIN_HOLD_MINUTES,
} from "@sylo/protocol/client/call";

export type VoicemailMode = CallSettings["voicemail"];
export type AutoDeleteDays = CallSettings["autoDelete"];

/** The voicemail's three choices, one row (rule 714). */
export const VOICEMAIL_CHOICES: readonly { readonly id: VoicemailMode; readonly title: string }[] = [
  {
    id: "standard",
    get title() {
      return t`Standard`;
    },
  },
  {
    id: "custom",
    get title() {
      return t`My words`;
    },
  },
  {
    id: "none",
    get title() {
      return t`None`;
    },
  },
];

/** How long kept calls are kept, four choices on one row (rule 714). */
export const AUTO_DELETE_CHOICES: readonly { readonly id: `${AutoDeleteDays}`; readonly title: string }[] = callAutoDeleteDays.map((days) => ({
  id: `${days}` as const,
  get title() {
    return days === 0 ? t`Keep` : days === 365 ? t`1 year` : t`${days} days`;
  },
}));

/** What the person may change at once: any of the settings, the voicemail's words with its mode. */
export type SettingsEdit = Partial<CallSettings>;

/** The settings as this device holds them: what your Sylo sent, the change on its way, the newest one waiting behind it, and the last word. */
export interface SettingsSync {
  readonly held?: CallSettingsFrame;
  readonly sending?: { readonly version: number; readonly settings: CallSettings };
  readonly queued?: CallSettings;
  /** Why the last change didn't hold, in one line, until the next change. */
  readonly problem?: string;
}

export function settingsSync(held: CallSettingsFrame | undefined): SettingsSync {
  return held === undefined ? {} : { held };
}

/** The settings drawn: the newest change asked for, else the one on its way, else what your Sylo holds, else the defaults (rule 714). */
export function shownSettings(sync: SettingsSync): CallSettings {
  return sync.queued ?? sync.sending?.settings ?? sync.held?.settings ?? DEFAULT_CALL_SETTINGS;
}

/** Whether a change may be made now: your Sylo sent the settings, or said it can't read them, which a change then sets again (rule 714). */
export function canEdit(sync: SettingsSync): boolean {
  return sync.held !== undefined;
}

/** A new frame from your Sylo: kept, and what was asked stays on its way. */
export function heard(sync: SettingsSync, frame: CallSettingsFrame): SettingsSync {
  return { ...sync, held: frame };
}

/** `edit` applied to what is shown: the settings checked, then sent now or queued behind the change on its way. */
export function edit(sync: SettingsSync, change: SettingsEdit): { readonly sync: SettingsSync; readonly send?: { version: number; settings: CallSettings } } {
  const held = sync.held;
  if (held === undefined) {
    return { sync };
  }
  const next = normalised({ ...shownSettings(sync), ...change });
  const problem = settingsProblem(next);
  if (problem !== undefined) {
    return { sync: { ...sync, problem } };
  }
  if (sync.sending !== undefined) {
    return { sync: { held, sending: sync.sending, queued: next } };
  }
  if (held.settings !== undefined && same(held.settings, next)) {
    return { sync: { held } };
  }
  const send = { version: held.version, settings: next };
  return { sync: { held, sending: send }, send };
}

/** What your Sylo answered the change on its way; the queued one, if any, goes next at the version held then. */
export function answered(
  sync: SettingsSync,
  outcome: "done" | "refused" | "offline" | "unsupported" | "device_required" | "malformed",
  code?: string,
): { readonly sync: SettingsSync; readonly send?: { version: number; settings: CallSettings } } {
  const held = sync.held;
  if (outcome === "done") {
    const queued = sync.queued;
    if (queued === undefined || held === undefined || (held.settings !== undefined && same(held.settings, queued))) {
      return { sync: held === undefined ? {} : { held } };
    }
    const send = { version: held.version, settings: queued };
    return { sync: { held, sending: send }, send };
  }
  return { sync: { ...(held === undefined ? {} : { held }), problem: refusedWords(outcome, code) } };
}

/** Why a change didn't hold, in one line (rule 715's codes, and what kept it from being sent). */
export function refusedWords(outcome: string, code?: string): string {
  if (outcome === "offline") return t`Not connected, so nothing changed.`;
  if (outcome === "unsupported") return t`Your Sylo can’t take this yet.`;
  if (outcome === "device_required") return t`Change this on your phone.`;
  switch (code) {
    case "changed":
      return t`Changed on another device. This is how it is now.`;
    case "no_voice":
      return t`Your voice isn’t ready yet.`;
    case "busy":
      return t`Too many changes just now. Try again in a moment.`;
    case "no_keys":
      return t`Your Sylo is asleep. Open the app on your phone.`;
    case "unavailable":
      return t`Calls aren’t available here yet.`;
    default:
      return t`That didn’t save. Try again.`;
  }
}

/** What would keep these settings from being kept: a voicemail without words, a number to share that isn't one, minutes out of range. */
export function settingsProblem(settings: CallSettings): string | undefined {
  if (settings.voicemail === "custom" && (settings.vmText === undefined || settings.vmText.length === 0)) return t`Write what the voicemail says.`;
  if (settings.vmText !== undefined && [...settings.vmText].length > MAX_VOICEMAIL_TEXT) return t`Keep it to ${MAX_VOICEMAIL_TEXT} characters.`;
  if (settings.shareCallback && settings.callback === undefined) return t`Add your number first.`;
  if (settings.hold < MIN_HOLD_MINUTES || settings.hold > MAX_HOLD_MINUTES) return t`Between ${MIN_HOLD_MINUTES} and ${MAX_HOLD_MINUTES} minutes.`;
  if (settings.askWait < MIN_ASK_WAIT_MINUTES || settings.askWait > MAX_ASK_WAIT_MINUTES)
    return t`Between ${MIN_ASK_WAIT_MINUTES} and ${MAX_ASK_WAIT_MINUTES} minutes.`;
  if ((settings.allowed?.length ?? 0) > MAX_ALLOWED_LINES) return t`Up to ${MAX_ALLOWED_LINES} numbers.`;
  return undefined;
}

/** The settings as the protocol keeps them: the words only with a custom voicemail, trimmed; no empty number; no empty list of numbers. */
function normalised(settings: CallSettings): CallSettings {
  const { vmText, callback, allowed, ...rest } = settings;
  const words = vmText?.trim();
  return {
    ...rest,
    ...(settings.voicemail === "custom" && words ? { vmText: words } : settings.voicemail === "custom" ? { vmText: "" } : {}),
    ...(callback ? { callback } : {}),
    ...(allowed !== undefined && allowed.length > 0 ? { allowed } : {}),
  };
}

function same(a: CallSettings, b: CallSettings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof CallSettings)[]);
  return [...keys].every((key) => (key === "allowed" ? sameAllowed(a.allowed ?? [], b.allowed ?? []) : a[key] === b[key]));
}

function sameAllowed(a: readonly AllowedLine[], b: readonly AllowedLine[]): boolean {
  return a.length === b.length && a.every((line, at) => line.number === b[at]?.number && line.label === b[at]?.label && line.agreed === b[at]?.agreed);
}

/**
 * A number the person is about to allow, checked but not on the list: what the consent step shows, and the only thing it adds (client protocol,
 * rule 919). Nothing puts a draft on the list but `agreedTo`, which the consent step's yes alone calls.
 */
export interface AllowedDraft {
  readonly number: string;
  readonly label: string;
}

/**
 * The number and the label as typed, checked against the list: a draft for the consent step, or one line why not. North American numbers
 * only (a call goes to no other), each once, five at most, and a label of the person's own of 1 to 40 characters on one line.
 */
export function draftAllowed(
  list: readonly AllowedLine[],
  typed: { readonly number: string; readonly label: string },
): { readonly ok: true; readonly draft: AllowedDraft } | { readonly ok: false; readonly problem: string } {
  if (list.length >= MAX_ALLOWED_LINES) return { ok: false, problem: t`Up to ${MAX_ALLOWED_LINES} numbers. Remove one first.` };
  const label = typed.label.replace(/\s+/gu, " ").trim();
  if (label.length === 0) return { ok: false, problem: t`Say who it is.` };
  if (codePoints(label) > MAX_ALLOWED_LABEL || /\p{Cc}/u.test(label)) return { ok: false, problem: t`Keep the name to ${MAX_ALLOWED_LABEL} characters.` };
  const number = phoneNumber(typed.number);
  if (number === undefined || !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(number)) return { ok: false, problem: t`A US or Canadian number, like +1 416 555 0118.` };
  if (list.some((each) => each.number === number)) return { ok: false, problem: t`That number is on the list already.` };
  return { ok: true, draft: { number, label } };
}

/** The change the consent step's yes makes: the draft on the list, with when the person said whoever answers there agreed (rule 919). */
export function agreedTo(settings: CallSettings, draft: AllowedDraft, agreed: number): SettingsEdit {
  return { allowed: [...(settings.allowed ?? []), { number: draft.number, label: draft.label, agreed }] };
}

/** The change Remove makes, at once: the number off the list. */
export function withoutAllowed(settings: CallSettings, number: string): SettingsEdit {
  return { allowed: (settings.allowed ?? []).filter((each) => each.number !== number) };
}

/** A minute setting moved by one, kept in its bounds. */
export function stepped(value: number, by: 1 | -1, min: number, max: number): number {
  return Math.min(max, Math.max(min, value + by));
}

/**
 * The person's number as typed, as E.164 (rule 714): spaces, dashes, dots and brackets dropped; a ten-digit North American number taken as
 * +1; anything else needs its own `+` and country code. Undefined for what isn't a number.
 */
export function phoneNumber(typed: string): string | undefined {
  const trimmed = typed.trim();
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return undefined;
  const digits = trimmed.replace(/\D/g, "");
  const e164 = trimmed.startsWith("+")
    ? `+${digits}`
    : digits.length === 10
      ? `+1${digits}`
      : digits.length === 11 && digits.startsWith("1")
        ? `+${digits}`
        : undefined;
  return e164 !== undefined && /^\+[1-9][0-9]{6,14}$/.test(e164) ? e164 : undefined;
}

/** A number kept as E.164, as the screen shows it: "+1 (416) 555-0118" for North America, the digits grouped otherwise. */
export function numberWords(e164: string): string {
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  if (nanp) return `+1 (${nanp[1]}) ${nanp[2]}-${nanp[3]}`;
  return e164.replace(/^(\+\d{1,3})(\d+)$/, "$1 $2");
}
