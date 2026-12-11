// The mark a thread is summarised at, from the model that reads it (`compactMark`, `@sylo/loop/work-history`): Sylo's own models hold the full
// mark, a model on the person's computer holds half of what the room they chose leaves after a reply, the prompt and core memory, and a person's
// own cloud key keeps the mark every model held before it was raised, since the edge does not know that key's window.
import { compactMark } from "@sylo/loop/work-history";
import type { OwnModel } from "./config.ts";

/** The estimated tokens of history since the summary past which a conversation is summarised, for the person's own model (none: Sylo's own). */
export function compactAtOf(own: Pick<OwnModel, "local"> | undefined): number {
  if (own === undefined) {
    return compactMark();
  }
  return compactMark(own.local === undefined ? "key" : { local: own.local.context });
}

/** The room of the person's own model where it is known and small enough to bound each call by (a model on their computer); none for Sylo's models and a cloud key. */
export function roomOf(own: Pick<OwnModel, "local"> | undefined): number | undefined {
  return own?.local?.context;
}
