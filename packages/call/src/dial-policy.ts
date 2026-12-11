// Who your Sylo may call, decided before every call and again right before the dial. A call goes out only to a business's line in the US or
// Canada, never to a person's mobile, never to an emergency, premium or reserved number, only between 08:00 and 20:00 where the callee is,
// and within the limits that keep one person's Sylo from flooding a line or burning our numbers' reputation. The line's vendor has no switch
// for emergency, short or premium numbers, so this module is what stops them.
//
// The order matters for cost: what the number itself says (`readNumber`), the hours and the limits are all checked before the line type
// lookup, which is paid; the lookup's verdict (`lineVerdict`) comes last. A refusal is a code, never a sentence: the call card says it in
// plain words, and a refused call gets the card's handoff (call it yourself), never an approval card.

import { type AreaCode, areaCode, TOLL_FREE_CODES, TOLL_FREE_ZONES } from "./area-codes.ts";

/** Why a call may not go out. */
export type DialRefusal =
  /** Not a phone number we can read: letters, an extension, the wrong length. */
  | "invalid"
  /** Outside the US and Canada, the Caribbean and the US territories included. */
  | "outside"
  /** An emergency or crisis number: 911, 988, 112, 999, 000, 933, or any other N11 code. */
  | "emergency"
  /** A short code or other number too short to be a line. */
  | "short"
  /** A number that charges the caller or isn't a line: 900, 976, 500, 52x, 700, 710, 950. */
  | "premium"
  /** A reserved or fictional number: an N11 or test exchange, 555. */
  | "reserved"
  /** The lookup says the line is a mobile: we call businesses, not people. */
  | "mobile"
  /** A VoIP line whose caller name doesn't match the business named (or any VoIP line in Canada, which has no caller names). */
  | "voip"
  /** Any other line type, or one the lookup couldn't tell. */
  | "line"
  /** Outside 08:00 to 20:00 where the callee is. */
  | "hours"
  /** Every pool number for the destination's country has made its dials for the hour. */
  | "pool";

export type Country = "US" | "CA";

/** A number your Sylo may try, read from what the model or the person wrote. */
export interface DialNumber {
  /** E.164, `+1` and ten digits. */
  readonly e164: string;
  readonly area: number;
  /** The toll-free codes are shared by both countries; the country is then undefined. */
  readonly country: Country | undefined;
  readonly tollFree: boolean;
  /** The zones the callee can be in, for the calling hours. */
  readonly zones: readonly string[];
}

export type NumberResult = { readonly ok: true; readonly number: DialNumber } | { readonly ok: false; readonly refusal: DialRefusal };

/** Codes that reach emergency and crisis lines somewhere, as dialled on their own. */
const EMERGENCY_CODES: ReadonlySet<string> = new Set(["112", "999", "000", "933", "988", "08", "110", "119"]);
/** Area codes that charge the caller, or carry no line: never dialled even before the allowlist says so, so the refusal names the reason. */
const PREMIUM_AREAS: ReadonlySet<number> = new Set([900, 976, 500, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530, 531, 532, 533, 700, 710, 950]);
/** Exchanges inside a geographic area code that charge the caller (976 information lines, 950 carrier access). */
const PREMIUM_EXCHANGES: ReadonlySet<number> = new Set([976, 950]);
/** Exchanges that are fictional, directory assistance or test codes: 555 (directory and the films' numbers), 958 and 959 (carrier tests). */
const RESERVED_EXCHANGES: ReadonlySet<number> = new Set([555, 958, 959]);
/** What a written number may contain besides digits: the spacing people and models put in. */
const FORMATTING = /[\s().-]/gu;
const N11 = /^[2-9]11$/u;

/**
 * Reads `input` as a NANP number your Sylo may call, or says why not. Takes the forms people write (`+1 (415) 555-0100`, `415.555.0100`,
 * `14155550100`); anything with letters, an extension or `*`/`#` is refused rather than guessed at. A number written with `+` and another
 * country code, or with the `011` international prefix, is outside. Short numbers are refused, the emergency ones named so.
 */
export function readNumber(input: string): NumberResult {
  const trimmed = input.trim();
  const plus = trimmed.startsWith("+");
  const digits = (plus ? trimmed.slice(1) : trimmed).replace(FORMATTING, "");
  if (!/^\d+$/u.test(digits)) {
    return { ok: false, refusal: "invalid" };
  }
  if ((plus && !digits.startsWith("1")) || (!plus && digits.startsWith("011"))) {
    return { ok: false, refusal: "outside" };
  }
  const national = plus || (digits.length === 11 && digits.startsWith("1")) ? digits.slice(1) : digits;
  if (national.length < 10) {
    return { ok: false, refusal: shortRefusal(national, digits) };
  }
  return national.length === 10 ? readNational(national) : { ok: false, refusal: "invalid" };
}

/** Why a number shorter than a line is refused: an emergency code, or any other short code. */
function shortRefusal(national: string, digits: string): DialRefusal {
  // "1911" is 911 with the country code in front, as some keypads take it.
  const forms = [national, digits, digits.startsWith("1") ? digits.slice(1) : digits];
  return forms.some((form) => EMERGENCY_CODES.has(form) || N11.test(form)) ? "emergency" : "short";
}

/** Ten national digits: the area code and exchange checked against the never-dial lists, then the allowlist. */
function readNational(national: string): NumberResult {
  const areaText = national.slice(0, 3);
  const exchangeText = national.slice(3, 6);
  // An N11 at the start of ten digits dials the service on many lines before the rest is read; an N11 exchange is never assigned.
  if (N11.test(areaText) || N11.test(exchangeText)) {
    return { ok: false, refusal: "emergency" };
  }
  if (!/^[2-9]\d\d$/u.test(areaText) || !/^[2-9]\d\d$/u.test(exchangeText)) {
    return { ok: false, refusal: "invalid" };
  }
  const area = Number(areaText);
  const exchange = Number(exchangeText);
  if (PREMIUM_AREAS.has(area) || PREMIUM_EXCHANGES.has(exchange)) {
    return { ok: false, refusal: "premium" };
  }
  if (RESERVED_EXCHANGES.has(exchange)) {
    return { ok: false, refusal: "reserved" };
  }
  const e164 = `+1${national}`;
  if (TOLL_FREE_CODES.has(area)) {
    return { ok: true, number: { e164, area, country: undefined, tollFree: true, zones: TOLL_FREE_ZONES } };
  }
  const place: AreaCode | undefined = areaCode(area);
  if (place === undefined) {
    return { ok: false, refusal: "outside" };
  }
  return { ok: true, number: { e164, area, country: place.country, tollFree: false, zones: place.zones } };
}

/** The calling hours where the callee is, as minutes since local midnight: from 08:00, before 20:00. */
export const CALLING_HOURS = Object.freeze({ from: 8 * 60, until: 20 * 60 });

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let held = formatters.get(zone);
  if (held === undefined) {
    held = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "numeric", hourCycle: "h23" });
    formatters.set(zone, held);
  }
  return held;
}

/** Minutes since local midnight in `zone` at `now` (ms since the epoch). */
export function localMinutes(zone: string, now: number): number {
  let hour = 0;
  let minute = 0;
  for (const part of formatter(zone).formatToParts(now)) {
    if (part.type === "hour") {
      hour = Number(part.value) % 24;
    } else if (part.type === "minute") {
      minute = Number(part.value);
    }
  }
  return hour * 60 + minute;
}

/** Whether `now` is inside the calling hours in every zone the callee can be in. */
export function withinCallingHours(zones: readonly string[], now: number): boolean {
  return zones.every((zone) => {
    const minutes = localMinutes(zone, now);
    return minutes >= CALLING_HOURS.from && minutes < CALLING_HOURS.until;
  });
}

/** What the paid number lookup said about a line: the carrier's line type and the registered caller name, as the vendor gives them. */
export interface LineLookup {
  /** The line type, such as `fixed line`, `mobile`, `voip`, `toll free`; undefined when the lookup couldn't tell. */
  readonly type: string | undefined;
  /** The registered caller name (CNAM, up to 15 characters, upper case as often as not); none in Canada. */
  readonly callerName?: string | undefined;
}

export type LineType = "fixed" | "toll_free" | "voip";

/**
 * The line a call is proposed on: one the lookup found, or `allowed`, a number on the person's own list, which only a local or staging
 * deployment honours and which skips the lookup and `lineVerdict` alone (client protocol, rules 919 to 921).
 */
export type CallLine = LineType | "allowed";

export type LineResult = { readonly ok: true; readonly kind: LineType } | { readonly ok: false; readonly refusal: DialRefusal };

/**
 * The verdict on a line from its lookup. A fixed line or a toll-free one may be called. A VoIP line may be called only in the US and only when
 * its caller name matches the business your Sylo was asked to call: many small businesses run on VoIP, but so do people, and the name is the
 * only sign which it is. Mobiles, and anything the lookup can't place, are refused.
 */
export function lineVerdict(number: DialNumber, lookup: LineLookup, businessName: string): LineResult {
  const type = (lookup.type ?? "")
    .toLowerCase()
    .replace(/[\s_-]+/gu, " ")
    .trim();
  switch (type) {
    case "fixed line":
    case "landline":
      return { ok: true, kind: "fixed" };
    case "toll free":
      return { ok: true, kind: "toll_free" };
    case "voip":
      return number.country === "US" && callerNameMatches(lookup.callerName, businessName) ? { ok: true, kind: "voip" } : { ok: false, refusal: "voip" };
    case "mobile":
    case "fixed line or mobile":
    case "wireless":
      return { ok: false, refusal: "mobile" };
    case "premium rate":
    case "shared cost":
      return { ok: false, refusal: "premium" };
    default:
      return { ok: false, refusal: "line" };
  }
}

/** Words that carry nothing of a business's name: legal forms and joining words, dropped on both sides before comparing. */
const NAME_FILLER: ReadonlySet<string> = new Set(["the", "inc", "llc", "ltd", "co", "corp", "corporation", "company", "and", "of", "a"]);
/** Caller names that name no one: what carriers register for unnamed lines. */
const GENERIC_CALLER_NAMES: ReadonlySet<string> = new Set([
  "anonymous",
  "business",
  "caller",
  "cell phone",
  "out of area",
  "private",
  "restricted",
  "toll free",
  "unavailable",
  "unknown",
  "voip caller",
  "wireless caller",
]);

function nameTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['\u2019]/gu, "")
    .replace(/&/gu, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((token) => token !== "" && !NAME_FILLER.has(token));
}

/**
 * Whether a caller name (CNAM) names the business: case, punctuation and legal forms aside, the caller name is the start of the business's name
 * run together (CNAM cuts at 15 characters: `JOES PIZZA OF S` for "Joe's Pizza of San Mateo"), or each of its words starts a word of the
 * name. A generic caller name, or one under three letters, never matches.
 */
export function callerNameMatches(callerName: string | undefined, businessName: string): boolean {
  if (callerName === undefined) {
    return false;
  }
  const plain = callerName
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (GENERIC_CALLER_NAMES.has(plain)) {
    return false;
  }
  const caller = nameTokens(callerName);
  const business = nameTokens(businessName);
  const callerJoined = caller.join("");
  if (callerJoined.length < 3 || business.length === 0) {
    return false;
  }
  const businessJoined = business.join("");
  return businessJoined.startsWith(callerJoined) || caller.every((token) => business.some((word) => word.startsWith(token)));
}

/** The limits on voicemails and on a pool number's dials. */
export const DIAL_LIMITS = Object.freeze({
  /** Voicemails left on one number in a day: a second call that reaches voicemail leaves none. */
  voicemailsPerNumberPerDay: 1,
  /** Dials one of our pool numbers makes in an hour, over everyone's calls. */
  dialsPerPoolNumberPerHour: 20,
});

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** A call this person placed, as the limits count it. */
export interface PlacedCall {
  /** When it was dialled, ms since the epoch. */
  readonly at: number;
  /** The number called, E.164. */
  readonly to: string;
  /** Whether it left a voicemail. */
  readonly voicemail?: boolean;
}

export interface LimitInput {
  readonly now: number;
  /** This person's calls (any older than a day are ignored). */
  readonly calls: readonly PlacedCall[];
  /** The number to call, E.164. */
  readonly to: string;
  /** Passed by apps/edge and no longer read. */
  readonly live?: boolean;
  /** Passed by apps/edge and no longer read. */
  readonly lookups?: readonly number[];
}

const within = (at: number, now: number, span: number): boolean => at > now - span && at <= now;

/** A person's own calls have no live, daily, per-number or lookup limit; kept for apps/edge, which still calls it. */
export function limitRefusal(_input: LimitInput): DialRefusal | undefined {
  return undefined;
}

/** Whether a call to `to` may leave a voicemail: none left on that number in the last day. */
export function voicemailAllowed(calls: readonly PlacedCall[], to: string, now: number): boolean {
  return calls.filter((call) => call.voicemail === true && call.to === to && within(call.at, now, DAY_MS)).length < DIAL_LIMITS.voicemailsPerNumberPerDay;
}

/** A dial one of our pool numbers made, for any person. */
export interface PoolDial {
  readonly at: number;
  /** The pool number it went out from, E.164. */
  readonly from: string;
}

/**
 * The pool number a call to `number` goes out from: one of the destination country's numbers (the US pool for toll-free), the one with the
 * fewest dials in the last hour, the first listed on a tie; undefined when every one has made its dials for the hour or the pool is empty.
 */
export function poolNumber(
  pool: Readonly<Record<Country, readonly string[]>>,
  number: DialNumber,
  dials: readonly PoolDial[],
  now: number,
): string | undefined {
  const candidates = pool[number.country ?? "US"];
  let best: { readonly from: string; readonly count: number } | undefined;
  for (const from of candidates) {
    const count = dials.filter((dial) => dial.from === from && within(dial.at, now, HOUR_MS)).length;
    if (count < DIAL_LIMITS.dialsPerPoolNumberPerHour && (best === undefined || count < best.count)) {
      best = { from, count };
    }
  }
  return best?.from;
}

/** Everything the policy reads before the paid lookup. */
export interface BeforeLookupInput extends Omit<LimitInput, "to"> {
  /** The number as written. */
  readonly to: string;
}

export type BeforeLookupResult = NumberResult;

/**
 * The checks that cost nothing, made before the lookup is paid for: the number itself, and the calling hours where the callee is.
 */
export function beforeLookup(input: BeforeLookupInput): BeforeLookupResult {
  const read = readNumber(input.to);
  if (!read.ok) {
    return read;
  }
  if (!withinCallingHours(read.number.zones, input.now)) {
    return { ok: false, refusal: "hours" };
  }
  return read;
}

export interface DialInput extends BeforeLookupInput {
  /** The business your Sylo was asked to call, as `--name` gave it. */
  readonly businessName: string;
  /** The lookup's answer for this number. */
  readonly lookup: LineLookup;
  readonly pool: Readonly<Record<Country, readonly string[]>>;
  readonly poolDials: readonly PoolDial[];
}

export type DialVerdict =
  | {
      readonly ok: true;
      readonly number: DialNumber;
      readonly line: LineType;
      /** The pool number to call from. */
      readonly from: string;
      /** Whether this call may leave a voicemail. */
      readonly voicemail: boolean;
    }
  | { readonly ok: false; readonly refusal: DialRefusal };

/**
 * The whole policy, with the lookup in hand: run when the call is proposed and again right before the dial (hours pass, other calls finish).
 * The lookup already made is not counted against the day again.
 */
export function dialVerdict(input: DialInput): DialVerdict {
  const read = readNumber(input.to);
  if (!read.ok) {
    return read;
  }
  const { number } = read;
  if (!withinCallingHours(number.zones, input.now)) {
    return { ok: false, refusal: "hours" };
  }
  const line = lineVerdict(number, input.lookup, input.businessName);
  if (!line.ok) {
    return line;
  }
  const from = poolNumber(input.pool, number, input.poolDials, input.now);
  if (from === undefined) {
    return { ok: false, refusal: "pool" };
  }
  return { ok: true, number, line: line.kind, from, voicemail: voicemailAllowed(input.calls, number.e164, input.now) };
}
