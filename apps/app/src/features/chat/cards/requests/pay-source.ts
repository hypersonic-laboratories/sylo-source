/**
 * Where the payment cards get what they offer, and where their answers go: the sample chat's own (its cards, its answers through the chat's
 * store), or, for a real browser task's payment request, the card store's core (core/vault/pay-core.ts), which takes the code straight into the
 * crypto core, asks Face ID and approves that one payment. Never a card number in either's state, and the code only in the field that
 * typed it until the press that hands it over (the pay sheet's, cards/requests/PaySheet.tsx).
 *
 *   const source = usePaySource(turn, request, !answer);      // a card in the chat: the sample's, or a real payment's
 *   const source = useLivePaySource(requestId);               // the pay sheet's: a real payment by its request
 *   source.cards        // the cards it may pay with: brand, last four, expiry, nickname
 *   source.pick(id)     // the choice among two or more cards, kept as an id alone
 *   source.approve(code, cardId) · source.decline()
 */
import { t } from "@lingui/core/macro";

import type { RunPlace } from "@sylo/protocol/client/frames";
import { useEffect, useMemo, useState } from "react";
import type { PayCard } from "@/core/vault/pay-core";
import { usePayCard } from "@/core/vault/use-cards";
import { vaultCardOf } from "@/features/vault/card-view";
import type { CardRequest, CvcRequest, VaultCard } from "@/mock/cards/types";
import { useSession } from "@/session/session";
import { placeOfTask } from "../../../../core/browser/names";
import { declineAsk } from "../../browser/live/live";
import { usePayPicks } from "../../browser/live/pays";
import { useBrowserTask } from "../../browser/live/use-task";
import { type AssistantItem, useChat } from "../../store";
import { payNoCheck } from "./device-words";
import { repeatLine } from "./pay-sheet";

/** Where the card stands: waiting for you, or busy (Face ID up, the approval on its way, the payment being made). */
export type PayPhase = "waiting" | "busy";

/** Why the picker offers no card though you may hold some: the card's own words for each (WITHHELD in CardPickerCard). */
export type PayWithheld = Exclude<PayCard["withheld"], undefined>;

export type PaySource = {
  cards: VaultCard[];
  withheld?: PayWithheld;
  phase: PayPhase;
  /** The amount is the total the checkout shows, as the browser read it: the shop charges the card later, and no device checks how much. */
  checkout?: true;
  /** The browser the purchase is in, as its run said it (rule 766): the line under an amount names it, never Sylo's own browser for a run not known to be in it. */
  place?: RunPlace;
  /** The checkout asked for the card once more, for the same order: a payment of its own, with its own code. */
  again?: true;
  /** The person paid for this purchase already, or sent their card for it: this is a second payment, and when the first was (pay-sheet.ts `repeatLine`). */
  repeat?: string;
  /** The Chrome the purchase is in is disconnected: Pay waits, and the request ends by itself if it does not come back (client protocol, rule 1001). */
  away?: true;
  /** What went wrong with the last tap, in the card's words. */
  problem?: string;
  pick(cardId: string): void;
  approve(code: string, cardId: string): void;
  decline(): void;
};

/** What a dev state can put on a waiting sample card that only a real one shows (features/chat/dev/requests). */
type SampleDev = Partial<Pick<PaySource, "withheld" | "problem" | "phase" | "checkout" | "again" | "away" | "repeat">>;

/** Dev only: show the waiting sample card as a real one can stand (Face ID up, no card offered and why, a tap that failed, the checkout's total). */
export const paySourceDev = { set: (_dev: SampleDev) => {} };

export const INFO_GLYPH = { ios: "info.circle", android: "info", web: "info" } as const;

export { checkoutLine } from "./checkout-line";

export const AGAIN_LINE = () => t`The checkout asked for your card once more, for this same order.`;

export function usePaySource(turn: AssistantItem, request: CardRequest | CvcRequest, waiting: boolean): PaySource {
  const sample = useSampleSource(turn, request, waiting);
  const live = useLivePaySource(request.id);
  return request.live ? live : sample;
}

function useSampleSource(turn: AssistantItem, request: CardRequest | CvcRequest, waiting: boolean): PaySource {
  const [dev, setDev] = useState<SampleDev>({});
  useEffect(() => {
    // only the card still waiting takes the dev hand: an answered one is its receipt
    if (!__DEV__ || request.live || !waiting) return;
    paySourceDev.set = setDev;
    return () => {
      // a picker answered in the same commit its code card arrives in lets go after the code card took the hand
      if (paySourceDev.set === setDev) paySourceDev.set = () => {};
    };
  }, [request.live, waiting]);
  const answer = (outcome: "done" | "declined", picked?: string[]) => useChat.getState().answer(turn.id, request.id, outcome, picked);
  return {
    ...dev,
    ...(placeOfTask(turn.browser ?? {}) === undefined ? {} : { place: placeOfTask(turn.browser ?? {}) as RunPlace }),
    cards: request.kind === "card" && !dev.withheld ? request.cards : [],
    phase: dev.phase ?? "waiting",
    pick: (cardId) => answer("done", [cardId]),
    approve: () => answer("done"),
    decline: () => answer("declined"),
  };
}

const problems = (): Record<NonNullable<PayCard["problem"]>, string | undefined> => ({
  // you closed the check yourself: nothing to say
  cancelled: undefined,
  // said by payNoCheck, which names this device
  no_check: undefined,
  code: t`Type the 3 or 4 digits on the back of your card.`,
  gone: t`That card isn’t in your Vault anymore.`,
  expired: t`This payment ran out.`,
  closed: t`This payment isn’t waiting anymore.`,
  stopped: t`Paying is stopped. Turn off Stop paying in your Wallet to pay.`,
  refused: t`That didn’t go through. Type the code again to pay.`,
  unavailable: t`That couldn’t be sent. Try again, or pay yourself.`,
});

const BUSY: ReadonlySet<PayCard["phase"]> = new Set(["checking", "sent", "approved", "paying"]);

/** A real browser task's payment, as the card store's core holds it. */
export function useLivePaySource(requestId: string): PaySource {
  const core = useSession((s) => s.pays);
  const card = usePayCard(core, requestId);
  const place = placeOfTask(useBrowserTask(card?.runId) ?? {});
  return useMemo((): PaySource => {
    const problem = card?.problem === undefined ? undefined : card.problem === "no_check" ? payNoCheck() : problems()[card.problem];
    const repeat = card === undefined ? undefined : repeatLine(card);
    return {
      cards: (card?.cards ?? []).flatMap((each) => {
        const view = vaultCardOf(each);
        return view ? [view] : [];
      }),
      ...(card?.withheld === undefined ? {} : { withheld: card.withheld }),
      ...(place === undefined ? {} : { place }),
      ...(card?.amountFrom === "page" ? { checkout: true as const } : {}),
      ...(card?.follows === undefined ? {} : { again: true as const }),
      ...(card?.link === "away" ? { away: true as const } : {}),
      ...(repeat === undefined ? {} : { repeat }),
      phase: card !== undefined && BUSY.has(card.phase) ? "busy" : "waiting",
      ...(problem === undefined ? {} : { problem }),
      pick: (cardId) => usePayPicks.setState({ [requestId]: cardId }),
      approve: (code, cardId) => void core?.approve(requestId, cardId, code),
      decline: () => {
        // "Not now" ends the task's wait, as on every card a task waits on (browser/live/live.ts)
        if (core?.decline(requestId) === true && card !== undefined) declineAsk(card.runId, undefined, true);
      },
    };
  }, [card, core, place, requestId]);
}
