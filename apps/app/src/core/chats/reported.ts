// What a report from a chat may carry with the person's okay (the chats spec, rule 35; the backend API spec, rule 240; the people spec, rule 49): the reported
// message and up to 20 before it, as this phone holds them signed, with the talk cards of the log that signed them. Only what the phone shows with its words
// goes, so the person is shown exactly what is sent: a message taken back is gone from the phone with its words and can't be reported (people spec, rule 49),
// and one that couldn't be checked, or came while the two weren't linked (rule 25), shows no words. It reads the store and asks nobody anything.
import { sameNumber } from "./chat-log.ts";
import { BEFORE_REPORTED, type ReportedChat, type ReportedMessage } from "./face.ts";
import type { HeldChat } from "./held-chat.ts";

type Spans = readonly (readonly [number, number])[];

/** The message at `seq` as a report carries it, with its card's bytes; undefined for one that shows no words here, or that this phone holds no signed copy of. */
function carried(held: HeldChat, seq: number, spans: Spans): { readonly message: ReportedMessage; readonly card: Uint8Array } | undefined {
  const shown = held.shown(seq, spans);
  const message = held.at(seq);
  if (shown.as !== "words" || message.body.kind !== "opened" || message.body.signed === undefined) {
    return;
  }
  const card = held.cards.find((each) => each.mine === message.mine && sameNumber(each, message.card));
  if (card === undefined) {
    return;
  }
  return { message: { seq, mine: message.mine, at: message.at, words: message.body.words, signed: message.body.signed }, card: card.card };
}

/**
 * The report of the other person's message at `seq`, or with none of the person, from their newest message this phone shows. Undefined where it isn't one of
 * theirs with words and a signed copy here, or with no `seq` where there is none such.
 */
export function reportedOf(held: HeldChat, spans: Spans, seq?: number): ReportedChat | undefined {
  const first = seq ?? newestOfTheirs(held, spans);
  if (first === undefined || first < held.low || first > held.newest.seq) {
    return;
  }
  const reported = carried(held, first, spans);
  if (reported === undefined || reported.message.mine) {
    return;
  }
  const taken = [reported];
  let at = first - 1;
  for (; at >= held.low && taken.length <= BEFORE_REPORTED; at -= 1) {
    const one = carried(held, at, spans);
    if (one !== undefined) {
      taken.push(one);
    }
  }
  // some of the 20 before were passed over, or are older than what this phone holds
  const short = taken.length - 1 < Math.min(BEFORE_REPORTED, first - 1);
  const cards = new Map(taken.map(({ message, card }) => [`${message.mine}.${card.join(",")}`, card]));
  return { name: held.pair.chat, messages: taken.map(({ message }) => message).toReversed(), cards: [...cards.values()], short };
}

function newestOfTheirs(held: HeldChat, spans: Spans): number | undefined {
  for (let seq = held.newest.seq; seq >= held.low && seq > 0; seq -= 1) {
    if (!held.at(seq).mine && carried(held, seq, spans) !== undefined) {
      return seq;
    }
  }
  return;
}
