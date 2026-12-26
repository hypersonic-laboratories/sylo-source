// Whether a device seals its next message under the chat's newest key set or makes the next one itself (the chats spec, rules 11 and 20): so one that has seen a
// new card never seals to the one before it, whatever set it is handed.
import type { ChatKeySet } from "@sylo/crypto";
import { isNewer, type TalkNumber } from "../people/talk-keys.ts";
import { sameBytes } from "./bytes.ts";
import { type ChatPair, type LoggedCard, sameNumber } from "./chat-log.ts";

/** The newest card this device has checked of one of the two: from their record, or from the log on a line it bears out up to there. */
export function newestCard(cards: readonly LoggedCard[], mine: boolean, record: TalkNumber | undefined): TalkNumber | undefined {
  const logged = cards.filter((card) => card.mine === mine && card.held !== null && card.statement.n <= card.held);
  return [...logged, ...(record === undefined ? [] : [record])].reduce<TalkNumber | undefined>(
    (newest, card) => (newest === undefined || isNewer(card, newest) ? card : newest),
    undefined,
  );
}

export interface SealAsk {
  /** The log's cards, and the newest one of each person's record that this device checked. */
  readonly cards: readonly LoggedCard[];
  readonly records: { readonly mine?: TalkNumber; readonly other?: TalkNumber };
  /** The highest epoch this device knew for the chat. */
  readonly epoch: number;
  /** The newest set it was given, checked, and whether it opens here. */
  readonly set?: ChatKeySet;
  readonly opens: boolean;
}

/** `seal` under the set, or `make` the next one. */
export function maySeal(pair: ChatPair, { cards, records, epoch, set, opens }: SealAsk): "seal" | "make" {
  if (set === undefined || set.epoch < epoch || !opens) {
    return "make";
  }
  const now = [
    { account: pair.me, card: newestCard(cards, true, records.mine) },
    { account: pair.other, card: newestCard(cards, false, records.other) },
  ];
  const names = (name: ChatKeySet["by"], { account, card }: (typeof now)[number]): boolean =>
    card !== undefined && sameBytes(name.account, account) && sameNumber(name, card);
  const isForBoth = now.every((each) => set.to.some((to) => names(to, each)));
  return isForBoth && now.some((each) => names(set.by, each)) ? "seal" : "make";
}
