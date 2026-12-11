/**
 * Whether Start is on for a full history, and what the card says when it is not. A history goes to your Sylo only as a history (never as the old
 * paste): where the connection is open and did not settle `history_import`, Start is off and says to update. Where there is no open connection to ask
 * yet ("unknown"), Start is as on as the rest of the screen says, and the import waits for the welcome.
 */
import { t } from "@lingui/core/macro";

import type { HistoryCap } from "./use-history-cap";

/** Under Start, for a Sylo that can't take a full history yet. */
export const heldNote = (): string => t`Update your Sylo to import a full history`;

export function startGate(canStart: boolean, cap: HistoryCap): { readonly disabled: boolean; readonly note?: string } {
  return cap === "no" ? { disabled: true, note: heldNote() } : { disabled: !canStart };
}
