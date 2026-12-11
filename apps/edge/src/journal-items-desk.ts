// The Journal's items and its period summaries in a person's own Sylo (client protocol, rules 1046 to 1050; docs/architecture/journal.md). The day is written
// once, at night: one pass over a finished day's whole record writes the day's items by goal, the person's own life among them, and the day's summary in the
// same answer (long days in pieces that a second call merges); summaries of the weeks, months and years follow from their parts, once, lazily, only for periods
// that are over. Nothing asks the model while the person talks: a conversation or a task only owes its day a pass (`OwedDays`). The units whose record is kept
// elsewhere (a Remote session, an app's call) are written as they end, once, because a day's pass cannot read them again. This file decides when; the parts are
// `journal-items-record.ts` (what is read), `-writer.ts` (a provided unit's items), `-rollup.ts` (the day's pass and the summaries), `-owed.ts` (the days that
// owe a pass) and `-model.ts` (the calls and the day's room).
//
// - Only while the `core` key is held: no pass starts without it, nothing here asks for a key release, and what waits (a day) waits for the session that
//   brings the keys. What is kept between passes is day strings, ids, seq numbers and times (`journal.items.*` in the object's storage): no word.
// - Never in the way of a turn: a pass starts only when no turn works and gives way when the person's own work is due. A failed journal call never
//   affects anything else.
// - What is logged is counts, a cost and a code, never an item, a name or a summary.
import { APP_DAY_ITEMS, APP_DAY_ITEMS_EACH, appItemWords, LINE_MAX_TOKENS, lineRequest, type RecordTurn, readLine } from "@sylo/loop/journal-items";
import { type ItemOp, type ItemOpResult, type ItemRead, type JournalItem, MAX_ITEM_FROM_KEY, STALE } from "@sylo/loop/journal-items-store";
import { DAY_CLOSE_QUIET_MS, isClosed, type PeriodRef, spanOf } from "@sylo/loop/journal-periods";
import { type Committed, theirWords } from "@sylo/loop/store";
import { clampLine, type ItemGroup, type LiveLine, MAX_ITEM_COUNT, MAX_LIVE_LINE, MAX_LIVE_LINES } from "@sylo/protocol/client/journal-items";
import { chatSource, IMPORT_SOURCE, sourceOrLegacy, type WorkSource, withRun } from "@sylo/protocol/client/work-source";
import { type HeldImport, type ImportWrite, isDoneStatus } from "./import-brought.ts";
import { fromHubApp, type ItemsHost, type ProvidedUnit, seqOf, told, wrote } from "./journal-items-host.ts";
import { ItemsModel, JournalCallAborted } from "./journal-items-model.ts";
import { OwedDays } from "./journal-items-owed.ts";
import { chatKey, RecordReader, unitKeyOf } from "./journal-items-record.ts";
import { Rollup } from "./journal-items-rollup.ts";
import { AGAIN, UnitWriter } from "./journal-items-writer.ts";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { TodoHandChange } from "./todo-wire.ts";

/** The most units kept in storage; the oldest quiet ones go first. */
const MAX_UNITS = 200;
/** How long a pass that could not start, or left work behind, waits before the alarm asks again; and after a day's pass gave no answer. */
const RETRY_MS = 60_000;
const FAILED_RETRY_MS = 10 * 60_000;
/** A Journal opened within this long of the last pass's start asks for no other. */
export const OPENED_PASS_MS = 60_000;
/** The most lines in your Sylo's words held in memory for Today at once. */
const MAX_LINES_HELD = 200;
/** The most to-dos whose changes by hand a day holds as items (one each, kept): past it nothing new is written, and the ones written are still updated. */
const HAND_DAY_ITEMS = 10;
/** The unit of a to-do's hand-change item: `todo:` and the to-do's id. */
const HAND_UNIT = "todo:";
/** The newest messages read at once to find where a to-do's conversation turn ends (`#handReads`), and the most older ones read by their numbers beside them; past both the item is marked. */
const HAND_READ_MESSAGES = 200;
const HAND_GAP_SEQS = 2000;
const UNITS_KEY = "journal.items.units";
/** The newest messages a restore reads back to find the days and conversations of the person's talk (`restored`). */
const RESTORED_READ = 3000;
/** The line each import wrote, by the import's source: the unit it was written for, the item and its day (ids and days, no word), so forgetting the import takes the line. */
const IMPORTS_KEY = "journal.items.imports";
/** When the last pass began and when the desk asked to be woken, so a reset or a deploy does not make the next alarm a pass. Times only. */
const GATE_KEY = "journal.items.gate";
/** The most import lines remembered; the oldest go first. */
const MAX_IMPORT_LINES = 200;

interface ImportLine {
  readonly unit: string;
  readonly id: string;
  readonly day: string;
}

/**
 * A conversation the person spoke in, kept for today's live lines only: ids, numbers and times. Stored entries of an older shape (a conversation's or a task's
 * unit waiting to be written) are read and their extra fields ignored; their days are owed once (`#migrate`).
 */
interface Unit {
  readonly kind: "chat" | "run";
  /** The side thread of a conversation; absent for the main thread. */
  readonly thread?: string;
  /** The newest message of the person's the desk was told of, and when the unit last stirred. */
  readonly seq: number;
  readonly activeAt: number;
  /** Only in entries written before the night pass: whether the unit waited to be written. */
  readonly pending?: boolean;
}

export type PeriodAnswer = "ready" | "none" | "making" | "capped";

export class JournalItemsDesk {
  readonly #host: ItemsHost;
  readonly #log: Log;
  readonly #model: ItemsModel;
  readonly #record: RecordReader;
  readonly #writer: UnitWriter;
  readonly #rollup: Rollup;
  /** The pass going now, so the alarm and an open never run two at once. */
  #running: Promise<void> | undefined;
  /**
   * The earliest time this desk asked to be woken, and whether a pass was asked for since the last began. The object's alarm runs for any desk, every
   * few seconds while the memory index warms, and a pass may read a whole day, so one runs only when it is due or asked. A fresh instance holds neither.
   */
  #dueAt: number | undefined;
  #asked = true;
  #passAt: number | undefined;
  #gated = false as boolean;
  /** Whether the stored gate has been read since this instance began. */
  #gateLoaded: boolean = false;
  /** Whether the items of conversations erased while older code ran have been looked for since this object started. */
  #swept: boolean = false;
  /** The periods a pass is making now, so an open asks for one only once. */
  readonly #making = new Set<string>();
  /** The days that owe a night pass. */
  readonly #owed: OwedDays;
  /** The additions to the owed days in order: `said` and `runEnded` are not async, and each day is looked up and added after the one before it. */
  #owing: Promise<void> = Promise.resolve();
  /** A conversation's line on Today in your Sylo's words, by the conversation's last message (words, not kept anywhere); `null` when the call gave none. */
  readonly #lineWords = new Map<number, string | null>();
  /** The lines being made now, so a line is asked for once. */
  readonly #lineAsked = new Set<number>();

  constructor(host: ItemsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#model = new ItemsModel(host, this.#log);
    this.#record = new RecordReader(host);
    this.#writer = new UnitWriter(host, this.#model);
    this.#owed = new OwedDays(host.kv, this.#log);
    this.#rollup = new Rollup(host, this.#model, this.#record, this.#log, (at) => this.#wake(at ?? host.now() + FAILED_RETRY_MS), this.#owed);
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // What the seams tell the desk

  /** The person said something in a conversation (`thread` absent for the main one): the conversation is on today's live lines, and today is owed a pass. */
  said(thread: string | undefined, seq: number): void {
    this.#stir(chatKey(thread), { kind: "chat", ...(thread === undefined ? {} : { thread }) }, seq);
  }

  /**
   * A turn began or ended: the conversation a turn works in is the one going line and the others are over (`liveLines`), so the devices read today again. Nothing is told when no
   * conversation was held today, and nothing needs the keys: the frame holds a date and no word.
   */
  turnMoved(): void {
    this.#host.keepAlive?.(
      this.#host.dayOf(this.#host.now()).then((day) => {
        if (Object.values(this.#units()).some((unit) => unit.kind === "chat")) {
          told(this.#host, [day], []);
        }
      }),
    );
  }

  /**
   * A restore brought the transcript back. The desk's own marks are not part of what the backend keeps (the units of today's live lines, the days that owe a
   * night pass), so a day whose pass had not run before the storage was lost would come back with its messages and an empty Journal, and never be owed again. They
   * are made again from the messages the person said: today is owed, as a conversation owes it, and so is an earlier day that holds none of the Journal's items
   * (its pass had not run; a day with items was written and came back with them); the conversations held today are lines again. Dates, ids and numbers only;
   * the devices read today again, and the alarm is asked for. Where no model is configured nothing is owed, as when the person speaks.
   */
  async restored(): Promise<void> {
    try {
      await this.#restored();
    } catch (error) {
      this.#failed(error);
    }
  }

  async #restored(): Promise<void> {
    if (this.#host.model() === undefined) {
      return;
    }
    const today = await this.#host.dayOf(this.#host.now());
    const said = (await this.#host.transcript.latest(0, RESTORED_READ)).filter((message) => message.from === "person");
    if (said.length === 0) {
      return;
    }
    const days = [...new Set(await Promise.all(said.map((message) => this.#host.dayOf(message.at))))].sort();
    const written = new Set((await this.#host.items.counts(days[0] ?? today, today)).map((line) => line.day));
    // Today holds no item a conversation wrote (the pass writes at the close), whatever else its items are.
    const owed = days.filter((day) => (day === today || !written.has(day)) && this.#owed.add(day));
    await this.#restoredUnits(said, today);
    this.#log("journal.items", { outcome: "restored", count: owed.length });
    told(this.#host, [today], []);
    await this.#schedule();
  }

  // The conversations the person spoke in today, as `said` keeps them: the newest message of each and when it came.
  async #restoredUnits(said: readonly Committed[], today: string): Promise<void> {
    const units = this.#units();
    let changed = false;
    for (const message of said) {
      if ((await this.#host.dayOf(message.at)) !== today) {
        continue;
      }
      const key = chatKey(message.thread);
      const kept = units[key];
      const base = { kind: "chat" as const, ...(message.thread === undefined ? {} : { thread: message.thread }) };
      units[key] = { ...base, seq: Math.max(kept?.seq ?? 0, message.seq), activeAt: Math.max(kept?.activeAt ?? 0, message.at) };
      changed = true;
    }
    if (changed) {
      this.#host.kv.put(UNITS_KEY, trimmed(units));
    }
  }

  /** A task ended: its day is owed a pass, which reads the task whole. */
  runEnded(runId: string): void {
    this.#stir(undefined, undefined, 0, runId);
  }

  /**
   * The keys went: nothing that was read with them is kept, and what waits for them stays in storage. The calls in flight are given up on (their words are
   * not held until they return, and are never written), and are asked again when the keys come back, with no try spent. A pass going stops at its next read or
   * write; it is not forgotten, so the alarm never starts a second one beside it.
   */
  forget(): void {
    this.#making.clear();
    this.#model.abort();
  }

  /**
   * A conversation was erased: nothing of it waits any more, and a new one with that name starts from its beginning. The store took every item that rested
   * on it in the same step as the conversation, with the summaries over them, and owes the work that remains (rebuild rows, drained at the start of the next
   * pass); `days` are those of the items taken, which the devices are told. The desk only wakes.
   */
  erased(thread: string, days: readonly string[] = []): void {
    const units = this.#units();
    if (units[chatKey(thread)] !== undefined) {
      delete units[chatKey(thread)];
      this.#host.kv.put(UNITS_KEY, units);
    }
    this.#taken(days);
  }

  /**
   * A message was deleted for good (rules 643 to 648): the items that rested on it went with it, in the same step, with the summaries over them, and the store
   * owes the work that remains (a day that is over is read again whole, the conversation of a day still going from where its item began): rebuild rows,
   * drained at the start of the next pass. `days` are those of the items taken, which the devices are told. Whatever the keys, the cause is never lost: it was
   * made inside the transaction of the deletion.
   */
  messageDeleted(days: readonly string[] = []): void {
    this.#taken(days);
  }

  /**
   * Items withdrawn by their ids (an app line, a future "remove from Journal"): they go as an erasure takes them, with the summaries over their days, and
   * what remains of the days is owed. Under the queue. Says how many went.
   */
  async withdrawItems(ids: readonly string[]): Promise<number> {
    const taken = await this.#host.serialize(() => this.#host.items.withdraw({ kind: "items", ids }));
    this.#taken(taken.days);
    return taken.gone;
  }

  // Items were taken: the devices are told, and the object is woken to pay what is owed.
  #taken(days: readonly string[]): void {
    if (days.length > 0) {
      wrote(this.#host, days, []);
    }
    this.#wake(this.#host.now());
  }

  // What the store owes after items were withdrawn, drained at the start of every pass: a unit item of a day that is over is a day to read again whole, and a
  // day still going is owed its night pass, which reads whatever is left of it (the deleted words are not in the record). A row is settled only after its work
  // is stored: a crash between the two does it twice, which is the same. Rows of a day's own pass (no unit) are the rollup's.
  async #drain(): Promise<void> {
    const rows = (await this.#host.serialize(() => this.#host.items.rebuilds())).filter((row) => row.unit !== "");
    if (rows.length === 0) {
      return;
    }
    const closed = await this.#rollup.closedThrough();
    const days = new Set<string>();
    for (const row of rows) {
      if (row.day <= closed) {
        days.add(row.day);
      } else {
        this.#owed.add(row.day);
      }
    }
    await this.#host.serialize(() => this.#host.items.settleRebuilds(rows, [...days]));
    this.#wake(this.#host.now());
  }

  /**
   * A unit of work whose record is kept elsewhere ended (a Remote session on the person's computer, an app's call): its items are written now, once, and
   * kept, because a day's pass cannot read them again. Says whether they were written; false when the keys or the model are not there, so the seam may
   * hand it over again. The seam, not the cloud, holds the transcript.
   */
  async provide(unit: ProvidedUnit): Promise<boolean> {
    return (await this.provideWith(unit)) !== undefined;
  }

  /**
   * As `provide`, and says what was written: the numbers of the items written or changed and the days they are on, which the seam keeps (numbers and days,
   * no word) to take them back if the person forgets the work. Undefined when nothing was written.
   */
  async provideWith(unit: ProvidedUnit): Promise<{ readonly seqs: readonly number[]; readonly days: readonly string[] } | undefined> {
    if (!this.#ready() || this.#host.model() === undefined || unit.turns.length === 0) {
      return undefined;
    }
    const key = unitKeyOf(unit.source);
    const turns: RecordTurn[] = [];
    for (const [index, turn] of unit.turns.entries()) {
      turns.push({
        n: index + 1,
        at: turn.at,
        when: await this.#host.when(turn.at),
        label: unit.label ?? "session",
        unit: key,
        source: unit.source,
        person: turn.person,
        work: turn.work ?? [],
        reply: turn.reply ?? "",
      });
    }
    const written = await this.#writer.write(key, unit.source, turns, true);
    if (written === undefined || written === AGAIN) {
      return undefined;
    }
    // What stretches wrote is told and kept even when a later one gave no answer; the seam is not asked again, since it would write those a second time.
    wrote(this.#host, written.days, written.seqs);
    return { seqs: written.seqs, days: written.days };
  }

  /**
   * Items of work whose record is kept elsewhere were taken back (a computer was forgotten, a session was forgotten): they go as an erasure takes them, with
   * the summaries over their days, which are made again from what is left, and every connection is told. Needs no key to take them.
   */
  async withdrawn(ids: readonly string[], _days: readonly string[]): Promise<void> {
    if (ids.length > 0) {
      await this.withdrawItems(ids);
    }
  }

  /**
   * A line a Hub app wrote to the journal (apps spec, rule 18): kept as the app gave it, cut to the item's plain words and floored like a model's, attributed to the
   * app by `source` (which the host made from the app's id, never the app), and marked `keep` so a day's pass never rewrites it. The same ask from the same app on
   * the same day is one item with a count, as a repeated routine is; anything else is a new one. No model is asked. Says how it ended: `written`, `full` (the day
   * holds as many items as it may, or the thread the work was in was erased meanwhile), or `unavailable` (no keys held, or nothing left to say once the floor
   * took its part). Read and written in the object's order, as every other writer of items is.
   */
  async writeApp(source: WorkSource, words: { readonly ask: string; readonly done: string }): Promise<"written" | "full" | "unavailable"> {
    const kept = appItemWords(words.ask, words.done);
    if (!this.#host.ready() || kept === undefined) {
      return "unavailable";
    }
    // Read and written in the object's own order, as the unit writer and the rollup are: two writes of one line at once are one item counted twice, never two items.
    return this.#host.serialize(async () => {
      const at = this.#host.now();
      const day = await this.#host.dayOf(at);
      const unit = unitKeyOf(source);
      const page = await this.#host.items.forDay(day);
      // The thread is part of the line: the same words in another chat are another item, so erasing a chat takes only what was written in it.
      const same = page.items.find((item) => item.unit === unit && item.source?.thread === source.thread && item.ask === kept.ask);
      // A new item takes room from the day; a count on an item the app already has does not. Apps share a third of the day, each a part of it.
      if (same === undefined && !appHasRoom(page.items, source.app)) {
        return "full";
      }
      const results = await this.#host.items.batch([appItemOp(kept, same, { unit, day, at, source })]);
      const result = results === STALE ? undefined : results?.[0];
      if (result?.op === "add" && result.added.outcome === "written") {
        wrote(this.#host, [day], [seqOf(result.added.item.id)]);
        return "written";
      }
      if (result?.op === "update" && result.item !== undefined) {
        wrote(this.#host, [day], [seqOf(result.item.id)]);
        return "written";
      }
      return "full";
    });
  }

  /**
   * A tick, a put-back or a rename the person made on a device (`TodoWire`): one kept item for the to-do and the day, in code-fixed words with no model, written
   * as it lands so Today shows it at once. The same to-do changed again that day is the same item, with the latest act's words (`n` is not counted up). The item
   * rests on the to-do's own source, so a reader of it is marked exactly as the night pass would mark one (`#handReads`; an unknown source marks). At most
   * `HAND_DAY_ITEMS` to-dos a day. Says how it ended as `writeApp` does. Read and written in the object's order.
   */
  async writeHand(change: TodoHandChange): Promise<"written" | "full" | "unavailable"> {
    const kept = handWords(change);
    if (!this.#host.ready() || kept === undefined) {
      return "unavailable";
    }
    return this.#host.serialize(async () => {
      const at = this.#host.now();
      const day = await this.#host.dayOf(at);
      const unit = `${HAND_UNIT}${change.after.id}`;
      const page = await this.#host.items.forDay(day);
      const same = page.items.find((item) => item.unit === unit);
      if (same === undefined && page.items.filter((item) => item.unit.startsWith(HAND_UNIT)).length >= HAND_DAY_ITEMS) {
        this.#log("journal.items", { outcome: "hand_full" });
        return "full";
      }
      const source = change.after.source;
      const reads = await this.#handReads(source);
      const results = await this.#host.items.batch([handOp(kept, same, { unit, day, at, source, reads })]);
      const result = results === STALE ? undefined : results?.[0];
      const written = writtenItem(result);
      if (written === undefined) {
        return "full";
      }
      wrote(this.#host, [day], [seqOf(written.id)]);
      return "written";
    });
  }

  /**
   * Every message after `lo`, in order, of every thread: the newest `HAND_READ_MESSAGES` as `latest` gives them, and the older ones between `lo` and them by their
   * numbers. None (the caller marks) when more than `HAND_GAP_SEQS` messages lie between, since a range cannot be bounded from a part.
   */
  async #after(lo: number): Promise<readonly Committed[] | undefined> {
    const newest = await this.#host.transcript.latest(lo, HAND_READ_MESSAGES);
    const first = newest[0];
    if (newest.length < HAND_READ_MESSAGES || first === undefined) {
      return newest;
    }
    if (first.seq - lo - 1 > HAND_GAP_SEQS) {
      return undefined;
    }
    const gap = Array.from({ length: first.seq - lo - 1 }, (_, at) => lo + 1 + at);
    return [...(await this.#host.transcript.bySeqs(gap)), ...newest];
  }

  /**
   * What a to-do changed by hand rests on, from its own source and nothing else (a title that came from outside never reaches a reader unmarked): a task's run
   * is the item's source and the run's mark decides, so no reads; a conversation's ask rests on that thread from the person's message the to-do was added in to
   * the last message before the person's next one (the turn's replies are in it, so a noted reply marks the item); no source, or a source that names no message,
   * rests on the whole conversation with no range, which `noteRange` reads as outside.
   */
  async #handReads(source: WorkSource | undefined): Promise<ItemRead[]> {
    if (source?.run !== undefined) {
      return [];
    }
    const thread = source?.thread;
    const unit = chatKey(thread);
    if (source?.seq === undefined) {
      return [{ unit, ...(thread === undefined ? {} : { thread }) }];
    }
    const lo = source.seq;
    const after = await this.#after(lo);
    // Messages that cannot all be read (too many since) cannot be bounded: no range, which `noteRange` reads as outside, so the item marks.
    if (after === undefined) {
      return [{ unit, ...(thread === undefined ? {} : { thread }) }];
    }
    const mine = after.filter((message) => message.thread === thread);
    const next = mine.findIndex((message) => message.from === "person");
    const through = (next < 0 ? mine : mine.slice(0, next)).reduce((top, message) => Math.max(top, message.seq), lo);
    return [{ unit, ...(thread === undefined ? {} : { thread }), lo, hi: through }];
  }

  /**
   * The line an import writes when it ends: one kept item that says what it brought, written from the notes with no model, so a person whose import just ended
   * sees it on today's Journal and not after the next night (`liveLines` shows it only while the run is open). The same run is one item however often it ends;
   * a source that is read on after a stop is one line, the last run's. Says how it ended: `written`, `full` (the day holds as many items as it may),
   * or `unavailable` (no keys held: the import has no line, since the night pass never reads an import). Read and written in the object's order.
   */
  async writeImport(args: ImportWrite): Promise<"written" | "full" | "unavailable"> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    const { status } = args;
    const words = { ask: status.title, ...(status.line === undefined ? {} : { done: status.line }) };
    const source = withRun(IMPORT_SOURCE, args.runId);
    return this.#host.serialize(() => this.#putImport(args, words, source));
  }

  // The write of `writeImport`, inside the object's order: the line the source had before goes when this run's is a different one.
  async #putImport(args: ImportWrite, words: { readonly ask: string; readonly done?: string }, source: WorkSource): Promise<"written" | "full"> {
    const unit = unitKeyOf(source);
    const at = this.#host.now();
    const lines = this.#importLines();
    const before = lines[args.source];
    const day = await this.#host.dayOf(at);
    if (before?.unit === unit || (await this.#host.items.forDay(day)).items.some((item) => item.unit === unit)) {
      return "written";
    }
    // The new line is added before the old goes, so a write that does not stand (STALE, full) never loses the line the source has.
    const results = await this.#host.items.batch([appItemOp(words, undefined, { unit, day, at, source })]);
    const result = results === STALE ? undefined : results?.[0];
    const written = result?.op === "add" && result.added.outcome === "written" ? result.added.item : undefined;
    if (written === undefined) {
      return "full";
    }
    wrote(this.#host, [day], [seqOf(written.id)]);
    delete lines[args.source];
    lines[args.source] = { unit, id: written.id, day };
    this.#host.kv.put(IMPORTS_KEY, Object.fromEntries(Object.entries(lines).slice(-MAX_IMPORT_LINES)));
    if (before !== undefined) {
      this.#taken((await this.#host.items.withdraw({ kind: "items", ids: [before.id] })).days);
    }
    return "written";
  }

  /** An import's facts were forgotten (`source_forget`): the line it wrote goes with them, as the summaries over its day do. A source with no line has nothing to take. */
  async importForgotten(source: string): Promise<void> {
    const lines = this.#importLines();
    const line = lines[source];
    if (line === undefined) {
      return;
    }
    delete lines[source];
    this.#host.kv.put(IMPORTS_KEY, lines);
    await this.withdrawItems([line.id]);
  }

  /**
   * Imports moved: what the notes or the sources say about them changed (an import they rested on was forgotten, a source was erased), so their lines are said again
   * from the same `importStatus` that wrote them, in place on the line's own day (its unit, day and time stay), with no model. The line of a source that is forgotten or
   * gone is taken, as `importForgotten` takes it (not one whose words were deleted: its facts stay); the line of one that is not read to the end yet is left to the run that ends it. A source with no line is nothing.
   */
  async importsMoved(which: "all" | readonly string[]): Promise<void> {
    const imports = this.#host.imports;
    if (imports === undefined || !this.#host.ready()) {
      return;
    }
    const lines = this.#importLines();
    const sources = which === "all" ? Object.keys(lines) : which.filter((each) => lines[each] !== undefined);
    if (sources.length === 0) {
      return;
    }
    const taken: string[] = [];
    const said: { readonly day: string; readonly seq: number }[] = [];
    await this.#host.serialize(async () => {
      for (const source of sources) {
        const line = lines[source];
        if (line === undefined) {
          continue;
        }
        const held = await imports.source(source);
        // A source whose words were deleted keeps its facts, so its line stays and is said again like a kept one; only a forgotten or missing source takes its line.
        if (held === undefined || held.state === "forgotten") {
          delete lines[source];
          taken.push(line.id);
          continue;
        }
        const item = await this.#sayAgain(line, held);
        if (item === "gone") {
          delete lines[source];
        } else if (item !== undefined) {
          said.push({ day: line.day, seq: seqOf(item.id) });
        }
      }
      this.#host.kv.put(IMPORTS_KEY, lines);
    });
    for (const day of new Set(said.map((each) => each.day))) {
      wrote(
        this.#host,
        [day],
        said.filter((each) => each.day === day).map((each) => each.seq),
      );
    }
    if (taken.length > 0) {
      await this.withdrawItems(taken);
    }
  }

  // An import line said again in place from the status the source and the notes give now: the item that changed, "gone" where the line's item is no longer there,
  // undefined where the words are the same or the source is not read to the end.
  async #sayAgain(line: ImportLine, held: HeldImport): Promise<JournalItem | "gone" | undefined> {
    // The line says what the source stores (`ImportStatusDesk`), never a count of its own: an import not stored done has nothing to say.
    const { status } = held;
    if (held.extraction?.state !== "done" || !isDoneStatus(status)) {
      return undefined;
    }
    const was = (await this.#host.items.forDay(line.day)).items.find((item) => item.id === line.id);
    if (was === undefined) {
      return "gone";
    }
    if (status.title === was.ask && status.line === was.done) {
      return undefined;
    }
    const words = { ask: status.title, ...(status.line === undefined ? {} : { done: status.line }), state: "done" as const, n: was.n };
    // Said again at the item's own time: a re-saying is no more work, so what the line reads for how long it went on (`updatedAt - at`) stays the import's own.
    return this.#host.items.update(line.id, words, was.updatedAt);
  }

  #importLines(): Record<string, ImportLine> {
    const kept = this.#host.kv.get(IMPORTS_KEY);
    return typeof kept === "object" && kept !== null ? { ...(kept as Record<string, ImportLine>) } : {};
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // The alarm

  /** The object's alarm: the units that went quiet are written, then the days and periods that are over and have no summary. */
  async alarm(): Promise<void> {
    this.#loadGate();
    if (this.#running !== undefined) {
      return;
    }
    // Only after a pass, whose end set the next due time.
    if (this.#gated && !this.#asked && (this.#dueAt === undefined || this.#dueAt > this.#host.now())) {
      return;
    }
    if (!this.#ready()) {
      // A turn working now goes first; with no keys, the session that brings them asks again (`keysCame`).
      if (this.#host.ready()) {
        this.#wake(this.#host.now() + RETRY_MS);
      }
      return;
    }
    this.#asked = false;
    this.#dueAt = undefined;
    this.#passAt = this.#host.now();
    this.#gated = true;
    // Stored with a retry time while the pass goes: a reset in the middle leaves the next instance a wake, not a gate that waits for the next day's close.
    this.#saveGate(this.#host.now() + RETRY_MS);
    const pass = this.#pass();
    this.#running = pass;
    // The alarm's step may give up waiting for the pass and leave it running; the object is kept up until it ends.
    this.#host.keepAlive?.(pass);
    try {
      await pass;
    } finally {
      this.#running = undefined;
    }
  }

  async #pass(): Promise<void> {
    try {
      await this.#sweepErased();
      await this.#migrate();
      await this.#drain();
      await this.#rollup.ensureClosed();
    } catch (error) {
      this.#failed(error);
    } finally {
      await this.#schedule().catch((error: unknown) => this.#host.failed(error));
      // Whatever the schedule asked for, the next day's close is due too, so the nightly rewording carries on with the first alarm after it.
      const close = await this.#nextClose(this.#host.now()).catch(() => undefined);
      this.#dueAt = close === undefined ? this.#dueAt : Math.min(this.#dueAt ?? close, close);
      this.#saveGate();
    }
  }

  // A fresh instance (after a reset or a deploy) takes the gate its predecessor left, so the first alarm is not a pass when none is due or asked.
  #loadGate(): void {
    if (this.#gateLoaded) {
      return;
    }
    this.#gateLoaded = true;
    const held = this.#host.kv.get(GATE_KEY) as { readonly passAt?: unknown; readonly dueAt?: unknown } | undefined;
    if (typeof held?.passAt === "number") {
      this.#passAt = held.passAt;
      this.#dueAt = typeof held.dueAt === "number" ? held.dueAt : undefined;
      this.#gated = true;
      this.#asked = false;
    }
  }

  #saveGate(dueAt: number | undefined = this.#dueAt): void {
    if (this.#passAt !== undefined) {
      this.#host.kv.put(GATE_KEY, { passAt: this.#passAt, ...(dueAt === undefined ? {} : { dueAt }) });
    }
  }

  // Once, on the first pass after the night pass came: a unit that stirred and had not been written (the old desk wrote it when it went quiet) owes its day,
  // and its stored entry loses the fields that no longer mean anything; a task's entry is not kept at all (its day's pass reads the task).
  async #migrate(): Promise<void> {
    const units = this.#units();
    let changed = false;
    for (const [key, unit] of Object.entries(units)) {
      if (unit.pending === undefined && unit.kind === "chat") {
        continue;
      }
      changed = true;
      if (unit.pending === true) {
        this.#owed.add(await this.#host.dayOf(unit.activeAt));
      }
      if (unit.kind === "run") {
        delete units[key];
      } else {
        units[key] = { kind: "chat", ...(unit.thread === undefined ? {} : { thread: unit.thread }), seq: unit.seq, activeAt: unit.activeAt };
      }
    }
    if (changed) {
      this.#host.kv.put(UNITS_KEY, units);
    }
  }

  // Items written before provenance are classified once, with the keys (what each rests on; `JournalItemStore.classify`), and a conversation erased while code
  // of the storage layout before the Journal's tables ran (a rollback and a roll forward) took its messages and knew no items: the erasure is in the log and the
  // items that rest on it are still here, shown, and held by the backend. They go as an erasure takes them (the one `withdraw`), once the object has started with
  // the keys (the code that erased is gone, so nothing later erases a conversation without the items). A failure is reported and does not hold back the rest of
  // the pass.
  async #sweepErased(): Promise<void> {
    if (this.#swept) {
      return;
    }
    try {
      const { classified, days } = await this.#host.serialize(async () => ({
        classified: await this.#host.items.classify(),
        ...(await this.#host.items.eraseOrphans()),
      }));
      this.#swept = true;
      if (classified > 0) {
        this.#log("journal.items", { outcome: "backfilled", count: classified });
      }
      if (days.length > 0) {
        wrote(this.#host, days, []);
      }
    } catch (error) {
      this.#failed(error);
    }
  }

  /** The Journal was opened: the "ensure closed periods" check, key reads only until something is missing. Never waited for. */
  opened(): void {
    this.#loadGate();
    // A page view is a check, not a reason to read again what a pass a minute ago read.
    if (this.#passAt !== undefined && this.#host.now() - this.#passAt < OPENED_PASS_MS) {
      return;
    }
    this.#asked = true;
    this.#host.keepAlive?.(this.alarm());
  }

  /** Keys came: what waited for them is looked at. */
  keysCame(): void {
    this.#loadGate();
    const ask = (): void => {
      this.#asked = true;
      this.#host.keepAlive?.(this.alarm());
    };
    // Keys coming back (every reconnect after a reset) asks for a pass only when a day has closed since the last one began; the rest is due at its own time.
    if (this.#passAt === undefined) {
      ask();
      return;
    }
    const passAt = this.#passAt;
    this.#nextClose(passAt).then(
      (close) => {
        if (close <= this.#host.now()) {
          ask();
        }
      },
      (error: unknown) => this.#host.failed(error),
    );
  }

  /**
   * Whether the idle check should keep the keys for one more write. Never: nothing is written as a unit goes quiet any more (the day is written at night, with
   * the keys of the next session), so there is nothing to hold them for. Kept for the object's idle check until it stops asking (`sylo.ts`).
   */
  holdForItems(): boolean {
    return false;
  }

  #failed(error: unknown): void {
    if (!(error instanceof SealedStoreLocked) && !(error instanceof JournalCallAborted)) {
      this.#log("journal.items", { outcome: "failed", code: "error" });
      this.#host.failed(error);
    }
  }

  #ready(): boolean {
    return this.#host.ready() && this.#host.turning?.() !== true;
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // Today's live lines, no model

  /**
   * What today holds that has no item yet, one line each from the unit's own title: a task running, the conversation a turn is working in (going), and every
   * other conversation held today (`over`: the night pass writes its item). The going lines come first, so the cut keeps them; the over lines follow, newest first.
   */
  async liveLines(): Promise<LiveLine[]> {
    const chats = await this.#chatLines();
    const going = [...(await this.#taskLines()), ...chats.filter((line) => line.over !== true)].sort((a, b) => b.since - a.since);
    return [...going, ...chats.filter((line) => line.over === true)].slice(0, MAX_LIVE_LINES);
  }

  async #taskLines(): Promise<LiveLine[]> {
    const lines: LiveLine[] = [];
    for (const run of await this.#host.runs.unfinished()) {
      const line = clampLine(run.title, MAX_LIVE_LINE);
      if (line !== undefined) {
        lines.push({
          group: taskGroup(sourceOrLegacy(run.source).app),
          line,
          since: run.startedAt,
          ...(run.source === undefined ? {} : { source: withRun(run.source, run.runId) }),
        });
      }
    }
    return lines;
  }

  // A conversation held today is a line until its item is written (the night pass). It is going only while a turn is working on it, and the turn answers the
  // person's newest message, so that is the conversation they spoke in last; every other one says it is over, and its `since` is its last message, so nothing
  // draws a finished conversation as working. A conversation that already has an item today is that item, steered: it is one thing on the person's day, so it
  // is not also a line.
  async #chatLines(): Promise<LiveLine[]> {
    const lines: LiveLine[] = [];
    const turning = this.#host.turning?.() === true;
    const today = await this.#host.dayOf(this.#host.now());
    const written = await this.#writtenToday(today);
    const chats = Object.entries(this.#units())
      .filter(([, unit]) => unit.kind === "chat")
      .sort(([, a], [, b]) => b.activeAt - a.activeAt || b.seq - a.seq);
    for (const [index, [key, unit]] of chats.entries()) {
      if (lines.length >= MAX_LIVE_LINES) {
        break;
      }
      if ((await this.#host.dayOf(unit.activeAt)) !== today) {
        // Newest first: the rest are older, so none is of today.
        break;
      }
      const line = written.has(key) ? undefined : await this.#chatLine(unit);
      if (line !== undefined) {
        // A conversation's unit is made of the person's own messages (`said`), so it is theirs.
        lines.push({
          group: "chat",
          line,
          since: unit.activeAt,
          source: chatSource("person", { thread: unit.thread, seq: unit.seq }),
          ...(turning && index === 0 ? {} : { over: true as const }),
        });
      }
    }
    return lines;
  }

  // The units that have an item on the person's today.
  async #writtenToday(today: string): Promise<Set<string>> {
    return new Set((await this.#host.items.forDay(today)).items.map((item) => item.unit));
  }

  // The conversation's own title, or the person's own newest words of it, cut.
  async #chatLine(unit: Unit): Promise<string | undefined> {
    const title = unit.thread === undefined ? undefined : await this.#host.threadTitle(unit.thread);
    if (title !== undefined) {
      return clampLine(title, MAX_LIVE_LINE);
    }
    const [message] = await this.#host.transcript.bySeqs([unit.seq]);
    // Only words the person typed or dictated: a tap on a label some message of your Sylo's offered is not what they said (`theirWords`).
    const words = theirWords(message);
    if (words === undefined) {
      return undefined;
    }
    if (this.#host.model() === undefined) {
      return clampLine(words, MAX_LIVE_LINE);
    }
    // It says it in your Sylo's words, as the night pass will: the line comes once the call has, and the devices read today again then. A call that gave none
    // leaves the person's own words.
    const made = this.#lineWords.get(unit.seq);
    if (made !== undefined) {
      return made === null ? clampLine(words, MAX_LIVE_LINE) : made;
    }
    // While a turn works nothing is asked: the person's own words stand for now, and the line is made once the turn has ended (`turnMoved` tells the devices).
    if (this.#host.turning?.() === true) {
      return clampLine(words, MAX_LIVE_LINE);
    }
    this.#sayLine(unit.seq, words);
    return undefined;
  }

  // One call of the unit budget for a line (metered, capped, nothing logged but the kind): the words stay in this object's memory and are never stored.
  #sayLine(seq: number, words: string): void {
    if (this.#lineAsked.has(seq)) {
      return;
    }
    this.#lineAsked.add(seq);
    const work = (async () => {
      try {
        const said = await this.#model.ask(lineRequest(words), LINE_MAX_TOKENS, "unit", (text) => readLine(text), `line:${seq}`);
        if (this.#lineWords.size >= MAX_LINES_HELD) {
          this.#lineWords.clear();
        }
        this.#lineWords.set(seq, said ?? null);
        told(this.#host, [await this.#host.dayOf(this.#host.now())], []);
      } catch (error) {
        this.#failed(error);
      } finally {
        this.#lineAsked.delete(seq);
      }
    })();
    this.#host.keepAlive?.(work);
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // Periods on demand

  /**
   * Whether a period has a summary, and asks for it when it never was made (rule 1048): a week, month or year that is over and held items. The making
   * runs in the background; the caller is told `making` and is sent a `journal_changed` when it is ready. Never blocks the person's thread.
   */
  async request(ref: PeriodRef): Promise<PeriodAnswer> {
    const { from, to } = spanOf(ref.kind, ref.key);
    if (!isClosed(ref.kind, ref.key, await this.#rollup.closedThrough()) || (await this.#host.items.counts(from, to)).length === 0) {
      return "none";
    }
    const [line] = await this.#host.items.periodLines(ref.kind, ref.key, ref.key);
    if (line !== undefined && !line.stale) {
      return "ready";
    }
    // A stale summary is still shown while it is made again; one never made is not.
    const unmade = line === undefined;
    if (!this.#ready()) {
      return unmade ? "none" : "ready";
    }
    if (!(await this.#model.room("roll"))) {
      return unmade ? "capped" : "ready";
    }
    this.#makeInBackground(ref);
    return unmade ? "making" : "ready";
  }

  #makeInBackground(ref: PeriodRef): void {
    const id = `${ref.kind}:${ref.key}`;
    if (this.#making.has(id)) {
      return;
    }
    this.#making.add(id);
    this.#host.keepAlive?.(
      this.#makeOnDemand(ref)
        .catch((error: unknown) => this.#failed(error))
        .finally(() => this.#making.delete(id)),
    );
  }

  // Each step that reads or writes waits behind whatever the object is doing (`serialize`) and the call does not; a period the alarm made meanwhile is found kept and left.
  async #makeOnDemand(ref: PeriodRef): Promise<void> {
    if (!this.#ready()) {
      return;
    }
    await this.#rollup.make(ref, 0);
    this.#rollup.tellMade();
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // The days that owe a pass

  #units(): Record<string, Unit> {
    const kept = this.#host.kv.get(UNITS_KEY);
    return typeof kept === "object" && kept !== null && !Array.isArray(kept) ? { ...(kept as Record<string, Unit>) } : {};
  }

  // Where no model is configured nothing is written, so nothing is kept or asked for: the object's alarm is its other work's alone.
  #wake(at: number): void {
    this.#dueAt = this.#dueAt === undefined ? at : Math.min(this.#dueAt, at);
    this.#saveGate();
    if (this.#host.model() !== undefined) {
      this.#host.wakeAt(at);
    }
  }

  // The person spoke, or a task ended: a conversation is kept for today's live lines, and today is owed a pass. The store is written once a day for the owed
  // set, not once a message, and the alarm for the day's close is asked for when the day first becomes owed.
  #stir(key: string | undefined, base: Pick<Unit, "kind" | "thread"> | undefined, seq: number, runId?: string): void {
    if (this.#host.model() === undefined) {
      return;
    }
    const at = this.#host.now();
    if (key !== undefined && base !== undefined) {
      const units = this.#units();
      const kept = units[key];
      units[key] = { kind: base.kind, ...(base.thread === undefined ? {} : { thread: base.thread }), seq: Math.max(kept?.seq ?? 0, seq), activeAt: at };
      this.#host.kv.put(UNITS_KEY, trimmed(units));
    }
    this.#owing = this.#owing
      .then(async () => {
        // A task is owed the day it ended in, which is the day before when it ended in the last minute of it and the seam was told after midnight.
        const ended = runId === undefined ? undefined : (await this.#host.runs.get(runId))?.endedAt;
        const when = ended === undefined ? at : Math.min(at, ended);
        if (this.#owed.add(await this.#host.dayOf(when))) {
          this.#wake(await this.#nextClose(when));
        }
      })
      .catch((error: unknown) => this.#failed(error));
    this.#host.keepAlive?.(this.#owing);
  }

  // The next alarm this desk needs: when the day that holds items or is owed closes, and the pass again for a day that is owed and over.
  async #schedule(): Promise<void> {
    const now = this.#host.now();
    const today = await this.#host.dayOf(now);
    if (this.#owed.has(today) || (await this.#host.items.counts(today, today)).length > 0) {
      this.#wake(await this.#nextClose(now));
    }
    const closed = await this.#rollup.closedThrough();
    const over = this.#owed.days().filter((day) => day <= closed);
    if (over.length === 0) {
      return;
    }
    // A day that is owed and over and still has tries today is asked again soon (the pass gave way, or gave no answer); one whose tries are spent waits for the
    // next day's close.
    for (const day of over) {
      if (await this.#model.mayTry(`day:${day}`)) {
        this.#wake(now + FAILED_RETRY_MS);
        return;
      }
    }
    this.#wake(await this.#nextClose(now));
  }

  // The first instant after `now` at which a new day is closed: the person's next midnight and the quiet window, found by search so a clock change can't move it.
  async #nextClose(now: number): Promise<number> {
    const today = await this.#host.dayOf(now - DAY_CLOSE_QUIET_MS);
    let low = now;
    let high = now + 26 * 3_600_000;
    while (high - low > 60_000) {
      const mid = Math.floor((low + high) / 2);
      if ((await this.#host.dayOf(mid - DAY_CLOSE_QUIET_MS)) > today) {
        high = mid;
      } else {
        low = mid;
      }
    }
    return high;
  }
}

// The newest units, no more than are kept.
function trimmed(units: Record<string, Unit>): Record<string, Unit> {
  const keys = Object.keys(units);
  for (const old of keys.sort((a, b) => (units[a]?.activeAt ?? 0) - (units[b]?.activeAt ?? 0)).slice(0, Math.max(0, keys.length - MAX_UNITS))) {
    delete units[old];
  }
  return units;
}

// A task the person started in a conversation is a task; any other source keeps its own group.
function taskGroup(app: string): ItemGroup {
  return app === "chat" ? "tasks" : groupOf(app);
}

function groupOf(app: string): ItemGroup {
  return app === "tasks" || app === "routine" || app === "remote" || app === "import" || app === "call" || app === "chat" ? app : "app";
}

/** Whether a new item of the app `app` fits in the day's share of apps (`APP_DAY_ITEMS`), and in the app's part of it (`APP_DAY_ITEMS_EACH`). */
function appHasRoom(items: readonly JournalItem[], app: string): boolean {
  // What counts are the lines the Hub's apps wrote (`keep`), by the app's id: a Remote session is `by: "app"` too and a task an app started is written by Sylo's
  // own writer under its own limits, so neither takes the apps' room. The share bounds lines, not everything an app's work made.
  const lines = items.filter((item) => item.keep === true && fromHubApp(item));
  return lines.length < APP_DAY_ITEMS && lines.filter((item) => item.source?.app === app).length < APP_DAY_ITEMS_EACH;
}

/** What writes an app's line: a new item, or a count on the item the app already has for the same line. */
function appItemOp(
  kept: { readonly ask: string; readonly done?: string },
  same: JournalItem | undefined,
  where: { readonly unit: string; readonly day: string; readonly at: number; readonly source: WorkSource },
): ItemOp {
  const { unit, day, at, source } = where;
  if (same !== undefined) {
    return {
      op: "update",
      id: same.id,
      words: {
        ask: same.ask,
        done: kept.done ?? same.done,
        state: "done",
        n: Math.min(same.n + 1, MAX_ITEM_COUNT),
        ...(same.label === undefined ? {} : { label: same.label }),
      },
      at,
    };
  }
  return {
    op: "add",
    item: {
      ask: kept.ask,
      ...(kept.done === undefined ? {} : { done: kept.done }),
      state: "done",
      n: 1,
      unit,
      day,
      at,
      source,
      from: [unit.slice(0, MAX_ITEM_FROM_KEY)],
      keep: true,
      // Work whose record is kept elsewhere: withdrawn only by its own thread or id, and never rebuilt.
      scope: "own",
      ...(source.thread === undefined ? {} : { thread: source.thread }),
    },
  };
}

/** The code-fixed words of a to-do changed by hand, cut and floored as an app line is: what the person sees it named now, and what was done. */
function handWords(change: TodoHandChange): { readonly ask: string; readonly done?: string } | undefined {
  const name = change.after.name ?? change.after.title ?? "";
  const was = change.before.name ?? change.before.title ?? "";
  const done = {
    done: "Ticked off in Tasks.",
    undone: "Put back on the list in Tasks.",
    renamed: `Renamed in Tasks from "${was}".`,
  }[change.act];
  return appItemWords(name, done);
}

/** What writes a to-do's hand item: a new kept item resting on the to-do's own source, or the words of the one the to-do already has today (`n` is not counted up). */
function handOp(
  kept: { readonly ask: string; readonly done?: string },
  same: JournalItem | undefined,
  where: { readonly unit: string; readonly day: string; readonly at: number; readonly source: WorkSource | undefined; readonly reads: readonly ItemRead[] },
): ItemOp {
  const { unit, day, at, source, reads } = where;
  const done = kept.done === undefined ? {} : { done: kept.done };
  if (same !== undefined) {
    return {
      op: "update",
      id: same.id,
      words: { ask: kept.ask, ...done, state: "done", n: same.n, ...(same.label === undefined ? {} : { label: same.label }) },
      at,
      ...(reads.length === 0 ? {} : { reads }),
    };
  }
  return {
    op: "add",
    item: {
      ask: kept.ask,
      ...done,
      state: "done",
      n: 1,
      unit,
      day,
      at,
      ...(source === undefined ? {} : { source }),
      from: [unit.slice(0, MAX_ITEM_FROM_KEY)],
      keep: true,
      scope: "own",
      ...(source?.thread === undefined ? {} : { thread: source.thread }),
      ...(reads.length === 0 ? {} : { reads }),
    },
  };
}

/** The item a one-change batch wrote or updated, when it did. */
function writtenItem(result: ItemOpResult | undefined): JournalItem | undefined {
  if (result?.op === "add") {
    return result.added.outcome === "written" ? result.added.item : undefined;
  }
  return result?.op === "update" ? result.item : undefined;
}
