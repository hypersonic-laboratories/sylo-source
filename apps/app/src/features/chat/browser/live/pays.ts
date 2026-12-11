/**
 * Payment requests on a real browser task's row (core/vault/pay-core.ts): each one shown as a single payment card, in place of the "Your turn"
 * hand-over it came with (the task hands over as it asks), from when this device first heard it. The person decides on the pay sheet
 * (features/chat/cards/requests/PaySheet.tsx); the words are the core's and the sheet's. Nothing here holds a card's number or its code.
 *
 *   const placed = taskPays.place(cards, tasks, picks);   // after each change of any
 *   placed.on("run-1")                                   // { cards: [{ card, at, picked }], replaced: Set(["handover-run-1-2"]) }
 */

import { create } from "zustand";
import { forgetLastFrame } from "@/core/browser/last-frames";
import type { BrowserTask } from "@/core/browser/tasks";

import type { PayCard } from "@/core/vault/pay-core";
// relative: the app's tests run this without the bundler's `@/` paths
import { markPayRun } from "../../../sylo/pay-runs";
import { useTaskStills } from "../../../sylo/taskStills";
import { useTaskThumbs } from "../../../sylo/taskThumbs";

/** The card the person chose on the pay sheet for each real payment request that offers two or more, in memory alone: its id only, never a number. */
export const usePayPicks = create<Record<string, string>>()(() => ({}));

/** A payment card, when this device first heard its request, and the card the person picked for it here. */
export interface PlacedPay {
  readonly card: PayCard;
  readonly at: number;
  readonly picked?: string;
  /** The cards it last offered: kept once it moves on and offers none, so its receipts still name the card picked. */
  readonly offered: PayCard["cards"];
}

/** A task's payment cards, and the hand-overs they stand in for. */
export interface TaskPays {
  readonly cards: readonly PlacedPay[];
  readonly replaced: ReadonlySet<string>;
}

const NONE: TaskPays = Object.freeze({ cards: [], replaced: new Set<string>() });

export interface PlacedPays {
  on(runId: string): TaskPays;
}

/** Keeps, for each request, when it was first heard and the hand-over it stands in for: the task's latest ask still open then. */
export function payPlacer(now: () => number = Date.now) {
  const seen = new Map<string, { readonly at: number; readonly ask?: string }>();
  const offered = new Map<string, PayCard["cards"]>();
  return {
    place(cards: readonly PayCard[], tasks: readonly BrowserTask[], picks: Readonly<Record<string, string>>): PlacedPays {
      const byRun = new Map<string, { cards: PlacedPay[]; replaced: Set<string> }>();
      const live = new Set<string>();
      for (const card of cards) {
        live.add(card.requestId);
        // the run's page may show what is typed into the card form: no picture of it is held from here on, and none held now goes (thumb, still, kept frame)
        if (markPayRun(card.runId)) {
          useTaskThumbs.getState().drop(card.runId);
          useTaskStills.getState().forget(card.runId);
          forgetLastFrame(card.runId);
        }
        let first = seen.get(card.requestId);
        if (first === undefined) {
          const ask = tasks.find((task) => task.runId === card.runId)?.asks.findLast((each) => each.answer === undefined)?.id;
          first = { at: now(), ...(ask === undefined ? {} : { ask }) };
          seen.set(card.requestId, first);
        }
        const run = byRun.get(card.runId) ?? { cards: [], replaced: new Set<string>() };
        const picked = card.picked ?? picks[card.requestId];
        if (card.cards.length > 0) offered.set(card.requestId, card.cards);
        run.cards.push({ card, at: first.at, offered: offered.get(card.requestId) ?? [], ...(picked === undefined ? {} : { picked }) });
        if (first.ask !== undefined) run.replaced.add(first.ask);
        byRun.set(card.runId, run);
      }
      // a card the core let go of is forgotten here too
      for (const requestId of [...seen.keys()]) {
        if (!live.has(requestId)) {
          seen.delete(requestId);
          offered.delete(requestId);
        }
      }
      return { on: (runId) => byRun.get(runId) ?? NONE };
    },
  };
}

export const NO_PAYS: PlacedPays = { on: () => NONE };
