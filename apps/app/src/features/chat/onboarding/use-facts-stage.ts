/**
 * The Import card's stage as it is drawn (./facts-stage): from the thread the card is in, which is there on the first draw, moved on by the marker
 * and the import's reading as they come, and never back from what this card showed last (./facts-latch).
 *
 *   const shown = useFactsStage(cardId, marker);   // { stage, source?, brought? }
 */
import type { OnboardingFrame } from "@sylo/protocol/client/frames";
import { useEffect, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { liveChat } from "../live-chat";
import { importReadings } from "../paste/paste-link";
import { useThread } from "../thread-scope";
import { useFactsLatch } from "./facts-latch";
import { type FactsShown, factsStage, forward, pasteSeen, type ReadingSeen, sameShown } from "./facts-stage";

const NO_READING = () => undefined;

export function useFactsStage(cardId: string | undefined, marker: OnboardingFrame | undefined): FactsShown {
  const seen = useThread(useShallow((s) => pasteSeen(s.items, cardId)));
  const source = seen.source;
  const reading = useSyncExternalStore(importReadings.subscribe, source === undefined ? NO_READING : () => importReadings.get(source));
  // the source's reading is asked for once if nothing has said it (its bubble asks too): what came of the import, and how many facts it kept
  useEffect(() => {
    if (source !== undefined) importReadings.want(source);
  }, [source]);
  const said: ReadingSeen | undefined =
    reading === undefined
      ? undefined
      : {
          state: reading.state,
          ...(reading.cut === undefined ? {} : { cut: reading.cut }),
          ...(reading.status === undefined ? {} : { phase: reading.status.phase }),
          ...(reading.status?.counts?.facts === undefined ? {} : { facts: reading.status.counts.facts }),
        };
  const stage = factsStage({ marker, seen, reading: said, takesSources: liveChat()?.chat.takesImports === true });
  const now: FactsShown = {
    stage,
    ...(source === undefined ? {} : { source }),
    ...(stage === "done" && said?.facts !== undefined ? { brought: said.facts } : {}),
  };
  const kept = useFactsLatch((s) => (cardId === undefined ? undefined : s.byCard[cardId]));
  const shown = forward(kept, now);
  useEffect(() => {
    // only a stage past the taps is worth keeping: a card before its paste draws the same from nothing
    if (cardId !== undefined && shown.stage !== "before" && !sameShown(kept, shown)) useFactsLatch.getState().keep(cardId, shown);
  }, [cardId, kept, shown]);
  return shown;
}
