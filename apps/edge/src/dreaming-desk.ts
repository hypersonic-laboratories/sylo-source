// Dreaming, on the object's side (`@sylo/loop/dreaming` holds the rules): a nightly pass after the merging step and before the pages are written. It reads the
// recent facts for what recurs, and proposes what it finds to the person as cards they keep or drop. A card is kept as a sealed receipt of the kind `dream`;
// keeping one files it, dropping one remembers it, and nothing is filed before.
//
// The merging step is here too (`merge`, rules in `@sylo/loop/fact-merge`): once a night, one call per subject folds the duplicate facts and retires the ones a
// later fact outdates, by ids alone, and the store commits it only at the state it was read in (`NoteStore.merge`).
//
// Neither keeps a day or a night of its own: every call goes through a model built on the account's guard, and the account's day (`day_limit`) ends the work
// quietly, what it did not reach waiting for the next. Held, not failed, while a turn or a run works, with no keys or model, or while Remember is off. Nothing
// here logs a fact, a name or an answer: the log holds counts, durations and spend.

import type { AppWriteResult } from "@sylo/cli/context";
import {
  APP_MAX_OPEN,
  APP_MAX_OPEN_EACH,
  appFactWords,
  DREAM_MAX_NEW,
  DREAM_MAX_OPEN,
  type DreamProposal,
  dreamable,
  heldSpelling,
  patternRequest,
  proposalId,
  readProposals,
  recentFacts,
  typedQuotes,
  withoutNoted,
} from "@sylo/loop/dreaming";
import {
  checkMerge,
  type MergeCall,
  type MergeChecked,
  type MergeDrop,
  type MergeRequest,
  mergeCalls,
  mergeDrops,
  mergeRequest,
  opsOf,
  planOf,
  readMerge,
  readVerify,
  type VerifyRequest,
  verifyRequests,
} from "@sylo/loop/fact-merge";
import {
  type KeepingRead,
  MAX_NOTE_SUBJECTS,
  MAX_NOTES,
  MERGE_AGAIN_KEY,
  type Note,
  type NoteOrigin,
  NoteRefused,
  type NoteStore,
  type NoteSubject,
  type PageStore,
  subjectKey,
  subjectsInUse,
  subjectsNamed,
  withMergeAgain,
} from "@sylo/loop/store";
import { clampLine } from "@sylo/protocol/client/journal-items";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { type Log, logEvent, microUsd } from "./log.ts";
import type { PersonGuard } from "./model/spend.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SameNoteRefused } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** What a call that reports no cost is counted at in a report: a pattern look's, a merge's. */
const DREAM_CALL_USD = 0.002;
const MERGE_CALL_USD = 0.0015;
/** The fewest recent facts a pattern look needs. */
const PATTERN_MIN_FACTS = 6;
/** Where the merging step's state and the facts held once for an unreadable answer are kept: numbers alone. */
const MERGE_STATE_KEY = "merging.state";
const MERGE_HELD_KEY = "merging.held";
/** When the pattern look last ran: it runs once a day, however many passes the night makes. */
const LOOKED_KEY = "dreaming.looked";
const LOOK_EVERY_MS = 20 * 60 * 60_000;

/** A card as it is kept: the proposal, and what became of it. */
export interface DreamCard {
  readonly proposal: DreamProposal;
  readonly state: "proposed" | "kept" | "dropped";
  readonly at: number;
}

/** Where the cards are kept (sealed, as the conversation's receipts are). */
export interface DreamCards {
  /** Every card kept, newest state of each. Needs the key. */
  list(): Promise<readonly DreamCard[]>;
  /** Keeps a card in its state. Needs the key. */
  put(card: DreamCard): Promise<void>;
}

export interface DreamHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly now: () => number;
  readonly model: () => LabelModel | undefined;
  /** The model of the merging step (the background one); absent, `model`. */
  readonly mergeModel?: () => LabelModel | undefined;
  /** The model that checks each op of the merge before it commits (a stronger one of another family than `mergeModel`); absent, no merge commits. */
  readonly checkModel?: () => LabelModel | undefined;
  readonly names: () => { readonly person?: string | undefined };
  readonly notes: Pick<NoteStore, "list" | "edit" | "merge">;
  /**
   * Keeps a fact of the tidy's own as the notes desk keeps one (`NotesDesk.addChecked`): in the lab a fact that says what a live note does is refused with `SameNoteRefused`.
   * It runs in the step the caller is in.
   */
  readonly addNote: (text: string, at: number, origin: NoteOrigin) => Promise<Note>;
  /** Where a fact the tidy writes of its own came from (`Note.source`): your Sylo's own work, not the person's words. */
  readonly source: WorkSource;
  readonly pages: Pick<PageStore, "list">;
  readonly keeping: () => Promise<KeepingRead>;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The `limit` facts of `among` nearest the fact `id` by meaning, best first. Empty without keys or a vector for `id`. */
  readonly similar: (id: number, among: ReadonlySet<number>, limit: number) => readonly number[];
  readonly cards: DreamCards;
  /** Tells the connections a card, so it shows at once. */
  readonly tell?: (card: DreamCard) => void;
  /** The notes changed under the pass's own hand (a merge, a filing): the pages come due. */
  readonly notesChanged?: () => Promise<void> | void;
  readonly busy: () => boolean;
  readonly failed: (error: unknown) => void;
}

/** What a pass's calls came to, counted as they are made. */
interface Tab {
  calls: number;
  costUsd: number;
}

/** What a night's dreaming came to: counts alone. */
export interface DreamReport {
  readonly proposed: number;
  readonly calls: number;
  readonly costUsd: number;
}

/**
 * What a deep import's merge is held to (`merge(limits)`): its guard (`AccountSpend.importGuard`, asked before every call), the dollars and calls this run may
 * make, and the two models, already built on that guard. The caller keeps the import's own ledger; this desk keeps nothing of it.
 */
export interface MergeLimits {
  readonly guard: PersonGuard;
  readonly usd: number;
  readonly calls: number;
  readonly model: LabelModel;
  readonly check: LabelModel;
}

/** What the merging step keeps between nights: when it last ran (none: never, and every subject is due). A number. */
interface MergeState {
  readonly lastAt?: number;
}

/** What a night's merging came to: counts alone. */
export interface MergeReport {
  readonly calls: number;
  readonly costUsd: number;
  /** Facts archived behind a fact that says the same, and behind a later fact that outdates them. */
  readonly same: number;
  readonly newer: number;
  /** Combined facts written, and the facts archived behind them. */
  readonly into: number;
  readonly folded: number;
  /** Ops the check accepted, and ops it did not. */
  readonly verified: number;
  readonly rejected: number;
  readonly dropped: Readonly<Record<MergeDrop, number>>;
  /** Plans refused whole for archiving too many. */
  readonly refused: number;
  /** Answers that could not be read. */
  readonly unreadable: number;
  /** Calls that committed nothing because a fact moved or the keys went: their facts are due again. */
  readonly changed: number;
  /** Facts left due for a later night: the account's day, a turn or the keys stopped the night, or a call did not commit. */
  readonly again: number;
}

/** The night's working state: the lists taken at its start, what it has not settled, and what it counted. */
interface MergeNight {
  readonly state: MergeState;
  readonly started: number;
  /** The facts held a night ago for an unreadable answer. */
  readonly heldBefore: ReadonlySet<number>;
  /** Facts the night owes and has not settled: they go back in line. */
  readonly carry: Set<number>;
  /** Facts whose answer could not be read, held for one more night. */
  readonly holdOnce: Set<number>;
  readonly tally: {
    calls: number;
    same: number;
    newer: number;
    into: number;
    folded: number;
    verified: number;
    rejected: number;
    refused: number;
    unreadable: number;
    changed: number;
  };
  readonly dropped: Record<MergeDrop, number>;
  /** A deep import's allowance, when the run is the import's: `tab` is then held to it. */
  readonly limits?: MergeLimits;
  /** What the run's calls came to. */
  readonly tab: Tab;
  planned: boolean;
  stopped: boolean;
}

const numbersOf = (held: unknown): number[] => withMergeAgain(held, []);

export class DreamingDesk {
  readonly #host: DreamHost;
  readonly #log: Log;
  /** Whether a merge runs now: one at a time, the night's and a deep import's alike. */
  #merging: boolean = false;

  constructor(host: DreamHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** One call: `spent` where the account's day refused it before it left, undefined while something works or when the call failed. */
  async #ask(model: LabelModel, request: Parameters<LabelModel>[0], tab: Tab): Promise<string | "spent" | undefined> {
    if (this.#host.busy()) {
      return undefined;
    }
    try {
      const answer = await model(request);
      if (daySpent(answer)) {
        return "spent";
      }
      count(tab, answer.costUsd, DREAM_CALL_USD);
      return answer.text;
    } catch (error) {
      count(tab, 0, DREAM_CALL_USD);
      this.#host.failed(error);
      return undefined;
    }
  }

  /** The night's pass. Never throws: a step that fails is reported and the pages are written all the same. */
  async run(): Promise<DreamReport | undefined> {
    const model = this.#host.model();
    const person = this.#host.names().person ?? "";
    if (model === undefined || person === "" || this.#host.busy()) {
      return undefined;
    }
    const started = this.#host.now();
    const tab: Tab = { calls: 0, costUsd: 0 };
    let proposed: number | "spent" = 0;
    try {
      const read = await this.#read();
      if (read === undefined) {
        return undefined;
      }
      proposed = await this.#propose(model, read, person, tab);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      this.#log("pages.dreaming", { outcome: "failed" });
      return undefined;
    }
    const report = { proposed: proposed === "spent" ? 0 : proposed, calls: tab.calls, costUsd: tab.costUsd };
    this.#log("pages.dreaming", {
      outcome: proposed === "spent" ? "spent" : "done",
      proposed: report.proposed,
      calls: report.calls,
      cost_micro_usd: microUsd(report.costUsd),
      cost_usd: report.costUsd,
      duration_ms: this.#host.now() - started,
    });
    return report;
  }

  async #read(): Promise<{ readonly notes: readonly Note[]; readonly pageKeys: ReadonlySet<string>; readonly leaveOut: readonly string[] } | undefined> {
    return this.#host.serialize(async () => {
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const notes = await this.#host.notes.list({ limit: MAX_NOTES });
      const pages = await this.#host.pages.list({ limit: 5000 });
      return { notes, pageKeys: new Set(pages.map((page) => subjectKey(page.title))), leaveOut };
    });
  }

  #leftOut(leaveOut: readonly string[], note: Note | string): boolean {
    if (leaveOut.length === 0) {
      return false;
    }
    return leftOutBy(leaveOut, typeof note === "string" ? [note] : [note.text, note.topic, ...(note.about ?? []).map((subject) => subject.name)]);
  }

  #mergeState(): MergeState {
    const held: unknown = this.#host.storage.kv.get(MERGE_STATE_KEY);
    // Never merged: every subject is due. A state kept before carries a `backfill` flag too, which nothing reads.
    const lastAt = typeof held === "object" && held !== null ? (held as Partial<MergeState>).lastAt : undefined;
    return typeof lastAt === "number" ? { lastAt } : {};
  }

  /** Whether a deep import's run has room for another call; the night's has no allowance of its own, and the account's guard answers for each call. */
  #mergeRoom(limits: MergeLimits | undefined, tab: Tab): boolean {
    return limits === undefined || (tab.calls < limits.calls && tab.costUsd < limits.usd && limits.guard.allows());
  }

  /**
   * The merging step: once a night, one call per subject with a fact added, changed or put back since the subject was last merged (every subject the first night)
   * folds the facts that say the very same thing and archives behind a later fact the ones it outdates. The model answers with refs alone; `checkMerge` decides what
   * of it stands; the store commits only when every fact the call was shown is still at the version it was shown (`NoteStore.merge`), else the facts are due again.
   * Largest subjects first, with no allowance of its own: the account's day ending (`day_limit`) ends the night quietly, and the facts the night did not reach
   * are kept for the next (`MERGE_AGAIN_KEY`). An answer that cannot be read holds its facts for one more night, never in a loop. Undefined where it is held
   * back (a turn works, no model, no keys, Remember off). Throws what a step throws, except that the keys going is a call not made, not a failure.
   *
   * With `limits` the run is a deep import's: every subject due is merged on the import's allowance (`limits.usd` and `limits.calls` for this run,
   * `limits.guard` asked before each call) with its own models. It does not decide whether the merge is on (`mergeOn`): the caller asks that. `again` in the
   * report is the facts still due when the allowance, the account's day, a turn or the keys cut it short; none, and the merge is done.
   */
  async merge(limits?: MergeLimits): Promise<MergeReport | undefined> {
    if (this.#merging) {
      return undefined;
    }
    const model = limits?.model ?? (this.#host.mergeModel === undefined ? this.#host.model() : this.#host.mergeModel());
    const check = limits?.check ?? this.#host.checkModel?.();
    const state = this.#mergeState();
    const tab = { calls: 0, costUsd: 0 };
    if (model === undefined || check === undefined || this.#host.busy() || !this.#mergeRoom(limits, tab)) {
      return undefined;
    }
    this.#merging = true;
    try {
      return await this.#mergeNight(model, check, state, limits, tab);
    } finally {
      this.#merging = false;
    }
  }

  async #mergeNight(model: LabelModel, check: LabelModel, state: MergeState, limits: MergeLimits | undefined, tab: Tab): Promise<MergeReport | undefined> {
    const started = this.#host.now();
    const night = this.#mergeTake(state, started, limits, tab);
    try {
      await this.#mergeRun(model, check, night);
    } catch (error) {
      // The keys went: what was not committed is due again, and nothing is counted as a try.
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      night.stopped = true;
    } finally {
      this.#mergeSettle(night);
    }
    if (!night.planned) {
      return undefined;
    }
    if (night.tally.same + night.tally.newer + night.tally.into > 0) {
      await this.#host.notesChanged?.();
    }
    const report: MergeReport = { ...night.tally, costUsd: tab.costUsd, dropped: night.dropped, again: night.carry.size };
    this.#log("pages.merging", this.#mergeFields(report, night.stopped, started));
    return report;
  }

  /** The night's lists, taken in one step with nothing awaited between, so an id a removal adds meanwhile stays for the next pass. */
  #mergeTake(state: MergeState, started: number, limits: MergeLimits | undefined, tab: Tab): MergeNight {
    const { kv } = this.#host.storage;
    const asked = numbersOf(kv.get(MERGE_AGAIN_KEY));
    const heldBefore = new Set(numbersOf(kv.get(MERGE_HELD_KEY)));
    kv.put(MERGE_AGAIN_KEY, []);
    kv.put(MERGE_HELD_KEY, []);
    return {
      state,
      started,
      heldBefore,
      carry: new Set<number>([...asked, ...heldBefore]),
      holdOnce: new Set<number>(),
      tally: { calls: 0, same: 0, newer: 0, into: 0, folded: 0, verified: 0, rejected: 0, refused: 0, unreadable: 0, changed: 0 },
      dropped: Object.fromEntries(mergeDrops.map((reason) => [reason, 0])) as Record<MergeDrop, number>,
      ...(limits === undefined ? {} : { limits }),
      tab,
      planned: false,
      stopped: false,
    };
  }

  /** What the night did not settle goes back in line, and a night that was planned is over: the next one starts from when this one did. */
  #mergeSettle(night: MergeNight): void {
    const { kv } = this.#host.storage;
    kv.put(MERGE_AGAIN_KEY, withMergeAgain(kv.get(MERGE_AGAIN_KEY), [...night.carry]));
    kv.put(MERGE_HELD_KEY, withMergeAgain(kv.get(MERGE_HELD_KEY), [...night.holdOnce]));
    if (night.planned) {
      kv.put(MERGE_STATE_KEY, { lastAt: night.started } satisfies MergeState);
    }
  }

  #mergeFields(report: MergeReport, stopped: boolean, started: number): Record<string, string | number> {
    return {
      outcome: stopped ? "cut" : "done",
      calls: report.calls,
      same: report.same,
      newer: report.newer,
      into: report.into,
      folded: report.folded,
      verified: report.verified,
      rejected: report.rejected,
      refused: report.refused,
      unreadable: report.unreadable,
      changed: report.changed,
      again: report.again,
      ...Object.fromEntries(mergeDrops.map((reason) => [`dropped_${reason}`, report.dropped[reason]])),
      cost_micro_usd: microUsd(report.costUsd),
      cost_usd: report.costUsd,
      duration_ms: this.#host.now() - started,
    };
  }

  /** The calls the night owes, made one after the other while nothing else works, until the account's day (or an import's allowance) ends it. */
  async #mergeRun(model: LabelModel, check: LabelModel, night: MergeNight): Promise<void> {
    const calls = await this.#mergeCalls(night.state, new Set(night.carry));
    if (calls === undefined) {
      return;
    }
    night.planned = true;
    night.carry.clear();
    for (const call of calls) {
      call.due.forEach((id) => void night.carry.add(id));
    }
    const today = new Date(night.started).toISOString().slice(0, 10);
    for (const call of calls) {
      if (night.stopped || !this.#mergeRoom(night.limits, night.tab) || this.#host.busy()) {
        night.stopped = true;
        return;
      }
      await this.#mergeOne(model, check, night, call, today);
    }
  }

  /** One call: asked, read, checked and committed; its facts leave the night's line unless the commit found them moved. */
  async #mergeOne(model: LabelModel, check: LabelModel, night: MergeNight, call: MergeCall, today: string): Promise<void> {
    const facts = await this.#mergeFresh(call);
    if (facts === undefined) {
      // Remember went off or cannot be read since the night was planned: nothing more is sent tonight and what is left stays due.
      night.stopped = true;
      return;
    }
    const request = mergeRequest(facts, today);
    if (request.refs.size < 2) {
      this.#mergeSettled(night, call);
      return;
    }
    const text = await this.#askMerge(model, request, night);
    if (night.stopped) {
      // The account's day refused the call before it left: its facts stay due.
      return;
    }
    night.tally.calls += 1;
    const answer = readMerge(text);
    if (answer === undefined) {
      night.tally.unreadable += 1;
      this.#mergeSettled(night, call);
      this.#holdOnce(night, call);
      return;
    }
    const checked = checkMerge(answer, request.refs);
    for (const reason of mergeDrops) {
      night.dropped[reason] += checked.dropped[reason];
    }
    night.tally.refused += checked.refused === undefined ? 0 : 1;
    if ((await this.#mergeProposed(check, night, call, request, checked)) === "changed") {
      return;
    }
    this.#mergeSettled(night, call);
  }

  /** Held for one more night; unreadable twice in a row, it waits for a change like any other. */
  #holdOnce(night: MergeNight, call: MergeCall): void {
    if (!call.due.some((id) => night.heldBefore.has(id))) {
      call.due.forEach((id) => void night.holdOnce.add(id));
    }
  }

  /**
   * The ops a call's answer proposed, read by the second model and committed when it accepted them. A second model reads each op before anything is written; an
   * op it did not accept, or that it could not be asked about, is not in the plan. `changed` where the store found a fact moved: the call's facts stay due.
   */
  async #mergeProposed(check: LabelModel, night: MergeNight, call: MergeCall, request: MergeRequest, checked: MergeChecked): Promise<"changed" | "settled"> {
    const proposed = checked.same.length + checked.newer.length + checked.into.length;
    if (proposed === 0) {
      return "settled";
    }
    const byId = new Map([...request.refs.values()].map((note) => [note.id, note] as const));
    const read = await this.#verifyMerge(check, verifyRequests(opsOf(checked, byId).map(({ op }) => op)), night);
    if (night.stopped) {
      // The account's day refused a check: nothing is committed unchecked, and the call's facts stay due.
      return "changed";
    }
    night.tally.verified += read.accepted.size;
    night.tally.rejected += proposed - read.accepted.size;
    if (read.unreadable) {
      night.tally.unreadable += 1;
      this.#holdOnce(night, call);
    }
    const plan = planOf(checked, read.accepted);
    if (plan.same.length + plan.newer.length + (plan.into?.length ?? 0) === 0) {
      return "settled";
    }
    const committed = await this.#commitMerge(night, request.refs, plan);
    if (committed === "changed") {
      night.tally.changed += 1;
      return "changed";
    }
    if (committed === "done") {
      night.tally.same += plan.same.reduce((sum, ids) => sum + ids.length - 1, 0);
      night.tally.newer += plan.newer.reduce((sum, ids) => sum + ids.length - 1, 0);
      night.tally.into += plan.into?.length ?? 0;
      night.tally.folded += (plan.into ?? []).reduce((sum, each) => sum + each.from.length, 0);
    }
    return "settled";
  }

  /**
   * The call's facts as they are now, read again in one step before the words leave: a fact made private, archived, removed or put under a topic the person left
   * out since the night was planned is not sent. Undefined where Remember is off or cannot be read.
   */
  async #mergeFresh(call: MergeCall): Promise<readonly Note[] | undefined> {
    return this.#host.serialize(async () => {
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const wanted = new Set(call.facts.map((note) => note.id));
      const notes = await this.#host.notes.list({ limit: MAX_NOTES });
      return notes.filter((note) => wanted.has(note.id) && dreamable(note) && !this.#leftOut(leaveOut, note));
    });
  }

  #mergeSettled(night: MergeNight, call: MergeCall): void {
    call.due.forEach((id) => void night.carry.delete(id));
  }

  /** The calls the night owes, read in a step: undefined where Remember is off or the setting cannot be read. */
  async #mergeCalls(state: MergeState, owed: ReadonlySet<number>): Promise<MergeCall[] | undefined> {
    return this.#host.serialize(async () => {
      const keeping = await this.#host.keeping();
      if (keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const notes = await this.#host.notes.list({ limit: MAX_NOTES });
      // What a call may be shown, and nothing else: no archived, private or app-written fact, none under a topic the person left out.
      const shown = notes.filter((note) => dreamable(note) && !this.#leftOut(leaveOut, note));
      const since = state.lastAt;
      const due = new Set(
        shown.filter((note) => since === undefined || owed.has(note.id) || Math.max(note.at, note.changed ?? 0) > since).map((note) => note.id),
      );
      return mergeCalls(shown, due, (id, among, limit) => this.#host.similar(id, among, limit), since === undefined);
    });
  }

  /**
   * One merge call: undefined when the model failed or answered nothing. Its cost is counted on the run's tab (the account's guard, or the import's, has booked
   * it already); a call the account's day refused costs nothing and stops the night.
   */
  async #askMerge(model: LabelModel, request: MergeRequest, night: MergeNight): Promise<string | undefined> {
    try {
      const answer = await model({ system: request.system, user: request.user, maxTokens: request.maxTokens, schema: request.schema });
      if (daySpent(answer)) {
        night.stopped = true;
        return undefined;
      }
      count(night.tab, answer.costUsd, MERGE_CALL_USD);
      return answer.text;
    } catch (error) {
      count(night.tab, 0, MERGE_CALL_USD);
      this.#host.failed(error);
      return undefined;
    }
  }

  /**
   * The check calls for a call's ops, made one after the other, each counted on the run's tab. The numbers (indices into the ops) the check accepted; a call
   * that fails or answers what cannot be read accepts nothing in it and says so, and the call's facts are held once like an unreadable merge answer. A call the
   * account's day refused stops the night, and the rest are not asked.
   */
  async #verifyMerge(
    check: LabelModel,
    requests: readonly VerifyRequest[],
    night: MergeNight,
  ): Promise<{ readonly accepted: Set<number>; readonly unreadable: boolean }> {
    const accepted = new Set<number>();
    let unreadable = false;
    for (const request of requests) {
      let text: string | undefined;
      try {
        const answer = await check({ system: request.system, user: request.user, maxTokens: request.maxTokens, schema: request.schema });
        if (daySpent(answer)) {
          night.stopped = true;
          break;
        }
        count(night.tab, answer.costUsd, MERGE_CALL_USD);
        text = answer.text;
      } catch (error) {
        count(night.tab, 0, MERGE_CALL_USD);
        this.#host.failed(error);
      }
      const read = readVerify(text);
      if (read === undefined) {
        unreadable = true;
        continue;
      }
      for (const number of read) {
        const at = request.at[number - 1];
        if (at !== undefined) {
          accepted.add(at);
        }
      }
    }
    return { accepted, unreadable };
  }

  /**
   * Commits a checked plan: every fact the call was shown must be at the version it was shown (the store's one check), else `changed` and nothing is written. The
   * store holds the lines of `checkMerge` once more; a plan it refuses is a plan this version cannot make, passed over and never tried again. The keys going while
   * the call was out ends the night: the call's facts stay in line.
   */
  async #commitMerge(night: MergeNight, shown: ReadonlyMap<string, Note>, accepted: ReturnType<typeof planOf>): Promise<"done" | "changed" | "refused"> {
    const plan = { shown: [...shown.values()].map((note) => ({ id: note.id, version: note.version })), ...accepted };
    try {
      return (await this.#host.serialize(async () => this.#host.notes.merge(plan, this.#host.now()))).outcome;
    } catch (error) {
      if (error instanceof NoteRefused) {
        return "refused";
      }
      if (error instanceof SealedStoreLocked) {
        night.stopped = true;
      }
      throw error;
    }
  }

  /**
   * The pattern look: at most `DREAM_MAX_NEW` new cards a night and `DREAM_MAX_OPEN` open at once, none for what was proposed before. `spent` where the
   * account's day refused the call: the look is not used up, and the next pass looks.
   */
  async #propose(
    model: LabelModel,
    read: { readonly notes: readonly Note[]; readonly pageKeys: ReadonlySet<string>; readonly leaveOut: readonly string[] },
    person: string,
    tab: Tab,
  ): Promise<number | "spent"> {
    const cards = await this.#host.cards.list();
    // The tidy's own open cards: a card a Hub app proposed has room of its own and never takes the tidy's.
    const open = cards.filter((card) => card.state === "proposed" && card.proposal.source === undefined).length;
    // What the look may read: the facts the person has not taken back (not faded, not private, not left out). The routines it is told of come from the
    // same view, so nothing reaches the model that the facts do not already.
    const view = read.notes.filter((note) => dreamable(note) && !this.#leftOut(read.leaveOut, note));
    const noted = notedRoutines(cards, view, (words) => this.#leftOut(read.leaveOut, words));
    const recent = recentFacts(withoutNoted(view, noted), this.#host.now());
    const looked = this.#host.storage.kv.get<number>(LOOKED_KEY);
    if (open >= DREAM_MAX_OPEN || recent.length < PATTERN_MIN_FACTS || (looked !== undefined && this.#host.now() - looked < LOOK_EVERY_MS)) {
      return 0;
    }
    const at = this.#host.now();
    const subjects = [...new Map(read.notes.flatMap((note) => note.about ?? []).map((subject) => [subjectKey(subject.name), subject] as const)).values()];
    const text = await this.#ask(model, patternRequest(person, recent, subjects, noted), tab);
    if (text === "spent") {
      return "spent";
    }
    this.#host.storage.kv.put(LOOKED_KEY, at);
    const made = readProposals(text, {
      shown: new Map(recent.map((note) => [note.id, note] as const)),
      allNotes: read.notes,
      pageTitles: read.pageKeys,
      person,
      proposed: new Set(cards.map((card) => card.proposal.id)),
      leftOut: (note) => this.#leftOut(read.leaveOut, note),
    }).slice(0, Math.min(DREAM_MAX_NEW, DREAM_MAX_OPEN - open));
    for (const proposal of made) {
      const card: DreamCard = { proposal, state: "proposed", at: this.#host.now() };
      await this.#host.cards.put(card);
      this.#host.tell?.(card);
    }
    return made.length;
  }

  /**
   * A fact a Hub app suggests (apps spec, rule 18): a card the person keeps or drops, filed nowhere until they keep it, and never a fact on its own. `source` is what
   * the host made from the app's id; the card's detail says the app by `from`, its title. Refused when Remember is off, when the fact is one they left out, or
   * when it is one the floor does not let a card carry. `present` when the same suggestion from the same app is a card already (kept, dropped or open: a dropped one
   * is not suggested again), `full` when the cards from apps that wait are as many as they may be, `unavailable` without keys.
   */
  async proposeApp(fact: string, from: string, source: WorkSource): Promise<AppWriteResult> {
    const text = appFactWords(fact);
    if (text === undefined) {
      return "refused";
    }
    try {
      return await this.#host.serialize(async () => {
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable") {
          return "unavailable";
        }
        if (keeping.state === "set" && (!keeping.keeping.remember || this.#leftOut(keeping.keeping.leaveOut, text))) {
          return "refused";
        }
        const id = proposalId("habit", `${source.app}|${text.toLowerCase()}`);
        const cards = await this.#host.cards.list();
        if (cards.some((each) => each.proposal.id === id)) {
          return "present";
        }
        const waiting = cards.filter((each) => each.state === "proposed" && each.proposal.source !== undefined);
        if (waiting.length >= APP_MAX_OPEN || waiting.filter((each) => each.proposal.source?.app === source.app).length >= APP_MAX_OPEN_EACH) {
          return "full";
        }
        const card: DreamCard = {
          proposal: { id, kind: "habit", title: text, detail: `Suggested by ${clampLine(from, 40) ?? "an app"}`, refs: [], text, source },
          state: "proposed",
          at: this.#host.now(),
        };
        await this.#host.cards.put(card);
        this.#host.tell?.(card);
        this.#log("pages.dreaming", { outcome: "app_proposed" });
        return "done";
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return "unavailable";
    }
  }

  /**
   * A fact an app writes under its grant (no card): filed as a note in the app's name and marked as outside words. The same refusals as `proposeApp`; `present` when
   * the person has the same note already.
   */
  async writeApp(fact: string, source: WorkSource): Promise<AppWriteResult> {
    const text = appFactWords(fact);
    if (text === undefined) {
      return "refused";
    }
    try {
      const result = await this.#host.serialize(async (): Promise<AppWriteResult> => {
        const keeping = await this.#host.keeping();
        if (keeping.state === "unavailable") {
          return "unavailable";
        }
        if (keeping.state === "set" && (!keeping.keeping.remember || this.#leftOut(keeping.keeping.leaveOut, text))) {
          return "refused";
        }
        try {
          await this.#host.addNote(text, this.#host.now(), { by: "sylo", outside: true, source });
        } catch (error) {
          if (error instanceof SameNoteRefused) {
            return "present";
          }
          throw error;
        }
        return "done";
      });
      if (result === "done") {
        await this.#host.notesChanged?.();
      }
      return result;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return "unavailable";
    }
  }

  /**
   * The person's answer to a card: keep files it, drop remembers it. One that is not open (answered, expired or never made) answers `gone`. A keep whose facts
   * changed under it files what it still can and says `kept`; a fact the person forgot since is passed over.
   */
  async answer(id: string, keep: boolean): Promise<"kept" | "dropped" | "gone"> {
    const cards = await this.#host.cards.list();
    const card = cards.find((each) => each.proposal.id === id && each.state === "proposed");
    if (card === undefined) {
      return "gone";
    }
    let same = false;
    if (keep) {
      same = (await this.#host.serialize(async () => this.#file(card.proposal))) === "same";
      await this.#host.notesChanged?.();
    }
    const done: DreamCard = { proposal: card.proposal, state: keep ? "kept" : "dropped", at: this.#host.now() };
    await this.#host.cards.put(done);
    this.#host.tell?.(done);
    this.#log("pages.dreaming", { outcome: keep ? "kept" : "dropped", kind: card.proposal.kind, ...(same ? { same: 1 } : {}) });
    return keep ? "kept" : "dropped";
  }

  /** What keeping a card files: a page's or a link's subject on each fact it rests on, or a pattern as a fact of its own. */
  async #file(proposal: DreamProposal): Promise<"filed" | "same"> {
    const now = this.#host.now();
    if (proposal.kind === "habit") {
      if (proposal.text !== undefined) {
        try {
          // A fact an app proposed is the app's words, so it is kept as outside words and says the app; the tidy's own is your Sylo's.
          await this.#host.addNote(proposal.text, now, { by: "sylo", outside: proposal.source !== undefined, source: proposal.source ?? this.#host.source });
        } catch (error) {
          // One thing is one note (lab): the person has this already. The card is kept all the same, and nothing is filed.
          if (error instanceof SameNoteRefused) {
            return "same";
          }
          throw error;
        }
      }
      return "filed";
    }
    if (proposal.subject === undefined) {
      return "filed";
    }
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    // A card kept days after it was made: the notes may hold this name in another spelling by now, and then the facts take that subject, not a second one.
    const subject = heldSpelling(proposal.subject, subjectsInUse(subjectsNamed(notes)), { typed: typedQuotes(notes), lines: [] }) ?? proposal.subject;
    for (const note of notes.filter((each) => proposal.refs.includes(each.id))) {
      await this.#fileOn(note, subject, now);
    }
    return "filed";
  }

  /** One fact takes the subject, unless it names it already or holds as many as it may. */
  async #fileOn(note: Note, subject: NoteSubject, now: number): Promise<void> {
    const about = note.about ?? [];
    if (about.some((each) => subjectKey(each.name) === subjectKey(subject.name)) || about.length >= MAX_NOTE_SUBJECTS) {
      return;
    }
    try {
      await this.#host.notes.edit(note.id, note.version, { about: [...about, subject] }, now, "sylo");
    } catch (error) {
      if (!(error instanceof NoteRefused)) {
        throw error;
      }
    }
  }
}

/** Counts a call on a tab, at `unreported` where the provider reported no cost. */
function count(tab: Tab, costUsd: number, unreported: number): void {
  tab.calls += 1;
  tab.costUsd += Number.isFinite(costUsd) && costUsd > 0 ? costUsd : unreported;
}

/**
 * The routines the pattern look is told are already proposed or kept, so it does not make them again: a kept card's words only while a fact of the
 * view still says them (the person has not removed it, marked it private or put it out of reach), a card still open only while a fact it rests on is in
 * the view, and none that a leave-out topic covers. A card the person dropped is not told. `view` is the facts the look itself reads.
 */
function notedRoutines(cards: readonly DreamCard[], view: readonly Note[], leftOut: (text: string) => boolean): string[] {
  const alive = new Set(view.map((note) => note.id));
  const said = new Set(view.map((note) => note.text.trim().toLowerCase()));
  return cards.flatMap(({ proposal, state }) => {
    const text = proposal.text;
    // A fact an app proposed is not a pattern the tidy found, and its words are never put to the tidy's model as one.
    if (proposal.kind !== "habit" || proposal.source !== undefined || text === undefined || state === "dropped" || leftOut(text)) {
      return [];
    }
    const standing = state === "kept" ? said.has(text.trim().toLowerCase()) : proposal.refs.some((ref) => alive.has(ref));
    return standing ? [text] : [];
  });
}
