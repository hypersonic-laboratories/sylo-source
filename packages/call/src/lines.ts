// The lines your Sylo says on a call that are never the model's: the opening, the voicemail, the fillers that cover a slow turn, the line that
// starts an ask, the follow-up when the person can't be reached, the goodbye and the apology for a failure. They are fixed so the parts the law
// and the vendor's rules care about (that the caller is an AI, whom it calls for, and that the call is recorded and transcribed) are said every
// time, word for word, before anything else, whatever the model would have said.
//
// Also here: the markers your Sylo adds to the call's history to make the line's assistant take a turn now (the person answered an ask, the
// time to wrap up came), so a turn request can say why it came. A marker carries no content of the person's: what the turn needs is in the
// call's own state, and the marker only names the reason.
//
// The tests pin the structure of these lines, not their wording: one copy pass rewrites them later.

import { oneLine } from "./text.ts";

/** The longest name of the person a fixed line says, in characters: a first name, or a full name, never a paragraph. */
export const NAME_MAX = 60;
/** The longest topic a voicemail names, in characters. */
export const TOPIC_MAX = 80;
/** The longest voicemail text a person may write (the `vmText` setting). */
export const VOICEMAIL_TEXT_MAX = 300;
/** The line's assistant takes a greeting of at most this many characters. */
export const GREETING_MAX = 3000;

/** Who the call is for, as a fixed line says it: one plain line, cut to `NAME_MAX`; "someone" when nothing is left. */
export function spokenName(name: string): string {
  return oneLine(name, NAME_MAX) || "someone";
}

export interface OpeningInput {
  /** The person the call is for, as your Sylo names them to the callee. */
  readonly forName: string;
  /** Whether the call's audio is recorded (the `record` setting): the opening then says so, beside "transcribed". */
  readonly recorded: boolean;
}

/**
 * The opening: the line's greeting, said before the callee hears anything else. It names Sylo, says it is an AI, names the person it calls for,
 * and names every way the call is captured: recorded and transcribed, or transcribed alone when the recording is off. A call in the person's own
 * voice says the same; whose voice it is, it says only when asked, and then truthfully.
 */
export function openingLine({ forName, recorded }: OpeningInput): string {
  const capture = recorded ? "This call is recorded and transcribed." : "This call is transcribed.";
  return `Hi, this is Sylo, an AI calling for ${spokenName(forName)}. ${capture}`;
}

export type VoicemailMode = "standard" | "custom" | "none";

export interface VoicemailInput {
  readonly mode: VoicemailMode;
  readonly forName: string;
  /** What the call is about, said in the standard message. */
  readonly topic: string;
  /** The person's own text for the custom message (the `vmText` setting). */
  readonly text?: string;
  /** The number the business may call back, E.164, only when the person shares it (`shareCallback`). */
  readonly callback?: string;
}

/**
 * The message left on a voicemail, or undefined to leave none. Every message starts with the same AI line as the opening (who calls, that it is
 * an AI, for whom), whatever the person wrote after it: a custom text can't leave that out. The standard one names the topic, asks for a call
 * back when the person shares a number, and thanks them.
 */
export function voicemailLine(input: VoicemailInput): string | undefined {
  const name = spokenName(input.forName);
  if (input.mode === "none") {
    return undefined;
  }
  if (input.mode === "custom") {
    const text = oneLine(input.text ?? "", VOICEMAIL_TEXT_MAX);
    if (text !== "") {
      return `Hi, this is Sylo, an AI calling for ${name}. ${text}`;
    }
  }
  const topic = oneLine(input.topic, TOPIC_MAX);
  const about = topic === "" ? "" : ` about ${topic}`;
  const callback = input.callback === undefined ? undefined : spokenNumber(input.callback);
  const back = callback === undefined ? "" : ` Please call ${name} back at ${callback}.`;
  return `Hi, this is Sylo, an AI calling for ${name}${about}.${back} Thank you.`;
}

/** A NANP number in E.164 as it is read out: `+14155550123` → `415-555-0123`. Anything else is not read out. */
export function spokenNumber(e164: string): string | undefined {
  const [, area, exchange, line] = e164.match(/^\+1([2-9]\d{2})([2-9]\d{2})(\d{4})$/u) ?? [];
  return area === undefined ? undefined : `${area}-${exchange}-${line}`;
}

/** Said first in a turn whose model hasn't answered within the filler's wait, before the model's own words in the same answer. */
export const FILLER_LINE = "Mm-hm, one moment.";
/** Said while a failed or silent model call is tried once more. */
export const RETRY_LINE = "Sorry, one moment.";
/** Said when your Sylo stops to ask the person something only they know. */
export const CHECKING_LINE = "One moment, let me check.";
/** Said when a second try fails too, right before the line hangs up. */
export const FAILURE_LINE = "I'm sorry, I have to end this call because of a technical problem. Goodbye.";
/** Said when the call must end now (the cap, the Sparks), if the model's own goodbye didn't come in time. */
export const GOODBYE_LINE = "I'm sorry, I have to go now. Thank you, goodbye.";
/** The answer a call to one of our numbers gets: the numbers make calls and take none. */
export const INBOUND_LINE = "Hi, this number doesn't take calls. Goodbye.";

/** Said when an ask's wait runs out: the person will follow up themselves, and your Sylo carries on with what it can. */
export function followUpLine(forName: string): string {
  return `I can't reach ${spokenName(forName)} right now, so they'll follow up with you on that.`;
}

/** The summary of a call hung up because the hold ran past the person's limit, when the model gave none of its own. */
export function holdLimitSummary(minutes: number): string {
  return `Hung up after ${minutes} ${minutes === 1 ? "minute" : "minutes"} on hold.`;
}

/** Why your Sylo made the line's assistant take a turn without the callee speaking. */
export type TriggerReason = "answer" | "no-answer" | "note" | "wrap-up" | "goodbye" | "hold-limit";

/** The developer message each trigger adds to the call's history: a fixed marker and the instruction the reason calls for. */
const TRIGGERS: Readonly<Record<TriggerReason, string>> = {
  answer: "The person answered your question. Tell the caller now.",
  "no-answer": "The person did not answer in time. Say they will follow up, then carry on or end the call.",
  note: "The person sent you a note. Act on it now if it changes what you say.",
  "wrap-up": "End the call now, politely: say what was settled, thank them and say goodbye.",
  goodbye: "Say goodbye now in one short sentence, then hang up.",
  "hold-limit": "The hold has run past the person's limit. End the call now, politely.",
};

const TRIGGER_MARK = "[sylo:";

/** The developer message that makes the line's assistant take a turn now, for `reason`. Its marker names the reason; its words carry nothing of the person's. */
export function triggerMessage(reason: TriggerReason): string {
  return `${TRIGGER_MARK}${reason}] ${TRIGGERS[reason]}`;
}

/** The reason a history message names when it is one of our triggers; undefined for anything else (the line's own messages, the callee's words). */
export function triggerOf(content: string): TriggerReason | undefined {
  if (!content.startsWith(TRIGGER_MARK)) {
    return undefined;
  }
  const end = content.indexOf("]");
  const reason = content.slice(TRIGGER_MARK.length, end);
  return Object.hasOwn(TRIGGERS, reason) && content === triggerMessage(reason as TriggerReason) ? (reason as TriggerReason) : undefined;
}
