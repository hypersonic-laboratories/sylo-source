/**
 * The live turn: POST the message, read the stream, hand the store one event at a time. The store
 * never sees the network; this never sees the store. It only translates:
 *
 *  - every server event is stamped with the turn id the app minted when you pressed send, so the
 *    bubble exists the instant you send and nothing depends on the server's ids;
 *  - the server's own `turn.started` is dropped (the app already started the turn);
 *  - `turn.cancelled` is told apart from a failure, and `daily_limit` from the rest;
 *  - a stream that ends without a terminal event, or never opens, becomes an honest failure,
 *    never a turn that spins forever.
 */

import type { LiveEvent } from "@/api";
import { ApiError, streamTurn } from "@/api";
import type { ChatEvent } from "@/mock/events";

export type TurnFailure = "unavailable" | "tookTooLong" | "general" | "daily_limit";

/** What a live turn tells the store: the app's own events, plus the two the prototype never had. */
export type LiveOut =
  | (Exclude<ChatEvent, { type: "turn.failed" | "turn.completed" }> | { type: "turn.cancelled"; turnId: string })
  /** The server's id for the reply this turn writes (what a report names). */
  | { type: "turn.message"; turnId: string; messageId: string }
  /** The safety pass swapped the whole reply for `text`. */
  | { type: "text.replaced"; turnId: string; text: string }
  /** `workedMs`: how long the server says the turn took (its `at` on turn.started to its `at` here), when it said. */
  | { type: "turn.completed"; turnId: string; workedMs?: number }
  | { type: "turn.failed"; turnId: string; failure: TurnFailure; workedMs?: number };

/** A server failure code as the failure the chat store keeps. */
export function failureFor(code: string | undefined): TurnFailure {
  if (code === "daily_limit" || code === "tookTooLong" || code === "unavailable") return code;
  return "general";
}

type Run = {
  turnId: string;
  /** The conversation to send into, made on the first message. */
  conversationId: () => Promise<string>;
  clientMessageId: string;
  text: string;
  signal: AbortSignal;
  emit: (e: LiveOut) => void;
};

/** Run one turn to its end. Never throws: every outcome reaches `emit` as a terminal event. */
export async function runLiveTurn({ turnId, conversationId, clientMessageId, text, signal, emit }: Run): Promise<void> {
  let ended = false;
  const out = (e: LiveOut) => {
    if (ended) return;
    if (e.type === "turn.failed" || e.type === "turn.cancelled" || e.type === "turn.completed") ended = true;
    emit(e);
  };
  try {
    const id = await conversationId();
    if (signal.aborted) return;
    const clock: Clock = { began: NaN };
    for await (const ev of streamTurn(id, clientMessageId, text, signal)) {
      if (signal.aborted) return;
      translate(ev, turnId, out, clock);
      if (ended) return;
    }
    // the stream closed with no terminal event: the connection broke under it
    if (!ended && !signal.aborted) out({ type: "turn.failed", turnId, failure: "unavailable" });
  } catch (e) {
    if (signal.aborted) return;
    if (e instanceof ApiError) {
      if (e.code === "unauthorized") return; // endSession already took the person back to Arrival
      const failure: TurnFailure = e.code === "daily_limit" ? "daily_limit" : e.code === "network" || e.status >= 500 ? "unavailable" : "general";
      out({ type: "turn.failed", turnId, failure });
      return;
    }
    out({ type: "turn.failed", turnId, failure: "unavailable" });
  }
}

/** The server's time for the turn's start, read off its own turn.started. */
type Clock = { began: number };

function worked(ev: LiveEvent, clock: Clock): { workedMs?: number } {
  const ended = ev.at ? Date.parse(ev.at) : NaN;
  return Number.isFinite(ended) && Number.isFinite(clock.began) && ended >= clock.began ? { workedMs: ended - clock.began } : {};
}

function translate(ev: LiveEvent, turnId: string, out: (e: LiveOut) => void, clock: Clock) {
  switch (ev.type) {
    case "turn.started":
      // the app started this turn when you pressed send; the server's clock is kept for how long it took
      clock.began = ev.at ? Date.parse(ev.at) : NaN;
      if (typeof ev.messageId === "string" && ev.messageId) out({ type: "turn.message", turnId, messageId: ev.messageId });
      return;
    case "turn.cancelled":
      out({ type: "turn.cancelled", turnId });
      return;
    case "text.replaced":
      if (typeof ev.text === "string") out({ type: "text.replaced", turnId, text: ev.text });
      return;
    case "turn.failed":
      out({ type: "turn.failed", turnId, failure: failureFor(ev.failure as string), ...worked(ev, clock) });
      return;
    case "turn.completed":
      out({ type: "turn.completed", turnId, ...worked(ev, clock) });
      return;
    default:
      out({ ...ev, turnId } as LiveOut);
  }
}
