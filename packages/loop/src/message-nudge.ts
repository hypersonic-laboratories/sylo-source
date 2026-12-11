import { deniesHaving, deniesHavingTold } from "./absence-claim.ts";
import type { Nudge, NudgeTurn } from "./agent-run.ts";
import {
  claimsDoingNow,
  claimsDone,
  claimsLooked,
  claimsNoted,
  claimsSaved,
  claimsStarted,
  commitsToWork,
  promisesAction,
  promisesComingBack,
  promisesFollowUp,
  promisesPage,
} from "./promises.ts";
import {
  comesBackNote,
  detailsNote,
  doingNowNote,
  falseClaimNote,
  lookClaimNote,
  nudgeNote,
  pageNote,
  recallSearchNote,
  savedClaimNote,
  searchNote,
  startNote,
} from "./prompt.ts";

/** What a turn knows besides its own commands when it reads its reply. */
export interface NudgeContext {
  /** The person's messages this turn is answering, as they wrote them. */
  readonly said?: string;
  /** Lab (`MessageTurnWay.recallChecks`): a "nothing saved" reply with no note read, a soft save claim and a follow-up promise with no reminder are each sent back once. */
  readonly recallChecks?: true;
}

// Structure alone, no words: something shaped like an email address, or seven or more digits in a run (a phone, an id, a birthday), anywhere in a message.
const EMAIL_SHAPE = /[^\s@]+@[^\s@]+\.[^\s@]+/u;
/** The most code points of a message that is read for a detail. */
const SHORT_MESSAGE = 600;
const DIGIT_RUN = /\d(?:[\s().-]?\d){6,}/u;

/** Whether a message holds something shaped like a detail of the person's own: an email, or a long run of digits. */
export function holdsDetailShape(said: string): boolean {
  // A long paste (a receipt, a table) is not someone telling Sylo a detail of theirs.
  return Array.from(said).length <= SHORT_MESSAGE && (EMAIL_SHAPE.test(said) || DIGIT_RUN.test(said));
}

/**
 * The note that sends a turn's reply back to the model once, when the reply says more than the turn did. `commandsRun` counts every command,
 * `actionsDone` those that did something and succeeded, and `acted` names them as `<namespace> <action>`. `turn.started` counts those that did the work
 * themselves, not a read and not one that only opened a card for the person's tap: a reply that says work is under way after none was told so.
 * `turn.ran` names every command that ran without an error, reads included: a reply that says there is nothing on a topic is backed by a note search.
 * The note comes with whether the reply it checks stands as the answer when the check shows nothing wrong: a claim that wasn't backed does
 * (the person has the answer, and the claim is being checked); a promise doesn't (what it promised is still to come).
 */
export function messageCheck(
  text: string,
  commandsRun: number,
  actionsDone: number,
  acted: ReadonlySet<string>,
  context: NudgeContext = {},
  turn?: Partial<NudgeTurn>,
): Nudge | undefined {
  // Any other claim the reply makes is put right first (it is the surer fault, and a turn is nudged once). A message with an email or a long number in it,
  // and no detail kept in the turn, sends the reply back for the detail instead when nothing else is wrong with it, or when all that is wrong is a saved-note
  // claim ("it's noted"), which the detail would have answered. This reads the message's shape, not the reply's words, so it holds in every language.
  // The reply stands when the check shows nothing wrong: the person has it, and the detail is what is being checked. The check is the run's own (`silent`):
  // whatever the model writes in its step, such as "bo@example.com isn't one of your own details, so there's nothing to save", is never sent, and only a
  // `details add` it runs counts.
  const other = replyCheck(text, commandsRun, actionsDone, acted, turn, context.said, context.recallChecks === true);
  return unkeptDetail(text, context.said, turn?.ran, turn?.refused) && (other === undefined || other.note === savedClaimNote(text))
    ? { note: detailsNote(text), stands: true, silent: true }
    : other;
}

function replyCheck(
  text: string,
  commandsRun: number,
  actionsDone: number,
  acted: ReadonlySet<string>,
  turn?: Partial<NudgeTurn>,
  said?: string,
  recallChecks = false,
): Nudge | undefined {
  // Once a turn has run a command, "I'll dig into it", "started" or "I'll text you the price" most likely tells of what it just started, such as a task.
  if (commandsRun === 0 && (promisesAction(text) || claimsStarted(text) || promisesFollowUp(text))) {
    return { note: nudgeNote(text, said), stands: false };
  }
  // Even a look runs a command, so "I checked" in a turn that ran none looked at nothing.
  if (commandsRun === 0 && claimsLooked(text)) {
    return { note: lookClaimNote(text), stands: true };
  }
  // Words about the notes ("Tom's noted") mean a note was written: only a `note add` or `note edit` that succeeded in this turn makes it so. A bare
  // "Saved." is true of any command that did something, such as a draft.
  if (unsavedClaim(text, actionsDone, acted, recallChecks)) {
    return { note: savedClaimNote(text), stands: true };
  }
  // Reads alone do nothing: a reply that says it set, sent or started something needs a command that did, or a card's outcome. It does not stand
  // once the command ran: that can open a card for a tap, and the claim is not yet true.
  if (actionsDone === 0 && claimsDone(text)) {
    return { note: falseClaimNote(text), stands: false };
  }
  // "Opening it now" answered from the history, in a turn that ran nothing, opens nothing.
  if (commandsRun === 0 && claimsDoingNow(text)) {
    return { note: doingNowNote(text), stands: false };
  }
  // Saying work is under way ("Now getting you the links") when no command did any: a read, a card the person has yet to tap and a card's outcome
  // are not the work the reply names, so a turn that opened one, or one an outcome began, ends on the promise with nothing running.
  const memory = memoryCheck(text, acted, turn, turn?.started ?? actionsDone, recallChecks);
  if (memory !== undefined) {
    return memory;
  }
  const unstarted = (turn?.started ?? actionsDone) === 0 ? unstartedWork(text, said) : undefined;
  if (unstarted !== undefined) {
    return unstarted;
  }
  // Saying there is nothing on it ("No health notes have come up") when the turn looked at nothing of theirs: what was recalled is the closest few,
  // and a sensitive note comes only from a search. A turn that looked elsewhere (mail, the web, a list) is left alone: its nothing is about that.
  return undefined;
}

/**
 * The note for a reply that says work is under way, or a page follows ("the short version, then a page"), in a turn that started none: the person
 * waits for nothing. The caller has seen that nothing was started.
 */
function unstartedWork(text: string, said?: string): Nudge | undefined {
  if (commitsToWork(text)) {
    return { note: startNote(text, said), stands: false };
  }
  return promisesPage(text) ? { note: pageNote(text, said), stands: false } : undefined;
}

/** Whether a reply goes out while the message it answers holds the shape of a detail and no `details add` ran in the turn. */
function unkeptDetail(text: string, said: string | undefined, ran: ReadonlySet<string> | undefined, refused: ReadonlySet<string> = new Set()): boolean {
  // a turn that ran any details command (a remove, a list) did what the message asked of them: it is never sent back to add one. Nor is one whose write a
  // check refused (what they took out, or what their message did not ask for): the reply that leaves it out is right, and a second try is the model asserting it.
  const handled = [...(ran ?? []), ...refused].some((action) => action.startsWith("details "));
  return said !== undefined && ran !== undefined && !handled && text.trim() !== "" && holdsDetailShape(said);
}

/** The commands that write a note: in your Sylo's memory, in their Obsidian vault, or in Apple Notes on their Mac. */
const WRITES_NOTE: readonly string[] = ["note add", "note edit", "mac obsidian-write", "mac notes-add", "mac notes-append"];

/** Whether `text` says something was noted or saved that no command of the turn wrote: a note needs one of `WRITES_NOTE`, a bare "Saved." any action. */
function unsavedClaim(text: string, actionsDone: number, acted: ReadonlySet<string>, soft = false): boolean {
  return (claimsNoted(text, soft) && !WRITES_NOTE.some((action) => acted.has(action))) || (claimsSaved(text) && actionsDone === 0);
}

/** A reply that says there is nothing on it when the turn looked at nothing of theirs: a sensitive note comes only from a search. A turn that looked elsewhere (mail, the web, a list) is left alone. */
function deniesWithoutLooking(text: string, acted: ReadonlySet<string>, turn: Partial<NudgeTurn> | undefined): boolean {
  return turn?.ran !== undefined && !acted.has("note add") && !acted.has("note edit") && deniesHaving(text) && !looked(turn.ran);
}

/**
 * What a reply says about their notes. Lab (`recallChecks`): a promise to come back with no reminder behind it, and "not saved" or "not known" said with no note read.
 * Elsewhere: only a nothing said when the turn looked at nothing of theirs.
 */
function memoryCheck(
  text: string,
  acted: ReadonlySet<string>,
  turn: Partial<NudgeTurn> | undefined,
  started: number,
  recallChecks: boolean,
): Nudge | undefined {
  if (!recallChecks) {
    return deniesWithoutLooking(text, acted, turn) ? { note: searchNote(text), stands: true } : undefined;
  }
  // A task started in the turn reports back by itself.
  if (started === 0 && promisesComingBack(text) && !SETS_REMINDER.some((action) => acted.has(action))) {
    return { note: comesBackNote(text), stands: false };
  }
  if (turn?.ran !== undefined && !acted.has("note add") && !acted.has("note edit") && deniesHavingTold(text) && !readNotes(turn.ran)) {
    return { note: recallSearchNote(text), stands: true };
  }
  return undefined;
}

/** What a "not saved" reply must have run first: a search, a profile or a list of their notes. */
const READS_NOTES = ["note search", "note profile", "note list"];
/** What backs a promise to come back: a reminder or a routine, written or changed. */
const SETS_REMINDER = ["remind add", "remind change", "schedule create", "schedule update", "schedule resume"];

function readNotes(ran: ReadonlySet<string>): boolean {
  return READS_NOTES.some((action) => ran.has(action));
}

// The commands that look at nothing of theirs (a manual, the clock, the screen) or look at notes without a search, which leaves a sensitive one out: a "nothing" in a reply after only these is about the notes.
const NOT_LOOKING = new Set(["note", "about", "ui", "time", "test"]);

/** Whether a turn looked for it: a note search, or a command that looked elsewhere (mail, the web, a file), which a "nothing" in its reply is about. */
function looked(ran: ReadonlySet<string>): boolean {
  return ran.has("note search") || [...ran].some((action) => action !== "chat react" && !NOT_LOOKING.has(action.split(" ")[0] ?? ""));
}
