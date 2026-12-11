/**
 * The phone calls your Sylo makes for you: ONE store, because a call outlives every screen that shows it. The full screen (/call), the call
 * in the nav or as a floating card (CallDock) and each call's card in the chat all read it; closing the full screen only minimizes the
 * call, it never stops it.
 *
 * Every call here is held as the client protocol holds it (`call` and its lines, rules 697 to 705: features/call/model.ts reads it in
 * words). The live chat's calls come from your Sylo's own frames (./link.ts); in a dev build the sample call (./sample.ts) plays the same
 * shapes, behind dev routes alone. What the person does goes to whoever holds the call:
 *
 *   useCall.getState().tell("Ask if they do saltwater pools")   // a note only your Sylo hears (rule 706)
 *   useCall.getState().hangUp()                                  // End: your Sylo says goodbye first (rule 707)
 *   useCall.getState().answer(callId, { ask: 1, reply: "Thursday 9 AM" })   // the ask the call waits on, from the call screen or its card
 *   useCall.getState().toggleListening()                         // listen in (rule 721)
 */
import type { HeldCall } from "@sylo/protocol/client/call-held";
import { create } from "zustand";

import { type AskedCards, withAsked } from "./ask-fold";
import { type CallStatus, currentCall, statusOf } from "./model";

export type { CallStatus } from "./model";

/** Who holds a call: your Sylo, over the live chat's connection, or the dev build's sample. */
export type CallSource = "live" | "sample";

/** Listening in: off, its offer and peer on their way, or the call's audio playing. */
export type ListenState = "off" | "connecting" | "on";

/**
 * An answer to a call's ask: one of its quick replies, by label, or the person's own words, and the question it is for (its number in the
 * call: they restart at 1 on every call, so the call names the rest). An answer is for that question only.
 */
export type AskAnswer = ({ readonly reply: string } | { readonly words: string }) & { readonly ask: number };

/** What acts on the calls of one source. */
export interface CallDriver {
  note(callId: string, text: string): void;
  end(callId: string): void;
  listen(callId: string, on: boolean): void;
  /** Whether the question was still the one the call waits on and the answer went out; false: nothing was sent. */
  answer(callId: string, answer: AskAnswer): boolean;
}

type CallStore = {
  calls: Readonly<Record<string, HeldCall>>;
  sources: Readonly<Record<string, CallSource>>;
  /** The call the screen and the call in the nav show (./model.ts `currentCall`), and its coarse state. */
  current: string | null;
  status: CallStatus;
  /** The call opened, or the one that became current: it stays on screen once it ends, until Done. */
  wanted: string | null;
  /** Calls the person put away with Done: the call in the nav no longer shows them. */
  dismissed: Readonly<Record<string, true>>;
  /** The ask cards seen, by card id: the chat folds them into the call's ask, and keeps them folded once answered (./ask-fold.ts). */
  asked: AskedCards;
  listening: ListenState;
  /** Why listening stopped or couldn't start, one line, until the next try. */
  listenProblem: string | null;
  /** Replaces every call of `source` with `calls`. */
  put: (source: CallSource, calls: readonly HeldCall[]) => void;
  /** Puts `callId` on the screen. */
  open: (callId: string) => void;
  /** A private note to your Sylo on `callId` (the call on screen when omitted). */
  tell: (note: string, callId?: string) => void;
  hangUp: (callId?: string) => void;
  /** Answers the call's ask; whether it was still open and the answer went out. */
  answer: (callId: string, answer: AskAnswer) => boolean;
  toggleListening: () => void;
  setListening: (state: ListenState, problem?: string) => void;
  /** Done: the current call goes from the screen and the nav. */
  clear: () => void;
};

const drivers: Partial<Record<CallSource, CallDriver>> = {};

/** Registers what acts on `source`'s calls; returns the unregister. */
export function driveCalls(source: CallSource, driver: CallDriver): () => void {
  drivers[source] = driver;
  return () => {
    if (drivers[source] === driver) delete drivers[source];
  };
}

function driverOf(state: Pick<CallStore, "sources">, callId: string): CallDriver | undefined {
  const source = state.sources[callId];
  return source === undefined ? undefined : drivers[source];
}

function derive(
  calls: Readonly<Record<string, HeldCall>>,
  wanted: string | null,
  dismissed: Readonly<Record<string, true>>,
): Pick<CallStore, "current" | "status" | "wanted"> {
  const shown = Object.fromEntries(Object.entries(calls).filter(([id]) => dismissed[id] === undefined));
  const current = currentCall(shown, wanted);
  return { current, status: statusOf(current === null ? undefined : shown[current]), wanted: current ?? wanted };
}

export const useCall = create<CallStore>()((set, get) => ({
  calls: {},
  sources: {},
  current: null,
  status: "idle",
  wanted: null,
  dismissed: {},
  asked: {},
  listening: "off",
  listenProblem: null,

  put: (source, list) =>
    set((s) => {
      const calls: Record<string, HeldCall> = {};
      const sources: Record<string, CallSource> = {};
      for (const [id, held] of Object.entries(s.calls)) {
        if (s.sources[id] !== source) {
          calls[id] = held;
          sources[id] = s.sources[id] as CallSource;
        }
      }
      for (const held of list) {
        calls[held.call.callId] = held;
        sources[held.call.callId] = source;
      }
      const wanted = s.wanted !== null && calls[s.wanted] === undefined ? null : s.wanted;
      const next = derive(calls, wanted, s.dismissed);
      const listening = next.current === s.current ? s.listening : "off";
      return { calls, sources, ...next, listening, asked: withAsked(s.asked, list) };
    }),

  open: (callId) =>
    set((s) => {
      const { [callId]: _shown, ...dismissed } = s.dismissed;
      return { dismissed, ...derive(s.calls, callId, dismissed) };
    }),

  tell: (note, callId) => {
    const text = note.trim();
    const id = callId ?? get().current;
    if (!text || id === null) return;
    driverOf(get(), id)?.note(id, text);
  },

  hangUp: (callId) => {
    const id = callId ?? get().current;
    if (id === null) return;
    driverOf(get(), id)?.end(id);
  },

  answer: (callId, answer) => driverOf(get(), callId)?.answer(callId, answer) ?? false,

  toggleListening: () => {
    const { current, listening } = get();
    if (current === null) return;
    const on = listening === "off";
    set({ listening: on ? "connecting" : "off", listenProblem: null });
    driverOf(get(), current)?.listen(current, on);
  },

  setListening: (listening, problem) => set({ listening, listenProblem: problem ?? null }),

  clear: () =>
    set((s) => {
      if (s.current !== null && s.listening !== "off") driverOf(s, s.current)?.listen(s.current, false);
      const dismissed = s.current === null ? s.dismissed : { ...s.dismissed, [s.current]: true as const };
      return { dismissed, listening: "off", listenProblem: null, ...derive(s.calls, null, dismissed) };
    }),
}));

/** The call on the screen, as it is held. */
export function useCurrentCall(): HeldCall | undefined {
  return useCall((s) => (s.current === null ? undefined : s.calls[s.current]));
}

/** Whether the current call is the dev build's sample: the screen says no one is being called. */
export function useIsSample(): boolean {
  return useCall((s) => s.current !== null && s.sources[s.current] === "sample");
}
