// The decision a task start makes about the browser the person asked for (the commands spec, rule 140), in one pure function: the loop's start and
// the live eval (tools/eval/honor-browser.live.ts) both call it, so what the eval measures is what the start does.
import { CommandError } from "@sylo/cli/command";

/** The words of a refusal for a start that names no browser, in the turn that was refused their Chrome. */
export const THEIR_CHROME_MESSAGE = "Their Chrome can't take this now, so a start that names no browser does not go to Sylo's own: name --in cloud for that.";

/**
 * The one rule for a Chrome that is not connected, said in the same words by the start (a no-place start in a refused turn), the edge's `not_connected`
 * refusal and a task whose Chrome went mid-task, so they can never disagree: an errand the person tied to their Chrome (or to a card of their Vault)
 * waits and the reply asks; an errand they named no browser for goes on in Sylo's own browser, said in one line.
 */
export const THEIR_CHROME_HINT =
  "Only if they said my Chrome, my browser, my own or a computer of theirs, or the work pays or uses a card from their Vault: tell them in one line their Chrome isn't connected (the Sylo extension in Chrome reconnects it), ask whether to wait or use Sylo's own browser, and never switch on your own. Otherwise (the browser, your computer) go on with --in cloud and say in one line that their Chrome isn't connected, so you used Sylo's own.";

/**
 * The lab mode's rule for a Chrome that is not connected (the commands spec, rule 268): it holds nothing and asks nothing. The work goes on in your own browser, and one line says so.
 * Lab reads no word of the person's to decide a hold; the hint above is the default mode's.
 */
export const THEIR_CHROME_LAB_HINT =
  "Go on with --in cloud, and say in one short line that their Chrome isn't connected, so you used Sylo's own browser. Never ask whether to wait.";

/** What a task held in their Chrome is told when it reaches for Sylo's own browser: it waits for the person's own message (rule 140). */
export const HELD_IN_CHROME_HINT =
  "Tell them in one line that their Chrome isn't connected to Sylo (opening the Sylo extension in Chrome reconnects it), ask whether to wait for it or to use Sylo's own browser, and end your reply. Go on in Sylo's own browser only after they say so in a message of their own.";

/**
 * Why a start may not happen, or undefined when it may. A start asked for in their Chrome that their Chrome can't take (`chrome.refused`, as
 * the host answers it) is refused with that answer: it never starts in another browser on its own. Then, in the same turn (`refusedThisTurn`), any other
 * start of a browser task is refused too, as the person asked for their Chrome and has not yet said otherwise; the next message is a new turn, so their
 * "use yours" works. A start that asked for no browser of theirs, in a turn that was not refused, goes as it always did.
 *
 * The refused turn bars only a start that names no browser (`--browser` or `--open` alone): that is the drift #2157 stopped. A start that names Sylo's
 * own (`--in cloud`) is the model saying the person did not tie the errand to their Chrome (the hint it was given says to), so it goes.
 */
export function startRefusal(start: {
  /** The start opens a browser (`--browser` or `--open`). */
  readonly browser: boolean;
  /** Present when the start asked for their Chrome (`--in chrome` or a browser's name): the host's answer, undefined when their Chrome can take it. */
  readonly chrome: { readonly refused: CommandError | undefined } | undefined;
  /** Where the start said it works: `chrome` for theirs, `cloud` for Sylo's own, undefined when it named none. */
  readonly place?: "chrome" | "cloud" | undefined;
  /** An earlier start in this turn was refused for their Chrome. */
  readonly refusedThisTurn: boolean;
}): CommandError | undefined {
  if (start.chrome !== undefined) {
    return start.chrome.refused;
  }
  if (start.browser && start.refusedThisTurn && start.place !== "cloud") {
    return new CommandError({ code: "not_allowed", message: THEIR_CHROME_MESSAGE, hint: THEIR_CHROME_HINT });
  }
  return undefined;
}
