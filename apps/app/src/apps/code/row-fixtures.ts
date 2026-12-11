// Rows for tests that build `Sent` by hand: where they go and the state they are in (./send-row.ts).
import type { Sent } from "./model";
import type { RowState, RowTo } from "./send-row";

export const TO: RowTo = { host: "h1", run: "r0123456789abcdef" };
export const DELIVERED: RowState = { kind: "delivered" };
export const NOT_SENT: RowState = { kind: "not_sent" };
export const SENDING: RowState = { kind: "sending", key: "k", at: 0 };

/** A delivered row, as the thread folds it. */
export const sentRow = (id: string, text: string, after = 0, extra: Partial<Sent> = {}): Sent => ({ id, text, after, to: TO, state: DELIVERED, ...extra });
