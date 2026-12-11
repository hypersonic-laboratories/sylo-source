// The day summary in a person's own Sylo (client protocol, rule 318; design 3.7): when a day is summarized, the one model call, and what is
// kept. The words and the checks are `@sylo/loop/journal-summary`'s; this file decides when, spends the day's budget, and writes.
//
// - It runs only while the `core` key is held already (a session open, a run that holds it): a locked store ends a pass, and nothing here asks
//   for a key release.
// - The model is the configured one, a single call with the fixed instruction and the fenced entries, no tools, no thinking. It sees the
//   Sylo's name, the person's, the day and at most 60 lines of the day's notable entries, nothing else. The answer is checked, else the
//   template stands in; an answer that fails when a summary is already kept leaves it as it is. A call that gave no answer (an outage, the
//   account's day) settles nothing: the template may stand in, and the day is tried again at a later pass, within the day's calls.
// - A person's days use at most 8 calls and $0.01 in a local day, counted from the cost the provider returned. The count is kept in the
//   object's storage (a number, a cost, and the newest entry each day was tried through), so an eviction doesn't forget it.
// - One pass at a time. The model is called outside the object's order of changes, and what it made is written inside it, kept only while the
//   entries its words came from are still held (an erased thread's must not come back as a summary), checked by the store in the write's own step.
// - What is logged is counts, a cost and a code, never a line, a name or a summary.

import type { JournalDayLine, JournalEntry, JournalStore } from "@sylo/loop/journal-store";
import {
  fallbackSummary,
  mayCall,
  readSummary,
  SUMMARY_FINISHED_PER_PASS,
  SUMMARY_MAX_TOKENS,
  SUMMARY_MIN_ENTRIES,
  type SummaryTrigger,
  summarized,
  summaryRequest,
  templateEntries,
  todayDue,
} from "@sylo/loop/journal-summary";
import { addDays } from "@sylo/loop/lately";
import type { JournalSummaryFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { journalSeq, MAX_JOURNAL_DAY_ENTRIES } from "@sylo/protocol/client/journal";
import { type Log, logEvent, microUsd } from "./log.ts";
import type { LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

export interface SummarizerHost {
  readonly journal: JournalStore;
  /** Where the day's budget and the tries are kept: numbers and days, nothing else. */
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  readonly now: () => number;
  /** The person's local day at a time (rule 313). */
  readonly dayOf: (at: number) => Promise<string>;
  /** Whether the `core` key is held: no pass starts without it. */
  readonly ready: () => boolean;
  /** The object's one order of changes. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly broadcast: (frame: ServerFrame) => void;
  /** A summary was written: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Tells every connection today's counts as they are now. */
  readonly tell: () => Promise<void>;
  readonly failed: (error: unknown) => void;
  /** The model a call goes to, or undefined where none is configured. */
  readonly model: () => LabelModel | undefined;
  /** The Sylo's name and what the person likes to be called, when they are held. */
  readonly names: () => { readonly sylo?: string | undefined; readonly person?: string | undefined };
  readonly log?: Log;
}

const STATE_KEY = "journal.summarizing";
const KEPT_TRIES = 10;
const DAYS_LOOKED_AT = 8;

/** A day a pass will write a summary for: with a call to the model, or from the template alone, and whether a summary is kept already. */
interface Due {
  readonly day: string;
  readonly today: boolean;
  readonly call: boolean;
  readonly kept: boolean;
  /** The day's newest notable entry as the clear columns have it, one still waiting for a key or not reading included. */
  readonly newest: number;
}

/** A local day's budget, and the newest entry each day was last tried through: the state kept between passes. */
interface State {
  /** The local day the budget counts for. */
  day: string;
  calls: number;
  costUsd: number;
  /** `unanswered` when the last try's call gave no answer (an outage, the account's day): the day is tried again, its template no summary. */
  tried: Record<string, { through: number; at: number; unanswered?: true }>;
}

export class JournalSummarizer {
  readonly #host: SummarizerHost;
  readonly #log: Log;
  #busy: boolean = false;

  constructor(host: SummarizerHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * Looks at what the journal holds and summarizes the days that are due, as `trigger` says: after a list (today, and the finished days the
   * page showed), after a run ended (today), or when keys came (the finished days). Never waits for a key, and never throws.
   */
  async consider(trigger: SummaryTrigger, days?: readonly string[]): Promise<void> {
    if (this.#busy || !this.#host.ready()) {
      return;
    }
    this.#busy = true;
    try {
      await this.#pass(trigger, days);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#log("journal.summarized", { outcome: "failed", code: "error" });
        this.#host.failed(error);
      }
    } finally {
      this.#busy = false;
    }
  }

  async #pass(trigger: SummaryTrigger, page?: readonly string[]): Promise<void> {
    // After whatever was queued before, so an entry written for the thing that set this off is counted.
    await this.#host.serialize(async () => undefined);
    const now = this.#host.now();
    const today = await this.#host.dayOf(now);
    const state = this.#state(today);
    const due: Due[] = [];
    for (const line of await this.#lines(page)) {
      const each = await this.#due(line, { trigger, page, today, now, state });
      if (each !== undefined) {
        due.push(each);
      }
    }
    // Today's first, then up to a few finished days.
    const todays = due.filter((each) => each.today);
    const finished = due.filter((each) => !each.today).slice(0, SUMMARY_FINISHED_PER_PASS);
    for (const each of [...todays, ...finished]) {
      await this.#summarize(each, state);
    }
  }

  /**
   * The days a pass looks at: the newest eight that hold entries, where today and the days that just finished are, and the days of the page a
   * device was shown, however far back it paged (rule 319). A page's days are the ones that hold entries from its newest on, so they are read
   * as one listing from the day after it.
   */
  async #lines(page: readonly string[] | undefined): Promise<readonly JournalDayLine[]> {
    const { journal } = this.#host;
    const newest = await journal.days(undefined, DAYS_LOOKED_AT);
    const top = page?.reduce((latest, day) => (day > latest ? day : latest));
    if (page === undefined || top === undefined || top > (newest.at(-1)?.day ?? top)) {
      return newest;
    }
    const looked = new Set(newest.map((line) => line.day));
    const paged = await journal.days(addDays(top, 1), page.length);
    return [...newest, ...paged.filter((line) => !looked.has(line.day))];
  }

  async #due(
    line: JournalDayLine,
    at: { readonly trigger: SummaryTrigger; readonly page: readonly string[] | undefined; readonly today: string; readonly now: number; readonly state: State },
  ): Promise<Due | undefined> {
    const tried = at.state.tried[line.day];
    const kept = line.summarizedAt !== undefined;
    // The clear columns say whether anything came since the last try, so a day with nothing new is never decrypted; and without room for a call
    // or a model, a day that has a summary can only keep it. A try whose call gave no answer covers nothing: the template stood in for it.
    const covered = (line.newestNotable ?? 0) <= (tried?.through ?? 0) && tried?.unanswered !== true;
    const canAsk = mayCall(at.state) && this.#host.model() !== undefined;
    if (line.notable < SUMMARY_MIN_ENTRIES || (kept && (covered || !canAsk))) {
      return undefined;
    }
    const isToday = line.day === at.today;
    const wanted = isToday
      ? await this.#todayWanted(at.trigger, line, covered, tried, at.now)
      : await this.#finishedWanted(line.day, covered, at.page, tried?.unanswered === true);
    return wanted ? { day: line.day, today: isToday, call: !covered, kept, newest: line.newestNotable ?? 0 } : undefined;
  }

  // A try that ended without a summary (the store locked, or the entries went) is finished with the template and no call: `covered` says so.
  async #todayWanted(
    trigger: SummaryTrigger,
    line: JournalDayLine,
    covered: boolean,
    tried: State["tried"][string] | undefined,
    now: number,
  ): Promise<boolean> {
    if (covered) {
      return true;
    }
    // Asked again after the wait a list or a run has, though nothing new came: what is kept is the template that stood in for no answer.
    if (tried?.unanswered === true) {
      return todayDue(trigger, Number.POSITIVE_INFINITY, now - tried.at);
    }
    const since = await this.#host.journal.notableSince(line.day);
    return todayDue(trigger, since, now - Math.max(line.summarizedAt ?? 0, tried?.at ?? 0));
  }

  async #finishedWanted(day: string, covered: boolean, page: readonly string[] | undefined, unanswered: boolean): Promise<boolean> {
    return (page === undefined || page.includes(day)) && (covered || unanswered || (await this.#host.journal.notableSince(day)) > 0);
  }

  async #summarize(due: Due, state: State): Promise<void> {
    const { journal } = this.#host;
    const { day, today } = due;
    const entries = await journal.notableEntries(day, MAX_JOURNAL_DAY_ENTRIES);
    // The newest entry the clear columns hold, even one that can't be read yet: the day is tried through it, or it would be tried again at every list.
    const through = Math.max(due.newest, ...entries.map((entry) => journalSeq(entry.id)));
    if (entries.length < SUMMARY_MIN_ENTRIES) {
      return;
    }
    const used = summarized(entries);
    const named = this.#names();
    const input = { ...named, today, entries: used };
    const answer = due.call ? await this.#ask(day, today, used, named, state, through) : { code: "retried" };
    const checked = answer.text === undefined ? undefined : readSummary(answer.text, input);
    let summary: string | undefined;
    let outcome: "model" | "template" | "kept" = "kept";
    let code: string | undefined = answer.code;
    // Each entry whose words the summary holds: the ones it must still be made from when it is written.
    let from: readonly JournalEntry[] = used;
    if (checked?.ok === true) {
      summary = checked.summary;
      outcome = "model";
    } else {
      code = checked === undefined ? answer.code : checked.reason;
      if (!due.kept) {
        summary = fallbackSummary(entries, { ...named, today });
        outcome = "template";
        from = templateEntries(entries);
      }
    }
    this.#log("journal.summarized", {
      outcome,
      lines: used.length,
      calls: state.calls,
      cost_micro_usd: microUsd(state.costUsd),
      cost_usd: state.costUsd,
      ...(code === undefined ? {} : { code }),
    });
    if (summary === undefined) {
      return;
    }
    await this.#keep({ day, summary, through, from: from.map((entry) => journalSeq(entry.id)) });
  }

  // One call, if the budget has room and a model is configured: its text if it ended as it should, and why not otherwise.
  async #ask(
    day: string,
    today: boolean,
    used: Parameters<typeof summaryRequest>[0]["entries"],
    named: { readonly syloName: string | undefined; readonly personName: string | undefined },
    state: State,
    through: number,
  ): Promise<{ readonly text?: string; readonly code?: string }> {
    if (!mayCall(state)) {
      return { code: "budget" };
    }
    const model = this.#host.model();
    return model === undefined ? { code: "no_model" } : this.#call(model, { day, today, used, named, state, through });
  }

  async #call(
    model: LabelModel,
    call: {
      readonly day: string;
      readonly today: boolean;
      readonly used: Parameters<typeof summaryRequest>[0]["entries"];
      readonly named: { readonly syloName: string | undefined; readonly personName: string | undefined };
      readonly state: State;
      readonly through: number;
    },
  ): Promise<{ readonly text?: string; readonly code?: string }> {
    const { state } = call;
    state.calls += 1;
    state.tried[call.day] = { through: call.through, at: this.#host.now() };
    this.#save(state);
    try {
      const request = summaryRequest({ ...call.named, day: call.day, today: call.today, entries: call.used });
      const answer = await model({ ...request, maxTokens: SUMMARY_MAX_TOKENS });
      if (Number.isFinite(answer.costUsd) && answer.costUsd > 0) {
        state.costUsd += answer.costUsd;
        this.#save(state);
      }
      if (answer.text === undefined) {
        this.#unanswered(state, call.day);
        return { code: "no_text" };
      }
      return { text: answer.text };
    } catch (error) {
      this.#host.failed(error);
      this.#unanswered(state, call.day);
      return { code: "thrown" };
    }
  }

  // The call gave no answer: the day is tried again at a later pass, within the day's calls, where what it is tried through would end it.
  #unanswered(state: State, day: string): void {
    const tried = state.tried[day];
    if (tried !== undefined) {
      state.tried[day] = { ...tried, unanswered: true };
      this.#save(state);
    }
  }

  // Writes the summary inside the object's order; the store keeps it only while every entry it was made from is still held, in the one step.
  async #keep(made: { readonly day: string; readonly summary: string; readonly through: number; readonly from: readonly number[] }): Promise<void> {
    const { journal } = this.#host;
    const at = this.#host.now();
    // Told to the devices in the same step as the write, so an erasure can't come between a summary kept and the summary shown.
    const written = await this.#host.serialize(async () => {
      if (!(await journal.setSummary({ day: made.day, summary: made.summary, at, through: made.through }, made.from))) {
        return false;
      }
      const frame: JournalSummaryFrame = { type: "journal_summary", day: made.day, summary: made.summary, at };
      this.#host.broadcast(frame);
      this.#host.changed();
      return true;
    });
    if (!written) {
      this.#log("journal.summarized", { outcome: "stale" });
      return;
    }
    await this.#host.tell();
  }

  #names(): { readonly syloName: string | undefined; readonly personName: string | undefined } {
    const { sylo, person } = this.#host.names();
    return { syloName: sylo, personName: person };
  }

  // The state for the local day `today`: the budget starts again when the day moves forward, and never when a device's zone moves it back, so a
  // zone that flips the person's day can't buy a second budget. The tries stay, the newest few.
  #state(today: string): State {
    const kept = this.#host.kv.get(STATE_KEY);
    const state = readState(kept);
    if (today > state.day) {
      state.day = today;
      state.calls = 0;
      state.costUsd = 0;
    }
    return state;
  }

  #save(state: State): void {
    const days = Object.keys(state.tried).sort().slice(-KEPT_TRIES);
    state.tried = Object.fromEntries(days.flatMap((day) => (state.tried[day] === undefined ? [] : [[day, state.tried[day]]])));
    this.#host.kv.put(STATE_KEY, state);
  }
}

function readState(value: unknown): State {
  const empty: State = { day: "", calls: 0, costUsd: 0, tried: {} };
  if (typeof value !== "object" || value === null) {
    return empty;
  }
  const record = value as Record<string, unknown>;
  const tried: State["tried"] = {};
  if (typeof record.tried === "object" && record.tried !== null) {
    for (const [day, each] of Object.entries(record.tried)) {
      const read = readTry(each);
      if (read !== undefined) {
        tried[day] = read;
      }
    }
  }
  return {
    day: typeof record.day === "string" ? record.day : "",
    calls: typeof record.calls === "number" && record.calls >= 0 ? record.calls : 0,
    costUsd: typeof record.costUsd === "number" && record.costUsd >= 0 ? record.costUsd : 0,
    tried,
  };
}

function readTry(each: unknown): State["tried"][string] | undefined {
  const { through, at, unanswered } = (each ?? {}) as { through?: unknown; at?: unknown; unanswered?: unknown };
  if (typeof through !== "number" || typeof at !== "number") {
    return undefined;
  }
  return { through, at, ...(unanswered === true ? { unanswered: true as const } : {}) };
}
