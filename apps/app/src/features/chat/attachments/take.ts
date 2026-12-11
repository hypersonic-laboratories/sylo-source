/** What a pick, a paste or a drop comes to: staged on the composer, with what could not be added said once. */
import { t } from "@lingui/core/macro";
import { announce } from "@/design";

import { leftOutWords } from "./limits";
import { say } from "./notes";
import type { PickResult } from "./pick-types";
import { type AttachRoute, staging, useCanAttach } from "./state";

export const disabledWords = () => t`Attachments aren’t available right now`;

export function take(result: PickResult): void {
  if (result.problem === "denied") {
    say(t`Allow the camera for Sylo in Settings to take a photo.`);
    return;
  }
  if (result.problem === "unavailable") {
    say(t`Files can’t be chosen here.`);
    return;
  }
  if (result.picked.length === 0) return;
  const { added, dropped } = staging.add(result.picked);
  const left = leftOutWords(added, dropped, staging.getSnapshot().max);
  if (left !== undefined) say(left);
  else announce(added === 1 ? "Added 1" : `Added ${added}`);
}

/** Whether the composer can take attachments right now, and the words for why not: no chat to send to. A message on its way never stops the next one's. */
export function useCanTake(own?: AttachRoute): { can: boolean; why: string } {
  return { can: useCanAttach(own), why: disabledWords() };
}
