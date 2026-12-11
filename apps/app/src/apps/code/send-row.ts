/**
 * The one machine a sent row's delivery runs through. Pure: it holds no clock and does no I/O, the store holds the rows and runs the effects it names.
 *
 *   sending(key) -- ok --------------> delivered
 *   sending(key) -- no connection ---> queued(key)     (the words never left: the computer or the link is away; they go, in order, under the same key, when it is back)
 *   queued(key) -- go ---------------> sending(key)    (the same key: the computer was never asked, so this is the first try)
 *   sending(key) -- definite --------> not_sent        (nothing left this device, or the edge refused before the call went out)
 *   sending(key) -- anything else ---> unknown(key)    (the words may have landed: only ever checked, never sent again)
 *   unknown(key) -- CameBack / up ---> checking(key)   (effect: ask the computer under the same key, which never writes)
 *   checking(key) -- ok -------------> delivered
 *   checking(key) -- not sent -------> not_sent
 *   checking(key) -- cannot tell ----> manual          (an older computer or Sylo, or a record that cannot be read)
 *   checking(key) -- older computer -> sending(key)    (within 9 minutes of the try: the computer still holds the call's result, so the same key goes again; later: manual, late)
 *   checking(key) -- lost -----------> unknown         (waits for the next CameBack)
 *   not_sent -- Retry ---------------> sending(fresh key)
 *   unknown / checking -- Retry -----> sending(the row's own key; the row says "Not sent" once NOT_SENT_AFTER_MS has passed)
 *   manual -- Send again ------------> sending(the row's own key: the computer that got the words answers from its record)
 *
 * A fresh key is made only from `not_sent` (the person pressed Retry); `manual` (Send again) reuses its own key, and the store gets it from
 * the event, so nothing else in the app can send the same words twice. `unknown` and `checking` have no button: they resolve on their own.
 */
import { NOT_SENT_AFTER_MS } from "@/features/chat/send-foot";
import type { Outcome } from "./source";

/** How long the computer keeps the key of words it was given (device-host spec, change host-send-once: 24 hours), less a margin: past it a key names nothing. */
export const HOST_KEEPS_MS = 23 * 60 * 60_000;

/** Where a row's words are going: all a check or a try needs of the session, so a row never depends on the list still naming it. */
export interface RowTo {
  readonly host: string;
  readonly run?: string | undefined;
  readonly session?: string | undefined;
}

export type RowState =
  | { readonly kind: "sending"; readonly key: string; readonly at: number }
  | { readonly kind: "queued"; readonly key: string; readonly at: number }
  /** `owner`: the program that owns the session has not taken the words yet (it queued them behind its turn, or holds them for the person); absent when it took them. */
  | { readonly kind: "delivered"; readonly owner?: "queued" | "held" }
  | { readonly kind: "not_sent"; readonly reason?: string | undefined }
  | { readonly kind: "unknown"; readonly key: string; readonly at: number; readonly lost?: number }
  | { readonly kind: "checking"; readonly key: string; readonly at: number; readonly lost?: number }
  /** `late`: the computer could not say, and it no longer holds the call's result, so the words are not sent again on their own ("Not sure this went. Send again?"). */
  | { readonly kind: "manual"; readonly key: string; readonly late?: true; readonly doubt?: true; readonly at?: number };

/** A computer that came back online, or the link to Sylo that came back: the one event that wakes everything that waited for either. */
export type CameBack = { readonly host: string } | { readonly link: true };

/** What a note under the composer waits for before it is stale: a computer to come back, or the link. */
export type Waits = { readonly host: string } | "link";

export type RowEvent =
  | { readonly on: "answer"; readonly key: string; readonly answer: Outcome; readonly now: number; readonly up: boolean }
  | { readonly on: "checked"; readonly key: string; readonly answer: Outcome; readonly now: number; readonly up: boolean; readonly resent?: true }
  | { readonly on: "cameBack"; readonly now: number }
  | { readonly on: "tick"; readonly now: number; readonly since: number }
  | { readonly on: "go"; readonly now: number }
  | { readonly on: "retry"; readonly key: string; readonly now: number }
  | { readonly on: "sendAgain"; readonly key: string; readonly now: number }
  | { readonly on: "load"; readonly now: number };

export type RowEffect = { readonly do: "check"; readonly key: string } | { readonly do: "resend"; readonly key: string };

/**
 * How long after an attempt that may have reached a computer the same words may go again under the same request key: the computer keeps a call's result for ten minutes
 * (`KEEP_RESULTS_MS`) and answers a repeat without running it again, so a minute is left for the clocks. Past it, a repeat could run twice and only the person sends it again.
 * A send that certainly never left (`queued`) has no such limit.
 */
export const RESEND_WITHIN_MS = 9 * 60_000;

/**
 * How long, as the store has watched it, a row may stay in doubt (`unknown` or `checking`) before it is handed to the person as "Not sure this went": whatever the link and the computer are doing, no check
 * answered in this time, so the row never waits on one for ever. Its key is still on the computer, so a later check that proves the words went still turns it to delivered.
 */
export const DOUBT_MS = NOT_SENT_AFTER_MS;

/** How long a row handed over for doubt waits before another check is asked, when the computer or the link is back and up. */
export const PROBE_MS = 30_000;

/** How many checks may be lost with the computer and the link both up before the person is asked to look. */
export const LOST_CHECKS = 3;

export const sending = (key: string, now: number): RowState => ({ kind: "sending", key, at: now });
export const queued = (key: string, now: number): RowState => ({ kind: "queued", key, at: now });

/** Whether a definite no is only that the computer or the link is away (nothing reached anyone, so the key is unused): the words wait and go when it is back. */
export const awaitsConnection = (answer: Outcome): boolean => !answer.ok && definiteOf(answer) && waitsOf(answer.code, "") !== undefined;

/**
 * Whether an answer to words says that nothing was written: the one place that is decided. Only these are certain, and each is "no" for the same reason, that no call
 * had gone out: the connection could not carry the frame, the edge turned it down before it called the computer (`refused`), or the computer said under a check that
 * it has nothing for the key. Everything else (a plain `failed`, no answer, an answer that was not one, "cannot tell", a connection dropped after the words left) may
 * have come after the words were written, and is not a "no".
 */
export function definiteOf(answer: Outcome): boolean {
  if (answer.ok) return false;
  return answer.refused === true || answer.code === "not_sent" || refusedBeforeWords(answer);
}

/** The details of `not_allowed` the computer decides before it writes anything to a session (device-host spec, rules 57 and 64, and 109 for a resume). */
const BEFORE_THE_WORDS = new Set([
  "ended",
  "closed",
  "moved",
  "unguarded",
  "open",
  "running_elsewhere",
  "mode",
  "sandbox",
  "mode_declined",
  "model_declined",
  "declined",
  "no_approval_place",
]);
/** The codes under which the computer never reached the session at all. */
const NEVER_REACHED = new Set(["not_found", "outside_folders", "folder_access", "needs_permission", "app_missing", "device_required"]);

/**
 * A refusal the computer made before it wrote the words, though it says `failed` (its call had passed its commit point by then, so the wire cannot call it `refused`):
 * the words are not in the session. Such an answer is a no, never a doubt to check, so a refusal is always said and never waits as "Checking".
 */
export function refusedBeforeWords(answer: Outcome): boolean {
  if (answer.ok) return false;
  if (answer.code === "unsupported" && answer.detail === "attach") return true;
  return NEVER_REACHED.has(answer.code) || (answer.code === "not_allowed" && answer.detail !== undefined && BEFORE_THE_WORDS.has(answer.detail));
}

/**
 * What a `not_found` with no detail means where it is read: the wire has no detail for it, so the screen that knows what went with the words names it. `says` is
 * `folder` (the folder of a new session is gone), `attached` (a picture or file that went with the words is gone) or none; any other answer keeps its own detail.
 */
export function notFoundDetail(code: string, detail: string | undefined, says: "folder" | "attached" | undefined): string | undefined {
  return code === "not_found" && detail === undefined ? says : detail;
}

/** The computer cannot say what became of the key (an older computer or Sylo, or a record it cannot read). */
const cannotTell = (answer: Outcome): boolean => !answer.ok && (answer.code === "unsupported" || (answer.code === "failed" && answer.detail === "unconfirmed"));

/** What a note made of this refusal waits for, from the host the request was addressed to; none when nothing coming back would end it. */
export function waitsOf(code: string, host: string): Waits | undefined {
  if (code === "offline") return { host };
  if (code === "unavailable" || code === "no_answer" || code === "no_keys") return "link";
  return undefined;
}

/** Whether a return ends what waits for `waits`. A return of the link ends every one. */
export function covers(came: CameBack, waits: Waits): boolean {
  if ("link" in came) return true;
  return waits !== "link" && waits.host === came.host;
}

/** Whether a return covers the row going to `host`: a return of the link covers every host. */
export const coversHost = (came: CameBack, host: string): boolean => covers(came, { host });

/** A delivered row, with the owner's word where it has not taken the words yet. */
const deliveredOf = (answer: Extract<Outcome, { ok: true }>): RowState =>
  answer.delivery === "queued" || answer.delivery === "held" ? { kind: "delivered", owner: answer.delivery } : { kind: "delivered" };

const NONE: readonly RowEffect[] = [];
const stay = (state: RowState) => ({ state, effects: NONE });
const stale = (state: RowState, now: number): boolean => "at" in state && state.at !== undefined && now - state.at >= HOST_KEEPS_MS;
/** The row's key may be asked about only while the computer still holds it: past that the person looks, and nothing is asked. */
function check(state: Extract<RowState, { key: string }>, now: number): { state: RowState; effects: readonly RowEffect[] } {
  if (stale(state, now)) return stay({ kind: "manual", key: state.key });
  const at = "at" in state ? (state.at ?? now) : now;
  const lost = "lost" in state ? state.lost : undefined;
  return { state: { kind: "checking", key: state.key, at, ...(lost === undefined ? {} : { lost }) }, effects: [{ do: "check", key: state.key }] };
}

export function next(state: RowState, event: RowEvent): { readonly state: RowState; readonly effects: readonly RowEffect[] } {
  switch (event.on) {
    case "answer": {
      // a late answer to a key the row no longer goes under (or after the row moved on) is nothing. The send's own answer still ends a row a check has taken over
      // (the edge's answer to the call that was in flight when the computer restarted): ok or a definite no ends it, anything else leaves it as it is
      if (state.kind === "unknown" || state.kind === "checking" || (state.kind === "manual" && state.doubt === true)) {
        if (state.key !== event.key) return stay(state);
        if (event.answer.ok) return stay(deliveredOf(event.answer));
        if (definiteOf(event.answer)) return stay({ kind: "not_sent", reason: event.answer.code });
        return stay(state);
      }
      if (state.kind !== "sending" || state.key !== event.key) return stay(state);
      if (event.answer.ok) return stay(deliveredOf(event.answer));
      if (awaitsConnection(event.answer)) return stay(queued(state.key, state.at));
      if (definiteOf(event.answer)) return stay({ kind: "not_sent", reason: event.answer.code });
      const unknown = { kind: "unknown" as const, key: state.key, at: state.at };
      return event.up ? check(unknown, event.now) : stay(unknown);
    }
    case "checked": {
      // a row handed over for doubt learns what a later check proves: delivered, or not sent; anything inconclusive leaves it in the person's hands
      if (state.kind === "manual" && state.doubt === true) {
        if (state.key !== event.key) return stay(state);
        if (event.answer.ok) return stay(deliveredOf(event.answer));
        if (event.answer.code === "not_sent" || refusedBeforeWords(event.answer)) return stay({ kind: "not_sent", reason: event.answer.code });
        // a computer that cannot tell is asked no more: the person decides, with the "late" wording once the computer no longer holds the call's result
        if (cannotTell(event.answer))
          return stay(
            state.at !== undefined && event.now - state.at >= RESEND_WITHIN_MS
              ? { kind: "manual", key: state.key, late: true }
              : { kind: "manual", key: state.key },
          );
        return stay(state);
      }
      if (state.kind !== "checking" || state.key !== event.key) return stay(state);
      if (event.answer.ok) return stay(deliveredOf(event.answer));
      if (!event.answer.ok && event.answer.code === "not_sent") return stay({ kind: "not_sent", reason: "not_sent" });
      // a refusal under a check is the refusal the words met: they are not there, and the row says so instead of asking again
      if (refusedBeforeWords(event.answer)) return stay({ kind: "not_sent", reason: event.answer.code });
      if (cannotTell(event.answer)) {
        // a computer that keeps no record of keys (`unsupported`) still answers a repeat of the call from its ten minutes of results: within nine of the attempt the same key
        // goes again, once, as a send; later it is the person's call. A computer that said it cannot tell (`unconfirmed`) has the key on record and would say the same
        if (!event.answer.ok && event.answer.code === "unsupported" && "at" in state) {
          if (event.resent !== true && event.now - state.at < RESEND_WITHIN_MS)
            return { state: sending(state.key, state.at), effects: [{ do: "resend", key: state.key }] };
          return stay(event.now - state.at < RESEND_WITHIN_MS ? { kind: "manual", key: state.key } : { kind: "manual", key: state.key, late: true });
        }
        return stay({ kind: "manual", key: state.key });
      }
      // lost before the computer: nothing learned. While the computer and the link are down the next return asks again. While both are up nothing is coming back, so it is
      // asked again at the next tick, a few times (the edge's busy and budget answers pass), and then the person is asked to look: a row is never left checking
      // A check the link never carried (refused on this device, or by the edge before it asked the computer) is no evidence of anything: it waits for the next tick or return
      if (!event.answer.ok && event.answer.refused === true && waitsOf(event.answer.code, "") !== undefined)
        return stay({ kind: "unknown", key: state.key, at: state.at, lost: state.lost ?? 0 });
      const lost = (state.lost ?? 0) + (event.up ? 1 : 0);
      if (lost >= LOST_CHECKS) return stay({ kind: "manual", key: state.key });
      return stay({ kind: "unknown", key: state.key, at: state.at, lost });
    }
    case "cameBack":
      // a row still sending is checked the moment the computer is back too: its own call may be on a connection that no longer exists
      if (state.kind === "manual" && state.doubt === true) {
        return state.at !== undefined && event.now - state.at >= HOST_KEEPS_MS
          ? stay({ kind: "manual", key: state.key })
          : { state, effects: [{ do: "check", key: state.key }] };
      }
      return state.kind === "unknown" ? check(state, event.now) : stay(state);
    case "tick":
      if ((state.kind === "unknown" || state.kind === "checking") && event.now - event.since >= DOUBT_MS)
        return stay({ kind: "manual", key: state.key, doubt: true, at: state.at });
      return stay(state);
    case "go":
      // the time of the first try, which the nine minutes count from: `at` was when the words were written
      return state.kind === "queued" ? stay(sending(state.key, event.now)) : stay(state);
    case "retry":
      return state.kind === "not_sent" ? stay(sending(event.key, event.now)) : stay(state);
    case "sendAgain":
      // Retry on words still being checked (the row says "Not sent" after NOT_SENT_AFTER_MS): the same key goes again, so a computer that has them answers from its record
      return state.kind === "manual" || state.kind === "unknown" || state.kind === "checking" || state.kind === "sending" || state.kind === "queued"
        ? stay(sending(event.key, event.now))
        : stay(state);
    case "load": {
      // an app that was closed on words in flight does not know what became of them; past the key's keeping, only the person can
      if (state.kind === "sending" || state.kind === "unknown" || state.kind === "checking")
        return stay(stale(state, event.now) ? { kind: "manual", key: state.key } : { kind: "unknown", key: state.key, at: state.at });
      return stay(state);
    }
  }
}

/** Whether the row is waiting on an answer or a check: the states that are neither a result nor in the person's hands. */
export const isOpen = (state: RowState): boolean =>
  state.kind === "sending" || state.kind === "queued" || state.kind === "unknown" || state.kind === "checking";
