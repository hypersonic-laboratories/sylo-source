// The calls behind `TurnsHost.standing` and `TurnsHost.doing`: one small call of the turn's own model (never the background model, which a
// sensitive fact must not reach, rule 372) that reads the reply a message turn ended on and says whether it promises to keep watching or check
// back, or, for a turn that ran no command, whether it says work is under way, or, for any turn, whether it tells of a change its commands do not show.
import { type ClaimedBatch, claimedRequest, readClaimed, readClaimedVerdict } from "@sylo/loop/claimed";
import { type OfferEndAsk, offerEndRequest, readOfferEnd } from "@sylo/loop/offer-end";
import { doingRequest, readDoing, readStanding, standingRequest } from "@sylo/loop/standing";
import type { LabelModel } from "./note-labels.ts";

/**
 * Whether `reply` promises something that only a routine does. A call that fails or is cut off, or an answer that is not exactly
 * `{"standing":true}`, is a no: the turn then ends as it would have.
 */
export async function askStanding(model: LabelModel, reply: string, signal?: AbortSignal, asked?: string): Promise<boolean> {
  const { system, user, maxTokens } = standingRequest(reply, asked);
  const answer = await model({ system, user, maxTokens, ...(signal === undefined ? {} : { signal }) });
  return answer.text !== undefined && readStanding(answer.text);
}

/**
 * Whether `reply`, which a turn that ran no command ended on, says work is under way that nothing then does. A call that fails or is cut off, or
 * an answer that is not exactly `{"doing":true}`, is a no: the turn then ends as it would have.
 */
export async function askDoing(model: LabelModel, reply: string, signal?: AbortSignal, running?: readonly string[]): Promise<boolean> {
  const { system, user, maxTokens } = doingRequest(reply, running);
  const answer = await model({ system, user, maxTokens, ...(signal === undefined ? {} : { signal }) });
  return answer.text !== undefined && readDoing(answer.text);
}

/**
 * Whether every question the end of a turn's closing reply holds is an optional offer (`offerEndRequest`). A call that fails or is cut off, or an answer that is not
 * exactly `{"optional":true}`, is a no: the reply then stands as the model wrote it.
 */
export async function askOfferEnd(model: LabelModel, ask: OfferEndAsk, signal?: AbortSignal): Promise<boolean> {
  const { system, user, maxTokens } = offerEndRequest(ask);
  const answer = await model({ system, user, maxTokens, ...(signal === undefined ? {} : { signal }) });
  return answer.text !== undefined && readOfferEnd(answer.text);
}

/**
 * Whether `reply` tells the person of a change that none of the turn's commands in `ledger` shows as done, or of a detail already in Personal Info that `kept` (what
 * Personal Info holds now) does not show. `batch`: the several messages a turn took at once, and the first lines the person was told; a reply that leaves one of them
 * without a line is a yes too. A call that fails or is cut off, or an answer
 * that is not exactly `{"unbacked":true}`, is a no: the turn then ends as it would have.
 */
export async function askClaimed(
  model: LabelModel,
  reply: string,
  ledger: readonly string[],
  signal?: AbortSignal,
  kept?: string,
  batch?: ClaimedBatch,
): Promise<boolean> {
  const { system, user, maxTokens } = claimedRequest(reply, ledger, kept, batch);
  const answer = await model({ system, user, maxTokens, ...(signal === undefined ? {} : { signal }) });
  return answer.text !== undefined && readClaimed(answer.text);
}

/**
 * What a task's closing reply is, read against its own commands and the acts of the request's other tasks (`others`, lab's `TaskWay.claimsAcrossTasks`): `denied` when it says
 * something was not done while the evidence shows it done, `unbacked` when it tells of a change nothing shows, `none` otherwise. One call; a call that fails or is cut off, or an
 * answer that is not exactly one of the two JSON objects, is `none`: the reply then stands as written.
 */
export async function askClaimedAcross(
  model: LabelModel,
  reply: string,
  ledger: readonly string[],
  others: readonly string[],
  signal?: AbortSignal,
): Promise<"denied" | "unbacked" | "none"> {
  const { system, user, maxTokens } = claimedRequest(reply, ledger, undefined, undefined, others);
  const answer = await model({ system, user, maxTokens, ...(signal === undefined ? {} : { signal }) });
  return answer.text === undefined ? "none" : readClaimedVerdict(answer.text);
}
