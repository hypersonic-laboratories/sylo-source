// Phone calls as a client holds them (docs/specs/client-protocol/v1.md, rules 697 to 724): each call as its latest `call` said it, with its
// lines in `id` order, the latest frame of each and none taken back (rule 703); the person's notes and End (rules 706 to 708), End sent again
// after each `welcome` until its result comes or the call ends; and the one listen-in this connection may hold (rules 721 and 722). The
// session owns one and hands it frames; a screen reads the calls and the events.
//
// A call's members, lines and notes are the person's content (rule 724): held here in memory for the screens, never told to a log.

import {
  CALL_MINOR,
  type CallFrame,
  type CallGoneFrame,
  type CallLineFrame,
  type CallListenEndFrame,
  type CallListenOfferFrame,
  type CallResultFrame,
  liveCallStates,
} from "./call.ts";
import { encodeClientFrame } from "./codec.ts";
import type { ChatEvent } from "./session.ts";

/** One line of a call as a client shows it: the latest frame under its `id` (rule 703). */
export interface CallLine {
  readonly id: number;
  readonly speaker: NonNullable<CallLineFrame["speaker"]>;
  readonly kind: NonNullable<CallLineFrame["kind"]>;
  readonly text?: string;
  readonly at: number;
  readonly lengthMs?: number;
  /** False only while your Sylo's words are being spoken. */
  readonly final: boolean;
}

/** A call as a client holds it: its latest `call` and its lines in `id` order. */
export interface HeldCall {
  readonly call: CallFrame;
  readonly lines: readonly CallLine[];
}

/** The call ops a client sends that a `call_result` answers (rule 708). */
export type CallOp = "note" | "end" | "listen" | "listen_answer";

/** What a listen-in's offer holds for the device's peer connection (rule 721). */
export type CallListenOffer = Omit<CallListenOfferFrame, "type" | "opId">;

/** What the session tells of calls (`ChatEvent` lists each). */
export type CallEvent = Extract<ChatEvent, { readonly kind: "call" | "call_gone" | "call_op" | "call_listen" | "call_listen_end" }>;

/** What the session lends its calls: the connection as it stands, ids, and where frames and events go. */
export interface CallLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly newId: () => string;
  readonly send: (wire: string) => void;
  readonly tell: (event: CallEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is sent next. */
  readonly signIfNeeded: () => void;
}

/** The most lines held for one call: a 15-minute call has a few hundred; this bounds what a broken stream could make. */
export const MAX_HELD_LINES = 2000;

/** `lines` with `frame` applied (rule 703): a line under an `id` held replaced whole, one with `gone` dropped, the rest in `id` order. */
export function withLine(lines: readonly CallLine[], frame: CallLineFrame): readonly CallLine[] {
  const kept = lines.filter((each) => each.id !== frame.id);
  if (frame.gone === true || frame.speaker === undefined || frame.kind === undefined || frame.at === undefined) {
    return kept.length === lines.length ? lines : kept;
  }
  const line: CallLine = {
    id: frame.id,
    speaker: frame.speaker,
    kind: frame.kind,
    ...(frame.text === undefined ? {} : { text: frame.text }),
    at: frame.at,
    ...(frame.lengthMs === undefined ? {} : { lengthMs: frame.lengthMs }),
    final: frame.final ?? true,
  };
  const at = kept.findIndex((each) => each.id > line.id);
  const next = at === -1 ? [...kept, line] : [...kept.slice(0, at), line, ...kept.slice(at)];
  return next.length > MAX_HELD_LINES ? next.slice(next.length - MAX_HELD_LINES) : next;
}

/** Whether a call is up or on its way, which a note and End may name (rules 706 and 707). */
export function isLiveCall(call: Pick<CallFrame, "state">): boolean {
  return liveCallStates.has(call.state);
}

export class HeldCalls {
  readonly #link: CallLink;
  readonly #calls = new Map<string, HeldCall>();
  /** Lines taken back, by call: never shown again, whatever comes after (rule 703). */
  readonly #gone = new Map<string, Set<number>>();
  /** The ops sent and not yet answered, by `opId`. */
  readonly #ops = new Map<string, { readonly op: CallOp; readonly callId: string }>();
  /** End, by call: its `opId`, sent again after each `welcome` until its result or the call's end (rule 708). */
  readonly #ends = new Map<string, string>();
  /** The listen-in asked for and not yet offered: its `opId` and call. */
  #asking: { readonly opId: string; readonly callId: string; closed: boolean } | undefined;
  /** The listen-in this connection holds (rule 721): one at most. */
  #listening: { readonly listen: string; readonly callId: string } | undefined;
  readonly #announced = new Set<string>();

  constructor(link: CallLink) {
    this.#link = link;
  }

  /** Whether this connection carries calls: open, of `CALL_MINOR` or more (rule 723). */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= CALL_MINOR;
  }

  get calls(): ReadonlyMap<string, HeldCall> {
    return this.#calls;
  }

  /** The listen-in this connection holds, if any. */
  get listening(): { readonly listen: string; readonly callId: string } | undefined {
    return this.#listening;
  }

  /** Tell Sylo (rule 706): a note only your Sylo hears. Never sent again: one this device can't tell arrived might be heard twice. */
  note(callId: string, text: string): string | undefined {
    return this.#sendOp("note", callId, (opId) => ({ type: "call_note", opId, callId, text }));
  }

  /** End (rule 707): held and sent again after each `welcome` until its result comes or the call ended. */
  end(callId: string): string | undefined {
    const held = this.#ends.get(callId);
    if (held !== undefined) {
      return held;
    }
    const call = this.#calls.get(callId)?.call;
    if (call === undefined || !isLiveCall(call)) {
      this.#link.tell({ kind: "call_op", op: "end", callId, outcome: "closed" });
      return undefined;
    }
    const opId = this.#link.newId();
    this.#ends.set(callId, opId);
    this.#ops.set(opId, { op: "end", callId });
    if (this.takes) {
      this.#link.signIfNeeded();
      this.#link.send(encodeClientFrame({ type: "call_end", opId, callId }));
    }
    this.#link.tell({ kind: "call_op", op: "end", callId, opId, outcome: this.takes ? "sent" : "held" });
    return opId;
  }

  /** Asks to hear a call (rule 721); a second ask ends the first, as the server does. */
  listen(callId: string): string | undefined {
    const opId = this.#sendOp("listen", callId, (id) => ({ type: "call_listen", opId: id, callId }));
    if (opId !== undefined) {
      this.#asking = { opId, callId, closed: false };
    }
    return opId;
  }

  /** The listening device's session description for the offer `listen` named (rule 721). */
  answerListen(listen: string, sdp: string): string | undefined {
    const held = this.#listening;
    if (held === undefined || held.listen !== listen || !this.takes) {
      this.#link.tell({ kind: "call_op", op: "listen_answer", callId: held?.callId ?? "", outcome: this.takes ? "closed" : "offline" });
      return undefined;
    }
    const opId = this.#link.newId();
    this.#ops.set(opId, { op: "listen_answer", callId: held.callId });
    this.#link.send(encodeClientFrame({ type: "call_listen_answer", opId, listen, sdp }));
    this.#link.tell({ kind: "call_op", op: "listen_answer", callId: held.callId, opId, outcome: "sent" });
    return opId;
  }

  /** Stops the listen-in this connection holds (rule 722): it ends at once here; the server's `call_listen_end` that follows is dropped. */
  closeListen(): void {
    const held = this.#listening;
    if (this.#asking !== undefined) {
      // an offer still on its way is closed as it comes: the server holds that listen-in until told
      this.#asking.closed = true;
    }
    if (held === undefined) {
      return;
    }
    this.#listening = undefined;
    if (this.takes) {
      this.#link.send(encodeClientFrame({ type: "call_listen_close", listen: held.listen }));
    }
    this.#link.tell({ kind: "call_listen_end", listen: held.listen, callId: held.callId, reason: "closed" });
  }

  #sendOp(op: "note" | "listen", callId: string, frame: (opId: string) => Parameters<typeof encodeClientFrame>[0]): string | undefined {
    if (!this.takes) {
      this.#link.tell({ kind: "call_op", op, callId, outcome: this.#link.open() ? "unsupported" : "offline" });
      return undefined;
    }
    const call = this.#calls.get(callId)?.call;
    if (call === undefined || !isLiveCall(call)) {
      this.#link.tell({ kind: "call_op", op, callId, outcome: "closed" });
      return undefined;
    }
    const opId = this.#link.newId();
    let wire: string;
    try {
      wire = encodeClientFrame(frame(opId));
    } catch {
      this.#link.tell({ kind: "call_op", op, callId, outcome: "malformed" });
      return undefined;
    }
    this.#ops.set(opId, { op, callId });
    this.#link.signIfNeeded();
    this.#link.send(wire);
    this.#link.tell({ kind: "call_op", op, callId, opId, outcome: "sent" });
    return opId;
  }

  callFrame(frame: CallFrame): void {
    this.#announced.add(frame.callId);
    const held = this.#calls.get(frame.callId);
    this.#calls.set(frame.callId, { call: frame, lines: held?.lines ?? [] });
    if (!isLiveCall(frame)) {
      this.#ends.delete(frame.callId);
      if (this.#listening?.callId === frame.callId) {
        const { listen } = this.#listening;
        this.#listening = undefined;
        this.#link.tell({ kind: "call_listen_end", listen, callId: frame.callId, reason: "ended" });
      }
    }
    this.#link.tell({ kind: "call", callId: frame.callId });
  }

  callLineFrame(frame: CallLineFrame): void {
    const held = this.#calls.get(frame.callId);
    const taken = this.#gone.get(frame.callId) ?? new Set<number>();
    if (held === undefined || taken.has(frame.id)) {
      return;
    }
    if (frame.gone === true) {
      taken.add(frame.id);
      this.#gone.set(frame.callId, taken);
    }
    const lines = withLine(held.lines, frame);
    if (lines !== held.lines) {
      this.#calls.set(frame.callId, { call: held.call, lines });
      this.#link.tell({ kind: "call", callId: frame.callId });
    }
  }

  callResultFrame(frame: CallResultFrame): void {
    const op = this.#ops.get(frame.opId);
    if (op === undefined) {
      return;
    }
    this.#ops.delete(frame.opId);
    if (op.op === "end" && this.#ends.get(op.callId) === frame.opId) {
      this.#ends.delete(op.callId);
    }
    if (op.op === "listen" && this.#asking?.opId === frame.opId) {
      this.#asking = undefined;
    }
    this.#link.tell({
      kind: "call_op",
      op: op.op,
      callId: op.callId,
      opId: frame.opId,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
    });
  }

  callGoneFrame(frame: CallGoneFrame): void {
    this.#announced.add(frame.callId);
    if (this.#calls.delete(frame.callId)) {
      this.#gone.delete(frame.callId);
      this.#ends.delete(frame.callId);
      this.#link.tell({ kind: "call_gone", callId: frame.callId });
    }
  }

  callListenOfferFrame(frame: CallListenOfferFrame): void {
    const asked = this.#asking;
    if (asked === undefined || asked.opId !== frame.opId) {
      return;
    }
    this.#asking = undefined;
    this.#ops.delete(frame.opId);
    if (asked.closed) {
      this.#link.send(encodeClientFrame({ type: "call_listen_close", listen: frame.listen }));
      return;
    }
    this.#listening = { listen: frame.listen, callId: frame.callId };
    const { type: _type, opId, ...offer } = frame;
    this.#link.tell({ kind: "call_listen", opId, callId: frame.callId, offer });
  }

  callListenEndFrame(frame: CallListenEndFrame): void {
    const held = this.#listening;
    if (held === undefined || held.listen !== frame.listen) {
      return;
    }
    this.#listening = undefined;
    this.#link.tell({ kind: "call_listen_end", listen: frame.listen, callId: held.callId, reason: frame.reason });
  }

  /** The connection closed: a listen-in goes with it (rule 722), and no answer to an op still out will come, but End's, which goes again. */
  disconnected(): void {
    for (const [opId, op] of this.#ops) {
      if (op.op !== "end") {
        this.#ops.delete(opId);
        this.#link.tell({ kind: "call_op", op: op.op, callId: op.callId, opId, outcome: "offline" });
      }
    }
    this.#asking = undefined;
    const held = this.#listening;
    if (held !== undefined) {
      this.#listening = undefined;
      this.#link.tell({ kind: "call_listen_end", listen: held.listen, callId: held.callId, reason: "unavailable" });
    }
  }

  /** A `welcome` opened the connection: the sync names the calls again, and End still unanswered goes again with its `opId` (rule 708). */
  welcomed(): void {
    this.#announced.clear();
    if (!this.takes) {
      return;
    }
    for (const [callId, opId] of this.#ends) {
      this.#link.send(encodeClientFrame({ type: "call_end", opId, callId }));
    }
  }

  /**
   * The sync is over (rule 709): it named every call not in a final state, so one held as live that it didn't name is no longer up, and
   * goes. Ended calls it no longer names are kept until their `call_gone`.
   */
  synced(): void {
    if (!this.takes) {
      return;
    }
    for (const [callId, held] of [...this.#calls]) {
      if (isLiveCall(held.call) && !this.#announced.has(callId)) {
        this.#calls.delete(callId);
        this.#ends.delete(callId);
        this.#link.tell({ kind: "call_gone", callId });
      }
    }
  }
}
