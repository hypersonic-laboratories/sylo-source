// Approval cards for a screen to draw: `useApprovalCards` gives the cards waiting for the person (what your Sylo asks to do, written on this
// device from the action object, the account it acts through, every detail) and what became of the latest, with Approve and Not now. The
// designed card that shows them is the app's (features/chat/approval).
import { useSyncExternalStore } from "react";
import { useCardsShown } from "../diagnostics/cards-shown.ts";
import type { ApprovalReceipt, ApprovalView, ChatStore } from "./store.ts";

export interface ApprovalCardsState {
  /** The cards waiting for the person, oldest first. */
  readonly approvals: readonly ApprovalView[];
  /** What became of the latest cards this device saw open, newest last. */
  readonly receipts: readonly ApprovalReceipt[];
  /** Signs an approval with this device's presence key and sends it, for the card as its view showed it (`reading`): nothing otherwise. */
  approve(cardId: string, reading: string | undefined): void;
  /** Says no: nothing runs under the card. */
  decline(cardId: string): void;
}

const NONE: ApprovalCardsState = { approvals: [], receipts: [], approve: () => undefined, decline: () => undefined };
const NO_STORE = (): (() => void) => () => undefined;

/** The approval cards of the chat with your Sylo, re-rendered when they change; none while there's no chat. */
export function useApprovalCards(store: ChatStore | undefined): ApprovalCardsState {
  const approvals = useSyncExternalStore(store?.subscribe ?? NO_STORE, () => store?.getSnapshot().approvals ?? NONE.approvals);
  const receipts = useSyncExternalStore(store?.subscribe ?? NO_STORE, () => store?.getSnapshot().approvalReceipts ?? NONE.receipts);
  useCardsShown(
    "approval",
    approvals.map((approval) => approval.cardId),
  );
  if (store === undefined) {
    return NONE;
  }
  return { approvals, receipts, approve: (cardId, reading) => store.approve(cardId, reading), decline: (cardId) => store.decline(cardId) };
}
