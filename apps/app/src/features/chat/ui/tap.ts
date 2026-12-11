/**
 * What a tap on a choice does, apart from drawing: a choice that is not open does nothing, a send spends its block (the first send wins,
 * rule 273), and anything else runs. A pick (./UiPicks) and an option share it, so a second tap on a card sends nothing.
 */
import { spends, type Tap } from "./blocks";
import { spend } from "./state";
import type { Choice, ChoiceState } from "./UiChoices";

/** Whether the tap ran. `run` is what a tap does (./act `runTap`). */
export function tapOnce(blockKey: string, choice: Choice, state: ChoiceState, run: (tap: Tap) => void): boolean {
  if (state !== "open") return false;
  if (spends(choice.tap) && !spend(blockKey, choice.key)) return false;
  run(choice.tap);
  return true;
}

/**
 * A choice's state in its block: open until one is sent; then the one sent is chosen and every other that would also send is passed over
 * (faded, answering nothing), while one that sends nothing (a link, a page) stays as it was. What isn't on this device is always unavailable.
 */
export function choiceState(spentBy: string | undefined, choice: Choice): ChoiceState {
  if (spentBy !== undefined)
    return spentBy === choice.key ? "chosen" : spends(choice.tap) ? "passed" : choice.tap.kind === "unavailable" ? "unavailable" : "open";
  return choice.tap.kind === "unavailable" ? "unavailable" : "open";
}
