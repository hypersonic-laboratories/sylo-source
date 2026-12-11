// The messages around one message of a thread, for a link to a message older than the latest 200 a device holds (client protocol, rules 387 to
// 395), or a side thread's newest messages with no `seq` (rules 1074 and 1075): a device asks, and this reads the transcript and answers on its connection alone. A read, not an op: nothing is remembered, and
// nothing here keeps a word of a message. What is logged holds counts and codes.
import type { ArtifactRef } from "@sylo/loop/artifact-store";
import { recordedWords, recordOf, viaOf } from "@sylo/loop/person-record";
import type { Around, Committed, TranscriptStore } from "@sylo/loop/store";
import {
  type AroundMessage,
  aroundMessageSchema,
  MAX_AROUND_TEXT,
  type MessagesAroundFrame,
  type MessagesPageFrame,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import type { Allowances } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

export interface MessagesAroundHost {
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
  readonly transcript: Pick<TranscriptStore, "around" | "newest">;
  readonly now: () => number;
  /** Whether messages can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** The minute's lists, counted with the notes' and the pages' (rule 392). */
  readonly allowances: Allowances;
  /** The documents hung under these messages, as the cards they carry (rule 432); a failure leaves the page without them. */
  readonly cards?: (seqs: readonly number[]) => Promise<ReadonlyMap<number, readonly ArtifactRef[]>>;
  /** The turn that wrote each of these messages, where it is known (rule 172): the page names it for a connection that says `page_turns`, whose frame is lowered for any other. */
  readonly turns?: (seqs: readonly number[]) => ReadonlyMap<number, string>;
  /** The message that opened the reply each of these run messages was started in, where it is known (rule 172): the page names it for a connection that says `reply_opener`. */
  readonly openers?: (seqs: readonly number[]) => ReadonlyMap<number, string>;
}

/** The most cards one page carries in all, so a page of many documents stays within a frame (rule 435). */
export const MAX_PAGE_CARDS = 16;

export class MessagesAroundDesk {
  readonly #host: MessagesAroundHost;
  readonly #log: Log;

  constructor(host: MessagesAroundHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  // The turn that wrote each message of your Sylo's that a turn wrote (rule 172), and a task's message the turn that started the task (rule 172, `reply_tasks`). A failure leaves the page unnamed.
  #withTurns(messages: AroundMessage[]): AroundMessage[] {
    const seqs = messages.flatMap((message) => (message.from === "sylo" ? [message.seq] : []));
    if (this.#host.turns === undefined || seqs.length === 0) {
      return messages;
    }
    let named: ReadonlyMap<number, string>;
    let opened: ReadonlyMap<number, string> | undefined;
    try {
      named = this.#host.turns(seqs);
      opened = this.#host.openers?.(seqs);
    } catch {
      return messages;
    }
    return messages.map((message) => {
      const turn = message.from === "sylo" ? named.get(message.seq) : undefined;
      if (turn === undefined || message.from !== "sylo") {
        return message;
      }
      // A task's message also names the message that opened the reply the task was started in (rule 172, `reply_opener`).
      const opener = message.runId === undefined ? undefined : opened?.get(message.seq);
      return { ...message, turn, ...(opener === undefined ? {} : { opener }) };
    });
  }

  // Newest messages first take the page's cards, at most MAX_PAGE_CARDS of them; an older message's card shows once it is read on its own.
  async #withCards(messages: AroundMessage[]): Promise<AroundMessage[]> {
    const seqs = messages.flatMap((message) => (message.from === "sylo" ? [message.seq] : []));
    if (this.#host.cards === undefined || seqs.length === 0) {
      return messages;
    }
    let found: ReadonlyMap<number, readonly ArtifactRef[]>;
    try {
      found = await this.#host.cards(seqs);
    } catch {
      return messages;
    }
    let room = MAX_PAGE_CARDS;
    const given = new Map<number, readonly ArtifactRef[]>();
    for (const seq of [...seqs].reverse()) {
      const refs = (found.get(seq) ?? []).slice(0, room);
      if (refs.length > 0) {
        given.set(seq, refs);
        room -= refs.length;
      }
    }
    return messages.map((message) => {
      const refs = message.from === "sylo" ? given.get(message.seq) : undefined;
      return refs === undefined || message.from !== "sylo" ? message : { ...message, artifacts: [...refs] };
    });
  }

  // The page a read makes: the messages that can be sent, cut to the bound (rule 391) around the message asked for, or from the newest for a `newest`
  // read, whose `found` says only that a page was read (rule 1075), as it has no anchor message.
  async #page(frame: MessagesAroundFrame, read: Around): Promise<MessagesPageFrame> {
    const sendable = read.messages.flatMap((message) => {
      const line = lineOf(message);
      return aroundMessageSchema.safeParse(line).success ? [line] : [];
    });
    if (sendable.length < read.messages.length) {
      this.#log("messages.unsendable", { messages: read.messages.length - sendable.length });
    }
    const newest = frame.newest === true;
    const fitted = newest ? fitNewest(sendable) : fit(sendable, frame.seq ?? 0);
    return {
      type: "messages_page",
      requestId: frame.requestId,
      messages: await this.#withCards(this.#withTurns(fitted.messages)),
      found: newest ? fitted.messages.length > 0 : fitted.messages.some((message) => message.seq === frame.seq),
      moreBefore: read.moreBefore || fitted.cutBefore,
      moreAfter: read.moreAfter || fitted.cutAfter,
    };
  }

  /**
   * A device asks for the messages around one (rule 388), or for the newest of a thread (rule 1074): answered on its connection alone. A sealed
   * Sylo without keys reads nothing and says so, and past the minute's lists nothing is read either (rule 392).
   */
  async read(socket: WebSocket, frame: MessagesAroundFrame): Promise<void> {
    const refuse = (code: string): void => {
      this.#log("messages.around", { code });
      this.#host.sendTo(socket, { type: "messages_page", requestId: frame.requestId, messages: [], found: false, moreBefore: false, moreAfter: false, code });
    };
    if (!this.#host.ready()) {
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!this.#host.allowances.lists.take(this.#host.now())) {
      refuse("busy");
      return;
    }
    // The schema holds exactly one of `seq` and `newest` (rule 1074); a frame that holds neither is unreadable.
    const newest = frame.newest === true;
    if (frame.seq === undefined && !newest) {
      refuse("gone");
      return;
    }
    let read: Around;
    try {
      read = newest
        ? await this.#host.transcript.newest(frame.thread, frame.before)
        : await this.#host.transcript.around(frame.seq ?? 0, frame.thread, frame.before, frame.after);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      refuse("no_keys");
      this.#host.rekey();
      return;
    }
    if (!read.held) {
      refuse("gone");
      return;
    }
    const page = await this.#page(frame, read);
    this.#log("messages.around", { messages: page.messages.length, found: page.found, more_before: page.moreBefore, more_after: page.moreAfter });
    this.#host.sendTo(socket, page);
  }
}

/** A committed message as `messages_page` carries it (rule 390): its words made well-formed, as a lone surrogate would be refused by every client. */
function lineOf(message: Committed): AroundMessage {
  const text = recordedWords(message).toWellFormed();
  if (message.from === "sylo") {
    return {
      seq: message.seq,
      at: message.at,
      from: "sylo",
      text,
      messageId: message.messageId,
      ...(message.runId === undefined ? {} : { runId: message.runId }),
    };
  }
  return {
    seq: message.seq,
    at: message.at,
    from: "person",
    text,
    clientMessageId: message.clientMessageId,
    ...(message.runId === undefined ? {} : { runId: message.runId }),
    ...(recordOf(message).cardId === undefined ? {} : { cardId: recordOf(message).cardId }),
    ...(message.attachments === undefined ? {} : { attachments: [...message.attachments] }),
    ...(message.replyTo === undefined ? {} : { replyTo: { messageId: message.replyTo.messageId } }),
    // Lowered away for a connection that did not say `slack_via` (`CAP_LOWERINGS`).
    ...(viaOf(message) === undefined ? {} : { via: "slack" as const }),
  };
}

function textLength(message: AroundMessage): number {
  let length = 0;
  for (const _ of message.text) {
    length += 1;
  }
  return length;
}

/**
 * The window cut to `MAX_AROUND_TEXT` code points of words (rule 391): the message asked for stays, and each side grows outward by whole
 * messages, nearest first, the one before and then the one after, until a side meets a message that would pass the bound, which stays out with
 * every one beyond it. The far ends are what is cut. `messages` are in order of `seq`.
 */
export function fit(
  messages: readonly AroundMessage[],
  seq: number,
): { readonly messages: AroundMessage[]; readonly cutBefore: boolean; readonly cutAfter: boolean } {
  const before = messages.filter((message) => message.seq < seq).reverse();
  const centre = messages.filter((message) => message.seq === seq);
  const after = messages.filter((message) => message.seq > seq);
  let room = MAX_AROUND_TEXT - centre.reduce((length, message) => length + textLength(message), 0);
  const takes = (next: AroundMessage | undefined): boolean => {
    if (next === undefined || textLength(next) > room) {
      return false;
    }
    room -= textLength(next);
    return true;
  };
  let keptBefore = 0;
  let keptAfter = 0;
  let growBefore = true;
  let growAfter = true;
  while (growBefore || growAfter) {
    growBefore = growBefore && takes(before[keptBefore]);
    keptBefore += growBefore ? 1 : 0;
    growAfter = growAfter && takes(after[keptAfter]);
    keptAfter += growAfter ? 1 : 0;
  }
  return {
    messages: [...before.slice(0, keptBefore).reverse(), ...centre, ...after.slice(0, keptAfter)],
    cutBefore: keptBefore < before.length,
    cutAfter: keptAfter < after.length,
  };
}

/**
 * A newest read's messages cut to `MAX_AROUND_TEXT` code points of words (rules 391 and 1075): from the newest, each older message stays while it fits,
 * and the first that would pass the bound stays out with every one before it. The older end is the far end, so it is what is cut. `messages` are in order
 * of `seq`.
 */
export function fitNewest(messages: readonly AroundMessage[]): { readonly messages: AroundMessage[]; readonly cutBefore: boolean; readonly cutAfter: boolean } {
  let room = MAX_AROUND_TEXT;
  let kept = 0;
  for (const message of [...messages].reverse()) {
    const length = textLength(message);
    if (length > room) {
      break;
    }
    room -= length;
    kept += 1;
  }
  return { messages: messages.slice(messages.length - kept), cutBefore: kept < messages.length, cutAfter: false };
}
