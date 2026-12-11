// Phone calls on the client protocol (rules 697 to 724, minor 69): your Sylo phoning a business for the person, from a Sylo-owned number. The
// frames that show a call live and how it went (`call`, `call_line`), the person's notes and End, asking the person mid-call through a message
// and a choice card, the history of kept calls with their sealed recording parts, the call settings, the person's own voice, the
// Transcendence envelope that places a call without a card, and listening in. This file is what the codec, the server and the apps share:
// the spellings, the limits, the frames' schemas and types, and the answer a server that offers no calls gives.
//
// A call's words are the person's content: a business's name and number, the topic, every line said, the notes, the facts and the
// recording. They go only to the person's own connections and sealed stores, never into a log line, an error report or diagnostics.
import * as z from "zod";
import { MAX_RELAYS, relayServerSchema } from "./relay.ts";
import { MAX_VOICE_DATA, MAX_VOICE_PARTS, voiceFormats } from "./voice.ts";

/**
 * The minor that added phone calls (rules 697 to 724). The codec reads and writes it already; the server and the clients' session
 * (`PROTOCOL_MINOR`) take it once they carry calls out, and a server that speaks it before it offers calls answers `unavailable` (rule 697).
 * This number and the spec are all a renumbering touches.
 */
export const CALL_MINOR = 69;

/**
 * Where a call stands (rule 699): refused before it went out, waiting on its approval, declined or not approved in time, on its way, live,
 * placed but never gone out, and ended.
 */
export const callStates = [
  "refused",
  "approving",
  "declined",
  "expired",
  "starting",
  "ringing",
  "live",
  "hold",
  "voicemail",
  "asking",
  "interrupted",
  "ended",
] as const;
export type CallState = (typeof callStates)[number];
/** The states of a call that is up or on its way, which End ends (rule 707) and a sync sends (rule 709). */
export const liveCallStates: ReadonlySet<CallState> = new Set(["starting", "ringing", "live", "hold", "voicemail", "asking"]);
/** The states in which the business has answered, which carry `answered` (rule 699). */
export const answeredCallStates: ReadonlySet<CallState> = new Set(["live", "hold", "voicemail", "asking"]);
/** The states that never went out, which carry no `placed` (rule 702). */
export const unplacedCallStates: ReadonlySet<CallState> = new Set(["approving", "declined", "expired"]);
/**
 * How an ended call went (rule 700), as `packages/call` decides it: done, done with a booking, failed, a voicemail left, no answer, busy,
 * ended for Sparks, or ended by the person. A later minor may add outcomes, sent only to connections of its minor.
 */
export const callOutcomes = ["done", "booked", "failed", "voicemail", "no_answer", "busy", "sparks", "you"] as const;
export type CallOutcome = (typeof callOutcomes)[number];
/**
 * Why a call was refused (rule 700): the dial policy's codes (`packages/call`'s `DialRefusal`), then too few Sparks to start, or calls the
 * deployment doesn't offer. A later minor may add reasons.
 */
export const callRefusedReasons = [
  "invalid",
  "outside",
  "emergency",
  "short",
  "premium",
  "reserved",
  "mobile",
  "voip",
  "line",
  "hours",
  "live",
  "daily",
  "number",
  "lookups",
  "pool",
  "sparks",
  "unavailable",
] as const;
/** Where an ask of an ended call stands (rule 705): answered in time, or not. */
export const callAskStates = ["answered", "timed_out"] as const;
/** What placed a call (rule 702): an approval a device signed, or the Transcendence envelope. */
export const callPlacements = ["approval", "envelope"] as const;
/**
 * Your Sylo's own voices (rule 714): twelve, in four families of three. The first of each family was its only voice before
 * `CALL_VOICES_MINOR`, and is what an older connection is told in place of the other two.
 */
export const callVoiceFamilies = [
  ["aster", "hazel", "linden"],
  ["rowan", "robin", "finch"],
  ["sage", "cedar", "moss"],
  ["wren", "alder", "heron"],
] as const;
export type SyloCallVoice = (typeof callVoiceFamilies)[number][number];
/** The voice a call speaks in (rule 714): one of your Sylo's twelve, or the person's own once it is made (rule 717). */
export const callVoices = [
  "aster",
  "hazel",
  "linden",
  "rowan",
  "robin",
  "finch",
  "sage",
  "cedar",
  "moss",
  "wren",
  "alder",
  "heron",
  "own",
] as const satisfies readonly (SyloCallVoice | "own")[];
export type CallVoice = (typeof callVoices)[number];
/**
 * The minor that added the eight voices beyond each family's first (rules 701 and 714). A connection below it is told each as its family's first,
 * gets no card of a call in one, and keeps the person's voice when it sends back the one it was told (rule 715). The highest, so `PROTOCOL_MINOR`
 * and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const CALL_VOICES_MINOR = 100;

/** The family a voice is in, by its first voice; `own` is its own. */
export function voiceFamilyFirst(voice: CallVoice): CallVoice {
  return callVoiceFamilies.find((family) => (family as readonly string[]).includes(voice))?.[0] ?? voice;
}

/** The voice a connection of `minor` is told (rule 714): below `CALL_VOICES_MINOR`, its family's first. */
export function voiceForMinor(voice: CallVoice, minor: number): CallVoice {
  return minor >= CALL_VOICES_MINOR ? voice : voiceFamilyFirst(voice);
}

/** The minor a call in `voice` needs of a connection that shows its card (rule 701): a voice its family's first is, any minor that carries calls. */
export function callVoiceMinor(voice: string): number {
  return voice === "own" || callVoiceFamilies.some((family) => family[0] === voice) ? CALL_MINOR : CALL_VOICES_MINOR;
}

/**
 * The voice a `call_settings_set` from a connection of `minor` keeps (rule 715): below `CALL_VOICES_MINOR`, the first of the kept voice's family
 * stands for the kept voice, which that connection was told as it.
 */
export function voiceFromMinor(sent: CallVoice, kept: CallVoice, minor: number): CallVoice {
  return minor < CALL_VOICES_MINOR && sent !== kept && voiceFamilyFirst(kept) === sent ? kept : sent;
}
/** Who said a line (rule 703): the business, your Sylo, or the person, whose notes only your Sylo hears. */
export const callSpeakers = ["them", "sylo", "you"] as const;
/** What a line is (rule 703): words said, a note of the person's, one of your Sylo's fixed fillers, keys pressed, or a gap in the recording. */
export const callLineKinds = ["said", "note", "filler", "press", "gap"] as const;
export type CallLineKind = (typeof callLineKinds)[number];
/** What a voicemail says (rule 714): the standard message, the person's own text after the AI line, or none. */
export const voicemailModes = ["standard", "custom", "none"] as const;
/** How long a kept call is kept (rule 714): 0 for as long as the person keeps it, or that many days. */
export const callAutoDeleteDays = [0, 30, 90, 365] as const;
/** What a call op came to (rule 708). */
export const callOpOutcomes = ["done", "refused"] as const;
/** Why a call op wasn't carried out, in the order the server checks (rule 708). A later minor may add to them. */
export const callCodes = ["unavailable", "no_keys", "busy", "not_found", "ended", "live", "no_audio", "refused"] as const;
/** Why a `call_settings_set` wasn't carried out, in the order the server checks (rule 715). A later minor may add to them. */
export const callSettingsCodes = ["unavailable", "no_keys", "busy", "changed", "no_voice", "refused"] as const;
/** Where the person's own voice stands (rule 717): none, its take being checked, the clone being made, ready, failed, or deleting. */
export const voiceCloneStates = ["none", "checking", "making", "ready", "failed", "deleting"] as const;
/** Why a voice op wasn't carried out, in the order the server checks (rules 716 and 718). A later minor may add to them. */
export const voiceCloneCodes = [
  "unavailable",
  "no_keys",
  "busy",
  "device",
  "incomplete",
  "exists",
  "consent",
  "passage",
  "too_large",
  "no_voice",
  "refused",
] as const;
/** Where the Transcendence envelope stands (rule 720): none held, held and in force, or held and past its time. */
export const envelopeStates = ["none", "active", "expired"] as const;
/** Why an `envelope_set` wasn't carried out, in the order the server checks (rule 719). A later minor may add to them. */
export const envelopeCodes = ["unavailable", "no_keys", "busy", "invalid", "expired", "refused"] as const;
/** Why a listen-in ended (rule 722): the client closed it, the call ended, the relay credential ran out, or the stream went. */
export const callListenEndReasons = ["closed", "ended", "expired", "unavailable"] as const;

/** The longest business name and topic a call carries, in code points (rule 698). */
export const MAX_CALL_NAME = 100;
export const MAX_CALL_TOPIC = 80;
/** The longest script a refused call hands the person, in code points (rule 700). */
export const MAX_CALL_SCRIPT = 1000;
/** The longest line, note and ask question, in code points (rules 703, 704 and 706). */
export const MAX_CALL_LINE = 1000;
export const MAX_CALL_NOTE = 500;
export const MAX_ASK_QUESTION = 300;
/** The most quick replies an ask offers, and the longest, in code points (rule 704). */
export const MAX_ASK_OPTIONS = 4;
export const MAX_ASK_OPTION = 60;
/** The most asks a call makes, and the longest answer one keeps, in code points (rules 704 and 705). */
export const MAX_CALL_ASKS = 3;
export const MAX_ASK_ANSWER = 1000;
/** The longest summary, the most facts and the longest fact of an ended call, in code points (rule 700). */
export const MAX_CALL_SUMMARY = 500;
export const MAX_CALL_FACTS = 8;
export const MAX_CALL_FACT = 200;
/** The longest a call is, in minutes, and the highest id a line of it has, ids being never reused (rules 698 and 703). */
export const MAX_CALL_MINUTES = 15;
export const MAX_CALL_LINE_ID = 10_000;
/** The latest `at` a line or a part has: a call's 15 minutes and one more, in milliseconds from the answer (rules 703 and 712). */
export const MAX_CALL_AT = (MAX_CALL_MINUTES + 1) * 60_000;
/** The most lines one `call_record` page holds, and the most code points their texts hold together, so a page fits a frame (rule 711). */
export const MAX_RECORD_LINES = 100;
export const MAX_RECORD_TEXT = 16_000;
/** The most recording parts a kept call has (rule 712). */
export const MAX_CALL_PARTS = 16;
/** The most calls one `calls_page` lists (rule 710). */
export const MAX_CALLS_PAGE = 50;
/** How many ended calls a sync sends, the most recent, and how many of a live call's latest lines (rule 709). */
export const ENDED_CALLS_SYNCED = 16;
export const LIVE_LINES_SYNCED = 20;
/** The longest custom voicemail text, in code points, and the bounds of the hold limit and the ask wait, in minutes (rule 714). */
export const MAX_VOICEMAIL_TEXT = 300;
export const MIN_HOLD_MINUTES = 1;
export const MAX_HOLD_MINUTES = 10;
export const MIN_ASK_WAIT_MINUTES = 1;
export const MAX_ASK_WAIT_MINUTES = 5;
/** A take of the person's voice: 10 to 60 seconds, in milliseconds (rule 716). */
export const MIN_VOICE_TAKE_MS = 10_000;
export const MAX_VOICE_TAKE_MS = 60_000;
/** How long a voice delete waits for an undo, in milliseconds (rule 718). */
export const VOICE_UNDO_MS = 10_000;
/** The longest signed voice consent, 2048 bytes, and envelope, 4096 bytes, in base64url (rules 716 and 719). */
export const MAX_VOICE_CONSENT_TEXT = 2731;
export const MAX_ENVELOPE_TEXT = 5462;
/** The bounds of the envelope's call part (rule 720; the crypto objects spec's Transcendence envelope). */
export const MAX_ENVELOPE_PER_DAY = 10;
/** The longest session description a listen-in offer or answer carries, in characters (rule 721). */
export const MAX_LISTEN_SDP = 16_384;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const CONTROL = /\p{Cc}/u;
const CONTROL_BUT_LINE_FEED = /[^\P{Cc}\n]/u;
const WHITE_SPACE_AT_ENDS = /^\p{White_Space}|\p{White_Space}$/u;
// A North American number Sylo may dial, as E.164: +1, an area code and a number, neither starting with 0 or 1 (rule 698).
const NANP = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;
// The person's own number, as E.164: any country's (rule 714).
const E164 = /^\+[1-9][0-9]{6,14}$/;
// Keys pressed on a phone menu: digits, star and hash (rule 703).
const DIGITS = /^[0-9*#]{1,32}$/;
// A session description: printable ASCII and its line breaks (rule 721).
const SDP = /^[\x20-\x7e\r\n]+$/;

const id = z.string().max(64).regex(ID);
const time = z.int().min(0);
const opaque = (max: number) => z.string().min(1).max(max).regex(BASE64URL);
const code = z.string().max(48).regex(VALUE_TOKEN);
const at = z.int().min(0).max(MAX_CALL_AT);
const nanp = z.string().regex(NANP);

/** The code points of `text`. */
export function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

// Text the person reads on one line: well formed, 1 to `max` code points, no control character and no white space at either end.
const oneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max * 2)
    .refine(
      (text) => text.isWellFormed() && codePoints(text) <= max && !CONTROL.test(text) && !WHITE_SPACE_AT_ENDS.test(text),
      `one line of 1 to ${max} code points`,
    );
// Text that may run over lines: as one line, but line feeds are allowed inside it.
const someLines = (max: number) =>
  z
    .string()
    .min(1)
    .max(max * 2)
    .refine(
      (text) => text.isWellFormed() && codePoints(text) <= max && !CONTROL_BUT_LINE_FEED.test(text) && !WHITE_SPACE_AT_ENDS.test(text),
      `1 to ${max} code points`,
    );

const result = <Type extends string>(type: Type) =>
  z
    .strictObject({ type: z.literal(type), opId: id, outcome: z.enum(callOpOutcomes), code: code.exactOptional() })
    .refine((frame) => (frame.outcome === "refused") === (frame.code !== undefined), { message: "a code exactly with refused" });

const askId = z.int().min(1).max(MAX_CALL_ASKS);
/**
 * An ask the call waits on (rule 704): its number in the call, the choice card that carries it, the question, the quick replies in the card's
 * order, and when the wait ends.
 */
export const callAskSchema = z.strictObject({
  id: askId,
  cardId: id,
  question: oneLine(MAX_ASK_QUESTION),
  options: z.array(oneLine(MAX_ASK_OPTION)).max(MAX_ASK_OPTIONS),
  until: time,
});
/** One ask of an ended call (rule 705): answered in time with its answer, or timed out, `late` when an answer came after. */
export const callAskedSchema = z
  .strictObject({
    id: askId,
    question: oneLine(MAX_ASK_QUESTION),
    status: z.enum(callAskStates),
    answer: someLines(MAX_ASK_ANSWER).exactOptional(),
    late: z.literal(true).exactOptional(),
  })
  .refine((ask) => (ask.status === "answered") === (ask.answer !== undefined) && (ask.late === undefined || ask.status === "timed_out"), {
    message: "an answer exactly when answered, late only when timed out",
  });

// What a line holds by its kind (rule 703): words said by the business or your Sylo, a note by the person, a filler or keys pressed by your
// Sylo, and a gap in the recording, your Sylo's, with its length alone.
function lineFits(line: { kind: CallLineKind; speaker: string; text?: string | undefined; lengthMs?: number | undefined }): boolean {
  const words = line.text !== undefined && line.lengthMs === undefined;
  switch (line.kind) {
    case "said":
      return (line.speaker === "them" || line.speaker === "sylo") && words && !CONTROL.test(line.text ?? "");
    case "note":
      return line.speaker === "you" && words;
    case "filler":
      return line.speaker === "sylo" && words && !CONTROL.test(line.text ?? "");
    case "press":
      return line.speaker === "sylo" && words && DIGITS.test(line.text ?? "");
    case "gap":
      return line.speaker === "sylo" && line.text === undefined && line.lengthMs !== undefined;
  }
}

const lineId = z.int().min(1).max(MAX_CALL_LINE_ID);
const lineMembers = {
  id: lineId,
  speaker: z.enum(callSpeakers),
  kind: z.enum(callLineKinds),
  text: someLines(MAX_CALL_LINE).exactOptional(),
  at,
  lengthMs: z.int().min(1).max(MAX_CALL_AT).exactOptional(),
};
const LINE_PROBLEM = { message: "a line holds what its kind does" };

/** One line of a kept call's transcript (rule 711): final, so without `final`. */
export const recordLineSchema = z.strictObject(lineMembers).refine(lineFits, LINE_PROBLEM);
export type RecordLine = z.infer<typeof recordLineSchema>;

/** One recording part of a kept call (rule 712): its id, the blob sealed to `conversation`, where it starts from the answer, and how long it runs. */
export const callPartSchema = z.strictObject({ id, blob: id, scope: z.literal("conversation"), offsetMs: at, lengthMs: z.int().min(1).max(MAX_CALL_AT) });
export type CallPart = z.infer<typeof callPartSchema>;

/** Whether a call's parts are in order, none overlapping the next (rule 712). */
export function callPartsInOrder(parts: readonly CallPart[]): boolean {
  return parts.every((part, index) => index === 0 || (parts[index - 1] as CallPart).offsetMs + (parts[index - 1] as CallPart).lengthMs <= part.offsetMs);
}

/** Whether a page of lines fits rule 711's limits: in increasing `id`, and their texts together within `MAX_RECORD_TEXT` code points. */
export function recordLinesFit(lines: readonly RecordLine[]): boolean {
  const ordered = lines.every((line, index) => index === 0 || (lines[index - 1] as RecordLine).id < line.id);
  return ordered && lines.reduce((sum, line) => sum + (line.text === undefined ? 0 : codePoints(line.text)), 0) <= MAX_RECORD_TEXT;
}

/**
 * The minor that added the numbers a person allows their Sylo to call beyond businesses, `allowed` in the settings, and the call line `allowed`
 * (rules 919 to 921). A connection below it is told the settings without the list, sends none, and keeps the list when it sets them (rule 920);
 * it gets no card of a call to such a number. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and
 * the spec are all a renumbering touches.
 */
export const ALLOWED_LINES_MINOR = 103;
/** The most numbers the list holds, and the longest label, in code points (rule 919). */
export const MAX_ALLOWED_LINES = 5;
export const MAX_ALLOWED_LABEL = 40;

/** One number the person allows (rule 919): the number, their own label for whoever answers, and when they confirmed that person agreed. */
export const allowedLineSchema = z.strictObject({ number: nanp, label: oneLine(MAX_ALLOWED_LABEL), agreed: time });
export type AllowedLine = z.infer<typeof allowedLineSchema>;

/** The call settings (rule 714), as the server keeps them and a device sets them whole. */
export const callSettingsSchema = z
  .strictObject({
    voice: z.enum(callVoices),
    voicemail: z.enum(voicemailModes),
    vmText: someLines(MAX_VOICEMAIL_TEXT).exactOptional(),
    shareCallback: z.boolean(),
    callback: z.string().regex(E164).exactOptional(),
    hold: z.int().min(MIN_HOLD_MINUTES).max(MAX_HOLD_MINUTES),
    askWait: z.int().min(MIN_ASK_WAIT_MINUTES).max(MAX_ASK_WAIT_MINUTES),
    record: z.boolean(),
    autoDelete: z.literal(callAutoDeleteDays),
    allowed: z.array(allowedLineSchema).min(1).max(MAX_ALLOWED_LINES).exactOptional(),
  })
  .refine((settings) => (settings.voicemail === "custom") === (settings.vmText !== undefined), { message: "a voicemail text exactly with custom" })
  .refine((settings) => settings.allowed === undefined || new Set(settings.allowed.map((each) => each.number)).size === settings.allowed.length, {
    message: "no allowed number twice",
  })
  .refine((settings) => !settings.shareCallback || settings.callback !== undefined, { message: "a callback number to share" });
export type CallSettings = z.infer<typeof callSettingsSchema>;

/** The settings a person has until they set any (rule 714). */
export const DEFAULT_CALL_SETTINGS: CallSettings = {
  voice: "aster",
  voicemail: "standard",
  shareCallback: false,
  hold: 5,
  askWait: 2,
  record: true,
  autoDelete: 0,
};

/** The settings a connection of `minor` is told (rule 920): below `ALLOWED_LINES_MINOR`, without the list. */
export function settingsForMinor(settings: CallSettings, minor: number): CallSettings {
  if (minor >= ALLOWED_LINES_MINOR || settings.allowed === undefined) {
    return settings;
  }
  const { allowed: _, ...rest } = settings;
  return rest;
}

/**
 * The settings a `call_settings_set` from a connection of `minor` sets (rule 920): below `ALLOWED_LINES_MINOR`, with the list the server keeps,
 * which that connection was never told and may not send; from it, as sent.
 */
export function settingsFromMinor(sent: CallSettings, kept: CallSettings, minor: number): CallSettings {
  if (minor >= ALLOWED_LINES_MINOR) {
    return sent;
  }
  const { allowed: _, ...rest } = sent;
  return kept.allowed === undefined ? rest : { ...rest, allowed: kept.allowed };
}

/** The entry of the person's list for `number` (rule 919), if it is on it. */
export function allowedLine(settings: CallSettings, number: string): AllowedLine | undefined {
  return settings.allowed?.find((each) => each.number === number);
}

/** The minor a call on `line` needs of a connection that shows its card (rule 921): a number the person allowed, `ALLOWED_LINES_MINOR`. */
export function callLineMinor(line: unknown): number {
  return line === "allowed" ? ALLOWED_LINES_MINOR : CALL_MINOR;
}

/** The envelope's call part as the server read it (rule 720): calls a day, minutes a call, the person's own voice, facts beyond name and topic. */
export const envelopeCallSchema = z.strictObject({
  perDay: z.int().min(1).max(MAX_ENVELOPE_PER_DAY),
  minutes: z.int().min(1).max(MAX_CALL_MINUTES),
  own: z.boolean(),
  share: z.boolean(),
});

// The members a call frame carries by its state (rules 699 and 700).
function callFits(frame: {
  state: CallState;
  outcome?: CallOutcome | undefined;
  placed?: string | undefined;
  reason?: string | undefined;
  script?: string | undefined;
  answered?: number | undefined;
  ended?: number | undefined;
  seconds?: number | undefined;
  ask?: unknown;
  summary?: string | undefined;
  facts?: unknown;
  asks?: unknown;
  sparks?: number | undefined;
}): boolean {
  const ended = frame.state === "ended";
  const refused = frame.state === "refused";
  const endsOnly = frame.summary === undefined && frame.facts === undefined && frame.asks === undefined && frame.sparks === undefined;
  if (refused !== (frame.reason !== undefined) || (!refused && frame.script !== undefined)) {
    return false;
  }
  if (ended !== (frame.outcome !== undefined) || ended !== (frame.ended !== undefined) || ended !== (frame.seconds !== undefined)) {
    return false;
  }
  if ((frame.state === "asking") !== (frame.ask !== undefined) || (!ended && !endsOnly)) {
    return false;
  }
  if (answeredCallStates.has(frame.state) ? frame.answered === undefined : frame.answered !== undefined && !ended) {
    return false;
  }
  return placedFits(frame.state, frame.placed !== undefined);
}

// `placed` once a call is placed: never while it waits on its approval or after it was declined or expired, always from `starting` on; a
// call refused when checked again before the dial may have been placed.
function placedFits(state: CallState, placed: boolean): boolean {
  if (unplacedCallStates.has(state)) {
    return !placed;
  }
  return state === "refused" || placed;
}

// --- Server to client ---------------------------------------------------------------------------------------------------------------------

/** A phone call as it stands (rules 698 to 702), to every connection of minor 69 or more. */
export const callFrameSchema = z
  .strictObject({
    type: z.literal("call"),
    callId: id,
    state: z.enum(callStates),
    opened: time,
    name: oneLine(MAX_CALL_NAME),
    number: nanp,
    topic: oneLine(MAX_CALL_TOPIC),
    voice: z.enum(callVoices),
    recording: z.boolean(),
    minutes: z.int().min(1).max(MAX_CALL_MINUTES),
    runId: id.exactOptional(),
    thread: id.exactOptional(),
    placed: z.enum(callPlacements).exactOptional(),
    reason: z.enum(callRefusedReasons).exactOptional(),
    script: someLines(MAX_CALL_SCRIPT).exactOptional(),
    answered: time.exactOptional(),
    ask: callAskSchema.exactOptional(),
    ended: time.exactOptional(),
    seconds: z
      .int()
      .min(0)
      .max(MAX_CALL_AT / 1000)
      .exactOptional(),
    outcome: z.enum(callOutcomes).exactOptional(),
    summary: someLines(MAX_CALL_SUMMARY).exactOptional(),
    facts: z.array(oneLine(MAX_CALL_FACT)).min(1).max(MAX_CALL_FACTS).exactOptional(),
    asks: z.array(callAskedSchema).min(1).max(MAX_CALL_ASKS).exactOptional(),
    sparks: z.int().min(0).exactOptional(),
  })
  .refine(callFits, { message: "a call holds what its state does" });

/**
 * One line of a call, live (rule 703): a line under an `id` already sent replaces it, and one with `gone` takes it back. Two shapes: a line,
 * or `callId`, `id` and `gone` alone.
 */
export const callLineFrameSchema = z
  .strictObject({
    type: z.literal("call_line"),
    callId: id,
    id: lineId,
    speaker: z.enum(callSpeakers).exactOptional(),
    kind: z.enum(callLineKinds).exactOptional(),
    text: someLines(MAX_CALL_LINE).exactOptional(),
    at: at.exactOptional(),
    lengthMs: z.int().min(1).max(MAX_CALL_AT).exactOptional(),
    final: z.boolean().exactOptional(),
    gone: z.literal(true).exactOptional(),
  })
  .refine(
    (line) => {
      if (line.gone === true) {
        return [line.speaker, line.kind, line.text, line.at, line.lengthMs, line.final].every((member) => member === undefined);
      }
      const { speaker, kind, at: when, final } = line;
      if (speaker === undefined || kind === undefined || when === undefined || final === undefined) {
        return false;
      }
      return lineFits({ ...line, speaker, kind }) && (final || (kind === "said" && speaker === "sylo"));
    },
    { message: "a line holding what its kind does, only your Sylo's words interim; or gone, with its id alone" },
  );

/** A call op's answer (rule 708), to the connection that sent it alone. */
export const callResultFrameSchema = result("call_result");

/** One kept call as `calls_page` lists it (rule 710). */
export const callRefSchema = z.strictObject({
  callId: id,
  name: oneLine(MAX_CALL_NAME),
  topic: oneLine(MAX_CALL_TOPIC),
  opened: time,
  seconds: z
    .int()
    .min(0)
    .max(MAX_CALL_AT / 1000),
  outcome: z.enum(callOutcomes),
  audio: z.boolean(),
});
export type CallRef = z.infer<typeof callRefSchema>;

/** A page of the kept calls, newest first (rule 710). */
export const callsPageFrameSchema = z
  .strictObject({ type: z.literal("calls_page"), opId: id, calls: z.array(callRefSchema).max(MAX_CALLS_PAGE), more: z.boolean() })
  .refine((page) => page.calls.every((call, index) => index === 0 || (page.calls[index - 1] as CallRef).opened >= call.opened), {
    message: "newest first",
  })
  .refine((page) => new Set(page.calls.map((call) => call.callId)).size === page.calls.length, { message: "no call twice" });

/** One kept call (rules 711 and 712): what it was, how it went, a page of its transcript, and its recording parts. */
export const callRecordFrameSchema = z
  .strictObject({
    type: z.literal("call_record"),
    opId: id,
    callId: id,
    name: oneLine(MAX_CALL_NAME),
    number: nanp,
    topic: oneLine(MAX_CALL_TOPIC),
    voice: z.enum(callVoices),
    opened: time,
    answered: time.exactOptional(),
    seconds: z
      .int()
      .min(0)
      .max(MAX_CALL_AT / 1000),
    outcome: z.enum(callOutcomes),
    placed: z.enum(callPlacements).exactOptional(),
    summary: someLines(MAX_CALL_SUMMARY).exactOptional(),
    facts: z.array(oneLine(MAX_CALL_FACT)).min(1).max(MAX_CALL_FACTS).exactOptional(),
    asks: z.array(callAskedSchema).min(1).max(MAX_CALL_ASKS).exactOptional(),
    lines: z.array(recordLineSchema).max(MAX_RECORD_LINES),
    more: z.boolean(),
    parts: z.array(callPartSchema).max(MAX_CALL_PARTS),
  })
  .refine((record) => recordLinesFit(record.lines), { message: "lines in order, within the page's text" })
  .refine((record) => callPartsInOrder(record.parts), { message: "parts in order, none overlapping" })
  .refine((record) => record.parts.length === 0 || record.answered !== undefined, { message: "a recording only of an answered call" });

/** A kept call that went, deleted by the person or by age (rule 713), to every connection of minor 69 or more. */
export const callGoneFrameSchema = z.strictObject({ type: z.literal("call_gone"), callId: id });

/** The call settings (rule 714), in the sync and on each change; or, when the server can't read them, `unavailable`. */
export const callSettingsFrameSchema = z
  .strictObject({
    type: z.literal("call_settings"),
    version: z.int().min(0),
    at: time.exactOptional(),
    settings: callSettingsSchema.exactOptional(),
    unavailable: z.literal(true).exactOptional(),
  })
  .refine(
    (frame) =>
      frame.unavailable === true
        ? frame.settings === undefined && frame.at === undefined
        : frame.settings !== undefined && (frame.version === 0) === (frame.at === undefined),
    { message: "settings with their version, or unavailable" },
  );

/** A `call_settings_set`'s answer (rule 715). */
export const callSettingsResultFrameSchema = result("call_settings_result");

/** Where the person's own voice stands (rule 717), in the sync and on each change. */
export const voiceCloneFrameSchema = z
  .strictObject({ type: z.literal("voice_clone"), state: z.enum(voiceCloneStates), at: time.exactOptional(), until: time.exactOptional() })
  .refine((frame) => (frame.state === "ready" || frame.state === "deleting") === (frame.at !== undefined), { message: "when it was made, exactly when it is" })
  .refine((frame) => (frame.state === "deleting") === (frame.until !== undefined), { message: "an undo's end exactly while deleting" });

/** A voice op's answer (rules 716 and 718). */
export const voiceCloneResultFrameSchema = result("voice_clone_result");

/** The Transcendence envelope as the server holds it (rule 720), in the sync and on each change. */
export const envelopeFrameSchema = z
  .strictObject({
    type: z.literal("envelope"),
    state: z.enum(envelopeStates),
    version: z.int().min(0),
    at: time.exactOptional(),
    expires: time.exactOptional(),
    call: envelopeCallSchema.exactOptional(),
    used: z.int().min(0).max(MAX_ENVELOPE_PER_DAY).exactOptional(),
  })
  .refine(
    (frame) => {
      const held = frame.state !== "none";
      return held === (frame.expires !== undefined) && held === (frame.call !== undefined) && (frame.state === "active" || frame.used === undefined);
    },
    { message: "an envelope's time and call part exactly while one is held, and its use only while it is in force" },
  )
  .refine((frame) => (frame.version === 0) === (frame.at === undefined), { message: "when it was set, once it ever was" })
  .refine((frame) => frame.used === undefined || frame.call === undefined || frame.used <= frame.call.perDay, { message: "no more used than allowed" });

/** A `envelope_set`'s answer (rule 719). */
export const envelopeResultFrameSchema = result("envelope_result");

/** The listen-in's offer (rule 721): its id, the SFU's session description, and the TURN relays only this connection holds. */
export const callListenOfferFrameSchema = z.strictObject({
  type: z.literal("call_listen_offer"),
  opId: id,
  callId: id,
  listen: id,
  sdp: z.string().max(MAX_LISTEN_SDP).regex(SDP),
  ice: z.array(relayServerSchema).min(1).max(MAX_RELAYS),
  iceExpires: time,
});

/** A listen-in that ended (rule 722), to the connection that opened it alone. */
export const callListenEndFrameSchema = z.strictObject({ type: z.literal("call_listen_end"), listen: id, reason: z.enum(callListenEndReasons) });

// --- Client to server ---------------------------------------------------------------------------------------------------------------------

/** Tell Sylo (rule 706): a note only your Sylo hears, for the call it names. */
export const callNoteFrameSchema = z.strictObject({ type: z.literal("call_note"), opId: id, callId: id, text: someLines(MAX_CALL_NOTE) });
/** End (rule 707): the person ends a call that is up or on its way. */
export const callEndFrameSchema = z.strictObject({ type: z.literal("call_end"), opId: id, callId: id });
/** A page of the kept calls (rule 710): those opened before `before`, newest first. */
export const callsListFrameSchema = z.strictObject({
  type: z.literal("calls_list"),
  opId: id,
  before: time.exactOptional(),
  limit: z.int().min(1).max(MAX_CALLS_PAGE).exactOptional(),
});
/** One kept call (rule 711), its transcript from line `from` on. */
export const callGetFrameSchema = z.strictObject({
  type: z.literal("call_get"),
  opId: id,
  callId: id,
  from: lineId.exactOptional(),
});
/** Deleting one kept call, its transcript and its recording (rule 713). */
export const callDeleteFrameSchema = z.strictObject({ type: z.literal("call_delete"), opId: id, callId: id });
/** Setting the call settings whole (rule 715), naming the version they were read at. */
export const callSettingsSetFrameSchema = z.strictObject({
  type: z.literal("call_settings_set"),
  opId: id,
  version: z.int().min(0),
  settings: callSettingsSchema,
});
/** One part of a take of the person's voice (rule 716), the signed consent with its first. */
export const voiceClonePutFrameSchema = z
  .strictObject({
    type: z.literal("voice_clone_put"),
    opId: id,
    part: z.int().min(1).max(MAX_VOICE_PARTS),
    parts: z.int().min(1).max(MAX_VOICE_PARTS),
    format: z.enum(voiceFormats),
    ms: z.int().min(MIN_VOICE_TAKE_MS).max(MAX_VOICE_TAKE_MS),
    data: opaque(MAX_VOICE_DATA),
    consent: opaque(MAX_VOICE_CONSENT_TEXT).exactOptional(),
  })
  .refine((frame) => frame.part <= frame.parts, { message: "a part of the take" })
  .refine((frame) => (frame.part === 1) === (frame.consent !== undefined), { message: "the consent exactly with the first part" });
/** Deleting the person's own voice (rule 718), which waits `VOICE_UNDO_MS` for an undo. */
export const voiceCloneDeleteFrameSchema = z.strictObject({ type: z.literal("voice_clone_delete"), opId: id });
/** Undoing a voice delete while it waits (rule 718). */
export const voiceCloneRestoreFrameSchema = z.strictObject({ type: z.literal("voice_clone_restore"), opId: id });
/** Setting the Transcendence envelope a device signed, or withdrawing it when `envelope` is absent (rule 719). */
export const envelopeSetFrameSchema = z.strictObject({ type: z.literal("envelope_set"), opId: id, envelope: opaque(MAX_ENVELOPE_TEXT).exactOptional() });
/** Asking to listen in on a call (rule 721). */
export const callListenFrameSchema = z.strictObject({ type: z.literal("call_listen"), opId: id, callId: id });
/** The listening device's session description (rule 721). */
export const callListenAnswerFrameSchema = z.strictObject({
  type: z.literal("call_listen_answer"),
  opId: id,
  listen: id,
  sdp: z.string().max(MAX_LISTEN_SDP).regex(SDP),
});
/** Stopping a listen-in (rule 722). */
export const callListenCloseFrameSchema = z.strictObject({ type: z.literal("call_listen_close"), listen: id });

export type CallAsk = z.infer<typeof callAskSchema>;
export type CallAsked = z.infer<typeof callAskedSchema>;
export type CallFrame = z.infer<typeof callFrameSchema>;
export type CallLineFrame = z.infer<typeof callLineFrameSchema>;
export type CallResultFrame = z.infer<typeof callResultFrameSchema>;
export type CallsPageFrame = z.infer<typeof callsPageFrameSchema>;
export type CallRecordFrame = z.infer<typeof callRecordFrameSchema>;
export type CallGoneFrame = z.infer<typeof callGoneFrameSchema>;
export type CallSettingsFrame = z.infer<typeof callSettingsFrameSchema>;
export type CallSettingsResultFrame = z.infer<typeof callSettingsResultFrameSchema>;
export type VoiceCloneFrame = z.infer<typeof voiceCloneFrameSchema>;
export type VoiceCloneResultFrame = z.infer<typeof voiceCloneResultFrameSchema>;
export type EnvelopeFrame = z.infer<typeof envelopeFrameSchema>;
export type EnvelopeResultFrame = z.infer<typeof envelopeResultFrameSchema>;
export type CallListenOfferFrame = z.infer<typeof callListenOfferFrameSchema>;
export type CallListenEndFrame = z.infer<typeof callListenEndFrameSchema>;
export type CallNoteFrame = z.infer<typeof callNoteFrameSchema>;
export type CallEndFrame = z.infer<typeof callEndFrameSchema>;
export type CallsListFrame = z.infer<typeof callsListFrameSchema>;
export type CallGetFrame = z.infer<typeof callGetFrameSchema>;
export type CallDeleteFrame = z.infer<typeof callDeleteFrameSchema>;
export type CallSettingsSetFrame = z.infer<typeof callSettingsSetFrameSchema>;
export type VoiceClonePutFrame = z.infer<typeof voiceClonePutFrameSchema>;
export type VoiceCloneDeleteFrame = z.infer<typeof voiceCloneDeleteFrameSchema>;
export type VoiceCloneRestoreFrame = z.infer<typeof voiceCloneRestoreFrameSchema>;
export type EnvelopeSetFrame = z.infer<typeof envelopeSetFrameSchema>;
export type CallListenFrame = z.infer<typeof callListenFrameSchema>;
export type CallListenAnswerFrame = z.infer<typeof callListenAnswerFrameSchema>;
export type CallListenCloseFrame = z.infer<typeof callListenCloseFrameSchema>;

/** Every frame a client sends about calls. */
export type ClientCallFrame =
  | CallNoteFrame
  | CallEndFrame
  | CallsListFrame
  | CallGetFrame
  | CallDeleteFrame
  | CallSettingsSetFrame
  | VoiceClonePutFrame
  | VoiceCloneDeleteFrame
  | VoiceCloneRestoreFrame
  | EnvelopeSetFrame
  | CallListenFrame
  | CallListenAnswerFrame
  | CallListenCloseFrame;
/** Every frame the server sends about calls. */
export type ServerCallFrame =
  | CallFrame
  | CallLineFrame
  | CallResultFrame
  | CallsPageFrame
  | CallRecordFrame
  | CallGoneFrame
  | CallSettingsFrame
  | CallSettingsResultFrame
  | VoiceCloneFrame
  | VoiceCloneResultFrame
  | EnvelopeFrame
  | EnvelopeResultFrame
  | CallListenOfferFrame
  | CallListenEndFrame;

/** The call frames a client sends, by type (rule 697). */
export const CALL_CLIENT_TYPES = [
  "call_note",
  "call_end",
  "calls_list",
  "call_get",
  "call_delete",
  "call_settings_set",
  "voice_clone_put",
  "voice_clone_delete",
  "voice_clone_restore",
  "envelope_set",
  "call_listen",
  "call_listen_answer",
  "call_listen_close",
] as const satisfies readonly ClientCallFrame["type"][];
/** The call frames the server sends, by type (rule 697). */
export const CALL_SERVER_TYPES = [
  "call",
  "call_line",
  "call_result",
  "calls_page",
  "call_record",
  "call_gone",
  "call_settings",
  "call_settings_result",
  "voice_clone",
  "voice_clone_result",
  "envelope",
  "envelope_result",
  "call_listen_offer",
  "call_listen_end",
] as const satisfies readonly ServerCallFrame["type"][];
/**
 * The call frames only a full device sends (rule 723): deleting a kept call, the settings, the person's voice and its consent, and the
 * envelope, which a presence key signs. A companion may end a call, tell Sylo something, read the history and listen in.
 */
export const DEVICE_ONLY_CALL_TYPES: readonly ClientCallFrame["type"][] = [
  "call_delete",
  "call_settings_set",
  "voice_clone_put",
  "voice_clone_delete",
  "voice_clone_restore",
  "envelope_set",
];

const CLIENT_CALL_TYPE_SET: ReadonlySet<string> = new Set(CALL_CLIENT_TYPES);

/** Whether a client frame is one of the call frames. */
export function isClientCallFrame<Frame extends { readonly type: string }>(frame: Frame): frame is Extract<Frame, ClientCallFrame> {
  return CLIENT_CALL_TYPE_SET.has(frame.type);
}

/**
 * What a server that offers no calls answers a call frame with (rule 697): each op refused `unavailable` on the frame family's own result, and
 * nothing for a `call_listen_close`, which names no listen-in such a server holds.
 */
export function answerWithoutCalls(frame: ClientCallFrame): ServerCallFrame | undefined {
  switch (frame.type) {
    case "call_listen_close":
      return undefined;
    case "call_settings_set":
      return { type: "call_settings_result", opId: frame.opId, outcome: "refused", code: "unavailable" };
    case "voice_clone_put":
    case "voice_clone_delete":
    case "voice_clone_restore":
      return { type: "voice_clone_result", opId: frame.opId, outcome: "refused", code: "unavailable" };
    case "envelope_set":
      return { type: "envelope_result", opId: frame.opId, outcome: "refused", code: "unavailable" };
    default:
      return { type: "call_result", opId: frame.opId, outcome: "refused", code: "unavailable" };
  }
}
