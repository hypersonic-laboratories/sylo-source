// The signed items a report from a card would hold, read on this device so the person sees them before anything goes (client protocol, rule 1174; the people spec, rule
// 49). The person's Sylo gave them: each is held to be between the two accounts, and the first to be the item the card shows. No signature is checked here: the
// backend checks each against the cards it keeps. They are read on the sheet and kept nowhere else.
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { evidenceThatFits } from "../feedback/feedback.ts";
import type { RequestCard } from "./request-cards.ts";

/** The part of the crypto core that reads a signed item. */
export type ItemReader = Pick<SyloCrypto, "decodeObject" | "readItemBody">;

/** One item as the person is shown it: whose it is, when they made it by their clock, and what it says. `signed` is what goes. */
export interface ReportItem {
  readonly signed: string;
  readonly mine: boolean;
  readonly at: number;
  /** `message`: a chat's message (core/chats/reported.ts). */
  readonly kind: "request" | "ask" | "answer" | "message";
  readonly says: { readonly text: string } | { readonly did: "on_it" | "seen" };
}

/** `short`: older ones were left out, since they don't fit or this version can't read them. */
export type ItemsRead = { readonly ok: true; readonly items: readonly ReportItem[]; readonly short: boolean } | { readonly ok: false };

type Said = ReportItem & { readonly from: string; readonly to: string };

/** Undefined where it isn't an item with words this version reads. */
function itemOf(core: ItemReader, signed: string, own: string): Said | undefined {
  const decoded = core.decodeObject("peer-item", decodeBase64url(signed) ?? new Uint8Array());
  if (!decoded.ok) {
    return undefined;
  }
  const { from, to, kind, at, body } = decoded.object;
  if (!(from instanceof Uint8Array && to instanceof Uint8Array && body instanceof Uint8Array) || typeof kind !== "string" || typeof at !== "number") {
    return undefined;
  }
  const read = core.readItemBody({ kind, body });
  if (!read.ok || read.kind === "withdraw") {
    return undefined;
  }
  const says = "text" in read.members ? { text: read.members.text } : { did: read.members.did };
  return { signed, mine: encodeBase64url(from) === own, at, kind: read.kind, says, from: encodeBase64url(from), to: encodeBase64url(to) };
}

/** Whether `item` is the one the card shows as its own or as its answer. */
function isOf(card: RequestCard, part: "item" | "answer", { mine, kind, at, says }: Said): boolean {
  if (part === "item") {
    return mine === (card.way === "out") && kind === card.kind && "text" in says && says.text === card.text && at === card.at;
  }
  const same = "did" in says ? says.did === card.answer?.did : says.text === card.answerText;
  return mine === (card.way === "in") && kind === "answer" && same;
}

/** `signed` is as the person's Sylo gave it, the reported one first and then the newest before it. */
export function readReportItems(
  core: ItemReader,
  signed: readonly string[],
  { card, part, own }: { readonly card: RequestCard; readonly part: "item" | "answer"; readonly own: string },
): ItemsRead {
  const items: ReportItem[] = [];
  for (const each of evidenceThatFits(signed)) {
    const item = itemOf(core, each, own);
    if (item === undefined) {
      // none is left out between two: what comes before it stays out with it
      break;
    }
    const { from, to, ...shown } = item;
    const between = (from === own && to === card.account) || (from === card.account && to === own);
    if (!between || (items.length === 0 && !isOf(card, part, item))) {
      return { ok: false };
    }
    items.push(shown);
  }
  return items.length === 0 ? { ok: false } : { ok: true, items, short: items.length < signed.length };
}
