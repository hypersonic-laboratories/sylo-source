// The person's words that are plainly a command to a coding session they started from this chat, and nothing else: "interrupt it", "stop the session", "pause Claude Code,
// then stop it". The edge acts on such a message itself (`RemoteDesk.controlFromChat`), as it would on a device's `remote_interrupt`, so a stop never waits on a model that
// may answer a pending turn instead. Pure and English only: a message in any other language, or one that is only partly a command, matches nothing and goes to the model
// as it always has (the commands spec, rule 176).

/** What a step does to the run: `interrupt` ends its turn and leaves it waiting, `stop` ends it. */
export type ControlStep = "interrupt" | "stop";

/** What the step names: `it` (a pronoun, which a task of the chat may also be meant by) or the session itself, in words that can only mean the coding session. */
export type ControlTarget = "it" | "session";

export interface SessionControl {
  /** One step or two, in the order said. */
  readonly steps: readonly ControlStep[];
  /** `it` when the message leans on a pronoun the person may have meant a task by; `session` when it names the session first. */
  readonly target: ControlTarget;
}

const VERBS = { interrupt: "interrupt", pause: "interrupt", stop: "stop", end: "stop", cancel: "stop", kill: "stop" } as const;

const PRONOUNS: readonly string[] = ["it", "that"] as const;
const SESSIONS: readonly string[] = ["the session", "the run", "claude", "claude code", "the claude code session", "the coding session"] as const;

/** What may open a message and what may close it, none of which changes what it asks. */
const LEADS = ["please ", "okay ", "ok "] as const;
const TAILS = [" please", " now", ".", "!"] as const;

/** How two steps are joined. */
const SEPARATORS = [", then ", " and then ", " then ", " and ", ", "] as const;

/** The message as it is compared: folded, one line of single spaces, without a polite opening or a closing "please", "now", "." or "!". */
function normalised(text: string): string {
  let words = text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const lead of LEADS) {
      if (words.startsWith(lead)) {
        words = words.slice(lead.length).trimStart();
        changed = true;
      }
    }
    for (const tail of TAILS) {
      if (words.endsWith(tail)) {
        words = words.slice(0, -tail.length).trimEnd();
        changed = true;
      }
    }
  }
  return words;
}

/** One step: a verb and what it names, as a whole. A bare verb is not one. */
function stepOf(words: string): { readonly step: ControlStep; readonly target: ControlTarget } | undefined {
  const space = words.indexOf(" ");
  if (space < 0) {
    return undefined;
  }
  const verb = words.slice(0, space);
  const named = words.slice(space + 1);
  if (!Object.hasOwn(VERBS, verb)) {
    return undefined;
  }
  const step: ControlStep = VERBS[verb as keyof typeof VERBS];
  if (PRONOUNS.includes(named)) {
    return { step, target: "it" };
  }
  return SESSIONS.includes(named) ? { step, target: "session" } : undefined;
}

/**
 * Whether the whole of `text` is one step, or two joined by one of the separators, and which. Anything else, anything with more in it, and anything that merely contains a
 * command ("stop it and start one in x", "tell it to stop", "don't stop it", "stop reading that page") is none.
 */
export function sessionControl(text: string): SessionControl | undefined {
  const words = normalised(text);
  const one = stepOf(words);
  if (one !== undefined) {
    return { steps: [one.step], target: one.target };
  }
  for (const separator of SEPARATORS) {
    for (let at = words.indexOf(separator); at >= 0; at = words.indexOf(separator, at + 1)) {
      const first = stepOf(words.slice(0, at));
      const second = stepOf(words.slice(at + separator.length));
      if (first !== undefined && second !== undefined) {
        // "it" after a session target means that session; "it" first is a pronoun the person may have meant a task by.
        return { steps: [first.step, second.step], target: first.target === "session" ? "session" : "it" };
      }
    }
  }
  return undefined;
}
