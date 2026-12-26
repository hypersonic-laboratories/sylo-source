// What a card of the chat's log is good for (the chats spec, rule 21): the crypto core is asked of the newest message under a card, and of an earlier one
// only where that one is refused. When a message passes, every earlier one under the same card passes too, so an answer is one number for each card.
import type { ChatLog, ChatRunPlace, KnownLine } from "@sylo/crypto";
import { sameBytes } from "./bytes.ts";
import { type ChatPair, type ChatsCore, isEarlier, type LoggedCard } from "./chat-log.ts";

/** The part of a chat's chain that is asked about. */
export interface Chain {
  readonly newest: ChatRunPlace;
  /** The SHA-256 of each envelope after `from`, to `to`. */
  hashes(from: number, to: number): readonly Uint8Array[];
  /** The newest message this person signed under `card`, at `to` or before it. */
  under(card: LoggedCard, to: number): ChatRunPlace | undefined;
}

/** Up to where a card's messages count: the `seq` of the newest one that passed, 0 for none; or why that can't be said yet. */
export type Verdict = { readonly good: number; readonly line: boolean } | "later" | "stale";

/** Whether the line a card stands on isn't the one its person has now. */
function isEnded({ line }: LoggedCard, account: Uint8Array, first: readonly KnownLine[]): boolean {
  const now = first.findLast((known) => sameBytes(known.account, account));
  return now === undefined || !sameBytes(now.id, line);
}

/** The furthest and the nearest place where the cards that came after `card`, on lines borne out, say that what it signed ends. */
function cutsAfter(card: LoggedCard, cards: readonly LoggedCard[]): { readonly nearest: number; readonly furthest: number } | undefined {
  const seqs = cards.filter((each) => each.mine === card.mine && each.held !== null && isEarlier(card, each)).map(({ cut }) => cut.seq);
  return seqs.length === 0 ? undefined : { nearest: Math.min(...seqs), furthest: Math.max(...seqs) };
}

/** What `card` is good for, by `log` and every line this device knows. `cards` are the log's. */
export function verdictOf(
  core: ChatsCore,
  { me, other }: ChatPair,
  { log, cards, first }: { readonly log: ChatLog; readonly cards: readonly LoggedCard[]; readonly first: readonly KnownLine[] },
  chain: Chain,
  card: LoggedCard,
): Verdict {
  const cuts = cutsAfter(card, cards);
  if (cuts !== undefined && cuts.furthest > chain.newest.seq) {
    return "later";
  }
  const account = card.mine ? me : other;
  const nearest = cuts?.nearest ?? chain.newest.seq;
  let isWithin = false;
  // the newest message under it, then the newest one that no cut leaves out by its number: where that one fails too, none passes
  for (const to of new Set([chain.newest.seq, nearest])) {
    const message = chain.under(card, to);
    if (message === undefined) {
      break;
    }
    const after = chain.hashes(message.seq, cuts?.furthest ?? 0);
    const name = { account, rotations: card.rotations, n: card.n };
    const answer = core.chatCardGood({ log, first: [...first], card: name, message: { seq: message.seq, run: message.run }, after: [...after] });
    if (answer.ok) {
      return { good: message.seq, line: false };
    }
    if (answer.code === "stale_line") {
      return "stale";
    }
    isWithin ||= message.seq <= nearest;
  }
  const isPastHeld = card.held === null || card.statement.n > card.held;
  return { good: 0, line: isPastHeld && (isWithin || isEnded(card, account, first)) };
}
