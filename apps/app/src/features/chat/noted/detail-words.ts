/**
 * Every word a details receipt shows or says aloud (./detail-receipts), worked out from plain data: "Saved to Personal Info · Address", and the one
 * thing it can do, open the detail in Personal Info. Nothing takes it back from here: the detail is edited or deleted in Personal Info. Pure, and read
 * whole by its tests.
 */

import { t } from "@lingui/core/macro";
import type { DetailReceiptRow } from "./detail-receipts";
import type { ReceiptView } from "./receipt";

function typeWords(type: DetailReceiptRow["type"]): string {
  switch (type) {
    case "email":
      return t`Email`;
    case "phone":
      return t`Phone`;
    case "address":
      return t`Address`;
    case "name":
      return t`Name`;
    case "birthday":
      return t`Birthday`;
    case "id":
      return t`ID`;
    case "other":
      return t`Detail`;
  }
}

/** What the receipt is about: the type, or for an id what the list called it ("Passport"). */
export function detailKind(receipt: Pick<DetailReceiptRow, "type" | "label">): string {
  return receipt.label ?? typeWords(receipt.type);
}

/** What happened, in a few words. */
export function detailReceiptTitle(receipt: Pick<DetailReceiptRow, "change" | "type" | "label" | "who">): string {
  const what = detailKind(receipt);
  // a detail of someone they book for says whose: "Saved to Personal Info for Mia · Passport"
  const info = receipt.who === undefined ? t`Personal Info` : t`Personal Info for ${{ who: receipt.who }}`;
  switch (receipt.change) {
    case "kept":
      return t`Saved to ${info} · ${what}`;
    case "same":
      return t`Already in ${info} · ${what}`;
    default:
      return t`Removed from ${info} · ${what}`;
  }
}

/** What the capsule draws. A removed detail is gone, so its card is quiet and opens nothing; any other opens the detail when pressed. */
export function detailReceiptView(receipt: DetailReceiptRow): ReceiptView {
  const title = detailReceiptTitle(receipt);
  const removed = receipt.change === "removed";
  return {
    mark: removed ? "minus" : "plus",
    quiet: removed || receipt.change === "same",
    title,
    acts: [],
    ...(removed ? {} : { opens: { hint: t`Opens it in Personal Info` } }),
    label: t`${title}.`,
    reading: [receipt.change, receipt.type, receipt.label ?? "", receipt.who ?? ""].join("|"),
  };
}
