// What became of the person's messages at your Sylo, told to their devices after the `ack` (client protocol, rules 1012 to 1014): Delivered when a message
// reached the conversation and waits for the loop, Read when the model started on it. Sent is the `ack` itself. A state only ever goes up, so a repeated or
// early frame never takes a word back. The object keeps the latest 64 as numbers and a letter each, so a restart or a new connection still tells them:
// nothing of the message, content-free.
import type { KeptValues } from "@sylo/loop/reaction-turns";
import { OUTCOME_SEQ } from "@sylo/loop/turns";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { MAX_MESSAGE_STATES, MESSAGE_STATE_MINOR, type MessageState } from "@sylo/protocol/client/message-states";
import type { Log } from "./log.ts";

const KEY = "messageStates";
/** The loop's own inputs (a card's outcome, a reaction, a greeting) are numbered from here up and are no message of the person's: the loop's own boundary, not a copy of it. */
const FIRST_NON_MESSAGE_SEQ = OUTCOME_SEQ;

/** Whether `seq` can be a message of the person's: a transcript seq. */
function isMessageSeq(seq: unknown): seq is number {
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 1 && seq < FIRST_NON_MESSAGE_SEQ;
}

type Kept = [seq: number, state: "d" | "r"][];

/** What storage holds, one entry at a time: an entry that is no seq of a message or no state is dropped, and the rest are kept (the latest of a seq twice, Read over Delivered), in order. */
function readKept(value: unknown): Kept {
  if (!Array.isArray(value)) {
    return [];
  }
  const bySeq = new Map<number, "d" | "r">();
  for (const pair of value) {
    if (!Array.isArray(pair) || !isMessageSeq(pair[0]) || (pair[1] !== "d" && pair[1] !== "r")) {
      continue;
    }
    if (bySeq.get(pair[0]) !== "r") {
      bySeq.set(pair[0], pair[1]);
    }
  }
  return [...bySeq].sort((a, b) => a[0] - b[0]).slice(-MAX_MESSAGE_STATES);
}

export interface MessageStatesHost {
  /** Sends a frame to every connection that has had its sync; one below the frame's minor is never sent it. */
  broadcast(frame: ServerFrame): void;
  now(): number;
  log: Log;
  /** A failure of the keeper's own (its storage or a connection's send): said to the error reports, never thrown into the loop or the admit that called it. */
  failed(error: unknown): void;
}

export class MessageStates {
  readonly #kv: KeptValues;
  readonly #host: MessageStatesHost;
  #kept: Kept;
  /** When each message was acknowledged, to say in the log how long a state took; in memory only, so a restart loses it and logs nothing for those. */
  readonly #ackedAt = new Map<number, number>();
  /** The messages the next model call carries, staged by the turn that begins on them (`begins`) until that call is made (`called`). */
  #staged: number[] = [];
  /** Which model function was built last (`modelBuilt`): a call of an older one is no call of the turn that staged these. */
  #model = 0;
  /** The number of the model that last began to answer (`called`): only when it is the latest built is a message the turn takes in one the model started on. */
  #answered = 0;

  constructor(kv: KeptValues, host: MessageStatesHost) {
    this.#kv = kv;
    this.#host = host;
    this.#kept = readKept(kv.get(KEY));
  }

  /** The message `seq` was acknowledged, and is now in the conversation's queue, the mail of a run or the call it answers: Delivered. */
  delivered(seq: number): void {
    this.#ackedAt.set(seq, this.#host.now());
    if (this.#ackedAt.size > MAX_MESSAGE_STATES * 2) {
      const oldest = this.#ackedAt.keys().next().value;
      if (oldest !== undefined) {
        this.#ackedAt.delete(oldest);
      }
    }
    this.#raise([seq], "delivered");
  }

  /** The model started on these messages (or a running turn took them in): Read. Anything that is no message of the person's, or is already Read, is left. */
  read(seqs: readonly number[]): void {
    this.#raise(seqs, "read");
  }

  /**
   * A turn is building its model function (the loop does so as a turn starts, resumes or follows up): what an earlier turn staged and never called is
   * let go, since no model started on it. Returns this model's number, which its calls say.
   */
  modelBuilt(): number {
    this.#model += 1;
    this.#staged = [];
    return this.#model;
  }

  /** A turn begins on `seqs`: they are Read when its first model call is made, which `called` says. */
  begins(seqs: readonly number[]): void {
    this.#staged = seqs.filter(isMessageSeq);
  }

  /** A call of model number `model` is being made: if it is the latest built, what its turn began on is Read now. */
  called(model: number): void {
    if (model !== this.#model) {
      return;
    }
    this.#answered = model;
    if (this.#staged.length > 0) {
      const staged = this.#staged;
      this.#staged = [];
      this.read(staged);
    }
  }

  /**
   * The loop took these messages off the queue (a running turn took them in, or a turn ended with them): they are Read only if the model has begun to answer,
   * so a turn that ended before any call answered (no key, a limit, the provider's error) leaves them Delivered.
   */
  taken(seqs: readonly number[]): void {
    if (this.#answered === this.#model && this.#model > 0) {
      this.read(seqs);
    }
  }

  /** The sync's frames for a connection of `minor`: what is Delivered and what is Read, of the latest messages (rule 1014). */
  syncFrames(minor: number): ServerFrame[] {
    if (minor < MESSAGE_STATE_MINOR) {
      return [];
    }
    const at = this.#host.now();
    return (["delivered", "read"] as const).flatMap((state): ServerFrame[] => {
      const seqs = this.#kept.filter(([, each]) => each === (state === "read" ? "r" : "d")).map(([seq]) => seq);
      return seqs.length === 0 ? [] : [{ type: "message_state", state, seqs, at }];
    });
  }

  #raise(seqs: readonly number[], state: MessageState): void {
    const letter = state === "read" ? "r" : "d";
    const raised = [...new Set(seqs)]
      .filter(isMessageSeq)
      .filter((seq) => {
        const held = this.#kept.find(([each]) => each === seq)?.[1];
        return held === undefined || (held === "d" && letter === "r");
      })
      .sort((a, b) => a - b);
    if (raised.length === 0) {
      return;
    }
    const kept = this.#kept.filter(([seq]) => !raised.includes(seq));
    kept.push(...raised.map((seq): Kept[number] => [seq, letter]));
    kept.sort((a, b) => a[0] - b[0]);
    this.#kept = kept.slice(-MAX_MESSAGE_STATES);
    const now = this.#host.now();
    try {
      this.#kv.put(KEY, this.#kept);
    } catch (error) {
      this.#host.failed(error);
    }
    // one line for the raise: how many, and the longest wait since an ack among them
    const waits = raised.flatMap((seq) => {
      const acked = this.#ackedAt.get(seq);
      return acked === undefined ? [] : [Math.max(0, now - acked)];
    });
    this.#host.log("message.state", { state, count: raised.length, ...(waits.length === 0 ? {} : { ms: Math.max(...waits) }) });
    try {
      for (let from = 0; from < raised.length; from += MAX_MESSAGE_STATES) {
        this.#host.broadcast({ type: "message_state", state, seqs: raised.slice(from, from + MAX_MESSAGE_STATES), at: now });
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }
}
