/**
 * A phone call your Sylo makes, in words: what its card in the chat, the call screen and the call in the nav say about it at each moment,
 * worked out from the call as the client protocol holds it (`call` and its lines, rules 697 to 705) and nothing else. Pure, so every state
 * is tested without a screen.
 *
 *   const card = callCard(held, { now, sylo: "Sylo" });   // the card: its title, one status line, the facts, what can be pressed
 *   phaseOf(held.call)                                     // "calling" · "live" · "asking" · "ended" · …
 *   speaking(held)                                         // "sylo" while your Sylo's words are being spoken
 *
 * One card changes with the call: refused (with "call them yourself"), waiting on its approval, not placed, calling, live, asking you,
 * and how it ended (done, booked, failed, a voicemail left, no answer, busy, cut for Sparks, ended by you). Words get to the point: one line
 * each, the business's name where it helps.
 */

import { t } from "@lingui/core/macro";
import type { CallFrame, CallOutcome } from "@sylo/protocol/client/call";
import type { CallLine, HeldCall } from "@sylo/protocol/client/call-held";
import { nanpText } from "../../core/chat/approval";

/** Where a call stands, as the screens group its states. */
export type CallPhase = "refused" | "approving" | "unplaced" | "calling" | "live" | "asking" | "ended";

/** The card's light: live and moving, needing you, settled well, settled quietly, or a problem. */
export type CallTone = "live" | "needs" | "good" | "quiet" | "problem";

/** The glyph at the card's head. */
export type CallGlyph = "phone" | "live" | "ask" | "done" | "booked" | "voicemail" | "missed" | "busy" | "sparks" | "ended" | "problem";

export type CallAskView = {
  readonly id: number;
  readonly cardId: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly until: number;
};

export type CallCard = {
  readonly phase: CallPhase;
  readonly tone: CallTone;
  readonly glyph: CallGlyph;
  /** "On the phone with BlueWave Pool Service" */
  readonly title: string;
  /** One line under it: "Live · 1:24", "3:42 · 22M Sparks", why it was refused. */
  readonly status: string;
  /** "Placed under Transcendence", for a call the envelope placed (rule 702). */
  readonly placed?: string;
  /** The latest line, while the call is up: "Dana: Let me look…". */
  readonly last?: string;
  readonly summary?: string;
  readonly facts: readonly string[];
  /** Each ask of an ended call, with its answer or that none came in time. */
  readonly asks: readonly { readonly question: string; readonly answer: string }[];
  /** The ask the call waits on (rule 704). */
  readonly ask?: CallAskView;
  /** A refused call's words for the person to say, if they call themselves (rule 700). */
  readonly script?: string;
  readonly number: string;
  readonly can: {
    readonly open: boolean;
    readonly end: boolean;
    readonly listen: boolean;
    readonly tell: boolean;
    readonly transcript: boolean;
    /** The handoff: call the business yourself. */
    readonly callYourself: boolean;
  };
  /** Everything the card says, for a screen reader. */
  readonly label: string;
};

const LIVE_STATES: ReadonlySet<CallFrame["state"]> = new Set(["starting", "ringing", "live", "hold", "voicemail", "asking"]);
const ANSWERED: ReadonlySet<CallFrame["state"]> = new Set(["live", "hold", "voicemail", "asking"]);

/** How a call stands, as the screens group its states. */
export function phaseOf(call: Pick<CallFrame, "state">): CallPhase {
  switch (call.state) {
    case "refused":
      return "refused";
    case "approving":
      return "approving";
    case "declined":
    case "expired":
    case "interrupted":
      return "unplaced";
    case "starting":
    case "ringing":
      return "calling";
    case "asking":
      return "asking";
    case "ended":
      return "ended";
    default:
      return "live";
  }
}

/** Whether a call is up or on its way: what End and Tell Sylo act on (rules 706 and 707). */
export function isUp(call: Pick<CallFrame, "state">): boolean {
  return LIVE_STATES.has(call.state);
}

/** Whether the business has answered and the call is still up. */
export function isAnswered(call: Pick<CallFrame, "state">): boolean {
  return ANSWERED.has(call.state);
}

/** "1:07" from milliseconds. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A kept call's length for its Play pill, from the call's own seconds (never from the status line's words); none for a call that never connected. */
export function playLength(seconds: number | undefined): string | undefined {
  return (seconds ?? 0) > 0 ? clock((seconds ?? 0) * 1000) : undefined;
}

/** What a screen reader hears on the Play pill: "Play the recording, 3:42", or just "Play the recording" with no length to give. */
export function playLabel(seconds: number | undefined): string {
  const length = playLength(seconds);
  return length === undefined ? t`Play the recording` : t`Play the recording, ${length}`;
}

/** How long the call has been up, in milliseconds: from the answer to its end, or to `now` while it is up; 0 before the answer. */
export function upFor(call: CallFrame, now: number): number {
  if (call.state === "ended") return (call.seconds ?? 0) * 1000;
  return call.answered === undefined ? 0 : Math.max(0, now - call.answered);
}

/** Who said a line, by name: the business, your Sylo, or you. */
export function speakerName(speaker: CallLine["speaker"], call: Pick<CallFrame, "name">, sylo: string): string {
  return speaker === "sylo" ? sylo : speaker === "them" ? call.name : t`You`;
}

/** What a line says, as the transcript shows it: words, keys pressed, or a gap in the recording. */
export function lineText(line: CallLine): string {
  switch (line.kind) {
    case "press": {
      const keys = line.text ?? "";
      return t`Pressed ${keys}`;
    }
    case "gap": {
      const length = clock(line.lengthMs ?? 0);
      return t`Recording gap · ${length}`;
    }
    default:
      return line.text ?? "";
  }
}

/** Whose words are being spoken right now: your Sylo's while a line of its words is still interim (rule 703). */
export function speaking(held: HeldCall): "sylo" | null {
  if (!isAnswered(held.call)) return null;
  return held.lines.some((line) => !line.final && line.speaker === "sylo") ? "sylo" : null;
}

/** The latest line worth showing (not a note or a gap): who said it and their words, as the live screen's caption puts them. */
export function caption(held: HeldCall, sylo: string): { readonly who: string; readonly text: string; readonly mine: boolean } | undefined {
  const line = held.lines.findLast((each) => each.kind === "said" || each.kind === "filler");
  return line === undefined ? undefined : { who: speakerName(line.speaker, held.call, sylo), text: lineText(line), mine: line.speaker === "sylo" };
}

/** The latest line worth showing small (not a note or a gap), as "Dana: Let me look…". */
export function lastLine(held: HeldCall, sylo: string): string | undefined {
  const line = caption(held, sylo);
  return line === undefined ? undefined : `${line.who}: ${line.text}`;
}

const leftWords = (time: string) => t`${time} left`;

/** "1:12 left" on an ask, or "Any moment now" in its last seconds. */
export function askLeft(until: number, now: number): string {
  const left = until - now;
  return left <= 5000 ? t`Any moment now` : leftWords(clock(left));
}

/** Sparks as the card says them: "22M Sparks", "850K Sparks". */
export function sparksText(sparks: number): string {
  if (sparks >= 1e9) {
    const n = trim(sparks / 1e9);
    return t`${n}B Sparks`;
  }
  if (sparks >= 1e6) {
    const n = trim(sparks / 1e6);
    return t`${n}M Sparks`;
  }
  if (sparks >= 1e3) {
    const n = Math.round(sparks / 1e3);
    return t`${n}K Sparks`;
  }
  return t`${sparks} Sparks`;
}

function trim(x: number): string {
  return x >= 10 ? String(Math.round(x)) : String(Math.round(x * 10) / 10);
}

/** Why a call was refused, in plain words (rule 700). */
export function refusedLine(reason: NonNullable<CallFrame["reason"]>, call: Pick<CallFrame, "name">, sylo: string): string {
  switch (reason) {
    case "invalid":
      return t`That number doesn’t look right.`;
    case "outside":
      return t`${sylo} only calls the US and Canada.`;
    case "emergency":
      return t`${sylo} never calls emergency numbers.`;
    case "short":
    case "premium":
    case "reserved":
    case "line":
      return t`${sylo} doesn’t call that kind of number.`;
    case "mobile":
      return t`That’s a mobile number. ${sylo} only calls businesses.`;
    case "voip":
      return t`That line isn’t listed under ${{ name: call.name }}.`;
    case "hours":
      return t`It’s outside 8 AM to 8 PM there.`;
    case "live":
      return t`Another call is still going.`;
    case "daily":
      return t`That’s today’s calls.`;
    case "number":
      return t`That number was called enough today.`;
    case "lookups":
      return t`Too many numbers checked today.`;
    case "pool":
      return t`${sylo}’s lines are all busy right now.`;
    case "sparks":
      return t`Not enough Sparks to start a call.`;
    case "unavailable":
      return t`Calls aren’t available here yet.`;
  }
}

/** How an ended call went, as the card's title says it. */
export function outcomeTitle(outcome: CallOutcome, call: Pick<CallFrame, "name">): string {
  switch (outcome) {
    case "done":
      return t`Called ${{ name: call.name }}`;
    case "booked":
      return t`Booked with ${{ name: call.name }}`;
    case "failed":
      return t`Call to ${{ name: call.name }} failed`;
    case "voicemail":
      return t`Left ${{ name: call.name }} a voicemail`;
    case "no_answer":
      return t`${{ name: call.name }} didn’t answer`;
    case "busy":
      return t`${{ name: call.name }}’s line was busy`;
    case "sparks":
      return t`Ended: Sparks ran low`;
    case "you":
      return t`You ended the call`;
  }
}

export const OUTCOME_GLYPH: Readonly<Record<CallOutcome, CallGlyph>> = {
  done: "done",
  booked: "booked",
  failed: "problem",
  voicemail: "voicemail",
  no_answer: "missed",
  busy: "busy",
  sparks: "sparks",
  you: "ended",
};

export const OUTCOME_TONE: Readonly<Record<CallOutcome, CallTone>> = {
  done: "good",
  booked: "good",
  failed: "problem",
  voicemail: "quiet",
  no_answer: "quiet",
  busy: "quiet",
  sparks: "problem",
  you: "quiet",
};

/** An ended call's length and Sparks: "3:42 · 22M Sparks"; "Didn’t connect" when it was never up. */
function endedStatus(call: CallFrame): string {
  const parts = [(call.seconds ?? 0) > 0 ? clock((call.seconds ?? 0) * 1000) : t`Didn’t connect`];
  if (call.sparks !== undefined && call.sparks > 0) parts.push(sparksText(call.sparks));
  return parts.join(" · ");
}

function liveTitle(call: CallFrame): string {
  switch (call.state) {
    case "starting":
    case "ringing":
      // no trailing ellipsis: on one line it reads as a title cut off, and the status line under it already says it is ringing
      return t`Calling ${{ name: call.name }}`;
    case "voicemail":
      return t`Leaving ${{ name: call.name }} a voicemail`;
    case "hold":
      return t`On hold with ${{ name: call.name }}`;
    default:
      return t`On the phone with ${{ name: call.name }}`;
  }
}

function liveStatus(call: CallFrame, now: number): string {
  switch (call.state) {
    case "starting":
      return t`Starting`;
    case "ringing":
      return t`Ringing`;
    case "hold": {
      const up = clock(upFor(call, now));
      return t`On hold · ${up}`;
    }
    case "voicemail": {
      const up = clock(upFor(call, now));
      return t`Voicemail · ${up}`;
    }
    default: {
      const up = clock(upFor(call, now));
      return t`Live · ${up}`;
    }
  }
}

/** What the card says and offers for `held` at `now`, `sylo` being your Sylo's name. */
export function callCard(held: HeldCall, { now, sylo }: { now: number; sylo: string }): CallCard {
  const { call } = held;
  const phase = phaseOf(call);
  const number = nanpText(call.number);
  const placed = call.placed === "envelope" ? t`Placed under Transcendence` : undefined;
  const up = isUp(call);
  const answered = isAnswered(call);
  const base = {
    phase,
    number,
    facts: [] as readonly string[],
    asks: [] as readonly { question: string; answer: string }[],
    ...(placed === undefined ? {} : { placed }),
    can: {
      open: phase === "calling" || phase === "live" || phase === "asking" || (phase === "ended" && held.lines.length > 0),
      end: up,
      listen: answered && call.recording,
      tell: up,
      transcript: phase === "ended" && held.lines.length > 0,
      callYourself: phase === "refused",
    },
  };
  let view: Omit<CallCard, "label">;
  switch (phase) {
    case "refused":
      view = {
        ...base,
        tone: "problem",
        glyph: "problem",
        title: t`${sylo} can’t call ${{ name: call.name }}`,
        status: refusedLine(call.reason ?? "unavailable", call, sylo),
        ...(call.script === undefined ? {} : { script: call.script }),
      };
      break;
    case "approving":
      view = { ...base, tone: "needs", glyph: "phone", title: t`Call ${{ name: call.name }}?`, status: t`Waiting for your OK` };
      break;
    case "unplaced":
      view = {
        ...base,
        tone: "quiet",
        glyph: "ended",
        title: call.state === "interrupted" ? t`Call to ${{ name: call.name }}` : t`Didn’t call ${{ name: call.name }}`,
        status: call.state === "declined" ? t`You said not now` : call.state === "expired" ? t`Not approved in time` : t`Didn’t go out`,
      };
      break;
    case "asking": {
      // the question, its replies and "needs you" are drawn once, at the foot of the chat (./ask-fold.ts): the card keeps to the call (its
      // title and how long it has been up), its amber glyph and the block under it say who is waiting
      const ask = call.ask;
      view = {
        ...base,
        tone: "needs",
        glyph: "ask",
        title: liveTitle(call),
        status: liveStatus(call, now),
        ...(ask === undefined ? {} : { ask: { id: ask.id, cardId: ask.cardId, question: ask.question, options: ask.options, until: ask.until } }),
      };
      break;
    }
    case "calling":
    case "live":
      view = {
        ...base,
        tone: "live",
        glyph: phase === "calling" ? "phone" : "live",
        title: liveTitle(call),
        status: liveStatus(call, now),
        ...withLast(held, sylo),
      };
      break;
    case "ended": {
      const outcome = call.outcome ?? "done";
      view = {
        ...base,
        tone: OUTCOME_TONE[outcome],
        glyph: OUTCOME_GLYPH[outcome],
        title: outcomeTitle(outcome, call),
        status: endedStatus(call),
        ...(call.summary === undefined ? {} : { summary: call.summary }),
        facts: call.facts ?? [],
        asks: (call.asks ?? []).map((ask) => ({
          question: ask.question,
          answer: ask.status === "answered" ? (ask.answer ?? "") : ask.late === true ? t`No answer in time (you answered later)` : t`No answer in time`,
        })),
      };
      break;
    }
  }
  return { ...view, label: cardLabel(view, call) };
}

function withLast(held: HeldCall, sylo: string): { last?: string } {
  const last = lastLine(held, sylo);
  return last === undefined ? {} : { last };
}

function cardLabel(view: Omit<CallCard, "label">, call: CallFrame): string {
  const parts = [
    view.title,
    view.status,
    view.placed,
    view.phase === "refused" || view.phase === "approving" ? `${call.name}, ${view.number}` : undefined,
    view.summary,
    ...view.facts,
    ...view.asks.map((ask) => `${ask.question} ${ask.answer}`),
  ];
  return parts
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .map((part) => (/[.!?…]$/.test(part.trim()) ? part.trim() : `${part.trim()}.`))
    .join(" ");
}

/**
 * The option of the ask's choice card a quick reply picks: by its label, in the card's order (rule 704 keeps the card's order). Undefined
 * when the card no longer holds it, and the answer then goes in the person's own words.
 */
export function optionFor(label: string, options: readonly { readonly id: string; readonly label: string }[]): string | undefined {
  return options.find((option) => option.label === label)?.id;
}

/** Which call the screen and the call in the nav show: the one asked for, else the newest call that is up, else none. */
export function currentCall(calls: Readonly<Record<string, HeldCall>>, wanted: string | null): string | null {
  if (wanted !== null && calls[wanted] !== undefined) return wanted;
  const up = Object.values(calls)
    .filter((held) => isUp(held.call))
    .sort((a, b) => b.call.opened - a.call.opened);
  return up[0]?.call.callId ?? null;
}

/** The screen's coarse state for the current call: what the call in the nav and the call screen switch on. */
export type CallStatus = "idle" | "dialing" | "live" | "ended";

export function statusOf(held: HeldCall | undefined): CallStatus {
  if (held === undefined) return "idle";
  const phase = phaseOf(held.call);
  if (phase === "calling") return "dialing";
  if (phase === "live" || phase === "asking") return "live";
  return phase === "ended" ? "ended" : "idle";
}
