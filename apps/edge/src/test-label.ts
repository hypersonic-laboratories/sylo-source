// For tests whose pretend label model answers a filing, an import's lines or a sweep: a message turn also asks the turn's model one small question
// about its own reply (`standing-ask.ts`), which such a model must leave unanswered, as it would any call it has no answer for.
import { STANDING_INSTRUCTION } from "@sylo/loop/standing";
import type { LabelModel } from "./note-labels.ts";

export function apart(model: LabelModel | undefined): LabelModel | undefined {
  return model === undefined ? undefined : (request) => (request.system === STANDING_INSTRUCTION ? Promise.resolve({ costUsd: 0 }) : model(request));
}
