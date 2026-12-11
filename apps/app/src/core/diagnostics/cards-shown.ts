// Which cards reached a screen that draws them: the app's log says a card was shown once the hook its dock reads handed it over, so a card
// that came and never showed leaves a trace a tester can see.
import { useEffect } from "react";
import { appLog } from "./app-log.ts";

/** The cards already logged as shown: as many as the log holds, so a long session can't grow it. */
const MAX_SHOWN = 500;
const shown = new Set<string>();

/** Logs each of `cardIds` the first time a mounted screen gets it. */
export function useCardsShown(kind: "approval" | "routine", cardIds: readonly string[]): void {
  const key = cardIds.join(" ");
  useEffect(() => {
    for (const card of key.split(" ")) {
      if (card === "" || shown.has(card)) {
        continue;
      }
      shown.add(card);
      if (shown.size > MAX_SHOWN) {
        const oldest = shown.values().next().value;
        if (oldest !== undefined) {
          shown.delete(oldest);
        }
      }
      appLog.record("card.shown", { kind, card });
    }
  }, [kind, key]);
}
