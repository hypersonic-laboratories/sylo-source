import type { RunPlace } from "@sylo/protocol/client/frames";

import { placeOfTask } from "../../../../core/browser/names";
import { type AssistantItem, useChat } from "../../store";
import { sessionTurn } from "../session";

/**
 * The browser a turn's task runs in, as its run said it (client protocol, rule 766); undefined while it has not. A card that words the browser (a hint, a line
 * under an amount) asks here and words it with `placeNamed`, so none of them names Sylo's own browser for a run that is not known to be in it.
 */
export function useTurnPlace(turn: AssistantItem): RunPlace | undefined {
  return useChat((s) => placeOfTask((sessionTurn(s.items, turn.id) ?? turn).browser ?? {}));
}
