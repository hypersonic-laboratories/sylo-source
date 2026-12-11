// The one rule for a background call whose answer has to be read: an answer its reader refuses is asked for once more, and no more. The callers
// (the memory sweep, the Journal's day pass, the page writer) used to each keep their own rule: the sweep asked the whole job again on a later
// pass, the day pass asked once more at three times the room, and the page writer's outline, which has no second try, left the page unwritten.
// Pure: the caller makes the call and reads the answer; this decides whether to ask again.

/** A JSON answer's schema, sent with a background request so the provider holds its answer to the shape (`response_format`, strict). A constant beside each reader; never built from data. */
export interface ResponseSchema {
  /** The schema's name as the provider takes it: letters, digits, underscores and dashes. */
  readonly name: string;
  readonly schema: Readonly<Record<string, unknown>>;
}

/** What a call answered, as far as the retry rule needs it. `LabelAnswer` (the edge) and `WriterAnswer` are both this. */
export interface Answered {
  readonly text?: string | undefined;
  /** The model did answer, though the reply was cut off at its limit. */
  readonly answered?: boolean | undefined;
  readonly costUsd: number;
  readonly calls?: number | undefined;
}

/** Which try a call is: the first, or the one more. */
export type Try = "first" | "again";

export interface AskReadable<A extends Answered, T> {
  /** The call; `again` is told which try it is, for the room it gives (three times the first's, when the first was cut). */
  readonly call: (attempt: Try, earlier: A | undefined) => Promise<A | undefined>;
  /** The reader, given the whole answer (a caller that reads what a cut-off reply had written does so here): undefined for an answer it refuses. */
  readonly read: (answer: A) => T | undefined;
  /**
   * What an answer is worth asking again for. By default a reply the reader refused, and one that was cut off: not a call that failed outright
   * (an outage, a timeout, a refusal before it left), which says nothing of the answer and is the caller's own to settle. `failed` makes a call that
   * gave nothing at all worth a second ask too (the page writer's rule).
   */
  readonly again?: "unreadable" | "failed";
  /** Told every answer as it comes, the first and the one more, to book its cost. */
  readonly booked?: (answer: A, attempt: Try) => void | Promise<void>;
  /** Whether the second try may be made (a day's room): asked only once the first was refused. */
  readonly may?: () => boolean | Promise<boolean>;
}

/** What `askReadable` came to. */
export interface Readable<A extends Answered, T> {
  /** The reading of the answer, undefined when neither try read. */
  readonly value: T | undefined;
  /**
   * The answer read; else the last one that gave something, however unreadable (a text, or a reply cut off), so a second try that fails outright does
   * not take the first's text away from a caller that can still use it; undefined when no call gave anything.
   */
  readonly answer: A | undefined;
  /** How many calls were made: one or two, never more. */
  readonly calls: number;
  /** Whether the first answer was refused: the share of these is the unreadable rate. */
  readonly refused: boolean;
}

/** Whether a call gave an answer at all, however unreadable: a text, or a reply cut off at its limit. */
function gaveAnswer(answer: Answered | undefined): boolean {
  return answer !== undefined && (answer.text !== undefined || answer.answered === true);
}

/**
 * Asks, reads, and when the answer is refused asks once more. At most two calls: this is the only place a refused answer is asked for again, so a step
 * can never loop.
 */
export async function askReadable<A extends Answered, T>(options: AskReadable<A, T>): Promise<Readable<A, T>> {
  const again = options.again ?? "unreadable";
  const first = await options.call("first", undefined);
  if (first !== undefined) {
    await options.booked?.(first, "first");
  }
  const one = first === undefined ? undefined : options.read(first);
  if (one !== undefined) {
    return { value: one, answer: first, calls: 1, refused: false };
  }
  const refused = gaveAnswer(first);
  if (!(refused || again === "failed") || (options.may !== undefined && !(await options.may()))) {
    return { value: undefined, answer: first, calls: 1, refused };
  }
  const second = await options.call("again", first);
  if (second !== undefined) {
    await options.booked?.(second, "again");
  }
  const two = second === undefined ? undefined : options.read(second);
  return { value: two, answer: two !== undefined || gaveAnswer(second) || !gaveAnswer(first) ? second : first, calls: 2, refused };
}
