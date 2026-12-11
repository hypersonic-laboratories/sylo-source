/**
 * The person's kept calls in words and in order (client protocol, rules 709 to 713): the Calls list, read a page at a time and kept newest
 * first, and one call's record, its transcript read page by page until it is whole. Pure, so every state and every line is tested without a
 * screen; ./store.ts keeps what these give, and ./link.ts and ./sample.ts feed it.
 *
 *   withPage(list, calls, more)       // a page merged in: no call twice, newest first
 *   withRecordPage(view, record)      // a page of one call's transcript merged in, and the line to read from next while more follow
 *   listRow(ref, now)                 // "Booked with BlueWave Pool Service" · "Pool cleaning · Today, 3:12 PM" · "3:42" (none when not connected)
 *   groupByDay(calls, now)            // Today · Yesterday · Earlier, newest first, an empty day left out
 *   filterCalls(calls, "unanswered")  // the calls nobody picked up
 *   heldFromRecord(record)            // the record as the call's card and its saved transcript read a call
 *
 * Only ended calls are kept (rule 710): one refused, declined, expired or interrupted went out to no one, and its card is in the thread alone.
 */

import { t } from "@lingui/core/macro";
import type { CallOutcome, CallRef, RecordLine } from "@sylo/protocol/client/call";
import type { CallLine, HeldCall } from "@sylo/protocol/client/call-held";
import type { CallRecord } from "@sylo/protocol/client/call-kept";
import { i18n } from "@/i18n";
import { type CallGlyph, type CallTone, clock, OUTCOME_GLYPH, OUTCOME_TONE, outcomeTitle } from "../call/model";
import { DAY, startOfDay } from "../things/time";

/**
 * How a read stands: on its way, read, not connected, a Sylo from before calls, asleep (sealed with no keys), or refused for another
 * reason. A list that was read keeps its calls whatever comes after; the status says what the last read came to.
 */
export type ReadStatus = "loading" | "ready" | "offline" | "unsupported" | "locked" | "refused";

export interface CallsList {
  readonly status: ReadStatus;
  /** Newest first, no call twice. */
  readonly calls: readonly CallRef[];
  /** Older calls follow (rule 710). */
  readonly more: boolean;
  /** A page is on its way. */
  readonly asking: boolean;
}

export const EMPTY_LIST: CallsList = { status: "loading", calls: [], more: false, asking: false };

/** `calls` merged into `list`: a call read again replaces the one held, and the whole stays newest first. */
export function withPage(list: CallsList, calls: readonly CallRef[], more: boolean): CallsList {
  const byId = new Map(list.calls.map((call) => [call.callId, call]));
  for (const call of calls) byId.set(call.callId, call);
  const merged = [...byId.values()].sort((a, b) => b.opened - a.opened || (a.callId < b.callId ? -1 : 1));
  // `more` is the oldest page's word: a fresh first page never says older ones are gone that a later page already read
  const oldest = calls.length === 0 || list.calls.length === 0 || (calls.at(-1)?.opened ?? 0) <= (list.calls.at(-1)?.opened ?? 0);
  return { status: "ready", calls: merged, more: oldest ? more : list.more, asking: false };
}

/** `list` without the call `callId`: deleted, here or on another device, or by age (rule 713). */
export function withoutCall(list: CallsList, callId: string): CallsList {
  return list.calls.some((call) => call.callId === callId) ? { ...list, calls: list.calls.filter((call) => call.callId !== callId) } : list;
}

/** Where the next page starts: before the oldest call held (rule 710), or undefined when none follow. */
export function nextBefore(list: CallsList): number | undefined {
  return list.more ? list.calls.at(-1)?.opened : undefined;
}

/** One call's read: on its way, read whole or in part, gone (deleted or never kept), or not read for the list's reasons. */
export interface RecordView {
  readonly status: ReadStatus | "gone";
  readonly record?: CallRecord;
  /** Every line of the transcript is held. */
  readonly whole: boolean;
}

export const LOADING_RECORD: RecordView = { status: "loading", whole: false };

/**
 * A page of `record` merged into `view`: its members as this page says them, its lines merged by id in order. `from` is the line to ask for
 * next (one past the page's last, rule 711) while more follow; undefined once the transcript is whole.
 */
export function withRecordPage(view: RecordView, record: CallRecord): { readonly view: RecordView; readonly from?: number } {
  const held = view.record?.callId === record.callId ? view.record.lines : [];
  const byId = new Map<number, RecordLine>(held.map((line) => [line.id, line]));
  for (const line of record.lines) byId.set(line.id, line);
  const lines = [...byId.values()].sort((a, b) => a.id - b.id);
  const last = record.lines.at(-1)?.id;
  // a page that says more follow but holds no line can't say where to read next: what is held is what there is
  const from = record.more && last !== undefined ? last + 1 : undefined;
  return {
    view: { status: "ready", record: { ...record, lines, more: from !== undefined }, whole: from === undefined },
    ...(from === undefined ? {} : { from }),
  };
}

/** "Today, 3:12 PM", "Yesterday, 9:05 AM", "Mon, Oct 19": when a call was made, as a list row says it. */
export function whenWords(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  const time = i18n.date(new Date(at), { hour: "numeric", minute: "2-digit" });
  if (days === 0) return t`Today, ${time}`;
  if (days === 1) return t`Yesterday, ${time}`;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return i18n.date(date, { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

export type CallDayName = "Today" | "Yesterday" | "Earlier";
export interface CallDay {
  readonly name: CallDayName;
  readonly calls: readonly CallRef[];
}

/** The group's name as the list draws it (the name itself is what code compares). */
export function dayWord(name: CallDayName): string {
  return name === "Today" ? t`Today` : name === "Yesterday" ? t`Yesterday` : t`Earlier`;
}

/** Which day group a call belongs to: Today, Yesterday, or Earlier. */
export function dayOf(at: number, now: number): CallDayName {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : "Earlier";
}

/** `calls` (newest first) in their day groups; a day with no call is left out. */
export function groupByDay(calls: readonly CallRef[], now: number): CallDay[] {
  const days: { name: CallDayName; calls: CallRef[] }[] = [];
  for (const call of calls) {
    const name = dayOf(call.opened, now);
    const last = days.at(-1);
    if (last?.name === name) last.calls.push(call);
    else days.push({ name, calls: [call] });
  }
  return days;
}

/** The two views of the list: every call, or the ones nobody picked up. */
export type CallFilter = "all" | "unanswered";

/** Nobody picked up: no answer, a busy line, or a voicemail left. */
export function isUnanswered(call: Pick<CallRef, "outcome">): boolean {
  return call.outcome === "no_answer" || call.outcome === "busy" || call.outcome === "voicemail";
}

/** What the list says when a filter leaves nothing. "Not answered" only speaks for the calls loaded: older ones may hold more. */
export function noneWords(filter: CallFilter, more: boolean): string {
  if (filter === "all") return t`No calls yet.`;
  return more ? t`None of the calls loaded went unanswered. Show older calls to look further back.` : t`Nothing went unanswered.`;
}

export function filterCalls(calls: readonly CallRef[], filter: CallFilter): readonly CallRef[] {
  return filter === "all" ? calls : calls.filter(isUnanswered);
}

/** "3:12 PM" for a call from today or yesterday (its group says which), else the date as `whenWords` says it. */
function whenIn(at: number, now: number): string {
  return dayOf(at, now) === "Earlier" ? whenWords(at, now) : i18n.date(new Date(at), { hour: "numeric", minute: "2-digit" });
}

export interface CallRow {
  readonly callId: string;
  /** "Booked with BlueWave Pool Service" */
  readonly title: string;
  /** "Pool cleaning · Today, 3:12 PM" */
  readonly line: string;
  /** "3:42"; none for a call that never connected, whose title already says how it went, so the column stays one short line. */
  readonly length?: string;
  readonly glyph: CallGlyph;
  readonly tone: CallTone;
  /** A recording is kept. */
  readonly audio: boolean;
  /** Everything the row says, for a screen reader. */
  readonly label: string;
}

/** A kept call as its row in the Calls list says it; `grouped`: under its day's heading, so the time alone says when. */
export function listRow(ref: CallRef, now: number, grouped = false): CallRow {
  const title = outcomeTitle(ref.outcome, ref);
  const day = whenWords(ref.opened, now);
  const line = `${ref.topic} · ${grouped ? whenIn(ref.opened, now) : day}`;
  const length = ref.seconds > 0 ? lengthWords(ref.seconds) : undefined;
  // a screen reader moves row by row, past the day headings: it hears the day whatever the line shows under one
  const label = [title, `${ref.topic} · ${day}`, length, ref.audio ? "Recorded" : undefined].filter(Boolean).join(". ");
  return {
    callId: ref.callId,
    title,
    line,
    ...(length === undefined ? {} : { length }),
    glyph: OUTCOME_GLYPH[ref.outcome],
    tone: OUTCOME_TONE[ref.outcome],
    audio: ref.audio,
    label: t`${label}.`,
  };
}

/** How a call went in a word or two, beside its business's name: "Booked", "No answer". */
export function outcomeWord(outcome: CallOutcome): string {
  switch (outcome) {
    case "done":
      return "Done";
    case "booked":
      return "Booked";
    case "failed":
      return t`Didn’t go through`;
    case "voicemail":
      return t`Voicemail left`;
    case "no_answer":
      return t`No answer`;
    case "busy":
      return t`Line busy`;
    case "sparks":
      return t`Ended: Sparks ran low`;
    case "you":
      return t`Ended by you`;
  }
}

/** "3:42", or "Didn't connect" for a call that was never up. */
export function lengthWords(seconds: number): string {
  return seconds > 0 ? clock(seconds * 1000) : t`Didn’t connect`;
}

/** A line of a kept transcript as the call's own lines are held: final, its text as said (none for a gap). */
export function heldLine(line: RecordLine): CallLine {
  return {
    id: line.id,
    speaker: line.speaker,
    kind: line.kind,
    ...(line.text === undefined ? {} : { text: line.text }),
    at: line.at,
    ...(line.lengthMs === undefined ? {} : { lengthMs: line.lengthMs }),
    final: true,
  };
}

/**
 * A kept call as the call's card and its saved transcript read one (features/call/model.ts, transcript.ts): an ended `call` frame holding
 * what the record holds, and its lines. `recording` says whether audio was kept, as the record's parts do.
 */
export function heldFromRecord(record: CallRecord): HeldCall {
  const outcome: CallOutcome = record.outcome;
  return {
    call: {
      type: "call",
      callId: record.callId,
      state: "ended",
      opened: record.opened,
      name: record.name,
      number: record.number,
      topic: record.topic,
      voice: record.voice,
      recording: record.parts.length > 0,
      minutes: Math.min(15, Math.max(1, Math.ceil(record.seconds / 60))),
      ...(record.placed === undefined ? {} : { placed: record.placed }),
      ...(record.answered === undefined ? {} : { answered: record.answered }),
      ended: (record.answered ?? record.opened) + record.seconds * 1000,
      seconds: record.seconds,
      outcome,
      ...(record.summary === undefined ? {} : { summary: record.summary }),
      ...(record.facts === undefined ? {} : { facts: record.facts }),
      ...(record.asks === undefined ? {} : { asks: record.asks }),
    },
    lines: record.lines.map(heldLine),
  };
}
