// The choice cards a turn of the conversation asks with `sylo chat ask` (commands spec, rule 222; client protocol, rules 33 to 37): a question
// in the thread with options to tap, one or several, whose picks come back as the person's message to the conversation. A card is held here,
// in this object's memory alone while it waits: its question and options are the person's content, so none of it is written to storage until the card
// settles, and then only as the note of what became of it (`@sylo/loop/card-notes`, told through `settled`). A restart forgets every card (an answer to
// one is then refused, and the person types theirs).

import { CommandError } from "@sylo/cli/command";
import type { Cards, ChoiceQuestion, PendingCard } from "@sylo/cli/context";
import type { CardState, SettledCard } from "@sylo/loop/card-notes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type CardAnswerFrame, type CardFrame, cardFrameSchema } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";

/**
 * The most cards open at once. A turn asks one question at a time and a person answers a few at most; past this the oldest is closed, so a
 * model that keeps asking never fills the thread or this object's memory.
 */
export const MAX_OPEN_CHOICES = 5;
/** The settled cards remembered as they ended, the newest kept: an answer that comes late to one is shown the card as it is (rule 36). */
export const MAX_SETTLED_CHOICES = 8;
/**
 * How long an open question keeps your Sylo awake with its keys held, from when it was asked: a question lives in memory alone (its words are the
 * person's content), so the idle tail's seal would close it, with the person still reading it. After this the tail runs as for any quiet object.
 */
export const CHOICE_HOLD_MS = 30 * 60_000;
/** A card's id: 12 random bytes, as an approval card's, so none is ever given twice and none names anything. */
const CARD_ID_BYTES = 12;

export interface ChoiceCardsHost {
  /** Sends a card to every connection that has had its sync. */
  readonly broadcast: (frame: CardFrame) => void;
  /**
   * A card settled: it was tapped, the person answered in words instead, or it ended. Told once, as it settles, for the turns that follow to be told what
   * became of the buttons their asker never saw (`@sylo/loop` `card-notes.ts`). Not told when the keys go and every card is forgotten.
   */
  readonly settled?: (card: SettledCard) => void;
}

/**
 * The turn that asks: its id, the thread it answers in as it asks, and whether it is limited as it asks (it read outside content, or is not the person's own
 * words alone): a limited turn's options are words its content may have steered, so a tap on one states nothing the person said.
 */
export interface ChoiceAsker {
  readonly turn: string;
  readonly thread: () => string | undefined;
  readonly limited: () => boolean;
  /** The seq of the newest message the turn has answered, as it asks: what the note of this card follows once the card settles. */
  readonly after?: () => number | undefined;
  /** Where the turn's work came from (client protocol, rule 1031), told with the card. */
  readonly source: () => WorkSource;
}

/** What an answer to a choice card comes to. */
export type ChoiceAnswer =
  /** No card of this desk: one never sent, or one a restart forgot. */
  | { readonly kind: "unknown" }
  /** The card can't take it (rule 36): it isn't open, or the picks aren't its options, or are several where it takes one. */
  | { readonly kind: "refused"; readonly card: CardFrame }
  /**
   * The person's message: the labels picked, in the card's order, for the card's thread. The card is answered from now on; `card` is it as
   * such, to tell once the message is stored. The answer that answered it, sent again, comes to this too, and is acknowledged as stored.
   */
  | { readonly kind: "taken"; readonly text: string; readonly thread?: string; readonly card: CardFrame };

interface HeldCard {
  frame: CardFrame;
  readonly turn: string;
  readonly thread: string | undefined;
  /** Whether its options were written by a turn that had read nothing from outside: only then is a tap on one the person's own word (`own`). */
  readonly clean: boolean;
  /** When it was asked (ms epoch). */
  readonly at: number;
  /** The seq of the newest message the asking turn had answered when it asked. */
  readonly after: number | undefined;
  /** The `clientMessageId` of the answer it took, for a resend of that answer (client protocol, rule 18). */
  answeredBy?: string;
  /** Why it closed unanswered: the person wrote their answer in words (`typed`), or it ended (the work stopped, the thread was erased, a newer question took its place). */
  closedBy?: "typed" | "ended";
}

export class ChoiceCards {
  readonly #host: ChoiceCardsHost;
  /** Every card held, oldest first: the open ones and the newest settled ones. */
  readonly #cards = new Map<string, HeldCard>();

  constructor(host: ChoiceCardsHost) {
    this.#host = host;
  }

  /** The cards a turn asks through. Only a turn of the conversation has them: a task asks in words, with `sylo task ask`. */
  forTurn(asker: ChoiceAsker): Cards {
    return { ask: async (question, signal) => this.#ask(question, asker, signal) };
  }

  /**
   * Opens the card and returns at once: nothing waits on a tap. The same question asked again by the same turn (a model that repeats a call) is
   * the card it opened. Throws a `CommandError` for one the wire can't carry.
   */
  #ask(question: ChoiceQuestion, asker: ChoiceAsker, signal: AbortSignal): PendingCard {
    signal.throwIfAborted();
    const thread = asker.thread();
    const source = asker.source();
    const card: CardFrame = {
      type: "card",
      cardId: encodeBase64url(crypto.getRandomValues(new Uint8Array(CARD_ID_BYTES))),
      kind: "choice",
      state: "open",
      title: question.title,
      ...(question.note === undefined ? {} : { note: question.note }),
      options: question.options.map((option) => ({ id: option.id, label: option.label })),
      multiple: question.multiple,
      // the chat it was asked in (rule 33), so a device shows it there and in no other; absent for the main thread
      ...(thread === undefined ? {} : { thread }),
      source,
    };
    const asked = [...this.#cards.values()].find((held) => held.turn === asker.turn && held.frame.state === "open" && sameQuestion(held.frame, card));
    if (asked !== undefined) {
      return { cardId: asked.frame.cardId };
    }
    // The command line checked the lengths and counts; a lone surrogate it lets through would make a frame no connection takes, so none is held.
    if (!cardFrameSchema.safeParse(card).success) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "That question can't be shown on a card.",
        hint: "Write the question and the options in plain words.",
      });
    }
    this.#closeOldest(MAX_OPEN_CHOICES - 1);
    this.#cards.set(card.cardId, { frame: card, turn: asker.turn, thread, clean: !asker.limited(), at: Date.now(), after: asker.after?.() });
    this.#host.broadcast(card);
    return { cardId: card.cardId };
  }

  /**
   * What `answer` comes to (rules 35 and 36). A card that takes it is answered at once, before the message is stored, so a second answer finds
   * it answered whatever the store does meanwhile.
   */
  take(answer: CardAnswerFrame): ChoiceAnswer {
    const held = this.#cards.get(answer.cardId);
    if (held === undefined) {
      return { kind: "unknown" };
    }
    if (held.answeredBy === answer.clientMessageId) {
      return taken(held);
    }
    const { frame } = held;
    const picked = frame.options.filter((option) => answer.chosen.includes(option.id));
    if (frame.state !== "open" || picked.length !== answer.chosen.length || (!frame.multiple && picked.length > 1)) {
      return { kind: "refused", card: frame };
    }
    held.frame = { ...frame, state: "answered", chosen: picked.map((option) => option.id) };
    held.answeredBy = answer.clientMessageId;
    this.#settle(held);
    this.#settled();
    return taken(held);
  }

  /**
   * Whether the answer to card `cardId` is the person's own words: it is a card of this desk that a turn clear of outside content asked, so its labels are
   * the turn's and no page's. A card this desk no longer holds (a restart forgets them) or one a limited turn asked is not: a tap states nothing then, and only
   * what the person types is their own (commands spec, rule 169).
   */
  own(cardId: string): boolean {
    return this.#cards.get(cardId)?.clean === true;
  }

  /** Whether a question still waits for a tap within `CHOICE_HOLD_MS` of being asked: the keys it lives under stay held meanwhile. */
  holdsKeys(now: number): boolean {
    for (const held of this.#cards.values()) {
      if (held.frame.state === "open" && now - held.at < CHOICE_HOLD_MS) {
        return true;
      }
    }
    return false;
  }

  /** The cards of `thread` still waiting on a tap, oldest first: what a turn that begins is told of the buttons it or an earlier turn showed. */
  waiting(thread: string | undefined): CardState[] {
    return [...this.#cards.values()].filter((held) => held.thread === thread && held.frame.state === "open").map(stateOf);
  }

  /** The open cards, oldest first, for a sync (rule 39's open cards). */
  syncFrames(): CardFrame[] {
    return [...this.#cards.values()].flatMap((held) => (held.frame.state === "open" ? [held.frame] : []));
  }

  /**
   * Closes the open cards of `thread`: when the person answers in words (`typed`), or as the thread's work stops or its messages are erased (the
   * default). An answer to one is then refused.
   */
  closeThread(thread: string | undefined, by: "typed" | "ended" = "ended"): void {
    for (const held of this.#cards.values()) {
      if (held.thread === thread && held.frame.state === "open") {
        this.#close(held, by);
      }
    }
    this.#settled();
  }

  /** Closes every open card and forgets every card, as when the keys go: the questions are the person's content, held only while they are. */
  forget(): void {
    for (const held of this.#cards.values()) {
      if (held.frame.state === "open") {
        this.#close(held, "ended", false);
      }
    }
    this.#cards.clear();
  }

  /** Closes the oldest open cards until at most `most` are open. */
  #closeOldest(most: number): void {
    const open = [...this.#cards.values()].filter((held) => held.frame.state === "open");
    for (const held of open.slice(0, Math.max(0, open.length - most))) {
      this.#close(held);
    }
    this.#settled();
  }

  #close(held: HeldCard, by: "typed" | "ended" = "ended", told = true): void {
    held.closedBy = by;
    held.frame = { ...held.frame, state: "closed" };
    this.#host.broadcast(held.frame);
    if (told) {
      this.#settle(held);
    }
  }

  /** Tells the host what a card became, once, as it settles. */
  #settle(held: HeldCard): void {
    this.#host.settled?.({
      ...stateOf(held),
      cardId: held.frame.cardId,
      turn: held.turn,
      ...(held.thread === undefined ? {} : { thread: held.thread }),
      ...(held.after === undefined ? {} : { after: held.after }),
    });
  }

  /** Lets go of the oldest settled cards past `MAX_SETTLED_CHOICES`. */
  #settled(): void {
    const settled = [...this.#cards.values()].filter((held) => held.frame.state !== "open");
    for (const held of settled.slice(0, Math.max(0, settled.length - MAX_SETTLED_CHOICES))) {
      this.#cards.delete(held.frame.cardId);
    }
  }
}

/** A card closed unanswered says whether the person wrote their answer instead. */
function stateNamed(state: CardFrame["state"], closedBy: HeldCard["closedBy"]): CardState["state"] {
  if (state === "open" || state === "answered") {
    return state;
  }
  return closedBy === "typed" ? "typed" : "ended";
}

/** A held card as the loop's notes read it: its question and options, and whether it waits, was tapped, was left for words, or ended. */
function stateOf(held: HeldCard): CardState {
  const { frame, closedBy } = held;
  return {
    question: frame.title,
    options: frame.options.map((option) => option.label),
    multiple: frame.multiple,
    state: stateNamed(frame.state, closedBy),
    chosen: frame.options.filter((option) => frame.chosen?.includes(option.id)).map((option) => option.label),
  };
}

/** The person's message for an answered card: the labels they picked, joined as their device shows them before it is stored. */
function taken(held: HeldCard): ChoiceAnswer {
  const chosen = held.frame.chosen ?? [];
  const text = held.frame.options
    .filter((option) => chosen.includes(option.id))
    .map((option) => option.label)
    .join(", ");
  return { kind: "taken", text, ...(held.thread === undefined ? {} : { thread: held.thread }), card: held.frame };
}

function sameQuestion(a: CardFrame, b: CardFrame): boolean {
  return (
    a.title === b.title &&
    a.note === b.note &&
    a.multiple === b.multiple &&
    a.options.length === b.options.length &&
    a.options.every((option, index) => option.label === b.options[index]?.label)
  );
}
