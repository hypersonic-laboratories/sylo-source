/**
 * Every word a page receipt shows or says aloud (./page-receipts), worked out from plain data: what your Sylo did to the page, what of the
 * person's words held, what became of it since, and its two actions, Open and Remove this article. Nothing takes a change back: no old
 * words are kept (client protocol, rule 202). Pure, and read whole by its tests.
 */
import { plural, t } from "@lingui/core/macro";
import type { PageReceipt } from "./page-receipts";
import type { ReceiptAct, ReceiptView } from "./receipt";

/** Whose page, as a title says it: "Ana’s page", "your page", or "a page" where this device never heard its name. */
function whose(receipt: Pick<PageReceipt, "title" | "address">, what: "page" | "article"): string {
  if (receipt.address === "person/you") return `your ${what}`;
  return receipt.title === undefined ? `a page’s ${what === "page" ? "words" : "article"}` : `${receipt.title}’s ${what}`;
}

/** What happened, in a few words. */
export function pageReceiptTitle(receipt: Pick<PageReceipt, "change" | "title" | "address">): string {
  switch (receipt.change) {
    case "made":
      return `Wrote ${whose(receipt, "page")}`;
    case "written":
      return `Changed ${whose(receipt, "page")}`;
    default:
      return `Removed ${whose(receipt, "article")}`;
  }
}

/** How many places the person's pins held the write: their words kept, and nothing of what was proposed. */
export function heldWords(held: number | undefined): string | undefined {
  if (held === undefined || held < 1) return undefined;
  return plural(held, { one: "One change kept your words.", other: "# changes kept your words." });
}

/** What became of the receipt's page since, or of the removal asked from it, in a sentence. */
function lineOf(receipt: PageReceipt, name: string): string | undefined {
  switch (receipt.standing) {
    case "removed":
      return t`Its article is removed. The facts it cites stay.`;
    case "changed_since":
      return t`This page changed since.`;
    case "gone_since":
      return t`This page’s article was removed since.`;
    case "reread":
      return t`${name}’s store started again since, so nothing can be done from here.`;
    case "unsure":
      return t`${name} didn’t answer, so the article may or may not be removed. The page shows what it keeps.`;
    default:
      break;
  }
  switch (receipt.failed) {
    case "offline":
      return t`Not connected, so nothing was removed.`;
    case "locked":
      return t`${name} is sealed just now, so nothing was removed.`;
    case "busy":
      return t`${name} is busy just now, so nothing was removed. Try again in a minute.`;
    case "refused":
      return t`${name} didn’t remove it, and nothing changed.`;
    default:
      return heldWords(receipt.held);
  }
}

/** Open: the page itself, wherever it stands; there for every receipt but one whose page has no words left to open to. */
const openAct = (): ReceiptAct => ({ key: "view", label: t`Open`, hint: t`Opens the page` });
const removeAct = (): ReceiptAct => ({
  key: "remove",
  label: t`Remove this article`,
  hint: t`Removes the article this wrote. Its facts stay, and no copy of its words is kept`,
});

/** Whether Open is offered: the page is named, and it still has words to show (not removed, by this receipt or since). */
export function opens(receipt: Pick<PageReceipt, "change" | "standing" | "title" | "address">): boolean {
  if (receipt.title === undefined && receipt.address !== "person/you") return false;
  return receipt.change !== "forgotten" && receipt.standing !== "removed" && receipt.standing !== "gone_since";
}

/** What the capsule draws for a page receipt. */
export function pageReceiptView(receipt: PageReceipt, name: string): ReceiptView {
  const title = pageReceiptTitle(receipt);
  const line = lineOf(receipt, name);
  const pending = receipt.standing === "removing" ? t`Removing…` : undefined;
  const acts = pending !== undefined ? [] : [...(opens(receipt) ? [openAct()] : []), ...(receipt.can === "remove" ? [removeAct()] : [])];
  return {
    mark: receipt.change === "made" ? "plus" : receipt.change === "written" ? "pencil" : "minus",
    quiet: receipt.change === "forgotten" || receipt.standing === "removed",
    title,
    ...(line === undefined ? {} : { line }),
    ...(pending === undefined ? {} : { pending }),
    acts,
    label: [`${title}.`, pending, line].filter((part) => part !== undefined).join(" "),
    reading: [receipt.standing, receipt.can ?? "", receipt.failed ?? "", receipt.held ?? "", acts.map((act) => act.key).join(",")].join("|"),
  };
}
