// The check at `sylo note add` and a note edit's new words: is the note about the person's life, or about their Sylo's own working state (a saved login, a
// tool it used, a test it ran)? One small model call that sees the note's words and the person's last message, the same judgement the sweep makes with its
// `assistant` flag (`@sylo/loop/note-own-state` holds the question and the reading). A note it confirms is Sylo's own state is not kept, and the command says
// why in fixed words (`OWN_STATE_REFUSAL`) so the model learns what a note is for.
//
// - It fails open: no model, a call that fails or times out, or an answer that is odd keeps the note, because a note lost to a failed check is worse than one
//   the sweep and the nightly pass drop later.
// - The model's words go nowhere: the log holds the outcome and the cost, never a word of the note or the message.
import { fitsTheCall, ownStateRequest, readOwnStateAnswer } from "@sylo/loop/note-own-state";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import type { LabelModel } from "./note-labels.ts";

/** The longest the check waits: it is in the turn's path. */
export const OWN_STATE_CALL_MS = 8000;

/** Whether the note's words are about their Sylo's own working state, given the person's last message when the work is a turn of theirs. */
export type OwnStateJudge = (text: string, said: string | undefined) => Promise<boolean>;

function outcomeOf(own: boolean | undefined): "unread" | "own" | "life" {
  if (own === undefined) {
    return "unread";
  }
  return own ? "own" : "life";
}

/** The check as the store makes it: `model` is read when a note is checked, undefined where none is configured. */
export function ownStateJudge(model: () => LabelModel | undefined, log: Log = logEvent): OwnStateJudge {
  return async (text, said) => {
    const call = model();
    if (call === undefined) {
      log("memory.own_state", { outcome: "nomodel" });
      return false;
    }
    // A note the call would only see the start of is kept: a cut note is never judged to be Sylo's own state.
    if (!fitsTheCall(text)) {
      log("memory.own_state", { outcome: "long" });
      return false;
    }
    const request = ownStateRequest([{ n: 1, text }], said);
    const signal = AbortSignal.timeout(OWN_STATE_CALL_MS);
    try {
      const answer = await untilAborted(
        call({ system: request.system, user: request.user, schema: request.schema, maxTokens: request.maxTokens, signal }),
        signal,
      );
      const own = answer.text === undefined ? undefined : readOwnStateAnswer(answer.text, [1]).own.get(1);
      log("memory.own_state", { outcome: outcomeOf(own), cost_micro_usd: microUsd(answer.costUsd) });
      return own === true;
    } catch {
      log("memory.own_state", { outcome: "failed" });
      return false;
    }
  };
}

/** The own-state check as a context part: a note is never refused for being about Sylo's own state, so it gets none. The caller outside this file still passes `lab` and the judge. */
export function ownStateWhen(_lab?: boolean, _judge?: OwnStateJudge): { readonly ownState?: OwnStateJudge } {
  return {};
}
