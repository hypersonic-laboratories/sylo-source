/**
 * The turn showing the session `turnId` belongs to (re-renders when that session moves on). A browser task that is no row of the open chat (it
 * began in another chat or thread) has its row built from what this device saw of it, so its detail and its full view still have a browser.
 */
import { useMemo } from "react";

import { useRuns } from "../../things/run-link";
import { type AssistantItem, useChat } from "../store";
import { runOfRow, standaloneRow } from "./live/items";
import { useBrowserTask } from "./live/use-task";
import { sessionTurn } from "./session";

export function useSessionTurn(turnId: string | undefined): AssistantItem | undefined {
  const inChat = useChat((s) => sessionTurn(s.items, turnId));
  const seen = useBrowserTask(inChat === undefined ? runOfRow(turnId) : undefined);
  const book = useRuns((s) => s.book);
  return useMemo(() => inChat ?? (seen === undefined ? undefined : standaloneRow(seen, book)), [inChat, seen, book]);
}
