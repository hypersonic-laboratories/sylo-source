/**
 * The chat's light arbiter, one per viewport. Two things can carry a moving Sylo Light
 * here: the needs-you beam on whatever waits on you (a pending approval, a request card, a draft
 * that goes out only with your yes), and the comet on Sylo's unchosen pick. Priority: needs-you >
 * pick, ties to the newest, and only what is on screen can own it (an approval scrolled away never
 * freezes a pick you can see). Sylo working lights nothing: the composer stays as it is at rest, so
 * you can always add more (the ledger and the header's status line show the work).
 * Every other light renders still at rest strength, so state is never lost.
 */
import { createContext, use } from "react";

import { type ChatItem, openAsks } from "./store";

/** `card`: within the owning turn, the newest open ask (one reply can wait on two things). */
export type LightOwner = { kind: "approval" | "pick" | null; id?: string; card?: string };

export function pickLightOwner(items: ChatItem[], visibleIds: readonly string[] | null): LightOwner {
  const visible = (id: string) => visibleIds === null || visibleIds.includes(id);
  let pick: string | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "assistant" || !visible(it.id)) continue;
    const asks = openAsks(it);
    if (asks.length) return { kind: "approval", id: it.id, card: asks[asks.length - 1].id };
    if (!pick && it.cards?.length && !it.chosenCardId) pick = it.id;
  }
  if (pick) return { kind: "pick", id: pick };
  return { kind: null };
}

export const LightOwnerContext = createContext<LightOwner>({ kind: null });

/** True when this light (kind + turn id, + the card's own id for an ask) is the one allowed to move. */
export function useOwnsLight(kind: LightOwner["kind"], id?: string, card?: string): boolean {
  const owner = use(LightOwnerContext);
  return owner.kind === kind && (id === undefined || owner.id === id) && (card === undefined || owner.card === undefined || owner.card === card);
}
