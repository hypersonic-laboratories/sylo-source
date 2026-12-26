// Where a person's new card entry says that what their earlier cards signed ends (the chats spec, rule 18): the newest message of theirs that counts, read
// back from the chat's newest one. Where this device can't judge one, the entry names the place it began to read at, so it never leaves out an honest word.
import type { ChatRunPlace } from "@sylo/crypto";
import type { TalkNumber } from "../people/talk-keys.ts";
import { sameBytes } from "./bytes.ts";
import { type ChatsCore, cardsIn, checkLog, everyLine, isEarlier, type LoggedCard, type ReadEntry, sameNumber } from "./chat-log.ts";
import type { HeldChat } from "./held-chat.ts";
import type { HeldMessage } from "./messages.ts";
import { type Verdict, verdictOf } from "./verdict.ts";

/** Whether a message is the cut (`counts`), is read past (`over`), or ends the reading as nothing this device can judge (`stop`). */
type Weight = "counts" | "over" | "stop" | "stale";

/** What a card's verdict makes of a message that opened under it. */
function weightBy(verdict: Verdict, seq: number): Weight {
  if (typeof verdict === "string") {
    return verdict === "stale" ? "stale" : "stop";
  }
  if (seq <= verdict.good) {
    return "counts";
  }
  return verdict.line ? "stop" : "over";
}

/** Weighs messages by the log this chat holds, or as that was before its entry `end`. */
function weigher(core: ChatsCore, chat: HeldChat, end: number | undefined): (message: HeldMessage) => Weight {
  const { pair, chain, lines } = chat;
  const log = end === undefined ? chat.log : checkLog(core, pair, null, chat.raw.slice(0, end), lines).log;
  const cards = cardsIn(core, pair, log);
  const held = log === null ? undefined : { log, cards, first: everyLine(core, pair, log, lines) };
  const verdicts = new Map<LoggedCard, Verdict>();
  return ({ seq, body, card }) => {
    if (body.kind === "removed" || (body.kind === "failed" && body.over)) {
      return "over";
    }
    const signer = cards.find((each) => each.mine && sameNumber(each, card));
    if (body.kind !== "opened" || signer === undefined || held === undefined) {
      return "stop";
    }
    const verdict = verdicts.get(signer) ?? verdictOf(core, pair, held, chain, signer);
    verdicts.set(signer, verdict);
    return weightBy(verdict, seq);
  };
}

/** The entry the other side brought with this same card, by its place in the log, and where the log ends without it: before the first of its run. */
function brought(chat: HeldChat, card: TalkNumber): { readonly cut: ChatRunPlace; readonly end: number } | undefined {
  const at = chat.entries.findIndex((entry) => entry.mine && entry.step === "brought" && entry.card !== undefined && sameNumber(entry.card, card));
  const cut = chat.entries[at]?.cut;
  if (cut === undefined) {
    return;
  }
  return { cut, end: chat.entries.slice(0, at).findLastIndex(({ more }) => !more) + 1 };
}

/** A place by the device's own chain, and never by an entry's word. */
function placeAt(chat: HeldChat, seq: number): ChatRunPlace | "more" {
  const run = chat.runAt(seq);
  return run === undefined ? "more" : { seq, run };
}

/** The first place, read back from `begin`, that an entry with an earlier card names as its cut with the running hash this chain has there. */
function boundBelow(chat: HeldChat, card: TalkNumber, begin: number): number {
  const isBound = ({ mine, card: earlier, cut }: ReadEntry): boolean => {
    const run = mine && earlier !== undefined && isEarlier(earlier, card) && cut !== undefined && cut.seq <= begin ? chat.runAt(cut.seq) : undefined;
    return run !== undefined && cut !== undefined && sameBytes(cut.run, run);
  };
  return Math.max(0, ...chat.entries.filter(isBound).map(({ cut }) => cut?.seq ?? 0));
}

/** Reads the person's messages under earlier cards back from `begin` to the one that is the cut, or to `end` when none before it is. */
function readBack(
  chat: HeldChat,
  card: TalkNumber,
  { begin, end }: { readonly begin: number; readonly end: number },
  weigh: (message: HeldMessage) => Weight,
): ChatRunPlace | "more" | "stale" {
  for (let seq = begin; seq > end; seq -= 1) {
    if (seq < chat.low) {
      return "more";
    }
    const message = chat.at(seq);
    const weight = message.mine && isEarlier(message.card, card) ? weigh(message) : "over";
    if (weight === "stale") {
      return "stale";
    }
    if (weight !== "over") {
      return placeAt(chat, weight === "counts" ? seq : begin);
    }
  }
  return placeAt(chat, end);
}

/**
 * The `cut` of this device's own person's entry with `card`; `more` when an older page has to be read first; `stale` while statements of a line are missing.
 * `again`: the object answered `behind` to an entry with the cut that this gives without it, so the device names the place it began at.
 */
export function cutFor(core: ChatsCore, chat: HeldChat, card: TalkNumber, again = false): ChatRunPlace | "more" | "stale" {
  const theirs = brought(chat, card);
  const begin = Math.min(theirs?.cut.seq ?? chat.newest.seq, chat.newest.seq);
  if (again) {
    return placeAt(chat, begin);
  }
  return readBack(chat, card, { begin, end: boundBelow(chat, card, begin) }, weigher(core, chat, theirs?.end));
}
