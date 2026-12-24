/**
 * What a screen reader hears of an act on a card once it came to something: fixed words, never the card's. iOS reads no live region, so without this a VoiceOver user
 * pressed a button and heard nothing (core/platform/announce.ts).
 */
import type { CardAct } from "@/core/people/requests-client";
import { announce } from "@/design";
import { type RequestDeck, waitsForYou } from "./request-deck";
import { actProblem, doneWords } from "./request-words";

/** Carries out `act` on the card and says how it went. True once the server took it. */
export async function pressAct(deck: Pick<RequestDeck, "acts" | "state">, id: string, act: CardAct): Promise<boolean> {
  if (await deck.acts.getState().act(id, act)) {
    announce(doneWords(act.act));
    return true;
  }
  const doing = deck.acts.getState().doing.get(id);
  // a reply whose card ended meanwhile is told of by the card, with the words that were typed (RequestCard `Unsent`)
  const told = act.act === "reply" && !waitsForYou(deck.state.getState().cards.get(id), Date.now());
  if (doing?.problem !== undefined && doing.busy === undefined && !told) {
    announce(actProblem(doing.problem, act.act, undefined), { assertive: true, shownIn: "live-region" });
  }
  return false;
}
