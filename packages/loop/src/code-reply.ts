// What code says when it carried a message whole. A turn whose every item code did (an act of the person's own words, a plain yes that set an offer, or a read of
// what their stores hold) is answered here alone: fixed second-person templates filled from the desk's own data (`OwnActReceipt`), never a command's printed line and never a word the
// turn's model wrote. This is the one place those words are made. No template holds an en or em dash: the only dashes in a code message are the person's own, kept as they typed them.
import { type ConfirmWords, closing, confirmWordsFor, type Listed } from "./confirm-words.ts";
import type { OwnActReceipt } from "./intake.ts";
import { ACCOUNT_NUMBER_MASK, holdsCardDigits, isPaymentNumber, maskPaymentNumbers } from "./keep.ts";
import type { AskKind } from "./own-words.ts";
import { claimsKeptLab, claimsSaved } from "./promises.ts";

/** Why a write was not made, in fixed sentences keyed by the refusal's code. */
const REASONS: Readonly<Record<string, string>> = Object.freeze({
  same_note: "It matches a note you already have.",
  own_state: "A note can't hold that.",
  may_replace: "It may replace a note you already have.",
  sensitive_not_yours: "The mark comes off only when you ask in this chat.",
  limit_reached: "That is as many as fit right now.",
  unavailable: "It can't be done right now.",
  time_passed: "That time has passed today. Say a time and it is set.",
});

/** What a refusal code means for one kind of write, where the kind changes it: a reminder the command could not place says what to say. */
const REASONS_BY_KIND: Readonly<Partial<Record<OwnActReceipt["kind"], Readonly<Record<string, string>>>>> = Object.freeze({
  remind: Object.freeze({ invalid_flag_value: "That time can't be set. Say a day and a time that are ahead, like tomorrow at 9 am." }),
});

/**
 * What code asks when a reminder names no time and nothing to remind of ("remind me about the thing"). The example carries "remind me": an answer without those words is not read
 * as an ask for a reminder.
 */
export const ASK_WHAT_AND_WHEN = "What should I remind you about, and when? Like: remind me to call the dentist tomorrow at 9.";

/**
 * The reminder texts that name nothing: a closed list, never a pattern, so a text of the person's that says more than one of these is theirs as written. English, Korean and
 * Spanish, the languages code's own lines are written in (`confirm-words.ts`).
 */
const NAMES_NOTHING: ReadonlySet<string> = new Set([
  "the thing",
  "that thing",
  "this thing",
  "thing",
  "that",
  "this",
  "it",
  "something",
  "stuff",
  "the stuff",
  "that stuff",
  "la cosa",
  "esa cosa",
  "la cosa esa",
  "eso",
  "esto",
  "aquello",
  "algo",
  "그거",
  "그것",
  "이거",
  "이것",
  "저거",
  "그 일",
  "뭔가",
  "그거요",
  "그것요",
  "이거요",
]);

/** No text on the list is longer: a longer one is the person's own, and is not trimmed at all (the trim below is slow on a very long run of dots). */
const NAMES_NOTHING_MAX = 40;

/** Whether a reminder's text names nothing to remind of. Such a one is asked for whole, and is never kept waiting for its time (`OwnActs.#pend`). */
export function namesNothing(text: string): boolean {
  if (text.length > NAMES_NOTHING_MAX) {
    return false;
  }
  return NAMES_NOTHING.has(
    text
      .replaceAll(/\s+/gu, " ")
      .trim()
      .replace(/^[¿¡]+/u, "")
      .replace(/[.!?…]+$/u, "")
      .toLowerCase(),
  );
}

/** A refusal whose code code has no sentence for still says what to do: say it again. */
const FALLBACK_REASON = "Say it again and it is tried again.";

/** What code says of a removal or a change that their words opened but that named nothing of theirs: nothing is changed. */
export const NOT_NAMED = "Not changed: your words did not name one.";

/**
 * The refusal codes code does not speak for: the person's words did not ask for it, it was not theirs to do, (`model_picks`) a removal, change or tick code cannot tie to one item, which
 * the turn's model picks by id, or (`model_reads`) a reminder with no day or time code can read, which the turn's model works out or asks. Those items stay with the turn's model.
 */
const LEFT_TO_THE_MODEL: ReadonlySet<string> = new Set(["not_asked", "not_allowed", "standing", "model_picks", "model_reads"]);

/** The refusal codes that leave the act itself to the turn's model, whose line says what to run: `model_picks` (which item) and `model_reads` (when a reminder goes off). */
const HANDED_TO_THE_MODEL: ReadonlySet<string> = new Set(["model_picks", "model_reads"]);

/** Whether code left the act to the turn's model to do (`HANDED_TO_THE_MODEL`): told to it as what to run, never as a refusal to explain. */
export function handedToModel(receipt: OwnActReceipt): boolean {
  return receipt.outcome === "refused" && receipt.code !== undefined && HANDED_TO_THE_MODEL.has(receipt.code);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The clock of `zone` at `at`: UTC when the zone is unknown or unreadable. */
function wall(
  at: number,
  zone: string | undefined,
): { readonly weekday: number; readonly day: number; readonly month: number; readonly hour: number; readonly minute: number } {
  let parts: Record<string, string> = {};
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone ?? "UTC",
        hourCycle: "h23",
        weekday: "short",
        day: "numeric",
        month: "numeric",
        hour: "numeric",
        minute: "numeric",
      })
        .formatToParts(new Date(at))
        .map((part): [string, string] => [part.type, part.value]),
    );
  } catch {
    return wall(at, undefined);
  }
  const short = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday ?? "");
  return {
    weekday: Math.max(0, short),
    day: Number(parts.day),
    month: Number(parts.month),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

/** "9 am", "2:30 pm", "12 pm", "11 pm". */
function clockOf(hour: number, minute: number): string {
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}${minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`} ${hour < 12 ? "am" : "pm"}`;
}

/** The zone, named only when it is not the person's own. */
function zoneNote(zone: string | undefined, home: string | undefined): string {
  return zone !== undefined && home !== undefined && zone !== home ? ` (${zone})` : "";
}

/** "Saturday 14 November" and "9 am" for the instant `at` on the clock of `zone`. */
export function whenOf(at: number, zone: string | undefined): { readonly day: string; readonly time: string } {
  const now = wall(at, zone);
  return { day: `${WEEKDAYS[now.weekday] ?? ""} ${now.day} ${MONTHS[now.month - 1] ?? ""}`, time: clockOf(now.hour, now.minute) };
}

/** The time as code writes it for a person: "Saturday 14 November at 11 am". */
export function whenText(at: number, zone: string | undefined): string {
  const when = whenOf(at, zone);
  return `${when.day} at ${when.time}`;
}

const folded = (text: string): string => text.replaceAll(/\s+/gu, " ").trim().toLocaleLowerCase();

/**
 * What a write is, as the person was shown it: a reminder's words and its one time, or a list item's words. A repeating reminder is never shown by any message, so it
 * carries `repeats` and is never held to be shown.
 */
export interface ShownWrite {
  readonly kind: "remind" | "todo";
  readonly text: string;
  readonly at?: number | undefined;
  readonly zone?: string | undefined;
  readonly repeats?: boolean | undefined;
}

/**
 * Whether `message`, Sylo's committed words, holds the write field for field: its words verbatim (case and white space folded) and, for a reminder, code's own rendering of its time (`whenText`
 * on the clock of `zone`, the person's own). It compares structured fields with the message and never reads the message to find an offer in it.
 */
export function showsWrite(message: string, write: ShownWrite, zone: string | undefined): boolean {
  const words = folded(write.text);
  if (words === "" || !folded(message).includes(words)) {
    return false;
  }
  if (write.kind === "todo") {
    return true;
  }
  return write.repeats !== true && write.at !== undefined && folded(message).includes(folded(whenText(write.at, zone)));
}

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, " ").trim();

/** The kinds of write and the words a refusal opens with. */
const NOT_DONE: Readonly<Record<OwnActReceipt["kind"], string>> = Object.freeze({
  remind: "Not set",
  todo: "Not added",
  note: "Not saved",
  ordinary: "Not changed",
  doc: "No page yet",
  run: "Not started",
  watch: "No watch is set",
  remove: "Not removed",
  edit: "Not changed",
});

/** Why a write was not made, in the language of `said` or English. */
function reasonOf(receipt: OwnActReceipt, said: ConfirmWords | undefined): string {
  const code = receipt.code;
  if (said !== undefined) {
    const own = receipt.kind === "remind" ? said.remindReasons : undefined;
    return (code === undefined ? undefined : (own?.[code] ?? said.reasons[code])) ?? said.fallbackReason;
  }
  return (code === undefined ? undefined : (REASONS_BY_KIND[receipt.kind]?.[code] ?? REASONS[code])) ?? FALLBACK_REASON;
}

function refusal(receipt: OwnActReceipt, said?: ConfirmWords): string | undefined {
  const words = receipt.kind === "run" || receipt.kind === "doc" || receipt.kind === "watch" ? receipt.title : receipt.text;
  const reason = reasonOf(receipt, said);
  const lead = said === undefined ? NOT_DONE[receipt.kind] : said.notDone[receipt.kind];
  // Quoting "the thing" back and asking only for a time would set a reminder of that name: code asks for both in one line instead.
  if (receipt.kind === "remind" && receipt.code === "time_passed" && words !== undefined && namesNothing(words)) {
    return said?.askWhatAndWhen ?? ASK_WHAT_AND_WHEN;
  }
  if (words === undefined) {
    // A mark taken off names no words; every other refusal that holds none is a receipt a host made with a printed line only, which code does not speak for.
    return (receipt.kind === "ordinary" || receipt.kind === "remove" || receipt.kind === "edit") && receipt.code !== undefined
      ? `${lead}. ${reason}`
      : undefined;
  }
  return `${lead}: ${receipt.kind === "run" ? oneLine(words) : `"${oneLine(words)}"`}. ${reason}`;
}

/** What code says after a reminder it set or moved against something they have told their Sylo: their line in quotation marks, its own turned to single ones and its last stop left off. */
function againstText(line: string | undefined, said?: ConfirmWords): string {
  if (line === undefined) {
    return "";
  }
  const words = oneLine(line)
    .replaceAll('"', "'")
    .replace(/[.。]$/u, "");
  return ` ${said === undefined ? `I have this from you: "${words}". Say another time and I'll move it.` : said.against(words)}`;
}

function remindText(receipt: OwnActReceipt, home: string | undefined, said?: ConfirmWords): string | undefined {
  if (receipt.text === undefined || receipt.at === undefined) {
    return undefined;
  }
  const when = said === undefined ? whenOf(receipt.at, receipt.zone) : said.when(receipt.at, receipt.zone);
  const zone = zoneNote(receipt.zone, home);
  const words = oneLine(receipt.text);
  if (said !== undefined) {
    return `${said.remind(when.day, when.time, zone, words, receipt.outcome === "already")}${receipt.outcome === "already" ? "" : againstText(receipt.against, said)}`;
  }
  return receipt.outcome === "already"
    ? `You already have that reminder: "${words}", ${when.day} at ${when.time}${zone}.`
    : `Reminder set for ${when.day} at ${when.time}${zone}: "${words}".${againstText(receipt.against)}`;
}

function noteText(receipt: OwnActReceipt, said?: ConfirmWords, toOwner = false): string | undefined {
  // The notes desk's lines name no row, so a kept note is told by its own fixed line; a receipt with neither is no one code speaks for.
  if (receipt.note === undefined && !/^(?:Saved\.|Already kept\.)/u.test(receipt.line)) {
    return undefined;
  }
  if (said !== undefined && receipt.held === undefined) {
    return receipt.outcome === "already" ? said.noteAlready() : said.noteSaved(receipt.private === true, receipt.near !== undefined);
  }
  if (receipt.outcome === "already") {
    return receipt.held === undefined ? "Already kept." : repeatLine(receipt.held, toOwner);
  }
  // The line quotes no row number: a reply never names a stored row. A note kept private says so in a few fixed words, and never a word of it.
  const saved = receipt.private === true ? "Saved. It stays private." : "Saved.";
  return receipt.near === undefined ? saved : `${saved} Another note of yours is close to it, and both are kept.`;
}

/**
 * A refusal in code's words. A removal or a change their words opened but did not name (`not_asked`) is code's one line; any other refusal code does not speak for
 * (`LEFT_TO_THE_MODEL`) is the turn's model's.
 */
function refusedText(receipt: OwnActReceipt, said?: ConfirmWords): string | undefined {
  if ((receipt.kind === "remove" || receipt.kind === "edit") && receipt.code === "not_asked") {
    return said?.notNamed ?? NOT_NAMED;
  }
  return receipt.code !== undefined && LEFT_TO_THE_MODEL.has(receipt.code) ? undefined : refusal(receipt, said);
}

/**
 * What code says of one act, in fixed words from the receipt's data, or undefined when the receipt holds too little to speak for (a receipt a host made with a printed line only).
 * `home` is the person's own zone: a reminder in another one names it.
 */
export function receiptText(receipt: OwnActReceipt, home?: string, language?: string, toOwner = false): string | undefined {
  const said = confirmWordsFor(language);
  if (receipt.removal !== undefined) {
    return removalText(receipt.removal, home, language);
  }
  if (receipt.edited !== undefined) {
    return editedText(receipt.edited, home, language, toOwner);
  }
  if (receipt.offered !== undefined) {
    return proposalLine(receipt.offered);
  }
  if (receipt.none === true) {
    return NOTHING_SET;
  }
  if (receipt.parts !== undefined) {
    const parts = receipt.parts.map((each) => receiptText(each, home, language, toOwner));
    return parts.length > 0 && parts.every((each) => each !== undefined) ? parts.join("\n\n") : undefined;
  }
  if (receipt.outcome === "refused") {
    return refusedText(receipt, said);
  }
  return doneText(receipt, home, said, toOwner);
}

/**
 * What a standing instruction came to, as data: kept, replaced, dropped, the question of which of them, none held, a line or a change that was not kept, a rail named, or the brief's room full. Its
 * words are code's alone (`instructionText`); the stored line stands inside it whole, in quotation marks, never reworded.
 */
export interface InstructionReceipt {
  readonly state: "kept" | "replaced" | "dropped" | "same" | "nothing" | "which" | "none" | "not_kept" | "not_changed" | "full" | "rail" | "noted";
  readonly text?: string;
  readonly rows?: readonly string[];
  /** `noted`: the instruction was a rail, so the line also says why it is no standing instruction. */
  readonly rail?: true;
}

/** What code says when none is held to be read back, changed or dropped. */
export const INSTRUCTION_NONE_LINE = "You haven't given me a standing instruction.";

/** What code says when a message asked to forget something and neither an instruction nor a note was held for it. */
export const INSTRUCTION_NOTHING_LINE = "There's nothing for me to forget there: I haven't kept a standing instruction or a note from that.";

/** The readback of the standing instructions the brief holds, in code's own words: each stored line quoted whole. */
export function instructionsReadback(lines: readonly string[]): string {
  if (lines.length === 0) {
    return INSTRUCTION_NONE_LINE;
  }
  if (lines.length === 1) {
    return `You've given me one standing instruction: "${lines[0]}"`;
  }
  return [`You've given me ${lines.length} standing instructions:`, ...lines.map((line) => `- "${line}"`)].join("\n");
}

/** What code says when a payment, card, password, code or Vault was named in an instruction: it is not kept, and the rail stays where it is. */
export const INSTRUCTION_RAIL_LINE =
  "I can't make that one a standing instruction: a payment, a card, a password or a code always asks you on your device, whatever I'm told. Nothing was saved.";

/** What code says when the words were kept as a note and not as a standing instruction: the one outcome of the message, so nothing else says nothing was saved. */
export const INSTRUCTION_NOTED_LINE = "I kept that in your notes, not as a standing instruction.";

/** The same for words that name a rail: kept as a note, and the rail stays where it is. */
export const INSTRUCTION_NOTED_RAIL_LINE =
  "I kept that in your notes, not as a standing instruction: a payment, a card, a password or a code always asks you on your device, whatever I'm told.";

/** What code asks when the brief already holds the most standing instructions. */
export const INSTRUCTION_FULL_LINE = "You have 10 standing instructions, the most I keep. Which one should go?";

const quotedList = (rows: readonly string[]): string => {
  const each = rows.map((row) => `"${row}"`);
  const last = each.pop();
  return each.length === 0 ? (last ?? "") : `${each.join(", ")} or ${last}`;
};

/** The fixed words of a standing instruction's outcome, from its data alone. The stored line is placed whole inside quotation marks and never reworded here. */
export function instructionText(told: InstructionReceipt): string {
  const line = told.text ?? "";
  switch (told.state) {
    case "kept":
      return `Got it. From now on: "${line}" Say "forget that" to take it back.`;
    case "replaced":
      return `Changed. From now on: "${line}"`;
    case "dropped":
      return `Done. I've dropped this one: "${line}"`;
    case "same":
      return `Got it, I already have that one: "${line}"`;
    case "nothing":
      return INSTRUCTION_NOTHING_LINE;
    case "which":
      return `Which one: ${quotedList(told.rows ?? [])}?`;
    case "none":
      return INSTRUCTION_NONE_LINE;
    case "not_kept":
      return "I didn't keep that as a standing instruction. Could you say it once more, the way you'd like me to keep it?";
    case "not_changed":
      return "I didn't change it. Could you say the whole instruction the way you want it?";
    case "full":
      return INSTRUCTION_FULL_LINE;
    case "rail":
      return INSTRUCTION_RAIL_LINE;
    case "noted":
      return told.rail === true ? INSTRUCTION_NOTED_RAIL_LINE : INSTRUCTION_NOTED_LINE;
  }
}

/** One reminder or to-do a removal names: its words, and for a reminder when it fires. */
export interface RemovalRow {
  readonly text: string;
  /** A note's own number: a which-one list of notes is by it, and the answer is it. */
  readonly note?: number;
  readonly at?: number;
  readonly zone?: string;
  /** Something they have told their Sylo that a reminder moved goes against, whole. */
  readonly against?: string;
  /** A private (sensitive) note: its words are never shown in a code reply, only its number and the day it was written. */
  readonly private?: true;
  /** A private note's day, so a list can say "a private note from Friday 13 November" without a word of it. Never read as a time an answer can name. */
  readonly from?: number;
  /** A note as it is said to its owner where that is not its own words ("Your locker is A4." for "The person's locker is A4.", `expandNames` `owner`): only code's message to them says it, unquoted. */
  readonly owner?: string;
}

/**
 * What a removal came to, as data. `removed`: these rows are gone (one named item, or the ones a yes or a number took off). `which`: several, or none, matched what they named, so
 * these rows are listed and they are asked which (`matched` says whether the words matched any). `all`: they are asked to confirm taking every one of these off. `none`: nothing of that kind is kept.
 * `declined`: they said no, and nothing was removed.
 */
export interface Removal {
  readonly what: "remind" | "todo" | "note";
  readonly state: "removed" | "which" | "all" | "none" | "declined";
  readonly rows: readonly RemovalRow[];
  readonly matched?: boolean;
  /** With `none` for to-dos: how many other rows the list shows (reminders, the app's first steps). They are not the person's to-dos, but "nothing is on your list" would be untrue. */
  readonly beside?: number;
  /** With `none` for a reminder the person named by its time of day alone ("my 3pm"), the time as code says it ("3 pm"): no reminder is at that time on any day. */
  readonly at?: string;
  /** With `declined`: a which-one the person's answers did not settle twice, closed with nothing removed. */
  readonly left?: true;
}

/**
 * What a change came to, as data. `done`: the one named item now reads as `rows[0]` (a reminder at its new time, a note with its new words, a list item with its new title).
 * `which`: several, or none, matched what they named, so these rows are listed, nothing is changed, and they are asked which by number (`matched` says whether the words matched any); their answer is code's
 * too. `declined`: they said no, and nothing was changed.
 */
export interface Edited {
  readonly what: "remind" | "todo" | "note";
  readonly state: "done" | "which" | "none" | "declined";
  readonly rows: readonly RemovalRow[];
  readonly matched?: boolean;
}

/** The fixed words of a change, from its data alone: second person, no dash, the person's own words only inside quotes or the list. */
export function editedText(edited: Edited, home?: string, language?: string, toOwner = false): string {
  const [only] = edited.rows;
  const said = confirmWordsFor(language);
  if (edited.state === "done") {
    return only === undefined ? (said?.editedGone ?? "It is already gone, so nothing is changed.") : editedDone(edited.what, only, home, said, toOwner);
  }
  if (edited.state === "none") {
    return said?.noneKept[edited.what] ?? NONE_KEPT[edited.what];
  }
  if (edited.state === "declined") {
    return said?.editDeclined ?? EDIT_DECLINED_LINE;
  }
  if (edited.what === "note") {
    return noteChoice(edited.rows, edited.matched, said);
  }
  const lead = said?.lead(edited.what, edited.matched !== false) ?? leadOf(edited.what, edited.matched);
  const rows = edited.rows.map((row, at) => numberedLine(row, at + 1, home, said));
  return [lead, ...rows, said?.editTail ?? "Nothing is changed yet. Reply with its number."].join("\n");
}

/** The item as it reads once changed, in fixed words; a private note's words are never among them. */
function editedDone(what: Edited["what"], only: RemovalRow, home: string | undefined, said?: ConfirmWords, toOwner = false): string {
  if (said !== undefined) {
    if (what === "note") {
      return said.noteChanged(only.private === true, oneLine(only.text));
    }
    if (what === "todo" || only.at === undefined) {
      return said.todoChanged(oneLine(only.text));
    }
    const moved = said.when(only.at, only.zone);
    return `${said.remindMoved(oneLine(only.text), moved.day, moved.time, zoneNote(only.zone, home))}${againstText(only.against, said)}`;
  }
  if (what === "note" && toOwner && only.private !== true && only.owner !== undefined) {
    // Said to its owner in other words than the note's own, so in no quotation marks: they would claim the note's words.
    return `Changed. It now says: ${oneLine(only.owner)}${closing(oneLine(only.owner))}`;
  }
  if (what === "note") {
    return only.private === true ? "Changed. It stays private." : `Changed. It now says: "${oneLine(only.text)}"${closing(oneLine(only.text))}`;
  }
  if (what === "todo" || only.at === undefined) {
    return `Changed your list item to: "${oneLine(only.text)}".`;
  }
  const when = whenOf(only.at, only.zone);
  return `Moved your reminder "${oneLine(only.text)}" to ${when.day} at ${when.time}${zoneNote(only.zone, home)}.${againstText(only.against)}`;
}

/** What code says after a no to a which-one question of a change: nothing is changed. */
export const EDIT_DECLINED_LINE = "Okay, nothing is changed.";

/** What code says after a no to a which-one or an all question: nothing is removed. */
export const REMOVAL_DECLINED_LINE = "Okay, nothing is removed.";

/** What a removal's kind is called in the line that says none of them matched, and in the line that says none is kept. */
const NONE_MATCH = { remind: "reminders", todo: "list items", note: "notes" } as const;
const NONE_KEPT = { remind: "You have no reminders.", todo: "Nothing is on your list right now.", note: "You have no notes." } as const;

const NOUNS = { remind: ["reminder", "reminders"], todo: ["item", "items"], note: ["note", "notes"] } as const;

/** The question of which one, or that none matched. */
function leadOf(what: Listed, matched: boolean | undefined): string {
  return matched === false ? `None of your ${NONE_MATCH[what]} match that. Which one do you mean?` : `Which ${NOUNS[what][0]} do you mean?`;
}

/** A note in a choice or receipt: its words in quotes, or for a private one only that it is private and the day it was written. */
function noteWords(row: RemovalRow, said?: ConfirmWords): string {
  return row.private === true ? privateWhen({ ...row }, said) : `"${oneLine(row.text)}"`;
}

/**
 * Notes: which one is meant, by the notes' own words and no number ("Which one: "my brother lives in Oslo" or "my sister lives in Porto"?"). The person answers in words or by tapping the
 * one they mean; a private note's words are never in it, only that it is private and its day.
 */
function noteChoice(rows: readonly RemovalRow[], matched: boolean | undefined, said?: ConfirmWords): string {
  const named = rows.map((row) => noteWords(row, said));
  if (said !== undefined) {
    return [said.lead("note", matched !== false), ...named.map((each) => `- ${each}`)].join("\n");
  }
  const list = named.length <= 1 ? (named[0] ?? "") : `${named.slice(0, -1).join(", ")} or ${named.at(-1)}`;
  if (matched === false) {
    // Nothing matched: what is close is offered, not asked "which"; with nothing close there is no offer.
    // With nothing close, the reply says what that means for them: nothing was removed (a forget of something never kept is answered plainly).
    return named.length === 0 ? "None of your notes match that, so nothing was removed." : `None of your notes match that. Did you mean ${list}?`;
  }
  return `Which one: ${list}?`;
}

/** Whether a removal is told by the notes' own words, for the states that name notes. */
const toldByWords = (removal: Removal): boolean => removal.what === "note" && removal.state !== "none" && removal.state !== "declined";

/** Notes: what a removal says (the question of which, the confirm of all, or what went) in the notes' own words and no number. */
function labRemovalText(removal: Removal, said?: ConfirmWords): string {
  const [only] = removal.rows;
  if (removal.state === "which") {
    return noteChoice(removal.rows, removal.matched, said);
  }
  if (removal.state === "all") {
    return removal.rows.length === 1 && only !== undefined ? `Remove ${noteWords(only, said)}?` : `Remove all ${removal.rows.length} of these notes?`;
  }
  if (only === undefined) {
    return "That note was already gone.";
  }
  return removal.rows.length === 1 ? `Removed ${noteWords(only, said)}.` : `Removed ${removal.rows.length} notes.`;
}

/** One row of a numbered which-one list: "2. Saturday 14 November, 9 am: call Sam", or the words alone for a list item. */
function numberedLine(row: RemovalRow, at: number, home: string | undefined, said?: ConfirmWords): string {
  if (row.note !== undefined) {
    return row.private === true ? `#${row.note}, ${privateWhen(row, said)}` : `#${row.note}: ${oneLine(row.text)}`;
  }
  if (row.at === undefined) {
    return `${at}. ${oneLine(row.text)}`;
  }
  const when = said === undefined ? whenOf(row.at, row.zone) : said.when(row.at, row.zone);
  return `${at}. ${when.day}, ${when.time}${zoneNote(row.zone, home)}: ${oneLine(row.text)}`;
}

/** A private note in a list: its number is said by the line, and here only that it is private and the day it was written, never a word of it. */
function privateWhen(row: RemovalRow, said?: ConfirmWords): string {
  if (said !== undefined) {
    return said.privateNote(row.from === undefined ? undefined : said.when(row.from, row.zone).day);
  }
  return row.from === undefined ? "a private note" : `a private note from ${whenOf(row.from, row.zone).day}`;
}

/** What a removal that ran says: the one gone, all of them, or that it was already gone. */
function removedTextIn(removal: Removal, said: ConfirmWords): string {
  const [only] = removal.rows;
  const count = removal.rows.length;
  const remind = removal.what === "remind";
  if (removal.what === "note") {
    const numbers = removal.rows.flatMap((row) => (row.note === undefined ? [] : [`#${row.note}`]));
    if (only?.note === undefined || numbers.length === 0) {
      return said.noteGone;
    }
    return numbers.length === 1 ? said.noteRemoved(only.note) : said.notesRemoved(numbers.length, numbers.join(", "));
  }
  if (count > 1) {
    return remind ? said.remindersCancelled(count) : said.todosRemoved(count);
  }
  if (only === undefined) {
    return remind ? said.remindGone : said.todoGone;
  }
  return remind ? said.remindCancelled(oneLine(only.text)) : said.todoRemoved(oneLine(only.text));
}

function removedText(removal: Removal, said?: ConfirmWords): string {
  if (said !== undefined) {
    return removedTextIn(removal, said);
  }
  const [only] = removal.rows;
  const count = removal.rows.length;
  const remind = removal.what === "remind";
  if (removal.what === "note") {
    // Every note that went is named by its number alone, so a private note's words are never in the receipt; "all" and then a yes takes several.
    const numbers = removal.rows.flatMap((row) => (row.note === undefined ? [] : [`#${row.note}`]));
    if (only?.note === undefined || numbers.length === 0) {
      return "That note was already gone.";
    }
    return numbers.length === 1 ? `Removed note ${numbers[0]}.` : `Removed ${numbers.length} notes: ${numbers.join(", ")}.`;
  }
  if (count > 1) {
    return remind ? `Cancelled all ${count} ${NOUNS.remind[1]}.` : `Removed all ${count} ${NOUNS.todo[1]} from your list.`;
  }
  if (only === undefined) {
    return remind ? "That reminder was already gone." : "That item was already off your list.";
  }
  return remind ? `Cancelled your reminder: "${oneLine(only.text)}".` : `Removed from your list: "${oneLine(only.text)}".`;
}

/** The same question in the person's language. */
function askAllIn(removal: Removal, said: ConfirmWords): string {
  const [only] = removal.rows;
  if (removal.what === "note") {
    const numbers = removal.rows.flatMap((row) => (row.note === undefined ? [] : [`#${row.note}`]));
    return numbers.length === 0 ? said.askWhichNote : said.askNote(numbers);
  }
  return removal.rows.length === 1 && only !== undefined ? said.askOne(removal.what, oneLine(only.text)) : said.askAll(removal.what, removal.rows.length);
}

/** The question before taking every one listed off. */
function askAllText(removal: Removal, said?: ConfirmWords): string {
  if (said !== undefined) {
    return askAllIn(removal, said);
  }
  const [only] = removal.rows;
  const remind = removal.what === "remind";
  if (removal.what === "note") {
    // Notes are named by number alone, so a private note's words are never in the question.
    const numbers = removal.rows.flatMap((row) => (row.note === undefined ? [] : [`#${row.note}`]));
    if (numbers.length === 0) {
      return "Which note do you mean?";
    }
    return numbers.length === 1 ? `Remove note ${numbers.join("")}?` : `Remove all ${numbers.length} notes (${numbers.join(", ")})?`;
  }
  if (removal.rows.length === 1 && only !== undefined) {
    return remind ? `Cancel your reminder "${oneLine(only.text)}"?` : `Remove "${oneLine(only.text)}" from your list?`;
  }
  return remind ? `Cancel all ${removal.rows.length} reminders?` : `Remove all ${removal.rows.length} items from your list?`;
}

/** The numbered list and the question of which one. */
function whichText(removal: Removal, home?: string, said?: ConfirmWords): string {
  if (said !== undefined) {
    const rows = removal.rows.map((row, at) => numberedLine(row, at + 1, home, said));
    return [said.lead(removal.what, removal.matched !== false), ...rows, said.removeTail(removal.what)].join("\n");
  }
  const lead = leadOf(removal.what, removal.matched);
  const rows = removal.rows.map((row, at) => numberedLine(row, at + 1, home));
  return [lead, ...rows, removal.what === "note" ? "Reply with its number." : "Reply with its number, or say all to take every one off."].join("\n");
}

/** What code says when no row was removed: the person said no, or two answers did not pick one (`left`). */
function declinedText(removal: Removal, said: ConfirmWords | undefined): string {
  return removal.left === true && said === undefined ? "Leaving them as they are." : (said?.removalDeclined ?? REMOVAL_DECLINED_LINE);
}

/** The fixed words of a removal, from its data alone: every sentence second person, none with a dash, and the person's own words only inside quotes or the list. */
export function removalText(removal: Removal, home?: string, language?: string): string {
  return toldByWords(removal) ? labRemovalText(removal, confirmWordsFor(language)) : numberedRemovalText(removal, home, language);
}

function numberedRemovalText(removal: Removal, home?: string, language?: string): string {
  const said = confirmWordsFor(language);
  switch (removal.state) {
    case "removed":
      return removedText(removal, said);
    case "all":
      return askAllText(removal, said);
    case "which":
      return whichText(removal, home, said);
    case "none":
      if (removal.at !== undefined) {
        return said?.noneAt(removal.at) ?? `Not changed: no reminder at ${removal.at}.`;
      }
      if (removal.beside !== undefined && removal.beside > 0 && said !== undefined) {
        return said.noneBeside(removal.beside);
      }
      if (removal.beside !== undefined && removal.beside > 0) {
        return `You have no to-dos of your own to remove. Your list shows ${removal.beside} more ${removal.beside === 1 ? "thing" : "things"} (reminders or first steps), which stay.`;
      }
      return said?.noneKept[removal.what] ?? NONE_KEPT[removal.what];
    case "declined":
      return declinedText(removal, said);
  }
}

/** `fill` with `value` when it is there; undefined when the receipt did not carry it. */
function withValue<T>(value: T | undefined, fill: (value: T) => string): string | undefined {
  return value === undefined ? undefined : fill(value);
}

function watchLine(title: string, already: boolean): string {
  return already ? `A watch on "${title}" is already on its card or running.` : `The watch on "${title}" is on its card: it starts once you sign it.`;
}

function doneText(receipt: OwnActReceipt, home: string | undefined, said?: ConfirmWords, toOwner = false): string | undefined {
  const already = receipt.outcome === "already";
  switch (receipt.kind) {
    case "remind":
      return remindText(receipt, home, said);
    case "todo":
      return withValue(
        receipt.text,
        (text) => said?.todo(oneLine(text), already) ?? `${already ? "That is already on your list" : "Added to your list"}: "${oneLine(text)}".`,
      );
    case "note":
      return noteText(receipt, said, toOwner);
    case "ordinary":
      return withValue(
        receipt.note,
        (note) => said?.ordinary(note, already) ?? (already ? `Note #${note} is already an ordinary note.` : `Note #${note} is an ordinary note now.`),
      );
    case "doc":
      return withValue(
        receipt.title,
        (title) => said?.doc(oneLine(title), already) ?? `Your week is ${already ? "already " : ""}on one page: "${oneLine(title)}".`,
      );
    // A removal's words are code's from its own data (`removalText`), which `receiptText` reads first: no other receipt of the kind is one code speaks for.
    case "remove":
    case "edit":
      return undefined;
    case "run":
      return withValue(
        receipt.title,
        (title) => said?.run(oneLine(title), already) ?? (already ? `Already running: ${oneLine(title)}.` : `Started: ${oneLine(title)} is running now.`),
      );
    // A watch is a card until the person's device signs it: never "watching", "set" or "running" before then.
    case "watch":
      return withValue(receipt.title, (title) => said?.watch(oneLine(title), already) ?? watchLine(oneLine(title), already));
  }
}

/** One reminder code offers for a saved note whose words name a time: the note's words and the instant, on the clock of `zone`. The record a plain yes sets, and the line is made of these fields alone. */
export interface OfferAlternative {
  readonly text: string;
  readonly at: number;
  readonly zone?: string;
}

const ALL_OF = ["", "", "both", "all three", "all four", "all five"] as const;

/**
 * The one line that offers the reminders of `alternatives`, made from the record's own fields: one reads `Want a reminder for "x" on Saturday 14 November at 3 pm?`, several
 * `Want reminders for both: "x" on ..., and "y" on ...?`. None for none.
 */
export function offerLine(alternatives: readonly OfferAlternative[], lead = "Want"): string | undefined {
  const named = alternatives.map((each) => {
    const when = whenOf(each.at, each.zone);
    return `"${oneLine(each.text)}" on ${when.day} at ${when.time}`;
  });
  const [only, ...rest] = named;
  if (only === undefined) {
    return undefined;
  }
  if (rest.length === 0) {
    return `${lead} a reminder for ${only}?`;
  }
  const last = named.at(-1) ?? "";
  return `${lead} reminders for ${ALL_OF[named.length] ?? "all of them"}: ${named.slice(0, -1).join(", ")}, and ${last}?`;
}

/** One item code asks the person to confirm after their plain yes to words code did not write, from the model's structured proposal alone. */
export type Proposed =
  | { readonly kind: "remind"; readonly text: string; readonly at: number; readonly zone?: string }
  | { readonly kind: "todo"; readonly text: string };

/** What code says after a plain yes when the model proposed nothing: nothing is set, and what to say. */
export const NOTHING_SET = "Nothing is set yet. Tell me what to remind you of and when.";

/**
 * The one line that asks the person to confirm what their yes was taken to mean, made from the proposal's fields alone: `Just to be sure, set a reminder for "x" on Saturday 14
 * November at 9 am?`; reminders alone as the set line of D-2; a list item as `add "x" to your list`. None for none.
 */
export function proposalLine(items: readonly Proposed[]): string | undefined {
  const reminders = items.flatMap((each) =>
    each.kind === "remind" ? [{ text: each.text, at: each.at, ...(each.zone === undefined ? {} : { zone: each.zone }) }] : [],
  );
  if (items.length === 0) {
    return undefined;
  }
  if (reminders.length === items.length) {
    return offerLine(reminders, "Just to be sure, set");
  }
  const parts = items.map((each) => {
    if (each.kind === "todo") {
      return `add "${oneLine(each.text)}" to your list`;
    }
    const when = whenOf(each.at, each.zone);
    return `set a reminder for "${oneLine(each.text)}" on ${when.day} at ${when.time}`;
  });
  return `Just to be sure, ${parts.slice(0, -1).join(", ")}${parts.length > 1 ? ", and " : ""}${parts.at(-1)}?`;
}

/** The reminders a turn's saved notes offer: each ran note receipt that carries the instant its words named. */
export function offeredBy(receipts: readonly OwnActReceipt[]): readonly OfferAlternative[] {
  return receipts.flatMap((each) =>
    each.kind === "note" && each.outcome === "ran" && each.text !== undefined && each.at !== undefined
      ? [{ text: each.text, at: each.at, ...(each.zone === undefined ? {} : { zone: each.zone }) }]
      : [],
  );
}

/** Whether code speaks for the receipt: it holds the data a template needs, and it is not a refusal the turn's model is left to explain. */
export function spokenFor(receipt: OwnActReceipt, home?: string): boolean {
  return receiptText(receipt, home) !== undefined;
}

/** A live note a repeat names: its number for the host's own use, and its words unless it is sensitive (a repeat of a private note says so and quotes nothing). */
export interface HeldNote {
  readonly id: number;
  readonly text?: string;
  /** The note as it is said to its owner where that is not its own words (`RemovalRow.owner`). */
  readonly owner?: string;
}

/** The one line a card number is answered with, whatever path refused it: nothing was saved in the notes, and cards go in Wallet on their phone. */
export const WALLET_LINE = "That's a card number, so I haven't saved it in your notes. Cards go in Wallet, on your phone, so they stay yours.";

/** What a reply says when it claims the card went somewhere ("Saved it", "I opened it on your phone") or repeats its digits: it is replaced, since it is false. */
const CARD_CLAIM = /\b(?:saved|opened|stored|noted|got\s+it|done|remembered|added|kept)\b|\d{4}/iu;

/** Whether words name the Wallet, as code's line does: a reply that does already tells the person where cards go. */
export const namesWallet = (text: string): boolean => /\bwallet\b/iu.test(text);

/** The line where the only payment number the person wrote is a bank account's. */
export const ACCOUNT_LINE = "That's a bank account number, so I haven't saved it in your notes.";

/** A run of digits long enough for a card, whatever stands between its groups but a date's, a time's or an amount's marks: a card the mask missed (mistyped, dotted, split over two messages) is no account. */
const CARD_LONG = /\p{Nd}(?:[^\p{L}\p{N}:/,$]{0,3}\p{Nd}){12,}/u;

/** A card as it is printed (4-4-4-4, 4-6-5), whatever marks stand between its groups. */
const CARD_PRINTED = /(?<!\p{Nd})(?:\p{Nd}{4}(?:[^\p{L}\p{N}]{1,5}\p{Nd}{4}){3}|\p{Nd}{4}[^\p{L}\p{N}]{1,5}\p{Nd}{6}[^\p{L}\p{N}]{1,5}\p{Nd}{5})(?!\p{Nd})/u;

/** Groups of digits with one same mark of a date, a time or an amount between them all. */
const ONE_MARK = /(?<!\p{Nd})\p{Nd}+([:/,$])\p{Nd}+(?:\1\p{Nd}+)*/gu;

/** Whether such a run is as long as a card: a card typed wrong, which no check digit tells. */
const marksCardRun = (text: string): boolean => Array.from(text.matchAll(ONE_MARK)).some(([run]) => (run.match(/\p{Nd}/gu) ?? []).length >= 13);

/**
 * What the person's own `words` (masked or as typed) make of a turn: "account" where their only payment numbers are bank accounts' the mask covers; "card" for any other payment
 * number, and where the one writer refused a note (`refused`) with none of those; undefined for a turn that is neither.
 */
export function cardTurnOf(words: readonly string[], refused: boolean): "card" | "account" | undefined {
  if (!refused && !words.some(isPaymentNumber)) {
    return undefined;
  }
  // Each message by itself, as the model read it: a bank's word that ends one must not cover a number that opens the next.
  const masked = words
    .map((each) => maskPaymentNumbers(each))
    .join("\n")
    .normalize("NFKC");
  const rest = masked.replaceAll(ACCOUNT_NUMBER_MASK, "x");
  if (rest === masked || isPaymentNumber(rest)) {
    return "card";
  }
  return CARD_LONG.test(rest) || CARD_PRINTED.test(rest) || holdsCardDigits(rest) || marksCardRun(rest) ? "card" : "account";
}

/** The line a card turn owes. */
export const cardTurnLine = (kind: "card" | "account"): string => (kind === "account" ? ACCOUNT_LINE : WALLET_LINE);

/** Whether words already tell the person what the turn's line does. */
export const tellsCardLine = (text: string, kind: "card" | "account"): boolean => (kind === "account" ? text.includes(ACCOUNT_LINE) : namesWallet(text));

/** Whether a sentence says the number was kept, by the nets that read a reply's claims. */
const claimsKept = (sentence: string): boolean => CARD_CLAIM.test(sentence.replace(/\d/gu, "")) || claimsKeptLab(sentence) || claimsSaved(sentence);

/** The most words a reply has that says nothing but that the number was kept; a longer one says something. */
const BARE_CLAIM_WORDS = 12;

/**
 * An account turn's reply as it stands without the line, undefined where it is a short reply that says nothing but that the number was kept. A reply that says more is left whole: the line under it says
 * what is true, and cutting a warning that a supplier's new bank details are a scam (it names invoice #4471, "the details you already have saved") costs more than a claim it corrects.
 */
function accountReply(text: string): string | undefined {
  const said = text.replaceAll(ACCOUNT_LINE, "").trim();
  if (said.split(/\s+/u).length > BARE_CLAIM_WORDS) {
    return said;
  }
  const sentences = said.split(/(?<=[.!?…])\s+|\n+/u);
  // A sentence of one word ("Sure!") says nothing more beside a claim; with no claim beside it ("Paris.") it is the answer.
  const more = sentences.some((sentence) => /\p{L}\P{L}+\p{L}/u.test(sentence.replace(/['’]/gu, "")) && !claimsKept(sentence));
  return more || (said !== "" && !sentences.some(claimsKept)) ? said : undefined;
}

/** A reply as the person reads it after a payment number was refused this turn. A card's: one that names the Wallet stands, one that claims the card was kept is the fixed line, any other (the weather asked beside it) keeps its answer and the line follows. An account's: `accountReply`, and the line follows. */
export function withWalletLine(text: string, kind: "card" | "account" = "card"): string {
  if (kind === "account") {
    const said = accountReply(text);
    return said === undefined ? ACCOUNT_LINE : `${said}\n\n${ACCOUNT_LINE}`;
  }
  if (namesWallet(text)) {
    return text;
  }
  return text.trim() === "" || CARD_CLAIM.test(text) ? WALLET_LINE : `${text.trimEnd()}\n\n${WALLET_LINE}`;
}

/** A later message of that turn, once one carries the line: one that claims the number was kept (or repeats a card's digits) is still the fixed line, since it is false; any other stands as it is. */
export function withoutCardClaim(text: string, kind: "card" | "account" = "card"): string {
  if (kind === "account") {
    return text.trim() === "" ? text : (accountReply(text) ?? ACCOUNT_LINE);
  }
  return namesWallet(text) || !CARD_CLAIM.test(text) ? text : WALLET_LINE;
}

/** The fixed reply to a message that only repeats what the notes hold: one quoted line per note, no number. */
export function repeatLine(held: readonly HeldNote[], toOwner = false): string {
  return held
    .map((note) => {
      if (note.text === undefined) {
        return "I already have that, and it stays private.";
      }
      // Said to its owner in other words than the note's own: no quotation marks, which would claim the note's words.
      return toOwner && note.owner !== undefined ? `I already have that: ${oneLine(note.owner)}` : `I already have that: "${oneLine(note.text)}"`;
    })
    .join("\n");
}

/** One note as the store holds it: its number, and its words unless it is sensitive (a sensitive note is hidden on their screens until they show it, so its words never reach a chat message). */
export interface NoteRow {
  readonly id: number;
  readonly text?: string;
  /** Lab: a sensitive note, whose words are read back marked private. */
  readonly private?: true;
  /** Lab: a note the first-run seed made, and what it is about. The person's two (`you`: start day, role) are code's, so a read never lists them. */
  readonly starter?: "you" | "sylo" | "guide";
  /** Lab: `text` is the note as it is said to its owner, not its own words ("Your locker is A4."): a read that holds one does not say "word for word". */
  readonly owner?: true;
}

/** What code holds of the notes a read asks for: every note kept now by its number (a sensitive one without its words), and the one the person named, if any. */
export function noteRead(notes: readonly { readonly id: number; readonly text: string; readonly sensitive?: true | undefined }[], which?: number): StateRead {
  return {
    kind: "note",
    rows: [...notes].sort((a, b) => a.id - b.id).map((note) => ({ id: note.id, ...(note.sensitive === true ? {} : { text: note.text }) })),
    ...(which === undefined ? {} : { which }),
  };
}

/**
 * The read of the notes: every one with its words in the order kept (a sensitive one marked private, the words given back as the lab rule has it) and the starters apart. It names no
 * number and takes no `which`: `labRead`'s text has none to say.
 */
export function labNoteRead(
  notes: readonly { readonly id: number; readonly text: string; readonly sensitive?: true | undefined; readonly owner?: string | undefined }[],
  starters: ReadonlyMap<number, "you" | "sylo" | "guide">,
): StateRead {
  return {
    kind: "note",
    rows: [...notes]
      .sort((a, b) => a.id - b.id)
      .map((note) => ({
        id: note.id,
        text: note.owner ?? note.text,
        ...(note.owner === undefined ? {} : { owner: true as const }),
        ...(note.sensitive === true ? { private: true as const } : {}),
        ...starterOf(starters.get(note.id)),
      })),
  };
}

const starterOf = (kind: "you" | "sylo" | "guide" | undefined): { readonly starter?: "you" | "sylo" | "guide" } =>
  kind === undefined ? {} : { starter: kind };

/** What code holds of a question about state: each row as the store holds it. */
export type StateRead =
  | { readonly kind: "remind"; readonly rows: readonly { readonly text: string; readonly at: number; readonly zone?: string }[] }
  | { readonly kind: "todo"; readonly rows: readonly { readonly text: string; readonly at?: number; readonly zone?: string }[] }
  | { readonly kind: "note"; readonly rows: readonly NoteRow[]; readonly thing?: string }
  | { readonly kind: "doc"; readonly titles: readonly string[] };

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

function listLine(row: { readonly text: string; readonly at?: number; readonly zone?: string }, home: string | undefined): string {
  if (row.at === undefined) {
    return `- ${oneLine(row.text)}`;
  }
  const when = whenOf(row.at, row.zone);
  return `- ${when.day}, ${when.time}${zoneNote(row.zone, home)}: ${oneLine(row.text)}`;
}

function listText(
  rows: readonly { readonly text: string; readonly at?: number; readonly zone?: string }[],
  one: string,
  many: string,
  none: string,
  lead: (count: number, word: string) => string,
  home: string | undefined,
): string {
  return rows.length === 0 ? none : [lead(rows.length, plural(rows.length, one, many)), ...rows.map((row) => listLine(row, home))].join("\n");
}

/** The readback of the person's own notes, word for word and without numbers: a sensitive one is given back too, marked "(private)", since lab keeps what they tell it and returns it when they ask. */
function labNotesText(read: Extract<StateRead, { readonly kind: "note" }>): string {
  const line = (row: NoteRow): string => `- ${oneLine(row.text ?? "")}${row.private === true ? " (private)" : ""}`;
  // Starters (the Sylo's and the guide's, and the person's own seeds) are Mepedia's pages, never what the person told: only their own notes are read back.
  const own = read.rows.filter((row) => row.starter === undefined);
  if (read.thing !== undefined) {
    return own.length === 0 ? `Nothing about your ${read.thing}s yet.` : [`Here's what you've told me about your ${read.thing}s:`, ...own.map(line)].join("\n");
  }
  if (own.length === 0) {
    return "Nothing about you yet: tell me anything and I'll keep it.";
  }
  // A note said to its owner ("Your locker ...") is not its own words: the head then claims no more than that these are the notes.
  return [own.some((row) => row.owner === true) ? "Here's every note:" : "Here's every note, word for word:", ...own.map(line)].join("\n");
}

/** The read of the notes of one kind of thing ("what lockers do you have?"): only their own notes that name it, and a line saying so when none does. */
export function ofThing(read: StateRead | undefined, thing: string): StateRead | undefined {
  if (read === undefined || read.kind !== "note") {
    return read;
  }
  const names = new RegExp(`\\b${thing.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}s?\\b`, "iu");
  return { ...read, rows: read.rows.filter((row) => row.starter !== undefined || names.test(row.text ?? "")), thing };
}

/** The whole answer to a question about state, every item the store holds and none left out. `undefined` read: the store cannot be read now. */
export function readText(read: StateRead | undefined, home?: string): string {
  if (read === undefined) {
    return "Your list can't be read right now.";
  }
  switch (read.kind) {
    case "remind":
      return listText(read.rows, "reminder", "reminders", "You have no reminders.", (count, word) => `You have ${count} ${word}:`, home);
    case "todo":
      return listText(read.rows, "thing", "things", "Nothing is on your list right now.", (count, word) => `You have ${count} ${word} to do in Tasks:`, home);
    case "note":
      return labNotesText(read);
    case "doc":
      if (read.titles.length === 0) {
        return "You have no pages.";
      }
      return [`You have ${read.titles.length} ${plural(read.titles.length, "page", "pages")}:`, ...read.titles.map((title) => `- "${oneLine(title)}"`)].join(
        "\n",
      );
  }
}

/**
 * The mark on a message code wrote whole: a member that is not enumerable, so no frame, record or copy keeps it, and no text a model writes can make it. The store's
 * commit (`keptSylo`) leaves such a message's dashes as they are: its templates hold none, so the only ones in it are the person's own, kept as they typed them.
 */
const CODE_AUTHORED = "codeAuthoredMessage" as const;

/** `message`, which code wrote, marked as code's own to keep as typed. */
export function codeAuthored<M extends object>(message: M): M {
  return Object.freeze(Object.defineProperty({ ...message }, CODE_AUTHORED, { value: true, enumerable: false }));
}

/** Whether `message` is one code wrote whole (`codeAuthored`). */
export function isCodeAuthored(message: object): boolean {
  return Object.hasOwn(message, CODE_AUTHORED);
}

/** The kinds of question about state code reads. */
export type ReadKind = Extract<AskKind, "remind" | "todo" | "note" | "doc"> | "instruction";
