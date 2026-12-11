/**
 * Props every request and artifact card takes (cards/TurnCards dispatches by kind). A card reads
 * its own entry; it answers through the store (`answer`, `settle`), never by sending a message.
 */
import { isScreenReaderOn } from "@/design/useReducedMotion";
import type { ArtifactState, ChatArtifact, ChatRequest, RequestAnswer } from "@/mock/cards/types";

import type { AssistantItem } from "../store";

export type RequestCardProps<R extends ChatRequest = ChatRequest> = {
  turn: AssistantItem;
  request: R;
  /** When it arrived (ms epoch): younger than ~2.5 s, it Appears; older (seeded, scrolled back) just sits. */
  at: number;
  answer?: RequestAnswer;
  name: string;
};

export type ArtifactCardProps<A extends ChatArtifact = ChatArtifact> = {
  turn: AssistantItem;
  artifact: A;
  at: number;
  state?: ArtifactState;
  name: string;
};

/** A card younger than this Appears; older ones are already there. */
export const FRESH_CARD = 2500;

/**
 * How long a change can be taken back (6 s, 30 s while VoiceOver or TalkBack runs).
 * A card that settles with Undo passes `undoUntil: Date.now() + undoWindowMs()`.
 */
export function undoWindowMs(): number {
  return undoWindowFor(isScreenReaderOn());
}

/** The window for a screen reader that runs or does not (the Toast's own lives, ui/Toast.tsx). */
export function undoWindowFor(screenReader: boolean): number {
  return screenReader ? 30000 : 6000;
}
