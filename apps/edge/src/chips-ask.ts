// The call behind `TurnsHost.chips`: one small call of the turn's own model (never the background model, which a sensitive reply must not reach, rule 372) that
// reads what the person said, the reply a message turn ended on and what the Sylo can do for them, and picks the quick replies under it.
import { type Chip, chipsRequest, readChips } from "@sylo/loop/chips";
import type { LabelModel } from "./note-labels.ts";

/**
 * The buttons that fit `reply`. A call that fails or is cut off, or an answer that is not exactly the one shape, gives none: the reply then stands as it is.
 * Whatever the model returns passes `readChips` first, so a button can only offer an ability this person has, an app they connected or a plain follow-up.
 */
export async function askChips(
  model: LabelModel,
  reply: string,
  asked: string | undefined,
  apps: readonly string[],
  cards: readonly string[],
  copyable = false,
  signal?: AbortSignal,
): Promise<readonly Chip[]> {
  const { system, user, maxTokens } = chipsRequest(reply, asked, apps, cards, copyable);
  const answer = await model({ system, user, maxTokens, ...(signal === undefined ? {} : { signal }) });
  return answer.text === undefined ? [] : readChips(answer.text, reply, apps, copyable);
}
