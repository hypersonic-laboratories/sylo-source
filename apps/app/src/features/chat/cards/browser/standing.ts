// Where a browser task stands, in the one word the Tasks tab's tiles carry (features/sylo/computers.ts `toneOf`). The chat draws no card for a browser: the live
// view is in the task's detail (features/background/BrowserPreview.tsx), and only what needs the person stays in the chat, as the "Your turn" card
// (./HandoffCard.tsx). Apart from any screen so each case is tested without one.

import type { ChatRequest, HandoffRequest } from "@/mock/cards/types";
import type { TileTone } from "../../../sylo/computers";
import type { AssistantItem } from "../../store";

/** "needs": waiting on the person (a hand-over, a sign-in, a payment, or an answer); "yours": they hold the browser; "working": your Sylo is at it. */
export type CardStanding = TileTone;

/** Where a task stands, or null once its browser has closed. */
export function standingOf(
  turn: Pick<AssistantItem, "requests" | "approval" | "decision"> & {
    browser?: Pick<NonNullable<AssistantItem["browser"]>, "control" | "closedAt" | "runState" | "queued">;
  },
): CardStanding | null {
  const b = turn.browser;
  if (b === undefined || b.closedAt) return null;
  if (b.control) return "yours";
  // in line for a browser, it waits for no one's hand; and a person who said Not now to its last ask has answered it: the run is only catching up with
  // the stop, so the tile never says "Needs you" over a task that no longer asks
  const turnedDown = turn.requests?.at(-1)?.answer?.outcome === "declined";
  return askedOf(turn) || (b.runState === "waiting" && b.queued !== true && !turnedDown) ? "needs" : "working";
}

// (a browser opened for the person asks nothing of them: it never makes the tile "Needs you", the row or the badge)
function askedOf(turn: Pick<AssistantItem, "requests" | "approval" | "decision">): boolean {
  return (turn.requests ?? []).some((r) => !r.answer && !isOpenedOffer(r.request)) || (turn.approval !== undefined && !turn.decision);
}

/**
 * The hand-over of a browser opened for the person (client protocol, rule 505): an offer of their own browser, open for them, not a step only they may
 * take. It is no card in the chat: the task's detail holds the browser, with Watch and Take control.
 */
export function isOpenedOffer(request: ChatRequest): request is HandoffRequest & { readonly opened: true } {
  return request.kind === "handoff" && request.opened === true;
}

/** The row's requests that the chat draws as cards: all but the offer of a browser opened for the person. */
export function requestCards<T extends { readonly request: ChatRequest }>(requests: readonly T[] | undefined): readonly T[] {
  return (requests ?? []).filter((each) => !isOpenedOffer(each.request));
}
