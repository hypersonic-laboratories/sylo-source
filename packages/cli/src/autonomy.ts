// The person's autonomy level at the command line's gate (docs/specs/commands/v1.md, rules 72 to 76; client protocol, rules 222 to 233).
// The command line asks its host's gate about every action once the action's own checks have passed and before its handler is called;
// this file says which actions ask first at each level the server acts at, and what the model reads when the person's answer is no
// answer. The host keeps the level, opens the confirm card and waits for it: none of that is here, and none of it is the model's to do.
import { type AutonomyActs, CONFIRM_WAIT_MS, type ConfirmFlags, confirmCardFrameSchema } from "@sylo/protocol/client/frames";
import type { FlagValues } from "./command.ts";
import type { Gate } from "./definition.ts";
import type { ModelError } from "./output.ts";

/** An action the command line is about to run, as its gate sees it: the catalogue's names, its gate class and the flags it read. */
export interface GateCall {
  readonly namespace: string;
  readonly action: string;
  readonly gate: Gate;
  readonly flags: FlagValues;
}

/**
 * The host's gate (rules 72 and 73): undefined lets the action run; a model error refuses it before its handler, having run nothing of it.
 * It may wait on the person, and rejects only when `signal` aborts, which the command line takes as the call being stopped. Before it
 * waits on the person it awaits `asking`, when given, so a durable run can record that nothing of the call has run yet.
 */
export type CommandGate = (call: GateCall, signal: AbortSignal, asking?: () => Promise<void>) => Promise<ModelError | undefined>;

/**
 * The `write` actions `conservative` doesn't ask about (rule 74), each for its reason: an emoji on the person's message is part of the reply,
 * which is never asked about; a question to the person is itself the asking; a task's step only reports on the task's own progress and changes nothing the person has; what a task keeps with `task finish` only goes where its reply goes; skipping a step of getting started is what the person just said in words; drafting a routine opens a routine card, which asks the person
 * and which only a device signs; writing a document only keeps it for the person, who opens it from a card, and a long one goes in pieces; bringing a file from their Mac only keeps a copy in their own Files, which sends nothing anywhere;
 * a request or a question to a contact holds no card and asks no yes in any work, and nor does taking one back (rules 280 and 282): it shows on its own card in the chat;
 * a draft tool of a connected app writes only the person's own words into their own account (it is held to them after any outside read, and the chat is where it is
 * lifted, rule 149), reaches no one else, and shows as a step the person can undo in the app: prompts are for payments and Vault alone.
 */
export const UNASKED: ReadonlySet<string> = new Set([
  "chat ask",
  "chat react",
  "chat skip",
  "doc write",
  "image make",
  "people ask",
  "people tell",
  "people withdraw",
  "video make",
  "app draft",
  "mac files-share",
  "task ask",
  "task finish",
  "task step",
  "schedule create",
  "schedule update",
]);

/**
 * The namespaces none of whose actions rule 74 asks about: `browser`, in a browser task whose start the person said yes to, which hands them
 * what pays or sends; `computer`, in a task they said yes to, which reaches nothing outside the task's own computer (rule 129); and `vault`,
 * whose every action only opens a request on the person's device, which is itself the asking and which only that device carries out, after
 * its own check of the person (rule 163); and `ledger`, whose every action only changes the record of the work that the person's Sylo keeps in their own
 * sealed storage and reaches no one else (rules 230 to 233), and prompts are for payments and the Vault alone; and `bundle`, the installed apps, skills and souls, which the person asks for
 * in their words and which reach no one (rule 242).
 */
const UNASKED_NAMESPACES: ReadonlySet<string> = new Set(["browser", "bundle", "computer", "ledger", "vault"]);

/**
 * Whether an action asks the person first at the level the server acts at (rule 72): a `write` one at `conservative` but for those rule 74
 * names. None asks at `proactive`: a brief change that text read from the web could steer is refused after outside content instead (rule 91).
 */
export function asksFirst(acts: AutonomyActs, call: Pick<GateCall, "namespace" | "action" | "gate">): boolean {
  const name = `${call.namespace} ${call.action}`;
  return call.gate === "write" && acts === "conservative" && !UNASKED_NAMESPACES.has(call.namespace) && !UNASKED.has(name);
}

/**
 * The flags a confirm card carries for `flags` (rule 228): each flag that has a value, as the command line read it (one left out, or given
 * no times, has none); undefined when they
 * don't fit what a card holds, so no card opens and the action doesn't run (rule 73).
 */
export function confirmFlags(flags: FlagValues): ConfirmFlags | undefined {
  const written: Record<string, FlagValues[string]> = {};
  for (const [name, value] of Object.entries(flags)) {
    // A flag given no times reads as an empty list: it has no value, as one left out has none.
    if (value !== undefined && !(Array.isArray(value) && value.length === 0)) {
      written[name] = value;
    }
  }
  const card = { type: "confirm_card", cardId: "c", state: "open", what: "command", command: "x y", flags: written, expires: 0 };
  const checked = confirmCardFrameSchema.safeParse(card);
  return checked.success ? checked.data.flags : undefined;
}

/** How long a call waits for its card's answer, at most (rule 73): provisional. */
export const CONFIRM_MS = CONFIRM_WAIT_MS;

/** What the model reads when the person says no to an action's card (rule 73). */
export function declinedError(name: string): ModelError {
  return {
    code: "declined",
    message: `The person said no to sylo ${name} on their device, so it did nothing.`,
    hint: "Don't run it again unless they ask for it. Tell them it wasn't done.",
  };
}

/** What the model reads when an action's card had no answer in time (rule 73). */
export function expiredError(name: string): ModelError {
  return {
    code: "expired",
    message: `The person didn't confirm sylo ${name} in time, so it did nothing.`,
    hint: "Tell them it is waiting for their yes, and run it again only if they ask.",
  };
}

/**
 * What the model reads when a restart cut its call off while the call waited on the person's yes (rule 73): the card went with the
 * restart, and nothing of the action ran. It names no action: a resumed run's ledger knows only that the call was waiting.
 */
export const UNCONFIRMED_ERROR: ModelError = Object.freeze({
  code: "expired",
  message: "A restart cut this command off while it waited for the person's yes, so it did nothing.",
  hint: "Tell them it wasn't done, and run it again only if they ask.",
});

/** What the model reads when an action's flags don't fit a card (rule 73): nothing ran, and no card opened. */
export function tooLongError(name: string): ModelError {
  return {
    code: "limit_reached",
    message: `sylo ${name} is too long to show the person for their yes, so it did nothing.`,
    hint: "Make it shorter, then run it again.",
  };
}
