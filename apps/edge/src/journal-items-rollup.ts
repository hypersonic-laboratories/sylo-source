// The Journal's summaries (client protocol, rule 1047): "ensure closed periods" and the making of each one. A day that is over is read once whole: a day that
// had activity (it is owed, `OwedDays`) is read by one pass over the day's whole record whatever its items, which writes the day's items by goal, the person's
// own life among them, and the summary in the same answer (long days in pieces that a second call merges); a day with one or two items and no activity keeps
// them as its summary; a day whose record can't be read again has its summary written from its items. A pass that gives no answer is tried again on the
// next days, and given up after `MAX_OWED_DAYS` of them. A week
// is made from its days, a month from its weeks and the days at its edges, a year from its months, one parameterised prompt; a span with one part to speak
// of takes that part's summary with no call. Periods are made bottom-up, oldest first, once, within the day's room; an item that came late marks its day
// and the periods above it stale, and they are made again.
//
// Every making has three steps and the model is called in the middle one only, never inside the object's queue (`serialize`): what is to be made is read
// under the queue (with a snapshot of what it is read from), the call is made outside it, and the result is written back under the queue after a check that
// what it was made from is still there. Anything the person took back meanwhile (a conversation erased, a message deleted, an item withdrawn) wins: the
// result is dropped and the period is made again from what is left. Anything that merely came meanwhile leaves the summary kept but stale.
import {
  daySummaryRequest,
  fallbackSummary,
  holdsOnlyWhatSaid,
  type ItemsRequest,
  JOURNAL_VOICE_VERSION,
  labFallbackSummary,
  PERIOD_MAX_TOKENS,
  type Provenance,
  periodRequest,
  provenanceOf,
  type ReadItem,
  type ReadSummary,
  type RecordTurn,
  readSummary,
  readsOf,
  type ShownItem,
  type ShownPart,
  SMALL_DAY_ITEMS,
} from "@sylo/loop/journal-items";
import { type ItemOp, type JournalItem, MAX_ITEM_FROM, MAX_ITEM_FROM_KEY, type NewItem, type PeriodRecord, STALE } from "@sylo/loop/journal-items-store";
import {
  coveringPeriods,
  DAY_CLOSE_QUIET_MS,
  inputsOf,
  isClosed,
  lastClosedDay,
  type PeriodKind,
  type PeriodRef,
  periodsDue,
  shiftDay,
  spanOf,
} from "@sylo/loop/journal-periods";
import { type DayPart, type DayPasses, partitionCalls, readDayPasses, readDaySummary } from "./journal-items-daypass.ts";
import { type ItemsHost, seqOf, shown, told, wrote } from "./journal-items-host.ts";
import type { ItemsModel } from "./journal-items-model.ts";
import { MAX_OWED_DAYS, OwedDays } from "./journal-items-owed.ts";
import { type Partition, partitionDay } from "./journal-items-partition.ts";
import type { RecordReader } from "./journal-items-record.ts";
import { type Log, logEvent } from "./log.ts";
import { Backoff, yieldToFrames } from "./pass-budget.ts";

type Rolling = Pick<
  ItemsHost,
  | "items"
  | "dayOf"
  | "now"
  | "changed"
  | "broadcast"
  | "indexed"
  | "ready"
  | "turning"
  | "yielding"
  | "serialize"
  | "kv"
  | "periodsMade"
  | "outsideOf"
  | "budget"
>;

/** How deep a period's parts are made when they never were: a year, its months, their weeks, their days. */
const MAX_DEPTH = 3;
/**
 * The days owed a pass again used to be kept here, cut at 60 without a word. They are rebuild rows of the items store now, written in the transaction that took the
 * items (`JournalItemStore.withdraw`) and never cut; whatever this key still holds from before is moved over once.
 */
const REDO_KEY = "journal.items.redo";
/** Lab: the periods whose words were written under the current voice version (`JOURNAL_VOICE_VERSION`); one not listed is read again, oldest first. */
const STAMPS_KEY = "journal.items.voice.stamps";
/** The local night's allowance of voice re-reads, and what the night has been given so far: ids and a day, kept so a reset does not hand out a new one. */
const NIGHT_KEY = "journal.items.voice.night";
/** Periods that made nothing, by id: how often in a row and when they are read again. Ids and times only, kept so a reset or a deploy does not forget them. */
const BACKOFF_KEY = "journal.items.backoff";
/** The most days of an older voice one night's pass takes up, with the periods over them; the rest wait for the nights after (the model's room bounds each night too). */
const VOICE_BATCH = 30;
const RANK = { day: 0, week: 1, month: 2, year: 3 } as const;

/** What a making was read from, to be compared with what is there when the result is written. */
interface Snapshot {
  readonly count: number;
  readonly newest: number;
  /** The items read, by id, with when each last changed. */
  readonly items: ReadonlyMap<string, number>;
  /** The parts' summaries read, with when each was made. */
  readonly parts: readonly { readonly kind: PeriodKind; readonly key: string; readonly at: number }[];
}

/** Whether what a making was read from is as it was (`same`), has more or newer items (`grown`), or lost something it was read from (`gone`). */
type Since = "same" | "grown" | "gone";

/** What the first step of a day decided. */
type DayPlan =
  | { readonly kind: "done"; readonly made: boolean }
  | { readonly kind: "items"; readonly items: readonly JournalItem[]; readonly snapshot: Snapshot }
  | {
      readonly kind: "pass";
      readonly items: readonly JournalItem[];
      readonly rereadable: readonly JournalItem[];
      readonly carried: readonly JournalItem[];
      readonly record: readonly RecordTurn[];
      /** The day split by what a task would be marked by (`partitionDay`): each pass is shown one side of it. */
      readonly parts: Partition;
      readonly snapshot: Snapshot;
      readonly startedAt: number;
      /** The provenance epoch the record was read under, and what every item of the pass rests on: the whole record and every item it was shown. */
      readonly epoch: number;
      readonly provenance: Provenance;
    };

export class Rollup {
  readonly #host: Rolling;
  readonly #model: ItemsModel;
  readonly #record: RecordReader;
  readonly #log: Log;
  /** The summaries made since they were last told. */
  readonly #made: PeriodRef[] = [];
  /** The makings going now, by period, so each is made once however many ask. */
  readonly #making = new Map<string, Promise<boolean>>();
  /** The periods whose making gave no answer since the last "ensure closed": the periods above ask for them as parts, and they are not asked again until the next. */
  readonly #failedNow = new Set<string>();
  /** Asked for when a day's pass gave no answer and has tries left: the desk wakes the object to ask again. */
  readonly #retryLater: (at?: number) => void;
  /** The days whose pass was refused for want of room after the plan was made: they back off like a failure, so the next pass does not plan them again. */
  readonly #refused = new Set<string>();
  /** The periods that made nothing and wait to be read again, kept in storage. */
  readonly #backoff: Backoff;
  /** The days that owe a pass: let in with no item, read whatever their items, and settled when the pass has read them. */
  readonly #owed: OwedDays;

  constructor(host: Rolling, model: ItemsModel, record: RecordReader, log: Log = logEvent, retryLater: (at?: number) => void = noop, owed?: OwedDays) {
    this.#host = host;
    this.#owed = owed ?? new OwedDays(host.kv, log);
    this.#model = model;
    this.#record = record;
    this.#log = log;
    this.#retryLater = retryLater;
    this.#backoff = new Backoff(host.kv, BACKOFF_KEY, () => host.now());
  }

  /** The newest day that is closed: the day before the person's day half an hour ago. */
  async closedThrough(): Promise<string> {
    return lastClosedDay(await this.#host.dayOf(this.#host.now() - DAY_CLOSE_QUIET_MS));
  }

  /** Days that are owed a pass again: the items that rested on something the person took back, or on a record that changed under a call. Never cut. */
  async again(days: readonly string[]): Promise<void> {
    if (days.length > 0) {
      await this.#host.items.settleRebuilds([], days);
      this.#backoff.reset(days.map((day) => `day:${day}`));
    }
  }

  // The days owed a pass again, from the items store's rebuild rows (those of a conversation's unit are the desk's); what the old key held is moved over once.
  async #redo(): Promise<string[]> {
    const old = this.#host.kv.get(REDO_KEY);
    if (Array.isArray(old) && old.length > 0) {
      await this.again(old.filter((day): day is string => typeof day === "string"));
      this.#host.kv.put(REDO_KEY, []);
    }
    return [...new Set((await this.#host.items.rebuilds()).filter((row) => row.unit === "").map((row) => row.day))];
  }

  async #redone(day: string): Promise<void> {
    await this.#host.items.settleRebuilds([{ day, unit: "" }], []);
  }

  /** The periods that are over, hold items and have no summary or a stale one, made bottom-up (key reads until something is missing). */
  async ensureClosed(): Promise<void> {
    this.#failedNow.clear();
    const budget = this.#host.budget?.();
    let wakeAt: number | undefined;
    let tried = 0;
    for (const ref of await this.#host.serialize(() => this.#due())) {
      if (!this.#host.ready() || this.#host.turning?.() === true || this.#host.yielding?.() === true) {
        break;
      }
      // One unit is always tried, so a pass whose set-up used its budget still makes progress over passes.
      if (tried > 0 && budget?.over() === true) {
        // The pass has paid for what it may: the rest are made by a later pass, which the desk is asked for.
        this.#log("journal.items", { outcome: "pass_budget", count: budget.spent().opens });
        this.#retryLater();
        break;
      }
      const id = `${ref.kind}:${ref.key}`;
      const waiting = this.#backoff.until(id);
      if (waiting !== undefined) {
        wakeAt = Math.min(wakeAt ?? waiting, waiting);
        continue;
      }
      tried += 1;
      await this.#settled(id, await this.make(ref, 0));
      if (budget !== undefined) {
        await yieldToFrames();
      }
    }
    if (wakeAt !== undefined) {
      this.#retryLater(wakeAt);
    }
    this.tellMade();
  }

  // A period that made nothing and cannot be tried now (its tries of the day are spent, today's room for a call is, or its pass was refused for room) is not read
  // again by the next pass: it waits an hour, then twice as long, up to a day, and the wait ends with a pass that tries it again. One with tries and room left is
  // asked again soon by the desk (`retryLater`), as before. Kept in storage, so a reset does not start the reads again.
  async #settled(id: string, made: boolean): Promise<void> {
    if (made) {
      this.#backoff.reset([id]);
      return;
    }
    const refused = this.#refused.delete(id);
    if (!refused && (await this.#model.mayTry(id)) && (await this.#model.room("roll"))) {
      return;
    }
    this.#log("journal.items", { outcome: "backoff", count: this.#backoff.failed(id) });
  }

  /** Tells the devices the summaries made since the last telling (rule 1049). */
  tellMade(): void {
    const made = this.#made.splice(0);
    told(
      this.#host,
      made.filter((ref) => ref.kind === "day").map((ref) => ref.key),
      made,
    );
    if (made.length > 0) {
      this.#host.periodsMade?.(made);
    }
  }

  async #due(): Promise<PeriodRef[]> {
    const closedThrough = await this.closedThrough();
    const start = shiftDay(closedThrough, -400);
    const counts = new Map<string, number>();
    for (const line of await this.#host.items.counts(start, closedThrough)) {
      counts.set(line.day, line.count);
    }
    const kept = await this.#keptLines(start, closedThrough);
    const due = periodsDue({
      closedThrough,
      count: (from, to) => countBetween(counts, from, to),
      kept: (kind, key) => kept.get(`${kind}:${key}`),
    });
    // A day to be read again goes first, whatever its age: the periods above it were dropped with its items and come after it.
    const redo = (await this.#redo())
      .filter((day) => day <= closedThrough && !due.some((ref) => ref.kind === "day" && ref.key === day))
      .map((key): PeriodRef => ({ kind: "day", key }));
    // Then the days that had activity and were never read, oldest first, before the periods above them are made from what the days hold.
    const owed = this.#owed
      .days()
      .filter((day) => day <= closedThrough && !redo.some((ref) => ref.key === day))
      .map((key): PeriodRef => ({ kind: "day", key }));
    const first = [...redo, ...owed, ...due.filter((ref) => !(ref.kind === "day" && owed.some((each) => each.key === ref.key)))];
    // Then the days and spans written under an older voice, oldest first.
    const known = new Set(first.map((ref) => `${ref.kind}:${ref.key}`));
    return [...first, ...(await this.#outdatedRefs(closedThrough, (ref) => known.has(`${ref.kind}:${ref.key}`)))];
  }

  async #keptLines(start: string, end: string): Promise<Map<string, { readonly stale: boolean }>> {
    const kept = new Map<string, { readonly stale: boolean }>();
    const ranges: readonly (readonly [PeriodKind, string, string])[] = [
      ["day", start, end],
      ["week", start, end],
      ["month", start.slice(0, 7), end.slice(0, 7)],
      ["year", start.slice(0, 4), end.slice(0, 4)],
    ];
    for (const [kind, from, to] of ranges) {
      for (const line of await this.#host.items.periodLines(kind, from, to)) {
        kept.set(`${kind}:${line.key}`, { stale: line.stale });
      }
    }
    return kept;
  }

  /**
   * Makes one period's summary if it is over, holds items and has none or a stale one. Says whether a summary was written. Never inside the queue: each step
   * of the making that touches the stores takes it for itself. One making of a period goes at a time: the alarm's and a person's opening of the same past day
   * share it, so a day is never paid for twice. It is not kept alive past the alarm's step: a call cut off by a reset is booked as a try
   * by the next call (`ItemsModel.ask`), and the next pass makes the period again.
   */
  make(ref: PeriodRef, depth: number): Promise<boolean> {
    const id = `${ref.kind}:${ref.key}`;
    const going = this.#making.get(id);
    if (going !== undefined) {
      return going;
    }
    if (this.#failedNow.has(id)) {
      return Promise.resolve(false);
    }
    const run = this.#makeOnce(ref, depth).finally(() => this.#making.delete(id));
    this.#making.set(id, run);
    return run;
  }

  async #makeOnce(ref: PeriodRef, depth: number): Promise<boolean> {
    const go = await this.#host.serialize(() => this.#gate(ref, depth));
    if (!go) {
      return false;
    }
    return ref.kind === "day" ? this.#makeDay(ref.key) : this.#makeFromParts(ref, depth);
  }

  async #gate(ref: PeriodRef, depth: number): Promise<boolean> {
    // Every way of making a day asks the model for a roll call, so with no room left nothing of the day is read (not its items, not its record).
    if (ref.kind === "day" && !(await this.#model.room("roll"))) {
      return false;
    }
    const { from, to } = spanOf(ref.kind, ref.key);
    const old = this.#outdated(ref) && (await this.#host.items.counts(from, to)).length > 0;
    const redo = ref.kind === "day" && ((await this.#redo()).includes(ref.key) || this.#owed.has(ref.key) || old);
    if (depth > MAX_DEPTH || to > (await this.closedThrough()) || (!redo && (await this.#host.items.counts(from, to)).length === 0)) {
      return false;
    }
    const [kept] = await this.#host.items.periodLines(ref.kind, ref.key, ref.key);
    // An owed day is read whatever summary it holds: a conversation or a task that came after the summary was made does not mark it stale.
    if (kept !== undefined && !kept.stale && !old && !(ref.kind === "day" && redo)) {
      return false;
    }
    // A day whose tries are spent is still let in: it is made from its units' items then, and not left unmade (`#makeDay`).
    return ref.kind === "day" || (await this.#model.mayTry(`${ref.kind}:${ref.key}`));
  }

  async #noAnswer(ref: PeriodRef): Promise<false> {
    this.#failedNow.add(`${ref.kind}:${ref.key}`);
    await this.#model.failedTry(`${ref.kind}:${ref.key}`);
    return false;
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // A day

  // The periods written under the current voice version. A period with words and no stamp was written under an older one.
  #stamped(): Set<string> {
    const held = this.#host.kv.get(STAMPS_KEY) as { readonly v?: unknown; readonly keys?: unknown } | undefined;
    return held?.v === JOURNAL_VOICE_VERSION && Array.isArray(held.keys)
      ? new Set(held.keys.filter((key): key is string => typeof key === "string"))
      : new Set();
  }

  #outdated(ref: PeriodRef, stamped: ReadonlySet<string> = this.#stamped()): boolean {
    return !stamped.has(`${ref.kind}:${ref.key}`);
  }

  // A period was written under the current version, and the periods above it are not: they were rolled up from words it no longer has, so they are read again.
  #stamp(ref: PeriodRef): void {
    const stamped = this.#stamped();
    stamped.add(`${ref.kind}:${ref.key}`);
    for (const above of coveringPeriods(spanOf(ref.kind, ref.key).from)) {
      if (RANK[above.kind] > RANK[ref.kind]) {
        stamped.delete(`${above.kind}:${above.key}`);
      }
    }
    this.#host.kv.put(STAMPS_KEY, { v: JOURNAL_VOICE_VERSION, keys: [...stamped] });
  }

  // The periods with words in an older voice, oldest first and bottom-up: at most `VOICE_BATCH` days a night, then every closed span with items that has no stamp
  // and no unstamped day waiting under it (so a span the room ran out on is still reached). A span waits for its parts (`#partsOutdated`).
  async #outdatedRefs(closedThrough: string, skip: (ref: PeriodRef) => boolean): Promise<PeriodRef[]> {
    const stamped = this.#stamped();
    const night = await this.#night();
    const withItems = (await this.#host.items.counts("0000-01-01", closedThrough)).map((line) => line.day).filter((day) => day <= closedThrough);
    const pending = withItems.filter((day) => !stamped.has(`day:${day}`)).sort();
    // The night's allowance is `VOICE_BATCH` periods in all, handed out once: those given earlier tonight come again until they are made, and a new one is given
    // only while some of the allowance is left, so a day the room or its tries refused is not handed out again by every pass.
    const given = new Set(night.given);
    const chosen = pending.filter((day) => given.has(`day:${day}`));
    const fresh = pending.filter((day) => !given.has(`day:${day}`)).slice(0, Math.max(0, VOICE_BATCH - given.size));
    const days = [...chosen, ...fresh].sort();
    const rest = pending.filter((day) => !days.includes(day));
    const refs: PeriodRef[] = days.map((key) => ({ kind: "day", key }));
    refs.push(...this.#outdatedSpans({ withItems, stamped, closedThrough, rest, given, handed: given.size + fresh.length }));
    const out = refs.filter((ref) => !skip(ref));
    const now = new Set([...given, ...out.map((ref) => `${ref.kind}:${ref.key}`)]);
    if (now.size !== given.size) {
      this.#host.kv.put(NIGHT_KEY, { day: night.day, given: [...now] });
    }
    return out;
  }

  // The closed spans with items and no stamp, and no unstamped day waiting under them: the ones given earlier tonight, and new ones while the allowance lasts.
  #outdatedSpans(input: {
    readonly withItems: readonly string[];
    readonly stamped: ReadonlySet<string>;
    readonly closedThrough: string;
    readonly rest: readonly string[];
    readonly given: ReadonlySet<string>;
    readonly handed: number;
  }): PeriodRef[] {
    const { withItems, stamped, closedThrough, rest, given } = input;
    let handed = input.handed;
    const refs: PeriodRef[] = [];
    for (const above of unstampedSpans(withItems, stamped, closedThrough)) {
      const { from, to } = spanOf(above.kind, above.key);
      const old = given.has(`${above.kind}:${above.key}`);
      if (!rest.some((late) => late >= from && late <= to) && (old || handed < VOICE_BATCH)) {
        handed += old ? 0 : 1;
        refs.push(above);
      }
    }
    return refs;
  }

  // What this local night has handed out of its voice re-reads (a new night starts empty).
  async #night(): Promise<{ readonly day: string; readonly given: readonly string[] }> {
    const day = await this.#host.dayOf(this.#host.now());
    const held = this.#host.kv.get(NIGHT_KEY) as { readonly day?: unknown; readonly given?: unknown } | undefined;
    return held?.day === day && Array.isArray(held.given)
      ? { day, given: held.given.filter((id): id is string => typeof id === "string") }
      : { day, given: [] };
  }

  async #makeDay(day: string): Promise<boolean> {
    const ref: PeriodRef = { kind: "day", key: day };
    const plan = await this.#host.serialize(() => this.#planDay(ref));
    if (plan.kind === "done") {
      return plan.made;
    }
    if (plan.kind === "items") {
      return this.#summaryFromItems(ref, plan.items, plan.snapshot);
    }
    // Two kinds of call, never one: the items are written by a call that is shown only what a day item may rest on (`readDayPasses`, one for each side of the day's
    // partition, so the items of the call shown only clean words mark no reader), and the summary of a day that holds items of work kept elsewhere, or that was read
    // in two passes, by one that reads the passes' items and those whole and writes no item (`readDaySummary`).
    const pass = await readDayPasses(this.#model, {
      day,
      clean: sideOf(plan.parts.clean),
      touched: sideOf(plan.parts.touched),
    });
    const items = pass === undefined ? [] : [...pass.clean, ...pass.touched];
    const summary =
      pass === undefined || items.length === 0 || (plan.carried.length === 0 && !pass.partitioned)
        ? undefined
        : await this.#daySummary(ref, plan.carried, items);
    // An honest empty answer (no item, no piece of work listed) for a day that holds no item to read again: the model read the day and found nothing to write.
    if (pass !== undefined && items.length === 0 && plan.rereadable.length === 0) {
      return this.#emptyDay(ref, plan);
    }
    const applied = pass === undefined ? "fallback" : await this.#host.serialize(() => this.#replaceItems(ref, plan, pass, summary));
    return applied === "fallback" ? this.#passFailed(ref, plan) : applied;
  }

  // A pass that gave no usable answer (the model gave none that reads, a call failed or was cut, or the store could not take what it gave) is one try of the
  // day's three, asked again at the next alarm: the units' items are the day's only when the tries are spent. One rule for a failure and for a call lost in
  // a reset, which books the same try.
  async #passFailed(ref: PeriodRef, plan: Extract<DayPlan, { kind: "pass" }>): Promise<boolean> {
    await this.#noAnswer(ref);
    if (await this.#model.mayTry(`day:${ref.key}`)) {
      this.#retryLater();
      return false;
    }
    if (this.#owed.has(ref.key) && !(await this.#spent(ref.key))) {
      // The day's tries of today are spent and it is tried again on the next local day.
      return false;
    }
    // The units' items stand and the day's summary comes from them (a call for it, or their own words when it gives none that reads); unmade, with no call,
    // when today's room is spent.
    return this.#summaryFromItems(ref, plan.items, plan.snapshot);
  }

  // The model read the day and found no item to write and no piece of work to list: the day owes nothing and spends no try. A day that holds items kept elsewhere
  // (a Remote session's) still has them as its summary.
  async #emptyDay(ref: PeriodRef, plan: Extract<DayPlan, { kind: "pass" }>): Promise<boolean> {
    this.#log("journal.items", { outcome: "empty", count: 1 });
    this.#owed.settle(ref.key);
    await this.#redone(ref.key);
    return plan.carried.length === 0 ? false : this.#summaryFromItems(ref, plan.items, plan.snapshot);
  }

  // Whether a day owed a pass has now spent its tries on `MAX_OWED_DAYS` local days (this one counted once): then it is given up, with a log line and no more calls.
  // False while it will be tried again tomorrow.
  async #spent(day: string): Promise<boolean> {
    const today = await this.#host.dayOf(this.#host.now());
    if (this.#owed.spend(day, today) < MAX_OWED_DAYS) {
      return false;
    }
    this.#log("journal.items", { outcome: "given_up", count: 1 });
    this.#owed.settle(day);
    return true;
  }

  // The day's record when the plan needs it. A day with no try left is not read at all; the read is the whole day, thousands of rows, and the
  // pass would give up after it.
  async #recordOf(day: string, needed: boolean): Promise<RecordTurn[] | "spent" | "refused"> {
    if (!needed) {
      return [];
    }
    if (!(await this.#model.mayTry(`day:${day}`))) {
      return "spent";
    }
    // A pass needs room for at least one call: a day that has none is refused before its record is opened, not after.
    if (!(await this.#model.admits(1))) {
      return "refused";
    }
    return this.#record.dayRecord(day);
  }

  // A day that is owed waits for tomorrow, or is given up after its third such day; any other day's items stand, whatever the room.
  async #spentPlan(day: string, owed: boolean, items: readonly JournalItem[], snapshot: Snapshot): Promise<DayPlan> {
    if (owed && !(await this.#spent(day))) {
      return { kind: "done", made: false };
    }
    return items.length === 0 ? { kind: "done", made: false } : { kind: "items", items, snapshot };
  }

  // Under the queue: the days with something to say are settled here with no call, and a day with nothing is not made. A day that had activity (it is owed) is
  // read whatever its items: one with a record always gets the pass, even when its only items are the ones kept elsewhere.
  async #planDay(ref: PeriodRef): Promise<DayPlan> {
    const day = ref.key;
    const owed = this.#owed.has(day);
    const epoch = await this.#host.items.epoch();
    const { items } = await this.#host.items.forDay(day);
    const redo = (await this.#redo()).includes(day) || owed || (items.length > 0 && this.#outdated(ref));
    if (items.length === 0 && !redo) {
      return { kind: "done", made: false };
    }
    const snapshot = await this.#snapshot(day, day, items);
    if (items.length <= SMALL_DAY_ITEMS && items.length > 0 && !redo) {
      // The summary is always your Sylo's first person: a small day is asked for it (one short call, a count in the first person when none comes), never the item's words.
      return { kind: "items", items, snapshot };
    }
    const rereadable = items.filter((item) => item.keep !== true);
    const record = await this.#recordOf(day, rereadable.length > 0 || redo);
    if (record === "spent") {
      return this.#spentPlan(day, owed, items, snapshot);
    }
    if (record === "refused") {
      this.#refused.add(`day:${day}`);
      return { kind: "done", made: false };
    }
    if (record.length === 0) {
      await this.#redone(day);
      this.#owed.settle(day);
      return items.length === 0 ? { kind: "done", made: false } : { kind: "items", items, snapshot };
    }
    return this.#passPlan({ ref, owed, epoch, items, rereadable, record, snapshot });
  }

  async #passPlan(input: {
    readonly ref: PeriodRef;
    readonly owed: boolean;
    readonly epoch: number;
    readonly items: readonly JournalItem[];
    readonly rereadable: readonly JournalItem[];
    readonly record: RecordTurn[];
    readonly snapshot: Snapshot;
  }): Promise<DayPlan> {
    const { owed, epoch, items, rereadable, record, snapshot } = input;
    const day = input.ref.key;
    // The day's tries are spent (the pass gave no answer, or a call was lost in a reset, three times today).
    if (!(await this.#model.mayTry(`day:${day}`))) {
      return this.#spentPlan(day, owed, items, snapshot);
    }
    // The whole pass is paid for or not started: its pieces and the merge that joins them, so a day is never half paid and then refused its merge,
    // asked again from the start tomorrow (`ItemsModel.admits`).
    const parts = partitionDay(record, rereadable, (rests) => this.#host.outsideOf(rests));
    if (!(await this.#model.admits(partitionCalls(sideOf(parts.clean), sideOf(parts.touched))))) {
      this.#refused.add(`day:${day}`);
      return { kind: "done", made: false };
    }
    // What every item of the pass rests on: the whole day's record, and every item it is shown.
    const provenance = provenanceOf({ scope: "day", turns: record, shown: rereadable });
    return {
      kind: "pass",
      items,
      rereadable,
      carried: items.filter((item) => item.keep === true),
      record,
      parts,
      snapshot,
      startedAt: this.#host.now(),
      epoch,
      provenance,
    };
  }

  // Under the queue: the pass's items replace the units' own, each remembering where it was read from; items whose record is kept elsewhere stay. The
  // swap is one step with the day's summary: the units' items go and the pass's come in together, so the day's room (`MAX_DAY_ITEMS`) counts what the day will
  // hold and not both, and an object reset or a throw partway leaves the day as it was or as it is made, never half of either (and a retry never writes an
  // item twice). A day is never left with none: a pass that gave none, or that the store could not take whole, writes nothing and says "fallback", so the
  // caller makes the summary from the items that stand.
  async #replaceItems(
    ref: PeriodRef,
    plan: Extract<DayPlan, { kind: "pass" }>,
    pass: DayPasses,
    summary: ReadSummary | undefined,
  ): Promise<boolean | "fallback"> {
    const day = ref.key;
    const since = await this.#since(day, day, plan.snapshot);
    if (since === "gone") {
      // What the day was read from changed under the call (an item withdrawn): nothing of it is written, the day is read again.
      await this.again([day]);
      return false;
    }
    const [kept] = await this.#host.items.periodLines("day", day, day);
    if (kept !== undefined && !kept.stale && kept.at >= plan.startedAt) {
      return false;
    }
    const read = [...pass.clean, ...pass.touched];
    if (read.length === 0) {
      return "fallback";
    }
    const words = summary ?? (await this.#passSummary(ref, pass, read));
    const at = this.#host.now();
    const record: PeriodRecord = { kind: ref.kind, key: ref.key, headline: words.headline, bullets: words.bullets, stillOpen: words.stillOpen, at };
    const ops: ItemOp[] = [
      { op: "remove", ids: plan.rereadable.map((item) => item.id) },
      // An item of the pass shown only clean words is marked so, by the plan and never by the model's answer; it is looked up among that side's turns only.
      ...pass.clean.map((item): ItemOp => ({ op: "add", item: this.#fromPass(day, item, plan.parts.clean.record, plan.provenance, true) })),
      ...pass.touched.map((item): ItemOp => ({ op: "add", item: this.#fromPass(day, item, plan.parts.touched.record, plan.provenance, false) })),
      // The store clears the stale mark unless an item changed after the time given; before every item there is, it is left.
      { op: "period", record, coveredThrough: since === "grown" ? -1 : at },
    ];
    const done = await this.#host.items.batch(ops, { all: true, epoch: plan.epoch });
    if (done === STALE) {
      // Something the record was read from was taken back while the call was out (a message deleted, a conversation erased): nothing is written, the day is read again.
      await this.again([day]);
      return false;
    }
    if (done === undefined) {
      // The day had no room for all of it, or work it rests on was erased meanwhile: nothing was written, and the units' items stand.
      return "fallback";
    }
    await this.#redone(day);
    this.#owed.settle(day);
    wrote(
      this.#host,
      [day],
      done.flatMap((result) => (result.op === "add" && result.added.outcome === "written" ? [seqOf(result.added.item.id)] : [])),
    );
    this.#kept(ref);
    return true;
  }

  // The day's summary from the pass, under the check every other summary passes (no number or link the record does not hold); the items' own words when the
  // pass left it out or it failed the check.
  async #passSummary(
    ref: PeriodRef,
    pass: DayPasses,
    items: readonly { readonly ask: string; readonly done?: string | undefined; readonly state: JournalItem["state"]; readonly n: number }[],
  ): Promise<ReadSummary> {
    if (pass.summary === undefined) {
      return labFallbackSummary(items);
    }
    if (holdsOnlyWhatSaid(pass.summary, pass.shown)) {
      return pass.summary;
    }
    await this.#model.failedTry(`${ref.kind}:${ref.key}`);
    return fallbackSummary(items, true);
  }

  // A day's item rests on the whole day's record and every item its call was shown (`provenance`): erasure depends on that alone. What it marks a reader with is
  // decided by the plan and not by the answer: `clean` is set when its call was shown only the clean side of the day (`partitionDay`), and the turns the model says
  // it covers are looked up among that side's turns only (a named turn of the other side gives neither its source nor its reads) and kept as reads for whoever
  // consumes them, when they fit in an item. Nothing about taint reads them.
  #fromPass(day: string, item: ReadItem, record: readonly RecordTurn[], provenance: Provenance, clean: boolean): NewItem {
    const covered = item.turns.flatMap((n) => record.find((turn) => turn.n === n) ?? []);
    const first = covered[0];
    const from = [...new Set(covered.map((turn) => turn.unit.slice(0, MAX_ITEM_FROM_KEY)))].slice(0, MAX_ITEM_FROM);
    const attributed = readsOf(covered);
    return {
      unit: from[0] ?? `day:${day}`,
      day,
      at: first?.at ?? this.#host.now(),
      label: item.app === "" ? undefined : item.app,
      ask: item.ask,
      done: item.done,
      state: item.state,
      n: item.n,
      scope: "day",
      ...(clean ? { clean: true as const } : {}),
      threads: provenance.threads,
      ...(provenance.window === undefined ? {} : { window: provenance.window }),
      ...(first?.source === undefined ? {} : { source: first.source }),
      ...(from.length === 0 ? {} : { from }),
      ...(attributed.fits && attributed.reads.length > 0 ? { reads: attributed.reads } : {}),
    };
  }

  // The summary of a day that holds items of work kept elsewhere, from the pass's items and those: the one call shown their words, which writes no item. A day of
  // one or two items has no call (the items are the summary). Under the check every other summary passes (no number or link the items do not hold); the items' own
  // words when the call gave none that reads (a try of the day, so the next alarm may ask again) or it failed the check.
  async #daySummary(ref: PeriodRef, carried: readonly JournalItem[], items: readonly ReadItem[]): Promise<ReadSummary> {
    const all: ShownItem[] = [
      ...carried.map(shown),
      ...items.map((item, at) => ({ id: `n${at + 1}`, app: item.app, ask: item.ask, done: item.done, state: item.state, n: item.n })),
    ];
    const { summary, failed } = await readDaySummary(this.#model, ref.key, all);
    if (summary !== undefined) {
      return summary;
    }
    if (failed) {
      await this.#model.failedTry(`${ref.kind}:${ref.key}`);
    }
    return fallbackSummary(all, true);
  }

  // A day's summary from its items alone (the model is asked outside the queue, the result written under it if the items are all still there).
  async #summaryFromItems(ref: PeriodRef, items: readonly JournalItem[], snapshot: Snapshot): Promise<boolean> {
    if (!(await this.#model.room("roll"))) {
      return false;
    }
    const request = daySummaryRequest(items.map(shown), true);
    const summary = await this.#model.ask(request, PERIOD_MAX_TOKENS, "roll", readSummary);
    const good = summary !== undefined && holdsOnlyWhatSaid(summary, request.user);
    return this.#host.serialize(async () => {
      const since = await this.#since(ref.key, ref.key, snapshot);
      if (since === "gone") {
        return false;
      }
      if (!good) {
        await this.#noAnswer(ref);
      }
      return this.#keep(ref, good ? summary : fallbackSummary(items, true), since === "grown" ? undefined : snapshot);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // A week, a month, a year

  // A week, month or year from its parts' summaries; a part that never was made is made first.
  async #makeFromParts(ref: PeriodRef, depth: number): Promise<boolean> {
    const inputs = inputsOf(ref.kind, ref.key);
    for (const input of inputs) {
      await this.#ensurePart(input, depth);
    }
    // A span is not rolled up from parts still in an older voice (the room ran out before they were read again): it waits, and is made when they are.
    if (await this.#host.serialize(() => this.#partsOutdated(inputs))) {
      return false;
    }
    const { from, to } = spanOf(ref.kind, ref.key);
    const startedAt = this.#host.now();
    const plan = await this.#host.serialize(async () => {
      const parts: ShownPart[] = [];
      const seen: Snapshot["parts"][number][] = [];
      for (const input of inputs) {
        const span = spanOf(input.kind, input.key);
        if ((await this.#host.items.counts(span.from, span.to)).length === 0) {
          continue;
        }
        const record = await this.#host.items.period(input.kind, input.key);
        const [line] = await this.#host.items.periodLines(input.kind, input.key, input.key);
        if (record === undefined || line === undefined) {
          return "missing" as const;
        }
        parts.push({ kind: input.kind, key: input.key, headline: record.headline, bullets: record.bullets, stillOpen: record.stillOpen });
        seen.push({ kind: input.kind, key: input.key, at: line.at });
      }
      const snapshot = { ...(await this.#snapshot(from, to, [])), parts: seen };
      const [only] = parts;
      // A span says its words in its own voice, so a span of one part is asked for too.
      return only === undefined ? ("missing" as const) : { parts, snapshot };
    });
    if (plan === "missing") {
      return false;
    }
    if (!(await this.#model.room("roll"))) {
      return false;
    }
    const request: ItemsRequest = periodRequest(ref.kind as Exclude<PeriodKind, "day">, ref.key, plan.parts, true);
    const summary = await this.#model.ask(request, PERIOD_MAX_TOKENS, "roll", readSummary);
    if (summary === undefined || !holdsOnlyWhatSaid(summary, request.user)) {
      return this.#noAnswer(ref);
    }
    return this.#host.serialize(async () => {
      const since = await this.#since(from, to, plan.snapshot);
      const [kept] = await this.#host.items.periodLines(ref.kind, ref.key, ref.key);
      if (since === "gone" || (kept !== undefined && !kept.stale && kept.at >= startedAt)) {
        return false;
      }
      return this.#keep(ref, summary, since === "grown" ? undefined : plan.snapshot);
    });
  }

  async #partsOutdated(inputs: readonly PeriodRef[]): Promise<boolean> {
    const stamped = this.#stamped();
    for (const input of inputs) {
      const span = spanOf(input.kind, input.key);
      if ((await this.#host.items.counts(span.from, span.to)).length > 0 && this.#outdated(input, stamped)) {
        return true;
      }
    }
    return false;
  }

  // Makes a part that never was made or is stale, outside the queue (the part's own making takes it step by step).
  async #ensurePart(input: PeriodRef, depth: number): Promise<void> {
    const state = await this.#host.serialize(async () => {
      const span = spanOf(input.kind, input.key);
      if ((await this.#host.items.counts(span.from, span.to)).length === 0) {
        return "none";
      }
      const [line] = await this.#host.items.periodLines(input.kind, input.key, input.key);
      return line === undefined || line.stale || this.#outdated(input) ? "make" : "kept";
    });
    if (state === "make" && (await this.#model.room("roll"))) {
      await this.make(input, depth + 1);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // What a making was read from

  // Under the queue: how many items and which, and when the newest changed.
  async #snapshot(from: string, to: string, items: readonly JournalItem[]): Promise<Snapshot> {
    const counted = (await this.#host.items.counts(from, to)).reduce((sum, line) => sum + line.count, 0);
    return {
      count: counted,
      newest: (await this.#host.items.newestChange(from, to)) ?? 0,
      items: new Map(items.map((item) => [item.id, item.updatedAt] as const)),
      parts: [],
    };
  }

  // Under the queue: how what was read compares with what is there now.
  async #since(from: string, to: string, snapshot: Snapshot): Promise<Since> {
    let result: Since = "same";
    for (const [id, updatedAt] of snapshot.items) {
      const item = await this.#host.items.get(id);
      if (item === undefined) {
        return "gone";
      }
      if (item.updatedAt !== updatedAt) {
        result = "grown";
      }
    }
    for (const part of snapshot.parts) {
      const [line] = await this.#host.items.periodLines(part.kind, part.key, part.key);
      if (line === undefined || line.at !== part.at) {
        return "gone";
      }
    }
    const now = await this.#snapshot(from, to, []);
    return now.count !== snapshot.count || now.newest !== snapshot.newest ? "grown" : result;
  }

  // Under the queue: keeps the summary. `covered` is what it was read from; its stale mark is cleared only when nothing came after it was read, so an item that
  // landed during the making keeps the period stale and it is made again.
  async #keep(ref: PeriodRef, summary: ReadSummary, covered: Snapshot | undefined): Promise<boolean> {
    const at = this.#host.now();
    const record: PeriodRecord = { kind: ref.kind, key: ref.key, headline: summary.headline, bullets: summary.bullets, stillOpen: summary.stillOpen, at };
    // The store clears the stale mark unless an item changed after the time given; before every item there is, it is left.
    await this.#host.items.setPeriod(record, covered === undefined ? -1 : at);
    this.#kept(ref);
    return true;
  }

  // A summary was written: the devices are told when the alarm's pass ends, and the log says its kind.
  #kept(ref: PeriodRef): void {
    this.#stamp(ref);
    this.#host.changed();
    this.#made.push(ref);
    this.#log("journal.items", { outcome: "period", kind: ref.kind });
  }
}

const noop = (): undefined => undefined;

function countBetween(counts: ReadonlyMap<string, number>, from: string, to: string): number {
  let sum = 0;
  for (let day = from; day <= to && sum === 0; day = shiftDay(day, 1)) {
    sum += counts.get(day) ?? 0;
  }
  return sum;
}

// A side of the day's partition as the passes are shown it: its turns and the words of the units' items.
function sideOf(side: Partition["clean"]): DayPart {
  return { record: side.record, earlier: side.earlier.map(shown) };
}

/** The closed weeks, months and years that hold items and have no stamp, each once, by kind and then oldest first. */
function unstampedSpans(withItems: readonly string[], stamped: ReadonlySet<string>, closedThrough: string): PeriodRef[] {
  const spans: PeriodRef[] = [];
  for (const kind of ["week", "month", "year"] as const) {
    const seen = new Set<string>();
    for (const day of [...withItems].sort()) {
      const above = coveringPeriods(day).find((each) => each.kind === kind);
      if (above !== undefined && !seen.has(above.key) && isClosed(kind, above.key, closedThrough) && !stamped.has(`${kind}:${above.key}`)) {
        seen.add(above.key);
        spans.push(above);
      }
    }
  }
  return spans;
}
