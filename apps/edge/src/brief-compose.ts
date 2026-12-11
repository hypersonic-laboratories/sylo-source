// The brief's upkeep: after the person's notes changed, your Sylo turns the most weighty of their own facts into the brief's lines, out of every
// turn, so USER.md holds who they are in every conversation and not only what was said in the last three days (the rules of what may be shown,
// written and kept are `@sylo/loop/brief-compose`). One call of the background model with no tools, outside any step; then the lines are written
// through the brief's way in for your Sylo (`BriefDesk.sylo()`), which holds each to the setting for what is kept again, in the order
// frames are handled. The person's own lines are never shown to the call, changed or removed; lines your Sylo wrote earlier are kept when the call
// says them again and removed when it does not.
//
// When: a call comes due `BRIEF_QUIET_MS` after the notes last changed (each change pushes it back, never past `BRIEF_WAIT_MAX_MS` from the first),
// on the object's alarm, and never sooner than `BRIEF_GAP_MS` after the last call, whatever changed: at most one call a sweep, in practice a few
// a day. It makes none while a turn or a run works, with no keys or no model, when the facts it would show are the ones the last call was made
// from (`composeBasis`), or when the person's own lines leave no room. It keeps no day of its own: its model is on the account's guard, which alone
// bounds it, and a call the guard sends nothing for, as the account's day is used up, ends the run `spent`.
//
// A line your Sylo wrote is kept with the notes it came from (numbers alone, here beside the store). When one of them is removed, marked sensitive,
// archived, or falls under a topic the person leaves out, the line goes at once, with no model (`reconcile`): a fact forgotten is not left in USER.md.
//
// A line the person took out, or put in their own words, is theirs: the notes it came from are not composed from again until a note changes
// (`DECLINED_KEY`). The facts are read again inside the write, so a note forgotten or marked sensitive while the call was out never lands.
// What is hashed from the facts to tell that nothing changed (`composeBasis`) stays in memory, never in the storage beside the object.
//
// Nothing here keeps or logs a note's words, a line's or the model's answer: the log holds counts, codes, durations and spend.
import { type BriefEntry, type BriefRead, briefRoom } from "@sylo/loop/brief";
import {
  COMPOSE_MAX_TOKENS,
  COMPOSED_SECTIONS,
  type ComposeDrops,
  type ComposedLine,
  type ComposeRequest,
  checkCompose,
  composeBasis,
  composeFacts,
  composeLines,
  composeRequest,
  composeTokens,
  noComposeDrops,
  type ProposedLine,
  readComposeAnswer,
  sameLine,
  standingFacts,
} from "@sylo/loop/brief-compose";
import { estimatedInputUsd } from "@sylo/loop/extract";
import { type KeepingRead, MAX_NOTES, type Note, type NoteStore } from "@sylo/loop/store";
import { estimateTokens } from "@sylo/protocol/tokens";
import type { BriefDesk } from "./brief.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import { untilAborted } from "./model/abort.ts";
import { daySpent, type LabelModel } from "./note-labels.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** How long after the notes last changed a call comes due: what lands together is composed once. */
export const BRIEF_QUIET_MS = 3 * 60_000;
/** The longest a call waits from the first change it was asked for, however many follow. */
export const BRIEF_WAIT_MAX_MS = 15 * 60_000;
/** The least time between two calls: it paces them, and caps none of the work. */
export const BRIEF_GAP_MS = 30 * 60_000;
/** The longest a call is waited for. */
const CALL_MS = 60_000;
/** A call with less room than this for a line is not made. */
const MIN_ROOM_TOKENS = 60;
/** How many calls in a row may fail on the same facts before they are not tried again until a fact changes. */
const MAX_SAME_FAILURES = 2;

/** When a call is due, and when the first change that asked for it came: times alone. */
const DUE_KEY = "brief.due";
const FIRST_KEY = "brief.first";
/** When the last call was made: a time alone. */
const LAST_KEY = "brief.last";
/** For each line your Sylo wrote, the notes it came from and when their words last changed: line id to note ids and times. Numbers alone. */
const CITES_KEY = "brief.cites";
/** The notes whose line the person took out of the brief or put in their own words, by note id and when their words last changed then: not composed from again. Numbers alone. */
const DECLINED_KEY = "brief.declined";
/** The most notes held declined: the oldest go, and a note that goes comes back to the call. */
const DECLINED_MAX = 200;

/** What one run did, for the log. */
interface Counts {
  calls: number;
  costUsd: number;
  added: number;
  removed: number;
  kept: number;
  kept_out: number;
  full: number;
  facts: number;
  malformed: number;
  dropped: ComposeDrops;
}

/** For each line your Sylo wrote, the notes it came from (`n`) and when each one's words last changed then (`v`, in the same order). */
type Cites = Record<string, { n: number[]; v: number[] }>;

/** The notes the person declined, oldest first: the note's id and when its words last changed then. */
type Declined = [id: number, wordsAt: number][];

export interface BriefComposeHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly notes: Pick<NoteStore, "list">;
  readonly brief: Pick<BriefDesk, "read" | "sylo">;
  readonly keeping: () => Promise<KeepingRead>;
  /** Runs `task` in the order frames are handled: every read of the store here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The model a call uses, read when one starts; undefined where none is configured. Background work. */
  readonly model: () => LabelModel | undefined;
  /** Whether the store can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Whether a turn or a run works now: a call waits until none does. */
  readonly busy: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  /** Keeps the object at work until `work` settles. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /** Something failed that the person can't see, for the error tracker: what it throws holds nothing of a note. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /** Whether the hourly upkeep (`MemoryUpkeep`) decides when a call is made: a change only marks one due, and `runNow` makes it. Absent or false: the alarm does, as ever. */
  readonly hourlyUpkeep?: () => boolean;
  /** The person's local day at a time, in the zone a device reported; UTC where none is given. */
  readonly dayOf?: (at: number) => Promise<string>;
}

/** Why a run ended, for the log. */
export type BriefComposeEnded = "done" | "unchanged" | "nomodel" | "locked" | "busy" | "off" | "spent" | "full" | "failed" | "unavailable";

export class BriefComposeDesk {
  readonly #host: BriefComposeHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;
  #reconciling: Promise<void> | undefined;
  #again = false;
  /** One more each time a call is asked for: a call that ends finds whether a change came while it ran. */
  #asked = 0;
  /**
   * What the last call was made from (`composeBasis`): a hash of the words of the facts, so in memory alone, never in the storage beside the
   * object, where a hash of a note's words would be a note's words to anyone who could guess them. Lost with the object: one more call then.
   */
  #basis: string | undefined;
  /** The facts the last calls failed on and how many times in a row: a model that answers nothing usable is not asked again for the same facts. */
  #failedOn: { readonly basis: string; times: number } | undefined;
  /** The end of the last task that wrote lines or removed them: a reconcile never reads the lines half-written. */
  #lock: Promise<void> = Promise.resolve();

  constructor(host: BriefComposeHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a call or a reconcile is going now. */
  get running(): boolean {
    return this.#running !== undefined || this.#reconciling !== undefined;
  }

  /** The notes changed: a line whose notes are gone is dropped now, and a call comes due once the notes are quiet. */
  notesMoved(): void {
    this.soon();
    this.#reconcileSoon();
  }

  /** A call comes due once the notes are quiet for `BRIEF_QUIET_MS`. */
  soon(): void {
    this.#asked += 1;
    const now = this.#host.now();
    const { kv } = this.#host.storage;
    const first = time(kv.get(FIRST_KEY)) ?? now;
    kv.put(FIRST_KEY, first);
    if (this.#host.hourlyUpkeep?.() === true) {
      // The upkeep's hour decides when; the mark is that a call is owed.
      kv.put(DUE_KEY, now);
      return;
    }
    const last = time(kv.get(LAST_KEY));
    const quiet = Math.min(now + BRIEF_QUIET_MS, first + BRIEF_WAIT_MAX_MS);
    kv.put(DUE_KEY, Math.max(quiet, last === undefined ? 0 : last + BRIEF_GAP_MS));
    this.wake();
  }

  /** Sets the alarm for a call due, once keys are held: at start and once keys come. */
  wake(): void {
    const due = time(this.#host.storage.kv.get(DUE_KEY));
    if (due !== undefined && this.#host.ready() && this.#host.hourlyUpkeep?.() !== true) {
      this.#host.wakeAt(due);
    }
  }

  /** The keys went: nothing is held here but times and numbers. */
  forget(): void {
    this.#again = false;
    this.#basis = undefined;
    this.#failedOn = undefined;
  }

  /** Whether a call is owed since the notes changed: what the hourly upkeep asks before it makes one. */
  owed(): boolean {
    return time(this.#host.storage.kv.get(DUE_KEY)) !== undefined;
  }

  /** The hourly upkeep's turn: a call owed runs now, whatever its due time, with the gap still held by the run. Never fails its caller. */
  async runNow(): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    if (!this.owed() || !this.#host.ready()) {
      return;
    }
    const running = this.#run().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  /** The alarm fired: a call due runs now. Never fails its caller. */
  async alarm(): Promise<void> {
    if (this.#host.hourlyUpkeep?.() === true) {
      return;
    }
    if (this.#running !== undefined) {
      return this.#running;
    }
    const { kv } = this.#host.storage;
    const due = time(kv.get(DUE_KEY));
    if (due === undefined || !this.#host.ready()) {
      return;
    }
    if (due > this.#host.now()) {
      this.wake();
      return;
    }
    const running = this.#run().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #run(): Promise<void> {
    const started = this.#host.now();
    const asked = this.#asked;
    const counts = {
      calls: 0,
      costUsd: 0,
      added: 0,
      removed: 0,
      kept: 0,
      kept_out: 0,
      full: 0,
      facts: 0,
      malformed: 0,
      dropped: noComposeDrops() as ComposeDrops,
    };
    let ended: BriefComposeEnded;
    try {
      ended = await this.#compose(counts);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        ended = "locked";
      } else {
        this.#host.failed(error);
        ended = "failed";
      }
    }
    this.#settle(ended, this.#asked !== asked);
    this.#log("brief.compose", {
      outcome: ended,
      calls: counts.calls,
      cost_micro_usd: microUsd(counts.costUsd),
      cost_usd: counts.costUsd,
      facts: counts.facts,
      added: counts.added,
      removed: counts.removed,
      kept: counts.kept,
      kept_out: counts.kept_out,
      full: counts.full,
      malformed: counts.malformed,
      ...Object.fromEntries(Object.entries(counts.dropped).map(([reason, count]) => [`dropped_${reason}`, count])),
      duration_ms: this.#host.now() - started,
    });
  }

  /** What is due after a run: nothing, or a call again when the notes changed while it ran (never sooner than the gap), or a later try. */
  #settle(ended: BriefComposeEnded, movedMeanwhile: boolean): void {
    const { kv } = this.#host.storage;
    const now = this.#host.now();
    switch (ended) {
      case "done":
      case "unchanged":
      case "full":
        if (movedMeanwhile) {
          // The change that came while the call ran asked for one, and the run just ended deleted nothing of it: due after the gap that call began.
          const last = time(kv.get(LAST_KEY));
          kv.put(DUE_KEY, Math.max(now + BRIEF_QUIET_MS, last === undefined ? 0 : last + BRIEF_GAP_MS));
          this.wake();
          return;
        }
        kv.delete(DUE_KEY);
        kv.delete(FIRST_KEY);
        return;
      case "off":
      case "nomodel":
      case "spent":
        // Held for the account's day, or for the setting: the first change after brings it due again.
        kv.delete(DUE_KEY);
        kv.delete(FIRST_KEY);
        return;
      case "busy":
        kv.put(DUE_KEY, now + BRIEF_QUIET_MS);
        this.wake();
        return;
      case "failed":
      case "unavailable":
        // Not tried again sooner than the gap: a failing call or an unreadable setting cannot spend the account's day or wake the object every few minutes.
        kv.put(DUE_KEY, now + BRIEF_GAP_MS);
        this.wake();
        return;
      case "locked":
        // Due still: the session that brings keys wakes it.
        return;
    }
  }

  /** Now, and the person's day at now when the object can say it: a short fact's last day is theirs, not UTC's. */
  async #today(): Promise<{ readonly now: number; readonly today?: string }> {
    const now = this.#host.now();
    const today = await this.#host.dayOf?.(now);
    return today === undefined ? { now } : { now, today };
  }

  async #compose(counts: Counts): Promise<BriefComposeEnded> {
    const model = this.#host.model();
    if (model === undefined) {
      return "nomodel";
    }
    if (this.#host.busy()) {
      return "busy";
    }
    const read = await this.#host.serialize(() => this.#read());
    if (read === "off" || read === "unavailable") {
      return read;
    }
    const declined = await this.#learnDeclined();
    if (declined === undefined) {
      return "unavailable";
    }
    const facts = composeFacts({ notes: withoutDeclined(read.notes, declined), ...(await this.#today()), leaveOut: read.leaveOut });
    counts.facts = facts.length;
    const basis = composeBasis(facts, read.leaveOut);
    if (facts.length === 0 || basis === this.#basis || (this.#failedOn?.basis === basis && this.#failedOn.times >= MAX_SAME_FAILURES)) {
      return "unchanged";
    }
    const tokens = composeTokens(briefRoom(withoutMine(read.brief), "identity", "sylo"));
    const lines = composeLines(tokens, theirCount(read.brief));
    if (tokens < MIN_ROOM_TOKENS || lines < 1) {
      return "full";
    }
    const answered = await this.#call(model, composeRequest(facts, tokens, lines), counts);
    if (answered === "spent") {
      return "spent";
    }
    if (answered === undefined) {
      this.#failedOn = { basis, times: this.#failedOn?.basis === basis ? this.#failedOn.times + 1 : 1 };
      return "failed";
    }
    this.#failedOn = undefined;
    counts.malformed = answered.malformed;
    return this.#write(answered.lines, tokens, basis, counts);
  }

  /**
   * The call, outside any step, cut off after `CALL_MS`; the account's guard books what it cost. The answer read, or none; "spent" where the guard sent
   * nothing, as the account's day is used up.
   */
  async #call(model: LabelModel, request: ComposeRequest, counts: Counts): Promise<ReturnType<typeof readComposeAnswer> | "spent"> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_MS);
    let text: string | undefined;
    let cost = 0;
    try {
      const answer = await untilAborted(model({ ...request, maxTokens: COMPOSE_MAX_TOKENS, signal: controller.signal }), controller.signal);
      if (daySpent(answer)) {
        return "spent";
      }
      cost = Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
      text = answer.text;
    } catch (error) {
      if (!controller.signal.aborted) {
        this.#host.failed(error);
      }
      cost = estimatedInputUsd(estimateTokens(request.system) + estimateTokens(request.user));
    } finally {
      clearTimeout(timer);
    }
    // The call counts for the log and the gap whether it ended well or not.
    counts.calls += 1;
    counts.costUsd += cost;
    this.#host.storage.kv.put(LAST_KEY, this.#host.now());
    return text === undefined ? undefined : readComposeAnswer(text);
  }

  /** In one step: the setting, the notes and the brief, read together. */
  async #read(): Promise<{ readonly notes: readonly Note[]; readonly leaveOut: readonly string[]; readonly brief: BriefRead } | "off" | "unavailable"> {
    const keeping = await this.#host.keeping();
    if (keeping.state === "unavailable") {
      return "unavailable";
    }
    if (keeping.state === "set" && !keeping.keeping.remember) {
      return "off";
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const brief = await this.#host.brief.read();
    if (brief.state === "unavailable") {
      return "unavailable";
    }
    return { notes: await this.#host.notes.list({ limit: MAX_NOTES }), leaveOut, brief };
  }

  /** `#learnDeclinedNow`, once every task that writes or removes lines has ended. */
  #learnDeclined(): Promise<Declined | undefined> {
    return this.#exclusive(() => this.#learnDeclinedNow());
  }

  /**
   * The notes whose line the person took out of the brief or put in their own words are not composed from again, until the note's words change: a line
   * of ours that is no longer there or no longer ours, and that we did not remove, was theirs to decline. Undefined while the brief can't be read.
   * Inside `#exclusive` only.
   */
  async #learnDeclinedNow(): Promise<Declined | undefined> {
    const { kv } = this.#host.storage;
    let declined = readDeclined(kv.get(DECLINED_KEY));
    const brief = await this.#host.brief.read();
    if (brief.state === "unavailable") {
      return undefined;
    }
    const cites = readCites(kv.get(CITES_KEY));
    const mine = new Set((brief.state === "set" ? brief.brief.entries : []).filter(isMine).map((entry) => String(entry.id)));
    let learned = false;
    for (const [line, cited] of Object.entries(cites)) {
      if (!mine.has(line)) {
        declined = [...declined.filter(([id]) => !cited.n.includes(id)), ...cited.n.map((id, at): [number, number] => [id, cited.v[at] ?? 0])];
        delete cites[line];
        learned = true;
      }
    }
    if (learned) {
      declined = declined.slice(-DECLINED_MAX);
      kv.put(CITES_KEY, cites);
      kv.put(DECLINED_KEY, declined);
    }
    return declined;
  }

  /**
   * The checked lines written. The facts, the setting and the brief are read again inside the write, so a note forgotten, marked sensitive or left
   * out while the call ran, or a line the person wrote meanwhile, is held to; and the setting is read again in each write (`BriefDesk.sylo()`).
   */
  #write(proposed: readonly ProposedLine[], tokens: number, basis: string, counts: Counts): Promise<BriefComposeEnded> {
    return this.#exclusive(async () => {
      // A line the person took out or reworded while the call was out is learned before anything is written, so the answer cannot bring it back.
      const declined = await this.#learnDeclinedNow();
      const fresh = await this.#host.serialize(() => this.#read());
      if (fresh === "off" || fresh === "unavailable" || declined === undefined) {
        return fresh === "off" ? fresh : "unavailable";
      }
      const { kv } = this.#host.storage;
      const facts = composeFacts({ notes: withoutDeclined(fresh.notes, declined), ...(await this.#today()), leaveOut: fresh.leaveOut });
      const entries = fresh.brief.state === "set" ? fresh.brief.brief.entries : [];
      const theirs = entries.filter((entry) => !isMine(entry)).map((entry) => entry.text);
      const checked = checkCompose(proposed, facts, fresh.leaveOut, theirs, composeLines(tokens, theirs.length));
      counts.dropped = checked.dropped;
      // Nothing stood: the lines already written stay as they are, and the call is not made again for the same facts.
      if (checked.lines.length > 0) {
        const cites = readCites(kv.get(CITES_KEY));
        await this.#dropUnsaid(checked.lines, entries.filter(isMine), cites, counts);
        await this.#addNew(checked.lines, entries, new Map(facts.map((fact) => [fact.id, fact.wordsAt])), cites, counts);
        kv.put(CITES_KEY, cites);
      }
      this.#basis = basis;
      return "done";
    });
  }

  /** Lines written before that the call did not say again are removed. */
  async #dropUnsaid(lines: readonly ComposedLine[], mine: readonly BriefEntry[], cites: Cites, counts: Counts): Promise<void> {
    const writer = this.#host.brief.sylo();
    for (const entry of mine) {
      if (lines.some((line) => line.section === entry.section && sameLine(line.text, entry.text))) {
        counts.kept += 1;
        continue;
      }
      const removed = await writer.remove(entry.id, entry.version, this.#host.now());
      // A line already gone, or edited since, was the person's to take: its record stays and is learned from as a decline.
      if (removed.outcome === "done") {
        counts.removed += 1;
        delete cites[String(entry.id)];
      }
    }
  }

  /** The new lines added in the call's order until the brief is full. */
  async #addNew(
    lines: readonly ComposedLine[],
    entries: readonly BriefEntry[],
    wordsAt: ReadonlyMap<number, number>,
    cites: Cites,
    counts: Counts,
  ): Promise<void> {
    const writer = this.#host.brief.sylo();
    for (const line of lines) {
      if (entries.some((entry) => sameLine(entry.text, line.text))) {
        continue;
      }
      const written = await writer.add(line.section, line.text, this.#host.now());
      if (written.outcome === "done" && written.entry !== undefined) {
        counts.added += 1;
        cites[String(written.entry.id)] = { n: [...line.notes], v: line.notes.map((id) => wordsAt.get(id) ?? 0) };
      } else if (written.outcome === "kept_out") {
        counts.kept_out += 1;
      } else if (written.outcome === "full") {
        counts.full += 1;
        return;
      }
    }
  }

  /** Runs `task` once every task before it that writes or removes lines has ended. */
  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#lock.then(task, task);
    this.#lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // ---------------------------------------------------------------------------------------------------------------------------------
  // A forgotten fact leaves the brief

  #reconcileSoon(): void {
    if (this.#reconciling !== undefined) {
      this.#again = true;
      return;
    }
    if (!this.#host.ready()) {
      return;
    }
    const work = this.#reconcileLoop().finally(() => {
      this.#reconciling = undefined;
    });
    this.#reconciling = work;
    this.#host.keepAlive?.(work);
  }

  /** A change that came while a reconcile went is looked at once more after it. */
  #wantsAgain(): boolean {
    return this.#again;
  }

  async #reconcileLoop(): Promise<void> {
    do {
      this.#again = false;
      try {
        await this.reconcile();
      } catch (error) {
        if (!(error instanceof SealedStoreLocked)) {
          this.#host.failed(error);
        }
        return;
      }
    } while (this.#wantsAgain());
  }

  /** In one step: the brief and the numbers of the facts a line may still rest on; none while the setting can't be read or no line of ours is there. */
  async #standing(): Promise<{ readonly entries: readonly BriefEntry[]; readonly standing: ReadonlyMap<number, number> } | undefined> {
    const keeping = await this.#host.keeping();
    // While the setting can't be read nothing says which topics are left out: the lines stay, and the next change looks again.
    if (keeping.state === "unavailable") {
      return undefined;
    }
    const brief = await this.#host.brief.read();
    if (brief.state !== "set" || !brief.brief.entries.some(isMine)) {
      return undefined;
    }
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    return { entries: brief.brief.entries.filter(isMine), standing: standingFacts({ notes, now: this.#host.now(), leaveOut }) };
  }

  /**
   * Removes the lines your Sylo wrote whose notes are gone, or are no longer ones a brief line may rest on (sensitive, archived, under a topic
   * the person now leaves out, or not the person's own words). No model. A line of the person's is never touched. Answers how many went.
   */
  reconcile(): Promise<number> {
    return this.#exclusive(async () => {
      const seen = await this.#host.serialize(() => this.#standing());
      if (seen === undefined) {
        return 0;
      }
      const cites = readCites(this.#host.storage.kv.get(CITES_KEY));
      const writer = this.#host.brief.sylo();
      let removed = 0;
      for (const entry of seen.entries.filter((each) => !restsOnStanding(cites[String(each.id)], seen.standing))) {
        const gone = await writer.remove(entry.id, entry.version, this.#host.now());
        if (gone.outcome === "done") {
          removed += 1;
          delete cites[String(entry.id)];
        }
      }
      this.#host.storage.kv.put(CITES_KEY, cites);
      if (removed > 0) {
        this.#log("brief.reconcile", { removed });
      }
      return removed;
    });
  }
}

/**
 * Whether a line rests on notes that all still stand with the words they had when it was written; a line with no record of its notes cannot be
 * shown to rest on any, and does not. A note whose words changed since is not the note the line was made from.
 */
function restsOnStanding(rests: Cites[string] | undefined, standing: ReadonlyMap<number, number>): boolean {
  return rests !== undefined && rests.n.length > 0 && rests.n.every((id, at) => standing.get(id) === rests.v[at]);
}

/** A line your Sylo wrote in a section it composes. */
function isMine(entry: BriefEntry): boolean {
  return entry.by === "sylo" && COMPOSED_SECTIONS.some((section) => section === entry.section);
}

/** The brief as it would be with the lines your Sylo composes taken out: what the person's own lines leave room for. */
function withoutMine(read: BriefRead): BriefRead {
  if (read.state !== "set") {
    return read;
  }
  return { state: "set", brief: { ...read.brief, entries: read.brief.entries.filter((entry) => !isMine(entry)) } };
}

function time(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The kept record of which notes each line rests on, read back: line id to note ids and versions; anything else is none. */
function readCites(value: unknown): Cites {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const numbers = (ids: unknown): ids is number[] => Array.isArray(ids) && ids.every((id) => typeof id === "number" && Number.isSafeInteger(id));
  const out: Cites = {};
  for (const [key, cited] of Object.entries(value)) {
    const { n, v } = (typeof cited === "object" && cited !== null ? cited : {}) as { n?: unknown; v?: unknown };
    if (/^\d+$/u.test(key) && numbers(n) && numbers(v) && n.length === v.length) {
      out[key] = { n, v };
    }
  }
  return out;
}

/** The kept notes the person declined, read back: pairs of note id and time; anything else is none. */
function readDeclined(value: unknown): Declined {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap(
    (pair): Declined =>
      Array.isArray(pair) && pair.length === 2 && pair.every((each) => typeof each === "number" && Number.isSafeInteger(each))
        ? [[pair[0] as number, pair[1] as number]]
        : [],
  );
}

/** The notes less those the person declined whose words are as they were then. */
function withoutDeclined(notes: readonly Note[], declined: Declined): Note[] {
  return notes.filter((note) => !declined.some(([id, wordsAt]) => id === note.id && wordsAt === (note.changed ?? note.at)));
}

/** How many of the brief's entries are the person's. */
function theirCount(read: BriefRead): number {
  return read.state === "set" ? read.brief.entries.filter((entry) => !isMine(entry)).length : 0;
}
