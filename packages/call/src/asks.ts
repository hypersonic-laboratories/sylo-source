// Asking the person mid-call, as pure state. When the call needs something only the person knows, your Sylo tells the callee it will check,
// posts the question in the chat with up to four quick replies, and waits while the callee holds. The person's answer goes back into the call
// at once; when the wait runs out, your Sylo says the person will follow up and carries on with what it can.
//
// The rules: at most `ASKS_PER_CALL` asks a call, one open at a time, each waiting the person's `askWait` setting (1 to 5 minutes, 2 when
// unset). An answer inside the wait is `answered` and goes into the call; one after it is `late` and goes only to the chat, for the person's
// own follow-up. An ask's answer is words for the call, never an approval of anything.

/** The most asks one call makes. */
export const ASKS_PER_CALL = 3;
/** The person's wait setting's bounds and default, in minutes. */
export const ASK_WAIT_MINUTES = Object.freeze({ min: 1, max: 5, default: 2 });

/** An ask's wait in ms from the person's `askWait` setting in minutes: whole minutes from 1 to 5, the default for anything else. */
export function askWaitMs(minutes: number | undefined): number {
  const valid = minutes !== undefined && Number.isInteger(minutes) && minutes >= ASK_WAIT_MINUTES.min && minutes <= ASK_WAIT_MINUTES.max;
  return (valid ? minutes : ASK_WAIT_MINUTES.default) * 60_000;
}

export type AskStatus = "open" | "answered" | "timed_out";

export interface Ask {
  /** The ask's number in the call, from 1. */
  readonly id: number;
  readonly question: string;
  readonly options: readonly string[];
  /** When it was asked, ms since the epoch. */
  readonly openedAt: number;
  /** When the wait runs out. */
  readonly until: number;
  readonly status: AskStatus;
  /** The person's answer, in time or late. */
  readonly answer?: string;
  /** Whether the answer came after the wait ran out. */
  readonly late?: boolean;
}

export interface AsksState {
  readonly asks: readonly Ask[];
}

export const NO_ASKS: AsksState = Object.freeze({ asks: Object.freeze([]) });

/** The ask waiting for the person now, if any. */
export function openAsk(state: AsksState): Ask | undefined {
  return state.asks.find((ask) => ask.status === "open");
}

/** How many more asks this call may make. */
export function asksLeft(state: AsksState): number {
  return Math.max(0, ASKS_PER_CALL - state.asks.length);
}

export type OpenResult = { readonly ok: true; readonly state: AsksState; readonly ask: Ask } | { readonly ok: false; readonly refusal: "limit" | "open" };

/** Opens an ask, unless one is open already or the call has made its asks. */
export function startAsk(state: AsksState, input: { question: string; options: readonly string[]; now: number; waitMs: number }): OpenResult {
  if (openAsk(state) !== undefined) {
    return { ok: false, refusal: "open" };
  }
  if (asksLeft(state) === 0) {
    return { ok: false, refusal: "limit" };
  }
  const ask: Ask = {
    id: state.asks.length + 1,
    question: input.question,
    options: input.options,
    openedAt: input.now,
    until: input.now + input.waitMs,
    status: "open",
  };
  return { ok: true, state: { asks: [...state.asks, ask] }, ask };
}

/** What became of an answer: it goes into the call, it goes to the chat only, or there was no such ask (or it has its answer already). */
export type AnswerOutcome = "into_call" | "chat_only" | "ignored";

export interface AnswerResult {
  readonly state: AsksState;
  readonly outcome: AnswerOutcome;
}

function replace(state: AsksState, ask: Ask): AsksState {
  return { asks: state.asks.map((each) => (each.id === ask.id ? ask : each)) };
}

/** The person answered ask `id` at `now`. Inside its wait the answer goes into the call; after it, only to the chat. A second answer is ignored. */
export function answerAsk(state: AsksState, id: number, answer: string, now: number): AnswerResult {
  const ask = state.asks.find((each) => each.id === id);
  if (ask === undefined || ask.answer !== undefined) {
    return { state, outcome: "ignored" };
  }
  if (ask.status === "open" && now < ask.until) {
    return { state: replace(state, { ...ask, status: "answered", answer }), outcome: "into_call" };
  }
  return { state: replace(state, { ...ask, status: "timed_out", answer, late: true }), outcome: "chat_only" };
}

/** Times out the open ask whose wait has run out by `now`; the ask returned is the one the call must now say the follow-up line for. */
export function expireAsks(state: AsksState, now: number): { readonly state: AsksState; readonly expired?: Ask } {
  const ask = openAsk(state);
  if (ask === undefined || now < ask.until) {
    return { state };
  }
  const expired: Ask = { ...ask, status: "timed_out" };
  return { state: replace(state, expired), expired };
}

/** When the host should next call `expireAsks`, or undefined with no ask open. */
export function nextAskDeadline(state: AsksState): number | undefined {
  return openAsk(state)?.until;
}

/** Closes the open ask when the call ends before an answer: it timed out as far as the call is concerned, and a later answer goes to the chat. */
export function closeAsks(state: AsksState): AsksState {
  const ask = openAsk(state);
  return ask === undefined ? state : replace(state, { ...ask, status: "timed_out" });
}
