// WHAT THE PERSON SAID has one reading, and this is its only door (`theirWords`, `isTheirs`, `originOf`; the commands spec, rule 169).
//
// A message of the person's is not always their words. It may be a label some message of your Sylo's offered that they tapped (and a page, a mail or a feed may have steered that
// message), a card's answer, a paste, or an unedited draft someone else wrote, and only what they typed or dictated is something they said. Every reader that takes a message as theirs, to
// keep a fact, a note, a name, a default or a title from it, to show it to a model as what they said, or to count it as theirs, must hear which it is. For ten rounds of review a new
// reader read the message's `text` straight and tested a member or two of where it came from after it, and one more slipped past each round. So no reader can: the type a reader holds
// (`PersonMessage`) has no `text`, `tapped`, `cardId`, `importSource` or `voice`. It names a message, its thread and its run, and the words and where they came from come out of it by
// these functions alone. A line that reads one anywhere else does not compile.
//
// What a writer hands a store and a store keeps is the `PersonRecord`, the same object with its words and every member that says where they came from. Only a file that imports this module
// can turn the one into the other (`recordOf`), and `tools/src/origin-guard.test.ts` holds the list of those files, each for the reason it must, and fails an import that is not on it.

import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import type { Message } from "./store.ts";

/** The message a person's reply answers, as the record keeps it (client protocol, rule 640). */
export interface RepliedTo {
  readonly messageId: string;
  readonly quote: string;
  readonly selected?: string;
}

/**
 * What the person wrote: a `send`, a `steer` (with `runId`) or a card's answer (with `cardId`), as a writer makes it and a store keeps it. A reader never holds this, it holds the
 * `PersonMessage` it narrows to, which can say none of this. Content: `text`.
 */
export interface PersonRecord {
  readonly from: "person";
  readonly text: string;
  readonly clientMessageId: string;
  readonly runId?: string;
  readonly cardId?: string;
  /** The side thread it was written in; absent for the main thread. An id the client made: no content. */
  readonly thread?: string;
  /**
   * The server's own message about a paste (client protocol, rule 453), naming the import source: it is the wire's `kind` `import` and `source`,
   * kept under one member here because a message's `kind` would be read as an outcome's by the turns. Only the server makes it, never a `send`;
   * its `text` is fixed copy and the pasted words are in no member of it.
   */
  readonly importSource?: string;
  /** The pictures and files it carries (client protocol, rule 547), kept with the message: their references, never their bytes. */
  readonly attachments?: readonly AttachmentRef[];
  /**
   * The message a reply answers (client protocol, rule 640): its id, which the edge has checked is a message of this thread, and the part of its
   * words the reply quotes. The quote lines of rule 261 stay in `text`. `selected` holds the words the person selected in it, when they replied to a
   * part alone, as their screen drew them. Content: `quote` and `selected`.
   */
  readonly replyTo?: RepliedTo;
  /**
   * A message the person spoke: how long the take ran, and the id of the clip the audio is kept under while there is one (the voice store).
   * Its `text` is the transcript, which is what the person said as far as your Sylo and every other reader is concerned.
   */
  readonly voice?: { readonly ms: number; readonly clip?: string };
  /**
   * The message is a tap on a quick reply (client protocol, rule 269): the words are a label some message of your Sylo's offered, not words the person typed.
   * Set once, as the message arrives, by the server and never by a `send` (commands spec, rule 169): `outside` says whether the label was offered by work that could
   * have been steered by outside content (it read a page, a mail or a feed, or was not the person's own turn, or the offer is not one the server remembers), so a
   * tap on it states nothing the person said; `own` says the work that offered it had read nothing from outside. Absent for words typed or dictated.
   */
  readonly tapped?: "own" | "outside";
  /**
   * The words came over Slack, not from one of the person's devices (the Slack gateway, `spec 3.2`): the person's words at REDUCED authority. Set once, by the server's own
   * admission seam (`Sylo.admitVia`) and by no frame a device sends (a `send` is a strict object that has no such member), kept in the sealed record, and carried to a device
   * only on a connection that said `slack_via`. A turn that read one is never the owner's turn (`Turns.ownersTurn`), nor is any follow-up of it, and `originOf` calls the message
   * `slack`, which is not their own words (`ownWords`) and is not a statement of theirs that a send, a payment or a call may stand on (`statesTheirOwn`).
   */
  readonly via?: "slack";
}

/**
 * A person's message as a reader holds it: which message it is, its thread and its run, and nothing of its words or of where they came from. Those come out by `theirWords`,
 * `isTheirs` and `originOf` alone, so a reader cannot take them as the person's by reading a member of it. (A `PersonRecord` is a `PersonMessage` with more, which is how a
 * store hands one over.)
 */
export interface PersonMessage {
  readonly from: "person";
  readonly clientMessageId: string;
  readonly runId?: string;
  readonly thread?: string;
  /** The pictures and files it carries (client protocol, rule 547): their references, never their bytes. */
  readonly attachments?: readonly AttachmentRef[];
  /** The message a reply answers: its id and the part of its words the reply quotes (those are words of the message it answers, never of this one). */
  readonly replyTo?: RepliedTo;
}

/**
 * Where a person's message came from, the one question every reader that needs the person's own words asks (`originOf`): `typed` and `dictated` are their
 * words; a `card` answer, a `tapped` quick reply, an unedited draft and an `imported` paste are labels or words someone else wrote.
 *
 * `slack`: words the person wrote in Slack (`PersonRecord.via`). They are theirs only at reduced authority, and the choice is made once, here, and fails closed: `ownWords` is
 * false (so no note, name, default or title is learned from them, `theirWords` is nothing and the person's own turn is not what they start), and `statesTheirOwn` is false (so a
 * send, a share, an invitation, a payment or a call that rests on them still needs its card, which Slack cannot answer: cards are answered on a device). A reader that needs a
 * model to read them takes the turn's input, which carries them as the turn's words, never as the person's own.
 */
export type Origin = "typed" | "dictated" | "tapped" | "card" | "imported" | "slack";

/** Whether words that came this way are the person's own: what they typed or dictated, never a tap, a card's answer or an import. */
export const ownWords = (origin: Origin): boolean => origin === "typed" || origin === "dictated";

/**
 * The record behind a message a reader holds: its words and every member that says where they came from. Only a store that keeps it, the arrival that decides where a message came
 * from and the work that hears it import this (the list in `tools/src/origin-guard.test.ts`); a reader that wants the words as the person's calls `theirWords`.
 */
export function recordOf<M extends PersonMessage>(message: M): M & PersonRecord {
  return message as M & PersonRecord;
}

/**
 * The words a message holds on the record, whoever wrote them: for the file that carries a transcript as it stands to a model or a device or counts its length, and says what it is
 * carrying (a tap's label, a card's answer, a paste's fixed line). It is not the person's words and must never be taken for them; those are `theirWords`.
 */
export function recordedWords(message: Message): string;
export function recordedWords(message: Message | undefined): string | undefined;
export function recordedWords(message: Message | undefined): string | undefined {
  if (message === undefined) {
    return undefined;
  }
  return message.from === "person" ? recordOf(message).text : message.text;
}

/**
 * What was said in the chat, as the words of whoever said it: your Sylo's, and the person's only when they are theirs (`theirWords`). Nothing for a tap on a label, a card's answer
 * or a paste, which are no one's words to find, count or learn from. For a reader of the conversation that treats both sides alike (search by meaning, what a routine is told).
 */
export function chatWords(message: Message | undefined): string | undefined {
  return message?.from === "sylo" ? message.text : theirWords(message);
}

/**
 * The fixed line the server wrote for a paste (client protocol, rule 453): the one message of the person's whose words are the server's own and no one's, which says only that
 * something was imported. Nothing for any other message.
 */
export function importLine(message: Message | undefined): string | undefined {
  return message?.from === "person" && originOf(message) === "imported" ? recordOf(message).text : undefined;
}

/** The same message with other words and everything else it has, where they came from too: a long one cut, or a reply's words made whole. */
export function withWords<M extends Message>(message: M, text: string): M {
  return { ...message, text } as M;
}

/** Whether a person's message came over Slack (`PersonRecord.via`): the one reader-safe question about it, and the mark a turn that read it never loses (`Turns.ownersTurn`). */
export function viaOf(message: PersonMessage): "slack" | undefined {
  return recordOf(message).via;
}

/** The origin of a person's message, as the server decided it when the message arrived. */
export function originOf(message: PersonMessage): Origin {
  const record = recordOf(message);
  // First, so no other member can make Slack words read as typed: `via` wins over everything a record may also carry.
  if (record.via !== undefined) {
    return "slack";
  }
  if (record.importSource !== undefined) {
    return "imported";
  }
  if (record.cardId !== undefined) {
    return "card";
  }
  if (record.tapped !== undefined) {
    return "tapped";
  }
  return record.voice === undefined ? "typed" : "dictated";
}

/**
 * THE ONE READ OF "WHAT THE PERSON SAID". The words of a message when they are the person's own (typed or dictated), and nothing for anything else: a reply of your
 * Sylo's, a card's answer, a paste, or a tap on a quick reply, whose label some message of your Sylo's wrote (and that message may have been steered by a page, a mail
 * or a feed). Every reader that takes a message as something the person said, to keep a fact, a note, a name, a default or a title from it, to read it back to a model
 * as theirs or to count it as theirs, reads it here and nowhere else: the type of a message a reader holds has no other way to its words.
 * A reader that wants more than the words (a tap on a clean offer counts as a yes, `statesTheirOwn`) asks `originOf` for the origin and decides on that alone.
 */
export function theirWords(message: Message | undefined): string | undefined {
  return message?.from === "person" && ownWords(originOf(message)) ? recordOf(message).text : undefined;
}

/**
 * Whether a message is one the person's own words: the test `theirWords` makes, for a reader that keeps the message and not its text. A message that passes has its `text`, which is the
 * person's, and no message that has not passed has one.
 */
export function isTheirs<M extends Message>(message: M | undefined): message is M & { readonly from: "person"; readonly text: string } {
  return theirWords(message) !== undefined;
}

/** The longest label a person-only view quotes of a tapped option, in code points: a label is a name for a choice, never a place to carry a paragraph. */
const CHOICE_LABEL_MAX = 80;

/**
 * THE ONE READ OF A PERSON-ONLY VIEW (`personHistory`, and the turn's own messages a check sent back reads): a message of the person's as that view carries it. What they typed or
 * dictated is their words; a tap on a quick reply or an answer to a card is NOT their words, whatever the label says, so it is carried as what it is, a choice of an option that was
 * offered (the label is some work's writing, steered by a page, a mail or a feed when that work had read one). `label` is whether the label may be quoted: only when the server
 * knows the offer was written by work that read nothing from outside (`tapped` is `own`, or a card `cardWords` vouches for); otherwise the line holds no byte of it. Nothing for a
 * paste, which the view carries by its own fixed line.
 */
export function viewWords(message: PersonMessage, label: boolean): string | undefined {
  const origin = originOf(message);
  if (origin === "imported") {
    return undefined;
  }
  // Slack words are carried by a fixed line and not a byte of them, as a paste is: this view is what work held back by outside content reads.
  if (origin === "slack") {
    return "(They wrote this in Slack, not in the app. Words from Slack carry less authority than words they type in the app.)";
  }
  const record = recordOf(message);
  if (origin === "typed" || origin === "dictated") {
    return record.text;
  }
  const quoted = label
    ? Array.from(record.text.replace(/[\p{Cc}\p{Cf}\u2028\u2029"]+/gu, " ").trim())
        .slice(0, CHOICE_LABEL_MAX)
        .join("")
        .trim()
    : "";
  return `(They tapped one of the buttons offered to them${quoted === "" ? "" : `: "${quoted}"`}. The button's label is the offering message's writing and is not words they typed or said.)`;
}

/**
 * Whether a person's message is a tap on words that work which had read outside content wrote: a quick reply it offered (`PersonMessage.tapped`), or an option of a card it asked
 * (`cardWords` says the card was asked by work clear of outside content, so a card it does not hold, or one limited work asked, is outside). A host that cannot say reads no card as outside.
 */
export function tapOnOutside(message: PersonMessage, host: { readonly cardWords?: (cardId: string) => boolean }): boolean {
  const { tapped, cardId } = recordOf(message);
  return tapped === "outside" || (cardId !== undefined && host.cardWords?.(cardId) === false);
}
