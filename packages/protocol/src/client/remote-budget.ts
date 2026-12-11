/**
 * How long each hop of a Remote request waits, in one place (client protocol, rule 844). A request is a device's frame, your Sylo's call to the person's
 * computer, and the computer's answer; each hop gives up after the one below it, so every give-up is an answer someone upstream reads, never silence:
 *
 *   computer's budget for the call   (device-host `callBudgetMs`: 45 s for a read, counted from the moment the computer gets it)
 *   >  CALL_MS                       your Sylo waits this long for the computer once the call has gone out, then cancels it and answers `budget`
 *   +  LINE_WAIT_MS                  and this long at most for the call's turn in the computer's line (one call runs at a time), then answers `busy`
 *   <  ASK_WAIT_MS                   the device waits this long for either answer, and only then calls it `no_answer`
 *
 * So a slow computer ends as `busy` or `budget` within `LINE_WAIT_MS + CALL_MS`, and `no_answer` is left to a connection that went (it settles at once when
 * the socket closes) or a frame that no Sylo answered. A device shows none of these as a failure on first sight: see `MISSES_BEFORE_NOTE`.
 */

/** The longest a call waits for its turn in the computer's line before your Sylo answers `busy`. */
export const REMOTE_LINE_WAIT_MS = 8000;
/** The longest your Sylo waits for the computer once a call has gone out, before it cancels the call and answers `budget`. Below every computer budget of a call a device makes. */
export const REMOTE_CALL_MS = 25_000;
/** A device's wait for an answer: above the two your Sylo keeps, so the answer your Sylo gives (`busy`, `budget`) is the one it reads. */
export const REMOTE_ASK_WAIT_MS = REMOTE_LINE_WAIT_MS + REMOTE_CALL_MS + 2000;

/** The codes of a read that came to nothing for now: asking again may bring the lines. Any other refusal is the computer's or your Sylo's definite word. */
export const REMOTE_TRANSIENT_CODES: ReadonlySet<string> = new Set(["no_answer", "failed", "budget", "unexpected", "busy"]);

/** A device says a session could not be read after this many misses in a row, or once the first of them is this old, and not before. */
export const MISSES_BEFORE_NOTE = 3;
export const MISS_NOTE_AFTER_MS = 30_000;
