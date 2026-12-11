// One pass over a finished day's record (client protocol, rule 1047): the day's items and summary, from the model, by the same function wherever it is
// run. The edge's rollup calls it, and so does the eval that measures it, so what is measured is what runs. It only asks the model: it reads and writes
// nothing of the object's.
//
// The day is read whole in one call, or in pieces (asked together) when it is longer than a call holds; the pieces, or a pass that gave more items than a day
// holds, are merged by goal and folded by theme into the day's own, by the model. Every call is shown what the day's units wrote for themselves (`earlier`)
// so nothing they saw is missed. Items of work whose record is kept elsewhere (`carried`) are never in these calls: a day item rests on everything its call was
// shown, and those are leaves. The day's summary over them is its own call (`readDaySummary`), which writes no item.
//
// A day that holds work a task would be marked by is read in two passes, one for each side of the day's partition (`readDayPasses`, `journal-items-partition.ts`): the
// items of a call rest on everything it was shown, so the call that is shown only what is clean writes the items that mark no reader, and the other one the rest.
import {
  DAY_CALL_POINTS,
  DAY_MAX_TOKENS,
  dayPieces,
  dayRequest,
  daySummaryRequest,
  holdsOnlyWhatSaid,
  type ItemsRequest,
  MAX_DAY_ITEMS,
  mergeRequest,
  PERIOD_MAX_TOKENS,
  type ReadItem,
  type ReadSummary,
  type RecordTurn,
  readDay,
  readSummary,
  type ShownItem,
} from "@sylo/loop/journal-items";
import type { CallKind } from "./journal-items-model.ts";

/** What a pass gave: the day's items, the day's summary when the answer held one, and every word the pass was shown (for the check on its summary). */
export interface DayPass {
  readonly items: readonly ReadItem[];
  readonly summary: ReadSummary | undefined;
  readonly shown: string;
}

/** One side of a day's partition: the turns of its record (numbered as the day's) and the items its call is shown. */
export interface DayPart {
  readonly record: readonly RecordTurn[];
  readonly earlier: readonly ShownItem[];
}

/** What the passes of a day gave: the items of the pass that was shown only clean words, and those of the pass shown the rest. */
export interface DayPasses {
  /** The items written by the pass over the clean side; they rest on nothing a task would be marked by. */
  readonly clean: readonly ReadItem[];
  readonly touched: readonly ReadItem[];
  /** The day's summary when the day was read whole (one pass); a day read in two has none, its summary being its own call over every item. */
  readonly summary: ReadSummary | undefined;
  readonly shown: string;
  /** Whether the day was read in two passes. */
  readonly partitioned: boolean;
}

/** The one thing a pass needs of the model: `ItemsModel.ask`, which budgets, retries and says undefined when no answer reads. */
export interface DayModel {
  /** `admitted` says the pass as a whole was let start, so none of its calls is refused for the day's room. */
  ask<T>(
    request: ItemsRequest,
    tokens: number,
    kind: CallKind,
    parse: (text: string, keepsCodes?: boolean) => T | undefined,
    id?: string,
    admitted?: boolean,
  ): Promise<T | undefined>;
}

export interface DayInput {
  readonly day: string;
  readonly record: readonly RecordTurn[];
  /** What the day's units wrote for themselves, which the pass folds with the record. */
  readonly earlier: readonly ShownItem[];
  /** Where a record is cut into pieces; the edge's own unless a measurement says otherwise. */
  readonly points?: number;
  /** The most items the pass may write, for a day read in two passes (`dayRequest`); a day read whole has none. */
  readonly most?: number;
}

/** How many calls a day's pass makes when nothing goes wrong: one for each piece of the record, and a merge when there are several. */
export function passCalls(record: readonly RecordTurn[], points: number = DAY_CALL_POINTS): number {
  const pieces = dayPieces(record, points).length;
  return pieces > 1 ? pieces + 1 : Math.max(pieces, 1);
}

/** About how many items a day read in two passes holds between them: the two passes share it by the turns each was given, with room for a few for either. */
export const PARTITIONED_DAY_ITEMS = MAX_DAY_ITEMS;
const LEAST_PART_ITEMS = 4;

/** What each of the two passes of a partitioned day may write: the day's items shared by the turns of each side. */
export function budgets(clean: DayPart, touched: DayPart): { readonly clean: number; readonly touched: number } {
  const turns = clean.record.length + touched.record.length;
  const share = turns === 0 ? 0.5 : clean.record.length / turns;
  const most = PARTITIONED_DAY_ITEMS - LEAST_PART_ITEMS;
  const cleanItems = Math.min(most, Math.max(LEAST_PART_ITEMS, Math.round(PARTITIONED_DAY_ITEMS * share)));
  return { clean: cleanItems, touched: Math.min(most, Math.max(LEAST_PART_ITEMS, PARTITIONED_DAY_ITEMS - cleanItems)) };
}

/** How many calls a day's passes make when nothing goes wrong: the pass over each side, and when there are two the summary call over both. */
export function partitionCalls(clean: DayPart, touched: DayPart): number {
  return isEmpty(clean) || isEmpty(touched)
    ? passCalls(isEmpty(clean) ? touched.record : clean.record)
    : passCalls(clean.record) + passCalls(touched.record) + 1;
}

function isEmpty(part: DayPart): boolean {
  return part.record.length === 0 && part.earlier.length === 0;
}

/**
 * A day read by the passes its partition asks for, which is the only way a day's items are written. Each pass is shown its own side of the day and nothing of the
 * other, so the items of the clean pass rest on clean words alone: the two requests are built from the two inputs separately. A day with only one side is the one
 * pass it always was (its own summary kept); a day with both asks the two together and keeps no pass's summary, the day's being its own call over every item
 * (`readDaySummary`). Either pass failing is no answer: the day is one batch or nothing.
 */
export async function readDayPasses(
  model: DayModel,
  input: { readonly day: string; readonly clean: DayPart; readonly touched: DayPart; readonly points?: number },
): Promise<DayPasses | undefined> {
  const { day, clean, touched, points } = input;
  const pass = (part: DayPart, most?: number): Promise<DayPass | undefined> =>
    readDayPass(model, {
      day,
      record: part.record,
      earlier: part.earlier,
      ...(points === undefined ? {} : { points }),
      ...(most === undefined ? {} : { most }),
    });
  if (isEmpty(touched) || isEmpty(clean)) {
    const only = await pass(isEmpty(touched) ? clean : touched);
    return only === undefined
      ? undefined
      : {
          clean: isEmpty(touched) ? only.items : [],
          touched: isEmpty(touched) ? [] : only.items,
          summary: only.summary,
          shown: only.shown,
          partitioned: false,
        };
  }
  const share = budgets(clean, touched);
  const [cleanPass, touchedPass] = await Promise.all([pass(clean, share.clean), pass(touched, share.touched)]);
  if (cleanPass === undefined || touchedPass === undefined) {
    return undefined;
  }
  return { clean: cleanPass.items, touched: touchedPass.items, summary: undefined, shown: `${cleanPass.shown}\n${touchedPass.shown}`, partitioned: true };
}

export async function readDayPass(model: DayModel, input: DayInput): Promise<DayPass | undefined> {
  const { day, earlier } = input;
  const id = `day:${day}`;
  const pieces = dayPieces(input.record, input.points ?? DAY_CALL_POINTS);
  if (pieces.length === 0) {
    // A side of a day's partition that holds items the units wrote and no turn: one call, over those.
    pieces.push([]);
  }
  const first = pieces[0];
  if (pieces.length === 1 && first !== undefined) {
    const request = dayRequest({
      day,
      turns: first,
      earlier,
      ...(input.most === undefined ? {} : { most: input.most }),
      lab: true,
    });
    const read = await model.ask(request, DAY_MAX_TOKENS, "roll", readDay, id, true);
    if (read === undefined) {
      return undefined;
    }
    if (read.items.length <= MAX_DAY_ITEMS) {
      return { ...read, shown: request.user };
    }
    // More than a day holds: folded once, by the model. If it gives no answer that reads, the items it gave stand: nothing is cut here.
    const folded = await merged(model, day, read.items, [request.user]);
    return folded ?? { ...read, shown: request.user };
  }
  // The pieces are asked together: a day of three calls waits for two, not three, which is what the alarm's step has room for.
  const requests = pieces.map((piece) => dayRequest({ day, turns: piece, earlier, lab: true }));
  const parts = await Promise.all(requests.map((request) => model.ask(request, DAY_MAX_TOKENS, "roll", readDay, id, true)));
  if (parts.some((part) => part === undefined)) {
    return undefined;
  }
  const all = parts.flatMap((part) => part?.items ?? []);
  return merged(
    model,
    day,
    all,
    requests.map((request) => request.user),
  );
}

// Items joined by goal and folded by theme into the day's own, with the day's summary. A merged item covers the turns of the items it was made from (a merge's
// `turns` are the numbers of those items).
async function merged(model: DayModel, day: string, all: readonly ReadItem[], shownText: readonly string[]): Promise<DayPass | undefined> {
  const numbered = all.map((item, index) => ({ ...item, id: `n${index + 1}` }));
  const request = mergeRequest({ day, items: numbered, lab: true });
  const answer = await model.ask(request, DAY_MAX_TOKENS, "roll", readDay, `day:${day}`, true);
  return answer === undefined
    ? undefined
    : {
        summary: answer.summary,
        shown: [...shownText, request.user].join("\n"),
        items: answer.items.map((item) => ({ ...item, turns: [...new Set(item.turns.flatMap((n) => all[n - 1]?.turns ?? []))] })),
      };
}

/**
 * The day's summary, from the day's items alone and every item of the day, the items of work whose record is kept elsewhere among them: the one call that is shown
 * their words, and it writes no item. Undefined when the model gave no answer that reads or the answer holds a number or link the items do not (the caller falls
 * back to the items' own words); `failed` says which.
 */
export async function readDaySummary(
  model: DayModel,
  day: string,
  items: readonly ShownItem[],
): Promise<{ readonly summary: ReadSummary | undefined; readonly failed: boolean }> {
  const request = daySummaryRequest(items, true);
  const summary = await model.ask(request, PERIOD_MAX_TOKENS, "roll", readSummary, `day:${day}`, true);
  if (summary === undefined) {
    return { summary: undefined, failed: false };
  }
  return holdsOnlyWhatSaid(summary, request.user) ? { summary, failed: false } : { summary: undefined, failed: true };
}
