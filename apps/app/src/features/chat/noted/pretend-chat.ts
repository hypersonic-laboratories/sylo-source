/**
 * A pretend Sylo that also holds a conversation: the notes' stand-in (features/mepedia/noted/pretend.ts) with the chat's own frames
 * beside it, so a turn can be played the way your Sylo's edge sends one: it starts thinking, takes a step, changes a note (told to
 * every connection with the turn as its cause, its thread and the message it was answering), writes its reply, and rests. The tests
 * put src/core's real chat store on it and drive the live receipts through that; the sample-data build's dev states do the same on a
 * clock (./dev-receipts). Nothing here is reachable from a build with a backend, and nothing here is the wire's own code.
 *
 *   const talk = new PretendChat(sylo, now);
 *   talk.onSaid = (text, where) => { … };                    // the person wrote: play the turn that answers
 *   talk.thinks(); const id = talk.writes("Got it.");        // a reply begins
 *   sylo.syloNotes("Prefers the aisle seat", undefined, talk.where());   // noted in that turn
 *   talk.lands(id, "Got it."); talk.rests();                 // the reply is whole, and the turn is over
 *
 * What it keeps to, because the receipts depend on it: every message has the next number of one conversation, the person's as it is
 * acknowledged and your Sylo's once it is whole; a reply's words come as they are written under the id the whole message then has; a
 * step and a change to a note carry the side thread of the turn that made them; a connection made again is sent the messages it
 * missed and how your Sylo is, inside its sync, and never a step, a word being written or a change to a note a second time.
 *
 * A pretend Sylo of the minor that names turns names each turn as it starts thinking (client protocol, rule 172): the name is on every
 * word that turn writes, on its whole messages, live and in a replay, and in `where()`, for the changes it makes. A background run's
 * words carry the run's id instead (`runWrites`, `runLands`). One of the minor before names none, as before.
 */
import { type ClientFrame, type ServerFrame, TURN_NAMES_MINOR } from "@sylo/protocol/client/frames";

import type { PretendSylo, PretendWhere } from "@/features/mepedia/noted/pretend";

export class PretendChat {
  readonly sylo: PretendSylo;
  readonly #now: () => number;
  #seq = 0;
  #made = 0;
  /** Every message of the conversation, whole: what a connection made again is sent of it. */
  readonly #listed: Extract<ServerFrame, { type: "message" }>[] = [];
  #isThinking = false;
  #since = 0;
  /** The person's message the running turn answers, and the side thread it is in. */
  #answering: PretendWhere = {};
  #turns = 0;
  /** The name of the turn that is thinking, or that thought last: none from a Sylo that names no turns. */
  #turn: string | undefined;
  /** The person wrote `text`, and it is listed: what a stand-in's turn answers. */
  onSaid: ((text: string, where: PretendWhere) => void) | undefined;
  /** The person pressed stop. */
  onStop: (() => void) | undefined;

  constructor(sylo: PretendSylo, now: () => number) {
    this.sylo = sylo;
    this.#now = now;
    sylo.heard = (_socket, frame) => this.#took(frame);
    sylo.replay = (afterSeq) => [
      { type: "presence", state: this.#isThinking ? "thinking" : "idle", since: this.#since },
      ...this.#listed.filter((message) => message.seq > afterSeq),
    ];
  }

  /** Lists a message, and says it to every connection open now. */
  #list(message: Extract<ServerFrame, { type: "message" }>, ...before: ServerFrame[]): void {
    this.#listed.push(message);
    this.sylo.say(...before, message);
  }

  /** The next number of the conversation: a connection made from now on is welcomed at it. */
  #next(): number {
    this.#seq += 1;
    this.sylo.latestSeq = this.#seq;
    return this.#seq;
  }

  #took(frame: ClientFrame): void {
    if (frame.type === "stop") {
      this.onStop?.();
      return;
    }
    if (frame.type !== "send") return;
    const seq = this.#next();
    const at = this.#now();
    const thread = frame.thread === undefined ? {} : { thread: frame.thread };
    this.#list(
      { type: "message", seq, at, from: "person", text: frame.text, clientMessageId: frame.clientMessageId, ...thread },
      { type: "ack", clientMessageId: frame.clientMessageId, seq, at },
    );
    this.#answering = { seq, ...thread };
    this.onSaid?.(frame.text, this.#answering);
  }

  /** Where the running turn's changes are made: the message it answers, in its thread, and the turn's name where your Sylo names it. */
  where(): PretendWhere {
    return this.#turn === undefined ? this.#answering : { ...this.#answering, turn: this.#turn };
  }

  /** A message the person wrote before this device connected, or on another device: listed, and what the next turn answers. */
  personSaid(text: string, thread?: string): number {
    const seq = this.#next();
    const where = thread === undefined ? {} : { thread };
    this.#list({ type: "message", seq, at: this.#now(), from: "person", text, clientMessageId: `elsewhere-${seq}`, ...where });
    this.#answering = { seq, ...where };
    return seq;
  }

  /** Your Sylo starts on a turn: a new one, with a name of its own where it names them. */
  thinks(): void {
    this.#turn = this.sylo.speaks >= TURN_NAMES_MINOR ? `turn-${++this.#turns}` : undefined;
    this.#isThinking = true;
    this.#since = this.#now();
    this.sylo.say({ type: "presence", state: "thinking", since: this.#since });
  }

  /** The turn is over. */
  rests(): void {
    this.#isThinking = false;
    this.#since = this.#now();
    this.sylo.say({ type: "presence", state: "idle", since: this.#since });
  }

  /** The turn takes a step, in the thread it is in: running, until `stepDone`. Returns the step's id. */
  step(label: string): string {
    const stepId = `step-${++this.#made}`;
    this.sylo.say({ type: "step", stepId, state: "running", kind: "memory", label, ...this.#thread() });
    return stepId;
  }

  stepDone(stepId: string, label: string): void {
    this.sylo.say({ type: "step", stepId, state: "done", kind: "memory", label, ...this.#thread() });
  }

  /** Your Sylo writes `text` of a reply: a new one, or more of the one `messageId` names. Returns the reply's id. */
  writes(text: string, messageId: string = `reply-${++this.#made}`): string {
    this.sylo.say({ type: "delta", messageId, text, ...this.#thread(), ...this.#named() });
    return messageId;
  }

  /** The reply is whole, and listed: `text` is all of it. Returns its number in the conversation. */
  lands(messageId: string, text: string): number {
    const seq = this.#next();
    this.#list({ type: "message", seq, at: this.#now(), from: "sylo", text, messageId, ...this.#thread(), ...this.#named() });
    return seq;
  }

  /** A line of your Sylo's that neither a turn nor a run wrote, such as one about its routines: whole at once, and naming neither. */
  notice(text: string): number {
    const messageId = `line-${++this.#made}`;
    this.sylo.say({ type: "delta", messageId, text });
    const seq = this.#next();
    this.#list({ type: "message", seq, at: this.#now(), from: "sylo", text, messageId });
    return seq;
  }

  /** A background run writes `text` of a report, in the thread `thread` when it is in one. Returns the report's id. */
  runWrites(text: string, runId: string, thread?: string, messageId: string = `report-${++this.#made}`): string {
    this.sylo.say({ type: "delta", messageId, text, ...(thread === undefined ? {} : { thread }), runId });
    return messageId;
  }

  /** The run's report is whole, and listed. Returns its number in the conversation. */
  runLands(messageId: string, text: string, runId: string, thread?: string): number {
    const seq = this.#next();
    this.#list({ type: "message", seq, at: this.#now(), from: "sylo", text, messageId, runId, ...(thread === undefined ? {} : { thread }) });
    return seq;
  }

  /** A whole reply at once, with nothing seen being written. Returns its id. */
  says(text: string): string {
    const messageId = `reply-${++this.#made}`;
    this.lands(messageId, text);
    return messageId;
  }

  #thread(): { thread?: string } {
    return this.#answering.thread === undefined ? {} : { thread: this.#answering.thread };
  }

  #named(): { turn?: string } {
    return this.#turn === undefined ? {} : { turn: this.#turn };
  }
}
