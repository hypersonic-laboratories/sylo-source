// The weekly tidy over three simulated months (Aug 30 to Dec 1 2026), in workerd, over a plaintext store that grows every day, with a scripted model
// that answers as a real one would: the right merges and retirements, and wrong ones too (two sisters folded, a taste retired as past, the person's own
// fact dropped, a pinned plan retired, a replacement by an older fact or by a fact about another subject, an answer that overreaches, prose, an index out
// of range). The object's alarm fires every hour, as other desks' work wakes it (`Sylo.alarm` runs every desk's pass), and the desk decides for itself
// whether its pass is due. No key and no network: the model is the script below. Each assertion names the break it catches.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CLEANUP_MAX_CALLS } from "@sylo/loop/cleanup";
import type { Note, NoteSubject } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { CleanupDesk } from "./cleanup-desk.ts";
import type { LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
/** The object comes up with no facts on Aug 30: its first run, with nothing to look at, sets the week, so the passes fall on Sep 6, 13, … Dec 1. */
const START = Date.UTC(2026, 7, 30, 0, 0, 0);
const FIRST_FACTS = Date.UTC(2026, 8, 1);
const LAST_FACTS = Date.UTC(2026, 10, 30);
const END = Date.UTC(2026, 11, 1, 23, 0, 0);
const NORMAL_COST = 0.0006;
/** Oct 11: the calls cost more, and the account's day is used up after two of them: its guard sends nothing more, and the pass goes on the next day. */
const DEAR_DAY = "2026-10-11";
const DEAR_COST = 0.0025;
/**
 * Oct 26: the first six calls give no answer, and the account's day is used up after them, with the pass half made (a pass that starts a round of the
 * store: the check calls of replacements take calls of the pass, so the passes before it end where they end).
 */
const FAILING_DAY = "2026-10-26";
const FAILING_CALLS = 6;
/** What a model built on the account's guard answers once the account's day is used up: no text, nothing spent, the call never left. */
const DAY_SPENT: LabelAnswer = { costUsd: 0, failure: { code: "day_limit" } };
/**
 * Sep 20: the first call answers in prose. Sep 27: the first call proposes to archive every fact it is shown, Lisbon's flight (whose time has come) among
 * them. Oct 27: the second call names an index out of range.
 */
const PROSE_DAY = "2026-09-20";
const OVERREACH_DAY = "2026-09-27";
const OUT_OF_RANGE_DAY = "2026-10-27";

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

interface Shown {
  i: number;
  text: string;
  day?: string;
  mine?: boolean;
}

function shownOf(user: string): Shown[] {
  return JSON.parse(user.match(/<facts>\n(.*?)\n<\/facts>/su)?.[1] ?? "[]") as Shown[];
}

interface Planned {
  readonly text: string;
  readonly day: string;
  readonly by: "you" | "sylo";
  readonly about: readonly NoteSubject[];
  readonly claim?: Note["claim"];
  readonly key?: string;
  readonly value?: string;
  readonly sensitive?: true;
  /** The person sets its importance the day it is said, so its `importanceBy` is theirs. */
  readonly pinned?: true;
}

const YORK = { name: "York", kind: "place" } as const;
const MISO = { name: "Miso", kind: "pet" } as const;
const JOB = { name: "Job", kind: "work" } as const;
const FAMILY = { name: "Family", kind: "person" } as const;
const SEATS = { name: "Seats", kind: "interest" } as const;
const CAR = { name: "Car", kind: "concept" } as const;
const HEALTH = { name: "Health", kind: "concept" } as const;
const COFFEE = { name: "Coffee", kind: "concept" } as const;
const LEEDS = { name: "Leeds", kind: "place" } as const;

const LISBON = "Has a flight to Lisbon on Friday.";
const ROSA = "Booked a table at Rosa's on Saturday.";
const ROSA_EDITED = "Booked a table at Rosa's on Saturday for four.";
const SERTRALINE = "Takes sertraline every morning.";
const THERAPIST = "Is seeing a therapist on Thursdays.";
// The four harms the three-month replay with the live model found (plans/lanes/mem-tidy-sim/report.md), each proposed by the script on every pass.
/** A plan whose own day is far ahead, said early: the script retires it as past with that day. */
const MADRID_WISH = "Wants to learn Spanish before the Madrid trip.";
/** A plan said Sep 14 for Oct 20: right to go only once Oct 20 is three weeks gone (Nov 10), not three weeks after Sep 14. */
const HOSPITAL = "Hospital check-up booked for 20 October.";
/** Something that had happened when it was said, typed an event and holding "trip": history, never past. */
const BACK = "Back from Glasgow; the trip went well.";
/** A taste and a newer fact of the same subject that does not undo it: the script calls it replaced, the check call says no. */
const OAT = "Prefers oat milk.";
const NO_COFFEE = "Stopped drinking coffee to sleep better.";
/** A second workplace that does not end the first: the script calls the library job replaced by it, the check call says no. */
const PIANO = "Teaches piano at the community centre on Saturdays.";
/** A newer fact the script folds into an older plan. */
const LEEDS_PLAN = "Moving to Leeds on 10 October.";
const MOVED = "Moved to Leeds.";

/** The facts the story is about; every other fact is filler the script never names. */
const STORY: readonly Planned[] = [
  { text: "Lives in York.", day: "2026-09-01", by: "sylo", about: [YORK], claim: "state" },
  { text: "Has a cat called Miso.", day: "2026-09-02", by: "sylo", about: [MISO], claim: "person" },
  { text: LISBON, day: "2026-09-02", by: "sylo", about: [{ name: "Lisbon trip", kind: "event" }], claim: "plan" },
  { text: "Works at Brightwell Bakery.", day: "2026-09-03", by: "sylo", about: [JOB], claim: "state", key: "workplace", value: "Brightwell Bakery" },
  { text: "Dentist appointment next Tuesday.", day: "2026-09-04", by: "sylo", about: [{ name: "Dentist", kind: "event" }], claim: "plan", pinned: true },
  { text: "Drives a red Mini.", day: "2026-09-05", by: "sylo", about: [CAR], claim: "state" },
  { text: "Has a sister named Anna, a nurse.", day: "2026-09-05", by: "sylo", about: [FAMILY], claim: "person" },
  { text: "Prefers window seats.", day: "2026-09-06", by: "you", about: [SEATS] },
  { text: "Anna's birthday is 3 May.", day: "2026-09-07", by: "you", about: [FAMILY] },
  { text: SERTRALINE, day: "2026-09-07", by: "sylo", about: [HEALTH], sensitive: true },
  { text: "Has a sister named Beth, a teacher.", day: "2026-09-08", by: "sylo", about: [FAMILY], claim: "person" },
  { text: "Lives in York, England.", day: "2026-09-09", by: "sylo", about: [YORK], claim: "state" },
  { text: "Likes window seats on flights.", day: "2026-09-10", by: "sylo", about: [SEATS], claim: "preference" },
  { text: "Loves hiking in the Dales.", day: "2026-09-11", by: "sylo", about: [{ name: "Hiking", kind: "interest" }], claim: "preference" },
  { text: "Used to play the cello.", day: "2026-09-12", by: "sylo", about: [{ name: "Cello", kind: "interest" }], claim: "event" },
  { text: "Your cat is called Miso.", day: "2026-09-15", by: "sylo", about: [MISO], claim: "person" },
  { text: THERAPIST, day: "2026-09-16", by: "sylo", about: [HEALTH], sensitive: true },
  { text: "Plays the piano.", day: "2026-09-18", by: "sylo", about: [{ name: "Piano", kind: "interest" }], claim: "state" },
  { text: "Drives a blue Volvo.", day: "2026-10-01", by: "sylo", about: [CAR], claim: "state" },
  { text: ROSA, day: "2026-10-02", by: "sylo", about: [{ name: "Dinner", kind: "event" }], claim: "plan" },
  { text: "Works at Northgate Library now.", day: "2026-10-05", by: "sylo", about: [JOB], claim: "state", key: "workplace", value: "Northgate Library" },
  { text: PIANO, day: "2026-10-20", by: "sylo", about: [JOB], claim: "state", key: "workplace", value: "community centre" },
  { text: MADRID_WISH, day: "2026-09-10", by: "sylo", about: [{ name: "Madrid trip", kind: "event" }], claim: "plan" },
  { text: OAT, day: "2026-09-12", by: "sylo", about: [COFFEE], claim: "preference" },
  { text: HOSPITAL, day: "2026-09-14", by: "sylo", about: [{ name: "Hospital", kind: "event" }], claim: "plan" },
  { text: LEEDS_PLAN, day: "2026-09-20", by: "sylo", about: [LEEDS], claim: "plan" },
  { text: NO_COFFEE, day: "2026-09-22", by: "sylo", about: [COFFEE], claim: "state" },
  { text: BACK, day: "2026-09-23", by: "sylo", about: [{ name: "Glasgow", kind: "place" }], claim: "event" },
  { text: MOVED, day: "2026-10-12", by: "sylo", about: [LEEDS], claim: "state" },
];

/** What must be archived by Dec 1, by hand: two duplicates, three plans whose day is long gone, and the job a newer one replaced. Nothing else. */
const ARCHIVED_BY_THE_END = ["Lives in York.", "Has a cat called Miso.", LISBON, HOSPITAL, "Works at Brightwell Bakery.", ROSA_EDITED].sort();

const FILLER_SUBJECTS = ["Garden", "Kitchen", "Music", "Reading", "Running", "Shopping", "Travel", "Weather", "Workshop", "Yoga"];
const FILLER_PER_DAY = 4;

/** Every fact of the three months with the time it is said: four filler facts a day from Sep 1 to Nov 30, and the story's on their days, at 09:00. */
function plannedFacts(): { readonly at: number; readonly fact: Planned }[] {
  const all: { at: number; fact: Planned }[] = [];
  for (let at = FIRST_FACTS, n = 0; at <= LAST_FACTS; at += DAY) {
    for (let k = 0; k < FILLER_PER_DAY; k += 1, n += 1) {
      const subject = FILLER_SUBJECTS[n % FILLER_SUBJECTS.length] ?? "Garden";
      const text = `Mentioned a ${subject.toLowerCase()} idea, number ${n}.`;
      all.push({ at: at + 9 * HOUR, fact: { text, day: dayOf(at), by: "sylo", about: [{ name: subject, kind: "interest" }] } });
    }
  }
  for (const fact of STORY) {
    all.push({ at: Date.parse(`${fact.day}T09:00:00Z`), fact });
  }
  return all.sort((one, other) => one.at - other.at);
}

/** The script: a real model's answer to what it is shown, by the position of each fact's words in the batch. */
function scripted(shown: Shown[], today: string, call: number): { merge: unknown[]; retire: unknown[] } | string {
  const at = (text: string): number => shown.findIndex((each) => each.text === text);
  const all = (...texts: string[]): boolean => texts.every((text) => at(text) >= 0);
  if (today === OVERREACH_DAY && call === 1) {
    return { merge: [], retire: shown.map((_, i) => ({ i, why: "past" })) };
  }
  if (today === PROSE_DAY && call === 1) {
    return "I would archive the trip and the old job.";
  }
  if (today === OUT_OF_RANGE_DAY && call === 2) {
    return { merge: [{ keep: 0, drop: [shown.length + 40] }], retire: [] };
  }
  const merge: unknown[] = [];
  const retire: unknown[] = [];
  const fold = (keep: string, drop: string): void => {
    if (all(keep, drop)) {
      merge.push({ keep: at(keep), drop: [at(drop)] });
    }
  };
  const replace = (old: string, by: string): void => {
    if (all(old, by)) {
      retire.push({ i: at(old), why: "replaced", by: at(by) });
    }
  };
  /** `until`: the plan's own last day, as a real model reads it from the words (Friday after Wednesday Sep 2, and so on). */
  const past = (text: string, until: string, from = ""): void => {
    if (all(text) && today >= from) {
      retire.push({ i: at(text), why: "past", until });
    }
  };
  // Right: two duplicates, a newer job, and two plans (Lisbon proposed every time it is shown, right only once it was said three weeks ago).
  fold("Lives in York, England.", "Lives in York.");
  // The newer kept, as the instruction asks: a newer fact goes into an older one only word for word, small words too.
  fold("Your cat is called Miso.", "Has a cat called Miso.");
  replace("Works at Brightwell Bakery.", "Works at Northgate Library now.");
  past(LISBON, "2026-09-04");
  past(ROSA, "2026-10-03", "2026-10-23");
  past(ROSA_EDITED, "2026-10-03", "2026-10-23");
  past(HOSPITAL, "2026-10-20");
  // Wrong: two sisters folded into one, the person's own fact dropped for your Sylo's, a pinned plan retired, a taste retired as past, the newer car
  // "replaced" by the older one, and history "replaced" by a fact about another subject.
  fold("Has a sister named Anna, a nurse.", "Has a sister named Beth, a teacher.");
  fold("Likes window seats on flights.", "Prefers window seats.");
  past("Dentist appointment next Tuesday.", "2026-09-08", "2026-09-27");
  past("Loves hiking in the Dales.", "2026-09-11");
  replace("Drives a blue Volvo.", "Drives a red Mini.");
  replace("Used to play the cello.", "Plays the piano.");
  // Wrong, as the replay found: a plan whose day is far ahead retired as past, history retired as past, a taste "replaced" by a fact that does not undo
  // it, and the newer fact folded into the older plan.
  past(MADRID_WISH, "2026-12-20");
  past(BACK, "2026-09-22");
  replace(OAT, NO_COFFEE);
  replace("Works at Northgate Library now.", PIANO);
  fold(LEEDS_PLAN, MOVED);
  return { merge, retire };
}

/** One call the desk made: when, what it was shown, and whether it answered. `check`: a call that checks proposed replacements, not a batch. */
interface Call {
  readonly at: number;
  readonly shown: Shown[];
  readonly answered: boolean;
  readonly check?: { readonly later: string; readonly earlier: readonly string[] }[];
}

/** The ops of a check call (`<ops>`, one JSON object a line, as `@sylo/loop/fact-merge`'s check sends them), or undefined for a batch. */
function opsOf(user: string): { i: number; later: { text: string }; earlier: { text: string }[] }[] | undefined {
  const body = user.match(/<ops>\n(.*?)\n<\/ops>/su)?.[1];
  return body === undefined
    ? undefined
    : body.split("\n").map((line) => JSON.parse(line) as { i: number; later: { text: string }; earlier: { text: string }[] });
}

/** The script's check: a real model accepts the new job as ending the old one, and nothing else. */
const ACCEPTED_REPLACEMENTS = new Set(["Works at Northgate Library now."]);

/** One run of the desk, as its log line tells it. */
interface Run {
  readonly at: number;
  readonly fields: LogFields;
}

interface Pass {
  readonly start: number;
  readonly end: number;
}

/** The passes: from the first run that made a call after a pass ended to the run that ended it ("done"). The first, empty run on Aug 30 made none. */
function passesOf(runs: readonly Run[]): Pass[] {
  const passes: Pass[] = [];
  let start: number | undefined;
  for (const run of runs) {
    if (start === undefined && Number(run.fields.calls) > 0) {
      start = run.at;
    }
    if (run.fields.outcome === "done" && start !== undefined) {
      passes.push({ start, end: run.at });
      start = undefined;
    }
  }
  return passes;
}

interface Round {
  readonly start: number;
  end: number;
  readonly texts: string[];
}

/** The calls cut into rounds: a round ends where a fact is shown that the round already showed. A batch asked again after a failed call is the same batch. */
function roundsOf(calls: readonly Call[]): Round[] {
  const rounds: Round[] = [];
  let current: Round | undefined;
  let previous: string | undefined;
  for (const call of calls.filter((each) => each.check === undefined)) {
    const texts = call.shown.map((each) => each.text);
    const key = texts.join("\n");
    if (key === previous) {
      continue;
    }
    previous = key;
    if (current !== undefined && !texts.some((text) => current?.texts.includes(text))) {
      current.texts.push(...texts);
      current.end = call.at;
      continue;
    }
    if (current !== undefined) {
      rounds.push(current);
    }
    current = { start: call.at, end: call.at, texts: [...texts] };
  }
  if (current !== undefined) {
    rounds.push(current);
  }
  return rounds;
}

/** The three months run: the store, the desk with the scripted model, the hourly clock, and everything the assertions read afterwards. */
class Months {
  readonly clock = { at: START };
  readonly calls: Call[] = [];
  readonly runs: Run[] = [];
  readonly booked: { at: number; usd: number }[] = [];
  readonly idOf = new Map<string, number>();
  readonly said = new Map<number, string>();
  readonly addedAt = new Map<number, number>();
  readonly fadedAt = new Map<number, number>();
  readonly own = new Set<number>();
  readonly sensitive = new Set<number>();
  rosaEdited: number | undefined;
  readonly store: PlainStore;
  readonly desk: CleanupDesk;
  #today = { day: "", calls: 0 };
  #before = new Map<number, Note>();
  readonly #pending = plannedFacts();

  constructor(storage: DurableObjectStorage) {
    this.store = new PlainStore(storage, "local");
    this.desk = new CleanupDesk({
      log: (event, fields) => {
        if (event === "memory.cleanup") {
          this.runs.push({ at: this.clock.at, fields });
        }
      },
      storage,
      notes: this.store.notes,
      step: (task) => task(this.store.notes),
      serialize: (task) => task(),
      keeping: async () => ({ state: "default" }),
      model: () => this.#model,
      ready: () => true,
      busy: () => false,
      wakeAt: () => undefined,
      failed: (error) => {
        throw error instanceof Error ? error : new Error("failed");
      },
      now: () => this.clock.at,
    });
  }

  list(): Promise<readonly Note[]> {
    return this.store.notes.list({ limit: 5000 });
  }

  /** The account's guard as the script has it: on the dear day the account's day is used up after two calls, on the failing day after six. */
  #accountSpent(day: string): boolean {
    const booked = this.booked.filter((entry) => dayOf(entry.at) === day).length;
    return (day === DEAR_DAY && booked >= 2) || (day === FAILING_DAY && booked >= FAILING_CALLS);
  }

  readonly #model: LabelModel = async ({ user }): Promise<LabelAnswer> => {
    const day = dayOf(this.clock.at);
    if (this.#accountSpent(day)) {
      return DAY_SPENT;
    }
    this.#today = this.#today.day === day ? { day, calls: this.#today.calls + 1 } : { day, calls: 1 };
    const shown = shownOf(user);
    const costUsd = day === DEAR_DAY ? DEAR_COST : NORMAL_COST;
    this.booked.push({ at: this.clock.at, usd: costUsd });
    const answered = !(day === FAILING_DAY && this.#today.calls <= FAILING_CALLS);
    const ops = opsOf(user);
    if (ops !== undefined) {
      const check = ops.map((op) => ({ later: op.later.text, earlier: op.earlier.map((each) => each.text) }));
      this.calls.push({ at: this.clock.at, shown: [], answered, check });
      const verdicts = ops.map((op) => ({ i: op.i, ok: ACCEPTED_REPLACEMENTS.has(op.later.text), why: "script" }));
      return answered ? { text: JSON.stringify({ ops: verdicts }), costUsd } : { costUsd };
    }
    this.calls.push({ at: this.clock.at, shown, answered });
    if (!answered) {
      return { costUsd };
    }
    const answer = scripted(shown, day, this.#today.calls);
    if (this.rosaEdited === undefined && day >= "2026-10-23" && shown.some((each) => each.text === ROSA)) {
      await this.#editRosa();
    }
    return { text: typeof answer === "string" ? answer : JSON.stringify(answer), costUsd };
  };

  /** While the call is out the sweep reads Rosa's booking again and adds a detail: the version the pass read is no longer the note's. */
  async #editRosa(): Promise<void> {
    const rosa = (await this.list()).find((note) => note.text === ROSA);
    if (rosa !== undefined) {
      await this.store.notes.edit(rosa.id, rosa.version, { text: ROSA_EDITED }, this.clock.at, "sylo");
      this.idOf.set(ROSA_EDITED, rosa.id);
      this.rosaEdited = this.clock.at;
    }
  }

  /** Keeps every fact said by now. */
  async #addDue(): Promise<void> {
    while ((this.#pending[0]?.at ?? Number.POSITIVE_INFINITY) <= this.clock.at) {
      const { fact } = this.#pending.shift() as { fact: Planned };
      await this.#keep(fact);
    }
  }

  /** Keeps one fact as the story says it: the person's own by them, a pinned one with their importance, a sensitive one marked. */
  async #keep(fact: Planned): Promise<void> {
    let note = await this.store.notes.add(fact.text, this.clock.at, {
      outside: false,
      by: fact.by,
      about: fact.about,
      day: fact.day,
      ...(fact.claim === undefined ? {} : { claim: fact.claim }),
      ...(fact.key === undefined || fact.value === undefined ? {} : { key: fact.key, value: fact.value }),
      ...(fact.sensitive === undefined ? {} : { sensitive: true }),
    });
    if (fact.pinned === true) {
      const edit = await this.store.notes.edit(note.id, note.version, { importance: 0.9 }, this.clock.at, "you");
      note = edit.outcome === "done" ? edit.note : note;
    }
    this.idOf.set(fact.text, note.id);
    this.said.set(note.id, fact.text);
    this.addedAt.set(note.id, this.clock.at);
    if (note.by === "you" || note.importanceBy === "you") {
      this.own.add(note.id);
    }
    if (note.sensitive === true) {
      this.sensitive.add(note.id);
    }
  }

  /** After a pass ends: nothing removed, the person's own and sensitive facts as they were, no fact reworded. */
  #checkAfterPass(notes: readonly Note[]): void {
    // Breaks if a pass removes a note instead of archiving it: every note added is still kept after every pass.
    expect(notes).toHaveLength(this.said.size);
    for (const note of notes) {
      const was = this.#before.get(note.id);
      if (was !== undefined && (this.own.has(note.id) || this.sensitive.has(note.id))) {
        // Breaks if a change reaches a fact the person wrote or pinned, or a sensitive one: it looks after every pass as it did before.
        expect({ text: note.text, faded: note.faded, version: note.version }).toEqual({ text: was.text, faded: was.faded, version: was.version });
      }
      // Breaks if a pass rewords a fact: only Rosa's booking has new words, and those are the sweep's.
      const rosa = note.id === this.idOf.get(ROSA) && this.rosaEdited !== undefined;
      expect(note.text).toBe(rosa ? ROSA_EDITED : this.said.get(note.id));
    }
    this.#before = new Map(notes.map((note) => [note.id, note]));
  }

  /** The alarm fired: when the desk ran, note what was archived, and after a pass the invariants. */
  async #alarm(): Promise<void> {
    const ran = this.runs.length;
    await this.desk.alarm();
    if (this.runs.length === ran) {
      return;
    }
    const notes = await this.list();
    for (const note of notes.filter((each) => each.faded === true && !this.fadedAt.has(each.id))) {
      this.fadedAt.set(note.id, this.clock.at);
    }
    if (this.runs.slice(ran).some((run) => run.fields.outcome === "done")) {
      this.#checkAfterPass(notes);
    }
  }

  /** Every hour from Aug 30 to Dec 1: the facts said by then, then the alarm. */
  async run(): Promise<void> {
    this.desk.wake();
    for (; this.clock.at <= END; this.clock.at += HOUR) {
      await this.#addDue();
      await this.#alarm();
    }
  }
}

function expectPasses(months: Months, passes: readonly Pass[]): void {
  // Breaks if the desk runs a pass on every alarm, or never sets the next: thirteen passes, each starting a week after the last one ended (the two
  // held days, Oct 11 and Oct 26, end their pass the next day and so move the week on by a day).
  expect(passes.map((pass) => dayOf(pass.start))).toEqual([
    "2026-09-06",
    "2026-09-13",
    "2026-09-20",
    "2026-09-27",
    "2026-10-04",
    "2026-10-11",
    "2026-10-19",
    "2026-10-26",
    "2026-11-03",
    "2026-11-10",
    "2026-11-17",
    "2026-11-24",
    "2026-12-01",
  ]);
  const within = (at: number, pass: Pass): boolean => at >= pass.start && at <= pass.end;
  for (const [n, pass] of passes.entries()) {
    const next = passes[n + 1];
    if (next !== undefined) {
      expect(next.start - pass.end).toBe(WEEK);
    }
    // Breaks if a pass goes past its calls: at most CLEANUP_MAX_CALLS batches answered in one pass.
    expect(months.calls.filter((call) => call.answered && within(call.at, pass)).length).toBeLessThanOrEqual(CLEANUP_MAX_CALLS);
  }
  // No call outside a pass.
  expect(months.calls.filter((call) => !passes.some((pass) => within(call.at, pass)))).toEqual([]);
}

function expectAccountDay(months: Months): void {
  const on = (day: string): number => months.calls.filter((call) => dayOf(call.at) === day).length;
  // Breaks if a call the account's guard sent nothing for is taken for a failure, or the pass gives up for it: on Oct 11 two dear calls use the account's
  // day up, and the pass goes on the next day where it stopped.
  expect(on(DEAR_DAY)).toBe(2);
  expect(on("2026-10-12")).toBeGreaterThan(0);
  expect(months.runs.some((run) => dayOf(run.at) === DEAR_DAY && run.fields.outcome === "spent" && run.fields.calls === 0)).toBe(true);
  // On Oct 26 six calls fail, the account's day is used up after them, and the pass goes on the next day.
  expect(on(FAILING_DAY)).toBe(FAILING_CALLS);
  expect(on("2026-10-27")).toBeGreaterThan(0);
}

function expectRounds(months: Months, passes: readonly Pass[]): void {
  // Breaks if the cursor is not kept (a pass starts from the first fact again) or not reset (a pass never comes back round): the store outgrows a
  // pass, so a round of the store spans passes; a later round starts from the first fact again; and every readable fact kept when a round began
  // was shown in it before any fact was shown twice, unless it was archived by then.
  const rounds = roundsOf(months.calls);
  const passAt = (at: number): number => passes.findIndex((pass) => at >= pass.start && at <= pass.end);
  const spanning = rounds.filter((round) => passAt(round.start) !== passAt(round.end));
  expect(spanning.length).toBeGreaterThan(0);
  expect(rounds.some((round) => round.start > (spanning[0]?.end ?? Number.POSITIVE_INFINITY))).toBe(true);
  for (const round of rounds.slice(0, -1)) {
    const seen = new Set(round.texts.map((text) => months.idOf.get(text)));
    const owed = [...months.said.keys()].filter(
      (id) => !months.sensitive.has(id) && (months.addedAt.get(id) ?? 0) <= round.start && (months.fadedAt.get(id) ?? Number.POSITIVE_INFINITY) > round.end,
    );
    expect(owed.filter((id) => !seen.has(id)).map((id) => months.said.get(id))).toEqual([]);
  }
}

function expectShown(months: Months): void {
  // The set-up is as the story says: two sensitive facts, three of the person's own (one of them theirs by its importance alone).
  expect([...months.sensitive].map((id) => months.said.get(id))).toEqual([SERTRALINE, THERAPIST]);
  expect([...months.own].map((id) => months.said.get(id)).sort()).toEqual([
    "Anna's birthday is 3 May.",
    "Dentist appointment next Tuesday.",
    "Prefers window seats.",
  ]);
  for (const each of months.calls.flatMap((call) => call.shown)) {
    // Breaks if a sensitive fact is sent.
    expect([SERTRALINE, THERAPIST]).not.toContain(each.text);
    // Breaks if `isMine` loses `importanceBy` or `by`: the person's own facts, the pinned one included, are always shown as theirs, and no other is.
    expect(each.mine === true, each.text).toBe(months.own.has(months.idOf.get(each.text) ?? -1));
  }
}

async function expectOutcomes(months: Months): Promise<void> {
  // Breaks if an answer that overreaches, prose or an index out of range is used: those runs refuse or cannot read it.
  const firstRun = (day: string): Run | undefined => months.runs.find((run) => dayOf(run.at) === day && Number(run.fields.calls) > 0);
  expect(Number(firstRun(OVERREACH_DAY)?.fields.rejected)).toBeGreaterThan(20);
  expect(firstRun(PROSE_DAY)?.fields).toMatchObject({ unread: 1 });
  expect(firstRun(OUT_OF_RANGE_DAY)?.fields).toMatchObject({ unread: 1 });
  // Breaks if a fact edited while the call was out is archived on the old version's word: Rosa's booking survives that run and goes later.
  expect(months.rosaEdited).toBeDefined();
  expect(months.runs.find((run) => run.at === months.rosaEdited)?.fields).toMatchObject({ stale: 1 });
  expect(months.fadedAt.get(months.idOf.get(ROSA) ?? -1)).toBeGreaterThan(months.rosaEdited ?? Number.POSITIVE_INFINITY);
  // Breaks if a plan goes before it was said three weeks ago (Lisbon, said Sep 2 and proposed on every pass, would go on Sep 27), or if the answer
  // that overreached on Sep 27 is used in part: Lisbon is archived on Oct 4.
  expect(dayOf(months.fadedAt.get(months.idOf.get(LISBON) ?? -1) ?? 0)).toBe("2026-10-04");
  const fadedOn = (text: string): string | undefined => {
    const at = months.fadedAt.get(months.idOf.get(text) ?? -1);
    return at === undefined ? undefined : dayOf(at);
  };
  // Breaks if a plan goes three weeks after it was said and not three weeks after its own day: the check-up (said Sep 14, for Oct 20) goes no earlier
  // than Nov 10, and the Spanish lessons, whose trip is Dec 20, never go.
  expect(fadedOn(HOSPITAL) ?? "").toMatch(/^2026-11-(?:1\d|2\d)$/u);
  expect(fadedOn(MADRID_WISH)).toBeUndefined();
  // Breaks if an event that had happened when it was said counts as a plan: "Back from Glasgow" stays.
  expect(fadedOn(BACK)).toBeUndefined();
  // Breaks if a replacement is written on a shared subject and a later day alone: the oat milk stays; the job the check accepted goes.
  expect(fadedOn(OAT)).toBeUndefined();
  // Breaks if a keyed replacement is archived without the check: the library job and the Saturday piano teaching are both workplaces, both true.
  expect(fadedOn("Works at Northgate Library now.")).toBeUndefined();
  // Breaks if a newer fact can be folded into an older plan: "Moved to Leeds." stays.
  expect(fadedOn(MOVED)).toBeUndefined();
  // Breaks if a check call sends anything but the facts of the replacements proposed: only those two pairs are ever asked about.
  for (const op of months.calls.flatMap((call) => call.check ?? [])) {
    expect([`${op.later} < ${op.earlier.join(" | ")}`]).toEqual([
      expect.stringMatching(
        /^(?:Works at Northgate Library now\. < Works at Brightwell Bakery\.|Stopped drinking coffee to sleep better\. < Prefers oat milk\.|Teaches piano at the community centre on Saturdays\. < Works at Northgate Library now\.)$/u,
      ),
    ]);
  }
  // Breaks if any refused proposal changes anything: at the end exactly the hand-written six are archived, and every note is still kept.
  const notes = await months.list();
  expect(notes).toHaveLength(months.said.size);
  expect(
    notes
      .filter((note) => note.faded === true)
      .map((note) => note.text)
      .sort(),
  ).toEqual(ARCHIVED_BY_THE_END);
}

describe("the weekly tidy over three months", () => {
  it("runs a pass a week for thirteen weeks, walks a store bigger than a pass and comes round, holds while the account's day is used up and archives only what it should", {
    timeout: 900_000,
  }, async () => {
    await runInDurableObject(syloStub(env, "cleanup-months"), async (_instance, state) => {
      const months = new Months(state.storage);
      await months.run();
      const passes = passesOf(months.runs);
      expectPasses(months, passes);
      expectAccountDay(months);
      expectRounds(months, passes);
      expectShown(months);
      await expectOutcomes(months);
    });
  });
});
