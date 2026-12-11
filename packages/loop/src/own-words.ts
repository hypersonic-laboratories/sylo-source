// What the person's own words ask for, decided in one place. A reminder or an item on their list exists only when their own words, or their yes to an
// offer Sylo made (a record of it, never a reading of Sylo's own words), ask for one, whichever writer tries it: the intake's act, the turn's model, a task's model or a claim's follow-up. Pure: no model reads these words, and the
// same function stands at the books' `asked` and at the two checks of an act, so the ask is never decided by two lists of words. Nothing here reads a page, an email or a quote.
import { nameGoesOn } from "@sylo/mepedia/names";

import { asksInTongue } from "./own-words-tongues.ts";
import { bodyOf } from "./quote.ts";
import { isBareForget } from "./standing-cue.ts";

export { isBareForget };

/**
 * A day or a time named in a sentence: a clock time, "at 5", noon, today, tonight, tomorrow, later, this evening, next week, a weekday (never "last Friday" or "on a Sunday"), "in 20 minutes",
 * every Monday, "on the 5th", "March 3".
 */
const WHEN_NAMED = String.raw`(?:\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)(?![\p{L}])|(?:[01]?\d|2[0-3]):[0-5]\d|(?:^|[^\p{L}])(?:at\s+\d|on\s+the\s+\d|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d|(?:noon|midnight|today|tonight|tomorrow|later|this\s+(?:morning|afternoon|evening|week|weekend)|next\s+(?:week|month|year|weekend|time|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|(?<!(?:last|a)\s+)(?:mon|tues|wednes|thurs|fri|satur|sun)days?|in\s+(?:\d+|an?|a\s+few|a\s+couple\s+of|half\s+an)\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?)|every\s+(?:day|morning|evening|night|week|weekday|month|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d))(?![\p{L}])))`;

/**
 * "remind" asking about something said, never for a reminder: "remind me what / which / who / how / why / where / whether", or "remind me of" in a question ("Can you remind me of the website you
 * recommended?"), with no day or time named in the rest of the sentence. The local bench (2026-11-27) set none of 35 such questions and replied "Not set: … When should it go off?" with no answer. A day
 * or a time keeps the ask ("Remind me of the meeting at 3", "Remind me what to bring on Friday"), and so does "remind me of" said as a request ("Remind me of my dentist appointment.").
 */
const ASKS_WHAT_WAS_SAID = String.raw`\s+(?:me|us)\s+(?:again\s+)?(?:(?:what|which|who|whom|whose|how|why|where|whether)(?![\p{L}])|of(?![\p{L}])(?=[^.!?]*\?))(?![^.!?]*${WHEN_NAMED})`;

/**
 * What the person's own words must hold for an act of each kind to be done (necessary conditions only: a message that holds none of them is left to the turn's model, as a note is).
 * A reminder asks with the whole word "remind" (never the noun in a removal such as "Delete the reminder", nor "Don't remind me", nor a question about something said: `ASKS_WHAT_WAS_SAID`), a reminder asked for as a thing ("Set a reminder", "a reminder at 5", "Reminder: call Sam"), or one of the phrases; a to-do is never read from wording (it is the model's own act or command).
 * "Checklist" names their list only as "my checklist", "the checklist" or "Checklist:": "a quick checklist for leaving the flat" asks for a list in the reply, not an item on theirs (the local bench, 2026-11-23).
 */
export const ACT_ASKS = {
  remind: new RegExp(
    String.raw`(?:^|[^\p{L}])(?:(?<!(?:don['’]?t|do\s+not)\s+)remind(?![\p{L}])(?!${ASKS_WHAT_WAS_SAID})|(?:(?:a|an|another|new|some)\s+(?:\p{L}+\s+)?|(?:set|add|make|create|schedule|save)\s+(?:me\s+)?(?:(?:the|my|this|that)\s+)?(?:\p{L}+\s+)?)reminders?(?![\p{L}])|reminders?(?=\s*:)|alert me|ping me|nudge me|notify me|don['’]?t let me forget|(?<!(?:^|[.!?]\s*)\W*(?:what|which|when|why|who|whom|how|did|does|do|have|has|is|are|was|were)(?![\p{L}])[^.!?]*)(?:check|follow\s*up|touch\s+base)\s+(?:in\s+)?with\s+me(?![\p{L}])|ask\s+me\s+(?=(?:again\s+)?(?:tomorrow|tonight|next|on\s|in\s+\d|this\s+(?:morning|afternoon|evening|week|weekend))(?![\p{L}])))`,
    "iu",
  ),
  // A to-do is never read from the person's words: code writes none from wording, and the model's own plan or call decides. Never matches; kept so the kinds stay one set.
  todo: /(?!)/u,
} as const;

/**
 * What the person's own words must hold for a run act to be kept: a word that asks for a run, and none of the words that stop, change or move a routine ("Pause my Morning
 * plan" starts it, "Change my Morning plan to run at 7" changes it; both are the model's).
 */
export const RUN_ASKS = /(?:^|[^\p{L}\p{N}])(?:run|runs|running|start|kick|trigger|fire|launch|execute|do|go|again|now)(?![\p{L}\p{N}])/iu;
export const RUN_STOPS = /(?:^|[^\p{L}\p{N}])(?:pause|stop|cancel|delete|remove|disable|resume|rename|snooze|skip|schedule|change)(?![\p{L}\p{N}])/iu;
/** What names a time of day in the person's own words: a digit, or one of the words for a part of the day. A reminder's time the words do not name is the call's invention (PR-5). */
export const TIME_NAMED = /\p{N}|(?:^|[^\p{L}])(?:noon|midnight|morning|evening|tonight|afternoon)(?![\p{L}])/iu;

/**
 * What the person's own words must hold to ask for a note to be kept, or for the mark of a sensitive note to come off. Necessary conditions only, as above: a note the
 * model keeps on its own is still the model's; these are the asks that outrank the notes desk's own similarity checks and the sensitive floor. "Note" opening a sentence and
 * leading into a colon is the ask however the lead-in runs ("Note two things: a, and b"), so a list of things to note is asked for each. "Notes:" and "Notes from the budget doc:" are as often a
 * heading over something pasted, so they are no ask: the plan reads what the person wants of them.
 */
export const NOTE_ASKS = {
  note: /(?:^|[^\p{L}])(?:(?:make|take|keep|write|add|save|jot|start)(?:\s+(?:me|us))?\s+(?:a\s+|another\s+|the\s+)?(?:\w+\s+)?notes?|note\s*:|notes?\s+(?:that|down)\b|(?:^|[.!?]\s+)note\s+[^.:!?]{1,30}:|note\s+to\s+self|jot\b|write\s+(?:it|this|that)\s+down|remember\s+(?:that|this))/iu,
  ordinary:
    /(?:not\s+sensitive|isn['’]?t\s+sensitive|is\s+not\s+sensitive|not\s+private|isn['’]?t\s+private|ordinary\s+(?:note|fact)|plain\s+(?:note|fact)|\bunmark\b|take\s+the\s+mark\s+off|no\s+longer\s+sensitive)/iu,
} as const;

/**
 * The command a note ask opens with, which is never part of the note: "Make a note:", "Add a note that", "Note:", "Note that". The call that reads the message copies the note's words, and sometimes
 * copies this lead-in with them, which made one wording of a fact two different notes: code takes the lead-in off, so the same words are always the same note.
 */
const NOTE_LEAD =
  /^\s*(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:(?:make|take|keep|write|add|save|jot|start)(?:\s+(?:me|us))?\s+(?:a\s+|another\s+|the\s+)?(?:quick\s+|short\s+)?notes?(?:\s+(?:that|of|about))?\s*[:,]?\s*|notes?\s*(?::|that\b)\s*)/iu;

/** The note's own words: its command lead-in taken off; the text as it was when nothing is left of it. */
export function noteWords(text: string): string {
  const rest = text.replace(NOTE_LEAD, "").trim();
  return /[\p{L}\p{N}]/u.test(rest) ? rest : text.trim();
}

/**
 * A read asks what the store holds, never what its contents say: a sentence that asks what a note says, mentions or holds about something, or asks for the ones about a subject, is a
 * question about content, and the person's words get their reply from the turn's model, not listed by code ("What do my notes say about Dr. Lee?").
 */
const ABOUT_NOTHING = String.raw`(?![^.!?]*\b(?:say|says|said|mention|mentions|mentioned|contain|contains|about|regarding|concerning)\b)`;

/**
 * A question about state that already exists, never an ask to write (`AskKind` below reads it): "What reminders do I have?", "How many reminders do I have?",
 * "Any reminders?", "What is on my to-do list?", "Show me my tasks", "What notes do I have?". The opener and the object are in one message, so "Remind me to call
 * Sam" is no read, and "list" opens a read only with my, the, all or out, so the imperative "List a to-do: buy milk" stays an ask.
 * Notes count only as the person's own ("my notes", "what notes", "the notes you keep", "note 19"): "these notes" and "the notes above" may be notes given in the chat, which the model reads.
 */
export const STATE_ASKS = new RegExp(
  String.raw`(?:^|[^\p{L}])(?:what|which|how\s+many|show\s+me|list\s+(?:my|the|all|out)|tell\s+me|do\s+i\s+have|is\s+there|are\s+there|what['’]?s|whats)\b${ABOUT_NOTHING}[^.!?]*\b(?:reminders?|to-?dos?|tasks?|(?:my|your|our|any|what|which|many|all|every)\s+(?:\p{L}+\s+){0,2}notes?|notes?\s+(?:#?\d|do\s|you\s|i\s|are\s|have\s)|on\s+my\s+list|on\s+my\s+to[\s-]?do(?![\p{L}])|week\s+page|pages?|documents?)|(?:^|[.!?]\s+)any\b${ABOUT_NOTHING}[^.!?]*\b(?:reminders?|to-?dos?|tasks?|notes?|week\s+page|pages?|documents?)`,
  "iu",
);

/**
 * A readback of the whole store of notes, which is a read of state and not a question about what they say: "Read back every note you have about me", "What do you know about me?", "Recite my notes".
 * "About me", "about myself" and "on me" name the whole store; "about my sister" or "say about Dr. Lee" is a question about content, left to the model.
 */
const READBACK_OPEN =
  /(?:^|[^\p{L}])(?:(?:read|recite|play|say|run)\s+(?:them\s+|it\s+|all\s+of\s+them\s+|everything\s+)?back|recite|list\s+(?:my|the|all|every|out)|show(?:\s+me)?|tell\s+me|give\s+me)\b/iu;
// Only a sentence that opens with the ask: "Draft an intro using what you know about me" asks for work made from the notes, and once printed every note instead.
const YOU_KNOW_OF_ME =
  /^(?:(?:ok(?:ay)?|so|and|hey|please)[,\s]+)?(?:(?:tell|show|give)\s+me\s+)?(?:what|everything|all|anything)\s+(?:else\s+)?(?:do\s+)?you\s+(?:know|have|got|kept|saved|remember|noted|hold)\b[^.!?]*\b(?:about|on)\s+(?:me|myself)\b|^(?:(?:ok(?:ay)?|so|and|hey|please)[,\s]+)?you\s+(?:know|have|remember|hold)\s+(?:about|on)\s+(?:me|myself)\b/iu;
const CONTENT_QUESTION = /\b(?:say|says|said|mention|mentions|mentioned|contain|contains)\b/iu;
const ABOUT_SOMEONE_ELSE = /\b(?:about|regarding|concerning)\s+(?!me\b|myself\b)\p{L}/iu;

/** "what lockers do you have?": a question about one kind of their notes, whose plural names the thing. */
const KIND_OF_NOTE = /(?:^|[^\p{L}])what\s+(?:other\s+|all\s+|different\s+)?(?<thing>[\p{L}]{3,}?)s\s+do\s+(?:you|i)\s+(?:have|know|hold|keep|got)\b/iu;
const NOT_A_KIND = new Set(["note", "fact", "thing", "reminder", "task", "todo", "to-do", "page", "document", "list", "item"]);

/** The one kind of thing a question asks their notes about ("what lockers do you have?" is "locker"), or undefined for any other. Pure. */
export function kindOfNote(sentence: string): string | undefined {
  const thing = (KIND_OF_NOTE.exec(sentence) as RegExpExecArray | null)?.groups?.thing?.toLowerCase();
  return thing === undefined || NOT_A_KIND.has(thing) ? undefined : thing;
}

function readsBackNotes(sentence: string): boolean {
  if (CONTENT_QUESTION.test(sentence) || ABOUT_SOMEONE_ELSE.test(sentence)) {
    return false;
  }
  return (
    kindOfNote(sentence) !== undefined ||
    YOU_KNOW_OF_ME.test(sentence) ||
    (READBACK_OPEN.test(sentence) && /(?<!\b(?:these|those)\s+(?:\p{L}+\s+)?)\bnotes?\b/iu.test(sentence))
  );
}

/**
 * A question or a read of the task that is running (the intake plan words it its own way, so it needs a reading cue, not a question lead) ("What is that browser task doing?", "Is the Chrome task still going?", "How far along is that task?"): the word "task" names
 * the work in progress there, never the to-do list, so it is neither an ask to file a to-do nor a question about the list. A question that names the list or a to-do, or that
 * adds one, is not read this way.
 */
const THE_TASK = /(?:^|[^\p{L}])(?:the|that|this|browser|chrome|background|running|current)\s+(?:\p{L}+\s+)?tasks?(?![\p{L}\p{N}])/iu;
const LISTED_OR_ADDED =
  /to-?dos?|to\s+do|checklist|tasks?\s+lists?|(?:^|[^\p{L}])lists?(?![\p{L}])|(?:my|the)\s+list|(?:^|[^\p{L}])(?:add|put|make|create|save|set|new|remind)(?![\p{L}])/iu;
const READING_CUE = /(?:^|[^\p{L}])(?:what|which|how|where|status|progress|doing|going|check|tell|show|see|look|page|far|stuck|still)(?![\p{L}])/iu;
const TASK_LOOK = /(?:^|[^\p{L}])sylo\s+task\s+look(?![\p{L}])/iu;
const PAGE_IT_IS_ON = /(?:^|[^\p{L}])(?:what|which)\s+(?:page|site|tab)\s+(?:is|was)\s+(?:it|that|this)\s+on(?![\p{L}])/iu;
export function asksAboutRunningTask(sentence: string): boolean {
  if (TASK_LOOK.test(sentence) || PAGE_IT_IS_ON.test(sentence)) {
    return true;
  }
  return READING_CUE.test(sentence) && THE_TASK.test(sentence) && !LISTED_OR_ADDED.test(sentence) && !/(?:^|[^\p{L}])tasks(?![\p{L}])/iu.test(sentence);
}

/** The object a state question asks of, in the order a compound question is read: a page first, then reminders, the list, notes. */
const STATE_OBJECTS: readonly { readonly kind: AskKind; readonly object: RegExp }[] = [
  { kind: "doc", object: /(?:week\s+page|pages?|documents?)/iu },
  { kind: "remind", object: /reminders?/iu },
  { kind: "todo", object: /to-?dos?|tasks?|on\s+my\s+list|on\s+my\s+to[\s-]?do(?![\p{L}])/iu },
  { kind: "note", object: /notes?/iu },
];

/**
 * What a page he asks for in words is: "Plan my week on one page", "week plan", "one-page". A page is a write his words ask for, as a note is,
 * and code alone records it.
 */
export const DOC_ASKS = /plan\s+my\s+week|week\s+plan|on\s+one\s+page|one-?page|page\s+for\s+my\s+week/iu;

/** The kinds of thing the person's words can ask for: a reminder and a list item (`ACT_ASKS`), a note and an ordinary note (`NOTE_ASKS`), and a page (`DOC_ASKS`). */
export type AskKind = keyof typeof ACT_ASKS | keyof typeof NOTE_ASKS | "doc";
/** The kinds a plain yes to an offer can set: only these two are ever offered. */
export type OfferKind = keyof typeof ACT_ASKS;

/** What a clause may open with before its verb: "please", "can you", "I want you to", "I'd like you to", "just". */
const POLITE = String.raw`(?:(?:please|hey|ok|okay|so|just|kindly)[\s,]+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need)\s+you\s+to\s+|i['’]?d\s+like\s+you\s+to\s+)?(?:(?:please|just|kindly)\s+)?`;
/** The words that take a thing away or say not to, at the start of a clause: "Delete", "Cancel my", "Please remove", "Can you stop", "Take the Telnyx to-do off". */
const REMOVAL_LED = new RegExp(
  String.raw`^\s*${POLITE}(?:(?:delete|remove|cancel|clear|erase|discard|forget|undo|unset|stop|get\s+rid\s+of)(?![\p{L}])|take\s+(?:the|my|that|this|those|these)\s+[^.:!?]{0,50}?\soff(?![\p{L}]))`,
  "iu",
);
/** The words that open an add, which ends a removal's reach: the verbs `ACT_ASKS.remind` already holds, "put", "I'd like", "Reminder:", and the phrases it already holds. */
const ADD_LED = new RegExp(
  String.raw`^\s*${POLITE}(?:(?:remind|set|add|make|create|schedule|save|put|i['’]?d\s+like|i\s+(?:want|need)|alert\s+me|ping\s+me|nudge\s+me|notify\s+me|don['’]?t\s+let\s+me\s+forget)(?![\p{L}])|reminders?\s*:)`,
  "iu",
);
/** Where one clause ends and the next begins: a joiner word, "&", a comma, semicolon, colon (never the one inside a clock time, "3:30"), dash or line break. Positions only; the text is never cut before it is matched. */
const CLAUSE_JOINER = /\s*(?:\b(?:and|then|also)\b|&|[,;\n]|(?<!\d):|:(?!\d)|\s[-–—]\s)\s*/giu;
/** A joiner, with the punctuation around it, left at the end of a piece once the cut before the next ask has been made. */
const DANGLING_JOINER = /(?:\s*(?:\b(?:and|then|also)\b|&|[,;]))+\s*$/iu;
const GLOBAL_ASKS = { remind: new RegExp(ACT_ASKS.remind.source, "giu"), todo: new RegExp(ACT_ASKS.todo.source, "giu") } as const;

/**
 * Whether `sentence` asks for a kind with its pattern, the same for a reminder and a list item. Every match of the pattern is found by position in the whole sentence (never in cut pieces, so
 * "Reminder: call Sam" keeps its colon). A match counts unless a removal governs it: a clause that opens with a removal word ("Cancel a reminder", "Remove the Telnyx to-do") governs itself and
 * every clause after it, up to the next clause that opens with an add ("remind me", "add a to-do", "Reminder:"). So "Cancel the to-do and the task" asks for nothing, "Cancel my 3pm and add a to-do" asks.
 */
function matchesAsk(kind: "remind" | "todo", sentence: string): boolean {
  if (kind === "todo") {
    return false;
  }
  // Korean and Spanish have their own reading (`own-words-tongues.ts`), as narrow as the English one below; any other language reads as before.
  if (asksInTongue(kind, sentence)) {
    return true;
  }
  const clauses: { from: number; to: number }[] = [];
  let from = 0;
  for (const joiner of sentence.matchAll(CLAUSE_JOINER)) {
    clauses.push({ from, to: joiner.index });
    from = joiner.index + joiner[0].length;
  }
  clauses.push({ from, to: sentence.length });
  const governed = new Set<number>();
  let removing = false;
  clauses.forEach((clause, index) => {
    const text = sentence.slice(clause.from, clause.to);
    if (REMOVAL_LED.test(text)) {
      removing = true;
    } else if (removing && ADD_LED.test(sentence.slice(clause.from))) {
      removing = false;
    }
    if (removing) {
      governed.add(index);
    }
  });
  for (const found of sentence.matchAll(GLOBAL_ASKS[kind])) {
    const at = found.index + found[0].length - 1;
    const index = clauses.findIndex((clause) => at >= clause.from && at < Math.max(clause.to, clause.from + 1));
    if (index === -1 || !governed.has(index)) {
      return true;
    }
  }
  return false;
}

/**
 * The pieces of one sentence that each open an ask of their own (the act-lead cut, inside a sentence): "Remind me at 6 to call Sam and add buy milk to my to-do list" is
 * "Remind me at 6 to call Sam" and "add buy milk to my to-do list". A piece starts at a clause joiner only when the clause after it opens with an add (`ADD_LED`) or a note's lead and holds an ask
 * of its own, so "call Sam and tell her about the list" is one piece. A sentence with no second ask is returned whole.
 */
export function askPieces(sentence: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const joiner of sentence.matchAll(CLAUSE_JOINER)) {
    const after = sentence.slice(joiner.index + joiner[0].length);
    const clause = after.split(CLAUSE_JOINER)[0] ?? after;
    const note = NOTE_ASKS.note.exec(clause) as RegExpExecArray | null;
    const opens = (ADD_LED.test(clause) && (matchesAsk("todo", clause) || matchesAsk("remind", clause))) || (note !== null && note.index === 0);
    if (joiner.index > from && opens) {
      // The cut falls on the second ask's own joiner, so a joiner left dangling at the end of the first ("call Sam and" before "also add ...") goes with it.
      pieces.push(sentence.slice(from, joiner.index).replace(DANGLING_JOINER, ""));
      from = joiner.index + joiner[0].length;
    }
  }
  pieces.push(sentence.slice(from));
  return pieces;
}

/** Whether one of the sentences of `message` holds the words that ask for a reminder or a list item: the pattern alone, with no state or offer reading (`asksFor`'s first rule, for the checks of an act's own text). */
export function holdsWriteAsk(kind: "remind" | "todo", message: string): boolean {
  return bodyOf(message)
    .split(/(?<=[.!?])\s+/u)
    .some((each) => matchesAsk(kind, each));
}

const patternOf = (kind: AskKind): RegExp => {
  if (kind === "doc") {
    return DOC_ASKS;
  }
  return kind === "note" || kind === "ordinary" ? NOTE_ASKS[kind] : ACT_ASKS[kind];
};

/**
 * A read named as the command to run, beside `STATE_ASKS`'s question: "task peek", "task windows", "todo list", "remind list", or the same after "Run" or "Sylo".
 * Only a sentence that opens with the command (or its runner) is a read: a determiner or an add verb before the object makes it a write, so "put milk on my todo list"
 * and "add milk to my task list" still ask. `asksFor` reads one sentence at a time, so the opening anchor is the sentence's.
 */
const READ_ASKS: Readonly<Record<"remind" | "todo", RegExp>> = {
  remind: /^(?:(?:run|sylo)\s+)?remind(?:ers?)?\s+(?:list|peek|show|status)\b/iu,
  todo: /^(?:(?:run|sylo)\s+)?(?:to-?dos?\s+(?:list|peek|show|status)|tasks?\s+(?:list|peek|look|windows|show|status|summary))\b/iu,
};

/** Whether `sentence` names the command that reads `kind` (`asksFor` never counts one as an ask to write; a state question is read beside this by `stateKind`). */
function namesRead(kind: AskKind, sentence: string): boolean {
  return (kind === "remind" || kind === "todo") && READ_ASKS[kind].test(sentence);
}

/**
 * The kind of state a message asks about ("What reminders do I have?" is `remind`, "Show me my tasks" is `todo`, "What notes do I have?" is `note`,
 * "What is on my week page?" is `doc`), from the newest of the person's messages that asks about state; undefined when none does. Pure.
 */
export function stateKind(words: OwnWords): AskKind | undefined {
  for (let index = words.said.length - 1; index >= 0; index--) {
    const message = bodyOf(words.said[index] ?? "");
    if (!STATE_ASKS.test(message)) {
      if (message.split(/(?<=[.!?])\s+/u).some(readsBackNotes)) {
        return "note";
      }
      continue;
    }
    const found = STATE_OBJECTS.find((each) => each.object.test(message));
    if (
      found !== undefined &&
      (asksAboutRunningTask(message) || asksOfTheirPast(message) || (found.kind === "doc" && (!THEIR_PAGES.test(message) || READING_PAGES.test(message))))
    ) {
      continue;
    }
    if (found !== undefined) {
      return found.kind;
    }
  }
  return undefined;
}

/**
 * A question about pages that asks about theirs: "my pages", "what pages do I have", "the page you made", "my week page". "whats the wikipedia page for the eiffel tower?" asks
 * about a page on the web, and the turn's model answers it (the local bench, 2026-11-23, replied "You have no pages.").
 */
const THEIR_PAGES =
  /(?:^|[^\p{L}])(?:my|our|week\s+page|do\s+i\s+have|have\s+i\s+(?:got|made)|i(?:['’]ve|\s+have)\s+(?:got|made)|you(?:['’]ve|\s+have)?\s+(?:made|written|kept|saved)|any\s+pages?)(?![\p{L}])/iu;

/**
 * Pages of something they read, never pages of theirs: "How many pages do I have left to read in 'Sapiens'?", "what page am I on in my book?". The local bench (2026-11-27) replied to
 * the first with "You have no pages.".
 */
const READING_PAGES = /(?:^|[^\p{L}])(?:left\s+to\s+read|to\s+read\s+in|reading|book|books|novel|chapters?|page\s+am\s+i\s+on)(?![\p{L}])/iu;

/**
 * A question about what they did, never a read of what is open: "Which task did I complete first, fixing the fence or trimming the goats' hooves?" names two things
 * of their past and asks which came first; "what tasks did I finish?" asks about done work the list does not answer. The local bench (2026-11-27) replied to the
 * first with the open to-do list.
 */
const OF_THEIR_PAST = /(?:^|[^\p{L}])(?:did|had)\s+i\s+(?:\p{L}+\s+)?(?:complete|finish|do|start)(?![\p{L}])|(?:^|[^\p{L}])first\b[^.!?]*\bor\b/iu;

function asksOfTheirPast(sentence: string): boolean {
  return OF_THEIR_PAST.test(sentence);
}

/** A sentence that opens a question or a request without a question mark ("Is PLC Parallel City", "Tell me what PLC is"). */
const NOT_A_STATEMENT =
  /^\s*(?:(?:please|and|so|also|hey)\b[\s,]*)*(?:is|are|was|were|do|does|did|can|could|would|will|should|what|who|whom|whose|which|where|when|why|how|tell|show|give|list|remind|add|make|put|set|save|note|write|remember|forget|delete|remove|cancel|stop|let)\b/iu;

/**
 * The sentences of a message that is only statements, or none: no question mark, no opener of a question or a request, and not an ask of any kind (a note, a reminder, a list item, a page, a read
 * of state). Only a message like this may be taken as a repeat of what the notes hold, so "Is PLC Parallel City?" and "Remind me that PLC is Parallel City" never are.
 */
export function loneStatements(message: string): readonly string[] | undefined {
  const body = bodyOf(message).trim();
  const sentences = body
    .split(/(?<=[.!])\s+/u)
    .map((each) => each.trim())
    .filter((each) => each !== "");
  if (sentences.length === 0 || sentences.length > 4 || body.indexOf("?") >= 0) {
    return undefined;
  }
  const clean = sentences.every(
    (each) =>
      each.length <= 300 &&
      !NOT_A_STATEMENT.test(each) &&
      stateKind({ said: [each] }) === undefined &&
      !(["remind", "todo", "note", "doc"] as const).some((kind) => asksFor(kind, { said: [each] })),
  );
  return clean ? sentences : undefined;
}

/** The number of the one note a read names ("Show me note 19", "show note #19", "note no. 19"), from the person's own words; undefined when it names none. A read only: nothing is written from it. */
export function noteNamed(words: string): number | undefined {
  const found = bodyOf(words).match(/(?:^|[^\p{L}\p{N}])notes?\s*(?:#|no\.?|number|nr\.?)?\s*(\d{1,9})(?![\p{L}\p{N}])/iu);
  const id = Number(found?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** An offer Sylo made, as the record of it (D-2): what its code line showed, so a yes sets that and nothing else. */
export interface OfferedKind {
  /** Every kind the offer's alternatives hold: a yes to a mixed to-do and reminder offer asks for both. */
  readonly kinds: readonly OfferKind[];
}

/**
 * A reminder code refused for a time gone by (`time_passed`) and keeps as its own record: the words it was asked for, never a time. The person's next message
 * completes it by naming the time, which is the turn's model's to read; the record is code's own state, so it names the one text a time may set.
 */
export interface PendingKind {
  readonly kind: "remind";
  readonly text: string;
}

/** The text of a record as one comparison reads it: white space folded, so "call Lena" is the text of "call  Lena". */
const sameText = (a: string, b: string): boolean => a.replaceAll(/\s+/gu, " ").trim() === b.replaceAll(/\s+/gu, " ").trim() && a.trim() !== "";

/** Whether `text` is exactly the words the pending record holds. */
export function pendingHolds(pending: PendingKind, text: string): boolean {
  return sameText(pending.text, text);
}

/** The person's own words for a piece of work, and the offer record their newest message replied to, if one was open. */
export interface OwnWords {
  /** The person's own messages to this work, oldest first. */
  readonly said: readonly string[];
  /** The open offer the newest of those messages replied to (`Offer` in the edge's record); no regex over Sylo's own words stands in for it. */
  readonly offered?: OfferedKind | undefined;
  /** The reminder record waiting for its time that the newest of those messages replied to; the record names the one text such a message may set. */
  readonly pending?: PendingKind | undefined;
}

/** The folded words of `text` (case, accents and punctuation folded), as a bare fragment is read. */
function fragmentWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replaceAll(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "");
}

/**
 * Whether the person's whole message `body` is one bare fragment, and `text` (the words the intake planned as a note) holds all of it: no question, no quote, no ask to remove,
 * remind or add to a list, no question about what they have, and every word of the message is a word of the note. That is no ask to keep a note: it only lets code save the person's own words as an
 * ordinary, unasked note (the sensitive floor and the repeat refusal still apply). Pure, over their words alone.
 */
export function bareFragmentOf(text: string, body: string): boolean {
  const message = bodyOf(body);
  if (/[?"\u201C\u201D]/u.test(message) || message.trim() === "" || STATE_ASKS.test(message)) {
    return false;
  }
  if (removalText(message) !== "" || holdsWriteAsk("remind", message) || holdsWriteAsk("todo", message)) {
    return false;
  }
  // A change of something that exists ("Update the optician note to 4:30 pm") is an ask, not a fact to keep: it is never saved as a note of its own.
  if ((["remind", "todo", "note"] as const).some((kind) => holdsEdit(kind, message))) {
    return false;
  }
  const mine = new Set(fragmentWords(text));
  const words = fragmentWords(message);
  return words.length > 0 && words.every((word) => mine.has(word));
}

const folded = (message: string): string =>
  bodyOf(message)
    .toLocaleLowerCase()
    .replace(/[,\s]+/gu, " ")
    .replace(/[\s.!]+$/u, "")
    .trim();

/**
 * Whether the person's own words ask for `kind`:
 * 1. one of their messages holds the words of that ask (`ACT_ASKS`, `NOTE_ASKS`, `DOC_ASKS`), the quote a reply opens with taken off, and that message is
 *    no question about the same thing as it stands (a read of reminders, the list, notes or a page is never an ask to write them); else
 * 2. for a reminder or a list item, their newest message replies to an offer record of that kind (`offered`): whether the reply is a yes is the turn's model's to read; else
 * 3. for a reminder, their newest message names a time and a reminder record code refused for want of one (`pending`) was open; else
 * 4. no. Never a model's reading, never a regex over Sylo's own words, and never "could not check".
 */
export function asksFor(kind: AskKind, words: OwnWords): boolean {
  const said = words.said.map(bodyOf);
  // A message can ask and ask about state ("Remind me at 5. What reminders do I have?"): each sentence is read alone, and a question about state asks no write.
  const asked = said.flatMap((each) => each.split(/(?<=[.!?])\s+/u)).filter((each) => each !== "");
  if (
    asked.some(
      (each) =>
        (kind === "remind" || kind === "todo" ? matchesAsk(kind, each) : patternOf(kind).test(each) || (kind === "note" && asksInTongue("note", each))) &&
        stateKind({ said: [each] }) !== kind &&
        !namesRead(kind, each),
    )
  ) {
    return true;
  }
  const yes = words.said.at(-1);
  // A reminder code refused for want of a time is set by the message that names it: the record is the authority, and the caller holds the text to the record's (`pendingHolds`).
  if (kind === "remind" && yes !== undefined && words.pending !== undefined) {
    return true;
  }
  return yes !== undefined && (kind === "remind" || kind === "todo") && words.offered?.kinds.includes(kind) === true;
}

/** "Don't remind me", "Please do not ping me": a removal's own opening that `REMOVAL_LED` does not hold (its verbs take a thing away; this one says not to remind). */
const DONT_REMIND = new RegExp(String.raw`^\s*${POLITE}(?:don['’]?t|do\s+not)\s+(?:remind|ping|nudge|notify|alert)\s+me(?![\p{L}])`, "iu");

/** What a removal's words name, per kind: a reminder (the noun, "remind", "reminding") or a list item ("to-do", "task", "my list"). */
const REMOVAL_NOUN = {
  remind: /(?:^|[^\p{L}])remind(?:ers?|ing|s)?(?![\p{L}])/iu,
  todo: /(?:^|[^\p{L}\p{N}])(?:to-?dos?|to\s+do|tasks?|checklist|my\s+list|the\s+list)(?![\p{L}\p{N}])/iu,
  note: /(?:^|[^\p{L}])notes?(?![\p{L}])/iu,
} as const;

/** What a removal may take away: a reminder, a list item or a note. */
export type RemovalKind = keyof typeof REMOVAL_NOUN;

/**
 * A question or a read of the standing instructions the person gave ("What instructions have I given you?", "List my standing rules"): a read of state, said by code from the brief's lines and never by
 * the model. A removal or a change of one is no read.
 */
const READS_INSTRUCTIONS_OPEN =
  /^\s*(?:(?:please|hey|ok|okay|so|and|also)[\s,]+)*(?:what|which|how\s+many|show|list|tell\s+me|read|recite|give\s+me|do\s+i|are\s+there|any\b)/iu;
export function readsInstructions(message: string): boolean {
  return bodyOf(message)
    .split(/(?<=[.!?])\s+/u)
    .some(
      (sentence) =>
        READS_INSTRUCTIONS_OPEN.test(sentence) && INSTRUCTION_NOUN.test(sentence) && OWN_INSTRUCTIONS.test(sentence) && !CHANGES_INSTRUCTION.test(sentence),
    );
}
/** The question is about instructions the person gave their Sylo ("I gave you", "have I given you", "my instructions", "your instructions from me"), never about instructions of anyone else's ("the doctor's", "on this form"). */
const OWN_INSTRUCTIONS =
  /(?:^|[^\p{L}])(?:(?:have|did|do)\s+i\s+(?:given|give|set|told|tell)(?![\p{L}])[^?.!]*(?<![\p{L}])you|i(?:['’]ve|\s+have)?\s+(?:given|gave|give|set|told|tell)(?![\p{L}])[^?.!]*(?<![\p{L}])you|my\s+(?:\p{L}+\s+)?(?:instructions?|rules?)|(?:instructions?|rules?)\s+from\s+me)(?![\p{L}])/iu;
const CHANGES_INSTRUCTION = /(?:^|[^\p{L}])(?:forget|delete|remove|cancel|stop|change|edit|update|replace|undo|drop)(?![\p{L}])/iu;

/** The nouns of a standing instruction. */
const INSTRUCTION_NOUN = /(?:^|[^\p{L}])(?:standing\s+)?(?:instructions?|rules?)(?![\p{L}])/iu;
/** Words that stop a way of working ("stop booking aisle seats", "you don't need to do that anymore", "no more bullet points"): an ask, never a fact about the person. */
const STOPS_A_WAY =
  /(?:^|[.!?;]\s*|,\s+)(?:(?:ok|okay|please|hey|actually|and|so)[\s,]+)*(?:stop\s+\p{L}[\p{L}'’-]*(?:ing|in['’]?)(?![\p{L}])|(?:you\s+)?(?:don['’]?t|do\s+not)\s+(?:need|have)\s+to(?![\p{L}])|(?:don['’]?t|do\s+not)\s+(?:\p{L}+\s+){0,3}(?:any\s*more|anymore)|no\s+more\s+\p{L}|no\s+longer(?![\p{L}]))/iu;

/** Whether the words stop a way of working. */
export const stopsWay = (message: string): boolean => STOPS_A_WAY.test(bodyOf(message));

/** The nouns in the plural: a removal that says "my reminders" or "the tasks" with no one named asks about all of them. */
const REMOVAL_PLURAL = {
  remind: /(?:^|[^\p{L}])reminders(?![\p{L}])/iu,
  todo: /(?:^|[^\p{L}\p{N}])(?:to-?dos|tasks|checklist|my\s+list|the\s+list)(?![\p{L}\p{N}])/iu,
  note: /(?:^|[^\p{L}])notes(?![\p{L}])/iu,
} as const;

/** "all", "every", "everything": the words that say a removal means every one. */
const NAMES_ALL = /(?:^|[^\p{L}])(?:all|every|everything|each|any\s+and\s+all)(?![\p{L}])/iu;

/** The clauses of `sentence` a removal governs (`matchesAsk`'s rule: a removal opening governs its clause and the ones after it, up to the next that opens with an add). */
function removalClauses(sentence: string): { readonly text: string; readonly led: boolean }[] {
  const clauses: string[] = [];
  let from = 0;
  const starts: number[] = [];
  for (const joiner of sentence.matchAll(CLAUSE_JOINER)) {
    clauses.push(sentence.slice(from, joiner.index));
    starts.push(from);
    from = joiner.index + joiner[0].length;
  }
  clauses.push(sentence.slice(from));
  starts.push(from);
  let removing = false;
  const scope: { text: string; led: boolean }[] = [];
  clauses.forEach((clause, index) => {
    const led = REMOVAL_LED.test(clause) || DONT_REMIND.test(clause);
    if (led) {
      removing = true;
    } else if (removing && ADD_LED.test(sentence.slice(starts[index] ?? 0))) {
      removing = false;
    }
    if (removing) {
      scope.push({ text: clause, led });
    }
  });
  return scope;
}

/** The clauses of `sentence` a removal governs, joined. */
function removalScope(sentence: string): string {
  return removalClauses(sentence)
    .map((each) => each.text)
    .join(" ");
}

/** The text of `message` a removal governs, sentence by sentence (the quote a reply opens with is not read). */
function removalText(message: string): string {
  return bodyOf(message)
    .split(/(?<=[.!?])\s+/u)
    .map(removalScope)
    .filter((each) => each !== "")
    .join(" ");
}

/**
 * Whether the person's own words ask to take away a `kind` of thing: a clause that opens with a removal ("Delete", "Cancel my", "Please remove", "Stop", "Don't remind me") names it (the reminder
 * or the to-do) in its own reach. Pure, over their words alone; it only decides that code may look for the item and ask or remove it, never that anything is written by it.
 */
export function holdsRemoval(kind: RemovalKind, message: string): boolean {
  return REMOVAL_NOUN[kind].test(removalText(message)) || (kind === "note" && forgetOf(message) !== undefined);
}

/**
 * The words that change a thing that exists, at the start of a clause: "Move", "Change", "Push", "Reschedule", "Shift", "Update", "Edit", and "Make it" / "Make the Sam reminder 10 am". "Make a note"
 * is an add, never this.
 */
const EDIT_LED = new RegExp(
  String.raw`^\s*${POLITE}(?:(?:move|change|push|reschedule|shift|update|edit)(?![\p{L}])|make\s+(?:it|that|this|the|my)(?![\p{L}]))`,
  "iu",
);

/** The clauses of `message`, sentence by sentence, cut where one ends and the next begins (`CLAUSE_JOINER`). */
function clausesOf(message: string): string[] {
  return bodyOf(message)
    .split(/(?<=[.!?])\s+/u)
    .flatMap((sentence) => sentence.split(CLAUSE_JOINER));
}

/**
 * Whether the person's own words ask to change a `kind` of thing that exists: a clause that opens with a change verb (`EDIT_LED`) names it (the reminder, the to-do or the note). Pure, over their words
 * alone; it only decides that code may look for the item and change it when their words name exactly one.
 */
export function holdsEdit(kind: RemovalKind, message: string): boolean {
  return (
    clausesOf(message).some((clause) => EDIT_LED.test(clause) && REMOVAL_NOUN[kind].test(clause)) || (kind === "note" && correctionOf(message) !== undefined)
  );
}

/** What a standing ask says: a rule for later ("use X from now on for Y", "from now on, X"), kept as a note and never worked as a task. */
const STANDING_ASK = /(?:^|[^\p{L}])from\s+now\s+on(?![\p{L}])/iu;

/** Whether the person's own words hold a standing ask in a statement (no question), which code keeps as a note (the model never changes what exists; this only adds). Pure. */
export function holdsStanding(message: string): boolean {
  const body = bodyOf(message);
  // A repeating ask ("every morning, from now on") is a routine, never a note.
  return STANDING_ASK.test(body) && !/[?]/u.test(body) && !/(?:^|[^\p{L}])(?:every|each|daily|weekly|monthly|hourly)(?![\p{L}])/iu.test(body);
}

/** The words that open a correction or a forget: "sorry", "actually", "oops", "no", "I meant". */
const FIX_LEAD = /^\s*(?:(?:sorry|actually|oops|wait|no|nope|um|uh|oh|hmm|ah|my\s+bad|correction|please|i\s+mean(?:t)?)[\s,.:;!-]+)+/iu;
/** What says a message mends something said before, wherever it stands: "I spelled it wrong", "typo", "my mistake", "I meant". */
const FIX_CUE =
  /(?:\b(?:spell(?:ed|ing|t)|typed|wrote|got|said|put)\b[^.!?]{0,20}\bwrong\b|\btypo\b|\bmy\s+(?:mistake|bad)\b|\bmis-?spell?ed\b|\bi\s+meant\b|\bcorrection\b)/iu;
/** "<noun> is Y, not Z": the new words and the ones they replace. */
const FIX_PAIR =
  /^(?:(?:her|his|their|my|our|the|its)\s+)?[\p{L}'’-]+(?:\s+[\p{L}'’-]+){0,3}?\s+(?:is|are|was|should\s+be)\s+(?<to>[^,;.!?]+?)\s*[,;]?\s*(?:and\s+)?(?:not|rather\s+than|instead\s+of)\s+(?<from>[^,;.!?]+?)\s*[.!?]*$/iu;
/** "it's Y" / "it should be Y" / "I meant Y", optionally "..., not Z". */
const FIX_PLAIN =
  /^(?:(?:it|that)(?:['’]s|\s+is|\s+was|\s+should\s+be)|i\s+meant)\s+(?<to>[^,;.!?]+?)\s*(?:[,;]\s*(?:and\s+)?(?:not|rather\s+than|instead\s+of)\s+(?<from>[^,;.!?]+?))?\s*(?:[,;.!?]|$)/iu;

/** Replies that are no value to put in a note: "fine", "ok", "good", "nothing". */
const CHATTER = /^(?:fine|ok|okay|alright|all\s+right|good|great|nice|cool|nothing|none|true|right|sure|done|thanks?|thank\s+you|yes|no)[\s.!]*$/iu;

/** A note correction in the person's words: the new words (`to`) and, when they name them, the words they replace (`from`). */
export interface Correction {
  readonly to: string;
  readonly from?: string;
  /** For a changed value ("my locker is now B12"): the words that name the thing whose value changed, which the old note holds. */
  readonly about?: string;
}

/**
 * The correction a message makes to something it said before (R5 S1): "sorry, it's Dr Leigh, I spelled it wrong", "her name is Rita, not Rosa", "it should be 9". A sentence must open with a lead (sorry, actually, no,
 * oops) or the message carry a cue ("I spelled it wrong"), so a plain "it's 8 May" is no correction. Never a question. Pure, over their words alone; it only lets code look for the one note and change it
 * when exactly one is meant, never that anything is written by it.
 */
export function correctionOf(message: string): Correction | undefined {
  const body = bodyOf(message).trim();
  if (body === "" || /[?]/u.test(body) || ACT_ASKS.remind.test(body) || holdsStanding(body)) {
    return undefined;
  }
  const cued = FIX_CUE.test(body);
  for (const sentence of body.split(/(?<=[.!?])\s+/u)) {
    const lead = FIX_LEAD.exec(sentence) as RegExpExecArray | null;
    const fix = lead === null && !cued ? undefined : fixOf(sentence.slice(lead?.[0].length ?? 0), cued);
    if (fix !== undefined) {
      return fix;
    }
  }
  return body
    .split(/(?<=[.!?])\s+/u)
    .map(updateOf)
    .find((each) => each !== undefined);
}

/**
 * "<my thing> is now Y": a value that moved on, after an optional "update:" or "change:" label and with an optional ", <old words> retired" tail. The thing is named by the words from the last "my/our/the"
 * before "is now"; a reminder, a list or an alarm is no note's value.
 */
const UPDATE_NOW =
  /(?:^|[\s,;])(?<about>(?:my|our|his|her|their)\s+[^,;.!?]+?)\s+(?:is|are)\s+now\s+(?<to>[^,;.!?]+?)(?:\s*[,;]\s*(?:and\s+)?(?<old>[^,;.!?]+?)\s+(?:(?:is|are|was|were)\s+)?(?:retired|gone|former|replaced|the\s+old\s+one))?\s*[.!?]*$/iu;
const UPDATE_NOT = /(?:^|[^\p{L}])(?:reminders?|to-?dos?|tasks?|lists?|alarms?|routines?)(?![\p{L}])/iu;
/** A value looks like one by a digit or a capital ("B12", "Dr Birch"): "delayed" or "fine" is a state, not a value to write over a note. */
const VALUE_LOOK = /[\p{Lu}\p{N}]/u;

/** The change of a value one sentence states ("they moved me, my pool locker is now B12"): the new value, the words that name what it is the value of, and the old words when it names them. */
function updateOf(sentence: string): Correction | undefined {
  const found = UPDATE_NOW.exec(sentence.trim()) as RegExpExecArray | null;
  const about = found?.groups?.about?.trim();
  const to = found?.groups?.to?.trim();
  const old = found?.groups?.old?.trim();
  if (
    about === undefined ||
    to === undefined ||
    !/[\p{L}\p{N}]/u.test(to) ||
    !VALUE_LOOK.test(to) ||
    to.split(/\s+/u).length > 4 ||
    CHATTER.test(to) ||
    UPDATE_NOT.test(about)
  ) {
    return undefined;
  }
  return { to, about, ...(old !== undefined && /[\p{L}\p{N}]/u.test(old) && old.split(/\s+/u).length <= 4 ? { from: old } : {}) };
}

/** "<my thing> is Y" with no "now": the same value change said plainly, which only moves a note that already holds the thing (`correctedNote`). */
const PLAIN_VALUE = /^(?<about>(?:my|our)\s+[^,;.!?]+?)\s+(?:is|are)\s+(?<to>[^,;.!?]+?)\s*[.!?]*$/iu;

/** The value one plain sentence of the person's states for something of theirs ("My gym locker is A4"), as a change: the new value and the words that name the thing. Pure; never a question. */
export function plainValueOf(message: string): Correction | undefined {
  for (const sentence of bodyOf(message)
    .trim()
    .split(/(?<=[.!?])\s+/u)) {
    const found = PLAIN_VALUE.exec(sentence.trim()) as RegExpExecArray | null;
    const about = found?.groups?.about?.trim();
    const to = found?.groups?.to?.trim();
    if (
      about !== undefined &&
      to !== undefined &&
      VALUE_LOOK.test(to) &&
      to.split(/\s+/u).length <= 4 &&
      !CHATTER.test(to) &&
      !UPDATE_NOT.test(about) &&
      !/[?]/u.test(sentence)
    ) {
      return { to, about };
    }
  }
  return undefined;
}

/** The correction one sentence (its lead taken off) makes. With no old words named, only a cue that the words mend a slip makes "it's Y" a correction: "no, it's fine" is chatter. */
function fixOf(rest: string, cued: boolean): Correction | undefined {
  const found = (FIX_PAIR.exec(rest) as RegExpExecArray | null) ?? (FIX_PLAIN.exec(rest) as RegExpExecArray | null);
  const to = found?.groups?.to?.trim();
  const from = found?.groups?.from?.trim();
  const named = from !== undefined && /[\p{L}\p{N}]/u.test(from);
  if (to === undefined || !/[\p{L}\p{N}]/u.test(to) || to.length > 80 || !(named || cued) || CHATTER.test(to)) {
    return undefined;
  }
  return { to, ...(named ? { from } : {}) };
}

/** What a forget names nothing by: "it", "that", "about it", "everything". */
const FORGET_EMPTY = /^(?:(?:about|all|of|the|that|this|those|these|it|them|everything|anything|what|i|said|told|you|just|please)[\s,.!?;:-]*)*$/iu;

/**
 * The words a note forget names (R5 S1): a clause that opens with "forget" (after "actually", "oh", "no", "please") and names something: "actually forget my gym pin" is "my gym pin". None for "forget it", "forget about
 * it", "forget to call Sam" or a clause that names a reminder or a to-do (those removals keep their own noun). Pure, over their words alone.
 */
export function forgetOf(message: string): string | undefined {
  for (const clause of clausesOf(message)) {
    const found =
      /^\s*(?:(?:actually|oh|no|please|ok|okay|sorry|hey|sylo)[\s,.:;!-]+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?forget(?![\p{L}])\s+(?!to\b)(?<what>[\s\S]*)$/iu.exec(
        clause,
      ) as RegExpExecArray | null;
    const what = found?.groups?.what?.trim();
    if (what !== undefined && !FORGET_EMPTY.test(what) && !REMOVAL_NOUN.remind.test(what) && !REMOVAL_NOUN.todo.test(what)) {
      return what.replace(/^about\s+/iu, "").replace(/[.!?\s]+$/u, "");
    }
  }
  return undefined;
}

/** Whether a removal of `kind` that names nothing in particular means every one: "all", "every", or the plural noun ("Cancel my reminders"). */
export function removalMeansAll(kind: RemovalKind, message: string): boolean {
  const scope = removalText(message);
  return REMOVAL_NOUN[kind].test(scope) && (NAMES_ALL.test(scope) || REMOVAL_PLURAL[kind].test(scope));
}

/**
 * Whether a note removal that names a subject means each note holding it: "forget everything you know about Marco", "delete all my notes about the move",
 * "remove my notes about Ines". Read beside the subject it names, never alone: a word never clears notes when nothing is named.
 */
export function removalNamesEvery(message: string): boolean {
  const scope = removalText(message);
  return NAMES_ALL.test(scope) || REMOVAL_PLURAL.note.test(scope);
}

const ORDINALS: Readonly<Record<string, number>> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};

/** The row of a numbered list the whole message picks ("2", "#2", "number 2", "the second one", "the 3rd"); none for any other message. */
export function numberChosen(message: string): number | undefined {
  const text = folded(message)
    .replace(/^(?:(?:the|number|no|note|item)\s+)*#?\s*/u, "")
    .replace(/\s+(?:one|please)$/u, "")
    .trim();
  const digits = (/^(\d{1,4})(?:st|nd|rd|th)?$/u.exec(text) as RegExpExecArray | null)?.[1];
  const named = digits === undefined ? ORDINALS[text] : Number(digits);
  return named !== undefined && named >= 1 ? named : undefined;
}

/**
 * Whether one of their typed messages holds `name` as it is written, case, spacing and composed or decomposed letters aside, as a whole word: the intake call reads that it is their
 * name, and this only says it came from them. A name in a script written without spaces (Hangul, Chinese, Japanese, Thai, Lao, Khmer, Myanmar) may touch letters on either side, as a
 * particle does ("민수예요", "ฉันชื่อสมชาย"); elsewhere it ends where Mepedia's notes end a name (`nameGoesOn`): a cased one (Latin, Cyrillic, Greek) stands whole beside a letter
 * or mark with no case ("Mira예요"), never beside another cased letter.
 */
export function wroteName(name: string, said: readonly string[]): boolean {
  const wanted = spaced(name);
  if (wanted === "") {
    return false;
  }
  const openStart = unspacedScript(charAt(wanted, 0));
  const openEnd = unspacedScript(charBefore(wanted, wanted.length));
  const before = new RegExp(`^(?:${nameGoesOn(wanted, "start")})$`, "u");
  const after = new RegExp(`^(?:${nameGoesOn(wanted, "end")})$`, "u");
  return said.some((words) => {
    const text = spaced(words);
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
      const end = at + wanted.length;
      if ((openStart || stands(charBefore(text, at), before)) && (openEnd || stands(charAt(text, end), after))) {
        return true;
      }
    }
    return false;
  });
}

const spaced = (text: string): string =>
  text
    .normalize("NFC")
    .split(/\s+/u)
    .filter((part) => part !== "")
    .join(" ")
    .toLocaleLowerCase();
const charAt = (text: string, at: number): string | undefined => (at < text.length ? String.fromCodePoint(text.codePointAt(at) ?? 0) : undefined);
const charBefore = (text: string, at: number): string | undefined => {
  if (at <= 0) {
    return undefined;
  }
  const low = text.charCodeAt(at - 1);
  return charAt(text, low >= 0xdc00 && low <= 0xdfff && at >= 2 ? at - 2 : at - 1);
};
const stands = (next: string | undefined, goesOn: RegExp): boolean => next === undefined || !goesOn.test(next);
const unspacedScript = (char: string | undefined): boolean =>
  char !== undefined &&
  /\p{Script=Hangul}|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Thai}|\p{Script=Lao}|\p{Script=Khmer}|\p{Script=Myanmar}/u.test(char);
