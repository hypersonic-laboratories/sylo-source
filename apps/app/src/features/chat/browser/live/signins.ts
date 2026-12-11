/**
 * Sign-in requests on a real browser task's row (core/vault/signin-core.ts): each one shown as the sign-in card in place of the "Your turn"
 * hand-over it came with (the task hands over as it asks), from when this device first heard it. The card's words and what it does are the
 * core's and the card's; nothing here holds a password, a username or a saved site.
 *
 *   const placed = taskSignins.place(cards, tasks);   // after each change of either
 *   placed.on("run-1")                                // { cards: [{ card, at }], replaced: Set(["handover-run-1-2"]) }
 */
import type { BrowserTask } from "@/core/browser/tasks";
import type { SigninCard } from "@/core/vault/signin-core";

/** A sign-in card, and when this device first heard its request. */
export interface PlacedSignin {
  readonly card: SigninCard;
  readonly at: number;
}

/** A task's sign-in cards, and the hand-overs they stand in for. */
export interface TaskSignins {
  readonly cards: readonly PlacedSignin[];
  readonly replaced: ReadonlySet<string>;
}

const NONE: TaskSignins = Object.freeze({ cards: [], replaced: new Set<string>() });

/** What a card on a task's row needs to know of the sign-ins, as one place call left them. */
export interface PlacedSignins {
  on(runId: string): TaskSignins;
}

/**
 * Keeps, for each card, when it was first heard and the hand-over it stands in for: the task's latest ask still open then. A card is a run's sign-in (`cardId`), which
 * newer requests of the run replace in place (core/vault/signin-core.ts): it keeps its time, its place in the chat and its hand-over, however many requests it has been.
 */
export function signinPlacer(now: () => number = Date.now) {
  const seen = new Map<string, { readonly at: number; readonly ask?: string }>();
  return {
    place(cards: readonly SigninCard[], tasks: readonly BrowserTask[]): PlacedSignins {
      const byRun = new Map<string, { cards: PlacedSignin[]; replaced: Set<string> }>();
      const live = new Set<string>();
      for (const card of cards) {
        live.add(card.cardId);
        // A card the last sync did not name is hidden, not ended: it comes back when the request is heard again (client protocol, rule 596).
        if (card.phase === "gone") continue;
        let first = seen.get(card.cardId);
        if (first === undefined) {
          const ask = tasks.find((task) => task.runId === card.runId)?.asks.findLast((each) => each.answer === undefined)?.id;
          first = { at: now(), ...(ask === undefined ? {} : { ask }) };
          seen.set(card.cardId, first);
        }
        const run = byRun.get(card.runId) ?? { cards: [], replaced: new Set<string>() };
        run.cards.push({ card, at: first.at });
        if (first.ask !== undefined) run.replaced.add(first.ask);
        byRun.set(card.runId, run);
      }
      // a card the core let go of is forgotten here too
      for (const cardId of [...seen.keys()]) if (!live.has(cardId)) seen.delete(cardId);
      return { on: (runId) => byRun.get(runId) ?? NONE };
    },
  };
}

export const NO_SIGNINS: PlacedSignins = { on: () => NONE };
