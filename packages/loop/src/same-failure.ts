// The note a command gets when it has failed the same way three times: the same line with the same error. It returns the error as it was and adds the
// way out, so a run that repeats itself reads that it does and what to do instead. Never a block: the command still runs, and its result still
// says what it said.

/** The failures of one line that read the same, from which the note is added. */
export const SAME_FAILURE_AFTER = 3;

/** What is added to the error of a command that failed the same way `SAME_FAILURE_AFTER` times, and each time after. */
export const SAME_FAILURE_NOTE = "\n\nThat failed the same way 3 times. Change approach: another command, other flags, or ask.";

/**
 * How much of the error is compared: its first line, up to this many characters. The line says what failed (`error missing_flag: ...`); what follows is the
 * manual or a hint, which the first failure carries and later ones do not.
 */
const SAME_ERROR_CHARS = 300;

/** The most different failures remembered; the oldest are forgotten first. */
const MAX_REMEMBERED = 200;

/** The part of a tool result this keeps apart: its content, its error mark. Anything else in the result is carried through as it was. */
interface Marked {
  readonly content: readonly ({ readonly type: string; readonly text?: string } & object)[];
  readonly isError?: boolean | undefined;
}

export class SameFailures {
  readonly #seen = new Map<string, number>();

  /**
   * `result` of the command `line` (its canonical form), with the note added to its error text when this is the third failure of that line with
   * the same first line of error, or a later one. A result that is not an error, a line that is not known, and a different error are returned as they were.
   * A success forgets nothing: identical means identical.
   */
  mark<R extends Marked>(line: string | undefined, result: R): R {
    if (line === undefined || result.isError !== true) {
      return result;
    }
    const first = result.content.findIndex((part) => part.type === "text" && typeof part.text === "string");
    const text = first < 0 ? undefined : result.content[first]?.text;
    if (text === undefined) {
      return result;
    }
    const key = `${line}\n${(text.split("\n").find((each) => each.trim() !== "") ?? "").slice(0, SAME_ERROR_CHARS)}`;
    const count = (this.#seen.get(key) ?? 0) + 1;
    // moved to the newest place, so the oldest is the one forgotten
    this.#seen.delete(key);
    this.#seen.set(key, count);
    if (this.#seen.size > MAX_REMEMBERED) {
      const oldest = this.#seen.keys().next();
      if (oldest.done !== true) {
        this.#seen.delete(oldest.value);
      }
    }
    if (count < SAME_FAILURE_AFTER) {
      return result;
    }
    return { ...result, content: result.content.map((part, index) => (index === first ? { ...part, text: text + SAME_FAILURE_NOTE } : part)) };
  }
}
