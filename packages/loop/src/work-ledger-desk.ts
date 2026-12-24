// The work ledger's desk (the client protocol, rules 1033 to 1035; the commands spec, rules 230 to 233): the one place that writes and reads its rows. Code
// writes the lanes from the seams that start and end a task and the floor under asks (a task never exists without one); the conversation files the rest
// through `sylo ledger`; a digest of what is open goes to the model after each of the person's messages. The store keeps the rows sealed, in this object
// only; the desk gives them their order (one write at a time), their state machine, and what happens to a write that finds no key.
import { CommandError } from "@sylo/cli/command";
import type { WorkLedger } from "@sylo/cli/context";
import { estimateTokens } from "@sylo/protocol/tokens";
import {
  type AskRow,
  carriesOutside,
  cut,
  DIGEST_TOKENS,
  type HoldRow,
  isOpenRow,
  type LaneRow,
  type LedgerRow,
  MAX_ASK_ADD,
  MAX_ASK_ADDED,
  MAX_ASK_DONE,
  MAX_ASK_WORDS,
  MAX_CLOSED_ROWS,
  MAX_HOLD_THEN,
  MAX_HOLD_UNTIL,
  MAX_HOLD_WAIT_MS,
  MAX_LANE_NOTE,
  MAX_LANE_SCOPE,
  MAX_LANE_SUMMARY,
  MAX_LANE_TITLE,
  MAX_OUTCOME,
  MAX_ROW_FILES,
  MAX_ROW_LINKS,
  MAX_SEQS,
  MAX_TIMED_HOLDS,
  MIN_HOLD_WAIT_MS,
  mergeSeen,
  messagesOf,
  type QuestionRow,
  type Range,
  type Seen,
  seenOf,
} from "@sylo/protocol/work-ledger";
import { agoWords, type Board, ledgerDigest, otherChatsLine, renderLedger, type Shown, type TaskDetail, taskList } from "@sylo/protocol/work-ledger-text";
import type { GoalVerdict } from "./goal-check.ts";
import { splitQuoted } from "./quote.ts";
import { seesSideChats } from "./side-chats.ts";
import { type Committed, isTheirs } from "./store.ts";
import { LedgerRefused, type SaidFrom, type WorkLedgerStore } from "./work-ledger-store.ts";
import { HoldWakes, WAKE_STALE_MS } from "./work-ledger-wake.ts";

/** The newest closed rows of a chat that `sylo ledger show`, `--closed` and `--all` look through. `--find` and `--id` look through every closed row the chat keeps. */
const CLOSED_READ = 200;

/**
 * Whether a hold may be handed to the conversation now: due, not yet woken, not marked `outside` (a delayed instruction must not run with the person away), and
 * not one that fell due long ago and was never taken (left to the board). The one predicate `#arm` (does the object need an alarm now) and `#dueHolds` (what a
 * turn is offered) both use, so an alarm is never asked for a hold no turn will take.
 */
const offerable = (row: LedgerRow, now: number): row is HoldRow =>
  row.kind === "hold" && row.status === "due" && row.woke === undefined && row.outside !== true && now - (row.wake ?? row.updated) < WAKE_STALE_MS;

/** How long a side chat counts as active for the main chat's board line, and how many it names. */
const TODAY_MS = 24 * 60 * 60_000;
const TODAY_CHATS = 4;
/** Most side chats whose newest closed row is read for the board: the host lists them oldest change first, so the last ones are scanned. */
const SIDE_SCAN = 24;

/** What the board shows for the words of an ask written from a message a note the person removed was said in: short enough for a closed row's quote. */
export const UNSAID_ASK = "(they had you forget it)";

/**
 * The row as the board shows it while `unsaid` holds some of the messages it was written from: the ask's words and its "done when" as `UNSAID_ASK`, and an added line
 * or an outcome written from one left out. By seq alone, as the turn's history leaves those messages out (`unsaidIn`).
 */
function unsaidAsk(row: LedgerRow, unsaid: ReadonlySet<number>): LedgerRow {
  if (row.kind !== "ask" || unsaid.size === 0) {
    return row;
  }
  const touches = (seqs: readonly number[] | undefined): boolean => (seqs ?? []).some((seq) => unsaid.has(seq));
  const { done, outcome, outcomeSeqs, added, ...rest } = row;
  const said = touches(row.seqs) || (row.seq !== undefined && unsaid.has(row.seq));
  const kept = added?.filter((line) => !touches(line.seqs));
  if (!(said || touches(outcomeSeqs) || kept?.length !== added?.length)) {
    return row;
  }
  const stands = said || done === undefined ? {} : { done };
  return {
    ...rest,
    ...(said ? { words: UNSAID_ASK } : {}),
    ...stands,
    ...(outcome === undefined || touches(outcomeSeqs) ? {} : { outcome, ...(outcomeSeqs === undefined ? {} : { outcomeSeqs }) }),
    ...(kept === undefined || kept.length === 0 ? {} : { added: kept }),
  };
}

/** What the desk needs of the object around it. */
export interface WorkLedgerHost {
  readonly store: WorkLedgerStore;
  /** Whether the loop mode in force keeps a ledger; where it does not, the desk writes nothing. */
  readonly enabled: () => boolean;
  /** Whether the mode in force lets the main chat see and work on the side chats' rows. Absent: no chat sees another's. */
  readonly coordinates?: () => boolean;
  /** The title the person gave a side chat, for the tag on its rows on the main chat's board; none when it has none or is not known. */
  readonly chatTitle?: (thread: string) => string | undefined;
  /** The side chats there are, for the main chat's "side chats today" line; none where unknown. */
  readonly sideThreads?: () => readonly string[];
  /** How many of the person's reminders fall due today, for the main chat's board; absent where the Sylo keeps none. */
  readonly remindersToday?: () => number;
  /** Passed by the edge, read by nothing in the loop: the person's own reminder texts that fall due today and have not yet. */
  readonly remindersDueToday?: () => readonly { readonly text: string; readonly at: number }[];
  readonly now: () => number;
  /** Runs `task` after the writes before it, so rows change in the order things happened. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /**
   * Something the ledger held was taken out (a thread erased, a message deleted, the ledger cleared). The host retracts what a kept state block may still
   * say of it (`TurnsHost.stateStands`' epoch, client protocol rule 1035): the board that followed an earlier message is replayed to the model with that
   * message, and it must not carry words that no longer exist. Synchronous; fired once an erasure that deleted or cut a row, or failed, has ended.
   */
  readonly retracted: () => void;
  /** Reports an error that must not stop the work (a write with no key waits; anything else is logged). */
  readonly failed: (error: unknown) => void;
  /** Whether `error` is the store lacking its key (a write that finds none waits for it). Any other failure is final: it is reported and the write is dropped, never kept. */
  readonly keyMissing: (error: unknown) => boolean;
  /** The person's own words in these messages that still stand: what an ask is re-worded from when a message it may have been paraphrased from is deleted. */
  readonly said: SaidFrom;
  /**
   * The seqs of the messages in `thread` that a note the person removed was said in, and the replies to them (the edge's record of removed notes): the board shows
   * an ask written from one as `UNSAID_ASK`, and a put-back shows its words again. None when absent.
   */
  readonly unsaid?: (thread: string | undefined) => Promise<readonly number[]>;
  /** The ids of the tasks that have not ended. */
  readonly live: () => readonly string[];
  /** How a task that is no longer live ended, from the run store: undefined when it is not there. */
  readonly ended: (runId: string) => Promise<{ readonly outcome: "done" | "failed" | "stopped"; readonly at: number; readonly summary?: string } | undefined>;
  /**
   * What the run store keeps of a run's own origin, going or ended: its kind (an import's `external`) and the app its source names. Undefined when the run
   * is not there. Whether a run is a lane is decided from this and never from what the desk happened to hear, so an eviction between a run's start and its
   * end cannot change the answer.
   */
  readonly runOf: (runId: string, withTail?: true) => Promise<RunOrigin | undefined>;
  /**
   * Asks to be woken at `at` (an instant, ms): the object's alarm, which then calls `wakeDue`. A time at or before now means soon. Where a host has no alarm the
   * holds that wait for a time are still found by the next turn that reads the inbox, but nothing starts that turn.
   */
  readonly wakeAt?: (at: number) => void;
  /**
   * Where the coding session lanes (rows with `remote`) are kept up to date by their own rules, not a task's: asked at each digest, with the open ones, the ids of the
   * asks that are open, and now, for the rows that change (an offline computer is never one of the reasons a lane closes). None: they stay as they were told.
   */
  readonly remoteLanes?: {
    reconcile(lanes: readonly LaneRow[], openAsks: ReadonlySet<string>, now: number): readonly LaneRow[];
    /**
     * At the end of a turn that filed or added to asks: the coding sessions whose folder those asks name, adopted as lanes (the commands spec, rule 241). Given the open asks
     * of the turn and the lanes they link, it returns which lane carries which ask. Called off the turn's way, outside the ledger's line (it lists a computer's sessions).
     */
    match?(
      asks: readonly AskRow[],
      linked: readonly LaneRow[],
      thread: string | undefined,
    ): Promise<readonly { readonly ask: string; readonly lane: string }[]>;
  };
}

/** What the run store keeps of a run: where it came from, and the thread it ran in (what an erasure of that thread reaches). */
export interface RunOrigin {
  readonly kind?: string | undefined;
  readonly app?: string | undefined;
  readonly thread?: string | undefined;
  /** The run's title and when it started: what a lane is backfilled from when its start was dropped. */
  readonly title?: string | undefined;
  readonly startedAt?: number | undefined;
  /** The brief the run was started with and the title of the page it owns, for the intake call's task list (`WorkLedgerDesk.tasks`). */
  readonly brief?: string | undefined;
  readonly page?: string | undefined;
  /** What the run is doing now (its latest step) and what it touches (the page it owns, the sites it read): the task list's card (`taskList`). */
  readonly progress?: string | undefined;
  readonly touches?: readonly string[] | undefined;
  /** With `runOf(id, true)`: the run's latest steps as text, bounded (`TAIL_CHARS`), for the start door's second read. */
  readonly tail?: string | undefined;
}

/**
 * Whether a run is no lane of the person's work: an import's, or a phone call's (the call has its own record and card). Decided from a run's stored kind and
 * source alone (`WorkLedgerHost.runOf`, or the same fields of its `run_start`).
 */
export function isApartRun(run: { readonly kind?: string | undefined; readonly app?: string | undefined }): boolean {
  return run.kind === "import" || run.kind === "call" || run.app === "import" || run.app === "call";
}

/** What a conversation's turn tells the desk of itself. */
export interface TurnLedger {
  readonly turnId: string;
  /** The thread the turn answers in; absent for the main thread. */
  readonly thread: () => string | undefined;
  /** The message the turn answers. */
  readonly seq: () => number | undefined;
  /** The messages the turn was given and has taken: what it writes is written from them, so a row it writes names them all (rule 1035). */
  readonly seqs: () => readonly number[];
  /** The stretch of the chat the turn's history window held, from its first message to its last: words it writes may paraphrase any of them (rule 1035). */
  readonly seen: () => Range | undefined;
  /**
   * The turn has read outside content, or has it in view (a task's note, a reply that restated a page): what it writes is data, and it sets no hold. The ledger
   * never adds to this by itself: its board holds no outside word, and `sylo ledger show` marks the reader through the command context (`outsideRead`), as
   * `schedule list` does, so a turn or a task is marked for the words it actually read.
   */
  readonly outside: () => boolean;
  /**
   * What finished looks like for the item the intake plan is running now, from the person's words alone: read as the plan's `ledger ask` and `ledger again` run.
   * A command never says it, so only the plan writes a "done when". None while no plan item with one runs.
   */
  readonly done?: () => string | undefined;
}

/** The most writes kept for a missing key; a ledger with more waiting is dropped to be repaired from the run store. */
const MOST_KEPT = 200;

/** How many of the person's newest messages an ask is re-worded from. */
const SAID_MESSAGES = 4;

/**
 * The person's own words in `messages` that still stand, in a line: what a ledger ask is re-worded from when a message it may have been paraphrased from
 * is deleted. Only the person's own words count (`isTheirs`: a reply of Sylo's, a tap on a label some message of Sylo's offered, a card's answer and a paste are not what they said), and of each only the words that are its own, not
 * the quote it opens with (the quote is another message's words, which may be outside content restated). Every message given counts, since the ask does not
 * say which of them it answers (two asks filed from one batch are re-worded alike, never from one message that the other does not hold); the newest
 * four, oldest first. Undefined when none is left.
 */
export function saidByPerson(messages: readonly Committed[]): string | undefined {
  const bodies = messages
    .filter(isTheirs)
    .sort((a, b) => b.seq - a.seq)
    .slice(0, SAID_MESSAGES)
    .reverse()
    .map((message) => splitQuoted(message.text).body.trim())
    .filter((text) => text !== "");
  return bodies.length === 0 ? undefined : bodies.join(" ");
}

/** The commit a task's last words name, when they name one: a run of hex with a digit in it, so it can carry no instruction. */
function commitIn(words: string): string | undefined {
  return words.match(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/)?.at(0);
}

/**
 * What an ask closes with when its tasks all ended well: one line of code's, the same for every task, naming it and nothing the task or a turn wrote. A title
 * is the model's words and may be marked, and code never carries words out of one row into another; the task's row holds its title, one
 * `sylo ledger show --id` away, which marks whoever reads it.
 */
function finished(taskId: string): string {
  return cut(`Finished: task ${taskId}`, MAX_OUTCOME);
}

/**
 * The `seqs` of a row written from these messages: all of them, sorted. A row names at most `MAX_SEQS` messages and never a part of them (a message it
 * left out could be deleted with its words still in the row), so more is refused. The conversation writes words only from a turn that read a message
 * (`#mayWrite`), so there is always at least one.
 */
function seqsOf(seqs: readonly number[]): { readonly seqs: number[] } {
  const named = [...new Set(seqs)].sort((a, b) => a - b);
  if (named.length === 0 || named.length > MAX_SEQS) {
    throw notAllowed(
      named.length === 0
        ? "Nothing is filed from a turn that read none of their messages. File it from their message."
        : `This would name more than ${MAX_SEQS} of their messages, too many for one row. Cite fewer rows with --from, or file it in a turn that reads fewer.`,
    );
  }
  return { seqs: named };
}

/** What a piece of words a turn writes names of where it may come from: the messages (`seqs`) and the stretch the turn was shown (`seen`). */
interface Provenance {
  readonly seqs: number[];
  readonly seen?: Seen;
}

/**
 * The rows a write builds on, by how: the rows it `linked` (`--ask`, `--lane`, `--after`: they name a carrier or a trigger and copy no words), and the rows it
 * `cited` with `--from` (it copies or builds on their words). The two inherit differently (`#marked`).
 */
interface Built {
  readonly linked: readonly (LedgerRow | undefined)[];
  readonly cited: readonly LedgerRow[];
}

/** A write that builds on no row. */
const nothingBuiltOn = (): Built => ({ linked: [], cited: [] });

const seenOpt = (seen: Seen | undefined): { readonly seen?: Seen } => (seen === undefined ? {} : { seen });

const notAllowed = (message: string): CommandError => new CommandError({ code: "not_allowed", message });

/** What a task is told when it tries to write the ledger: its own row, state and end are written for it (`startingClean`, `runUpdated`), so there is nothing to file. */
export const TASK_LEDGER_HINT =
  "This task is on the ledger already: its row, its state and its end are written for it. File nothing, and don't try again in this task; carry on with the brief.";

const LEDGER_NAMESPACE = "ledger";
/** The `sylo ledger` actions a task can't run (commands spec, rule 233): a task reads the ledger with `show`, and only the conversation writes it. */
const TASK_REFUSED_ACTIONS = ["ask", "close", "again", "hold", "lane", "clear"] as const satisfies readonly Exclude<keyof WorkLedger, "show">[];
/** The same actions, the one list both a task's ledger (`forRun`) and a task's skills (`ledgerSkillOnly`) read. */
export const TASK_REFUSED_LEDGER: ReadonlySet<string> = new Set(TASK_REFUSED_ACTIONS);

/**
 * Whether a skill whose manifest uses these commands (`<namespace> <action>`) is the conversation's alone: every one is a `sylo ledger` command and one at least
 * is a write a task can't run. A task's brief leaves such a skill out of its list, so no task reads it only to be refused what it says to do.
 */
export function ledgerSkillOnly(uses: readonly string[] | undefined): boolean {
  if (uses === undefined || uses.length === 0) {
    return false;
  }
  // A manifest's command is `<namespace> <action>` (bundle spec, rule 24): read as its two parts, never matched as text.
  const commands = uses.map((command) => {
    const [namespace, action] = command.split(" ");
    return { namespace, action: action ?? "" };
  });
  return commands.every((each) => each.namespace === LEDGER_NAMESPACE) && commands.some((each) => TASK_REFUSED_LEDGER.has(each.action));
}
const missing = (what: string, hint: string): CommandError => new CommandError({ code: "not_found", message: what, hint });

function laneStatusOfState(state: string): "waiting" | "going" | undefined {
  if (state === "waiting") {
    return "waiting";
  }
  return state === "working" ? "going" : undefined;
}

function laneStatusOf(outcome: "done" | "failed" | "stopped"): LaneRow["status"] {
  return outcome;
}

/** The words a lane write gives: those of the write where it gives any, else the lane's `older`. */
function laneWordsOf(
  older: { readonly scope: string | undefined; readonly repo: string | undefined; readonly files: readonly string[] },
  given: { readonly scope: string | undefined; readonly repo: string | undefined; readonly files: readonly string[] | undefined },
): { readonly scope: string | undefined; readonly repo: string | undefined; readonly files: string[] } {
  return {
    scope: given.scope === undefined ? older.scope : cut(given.scope, MAX_LANE_SCOPE),
    repo: given.repo === undefined ? older.repo : cut(given.repo, MAX_LANE_TITLE),
    files: given.files === undefined ? [...older.files] : given.files.slice(0, MAX_ROW_FILES).map((file) => cut(file, MAX_LANE_TITLE)),
  };
}

/** What a lane had that a write does not give again: by name, for the answer. */
function droppedOf(
  had: { readonly scope: string | undefined; readonly repo: string | undefined; readonly files: readonly string[] },
  given: { readonly scope: string | undefined; readonly repo: string | undefined; readonly files: readonly string[] | undefined },
): string[] {
  const dropped: string[] = [];
  if (had.scope !== undefined && given.scope === undefined) {
    dropped.push("scope");
  }
  if (had.repo !== undefined && given.repo === undefined) {
    dropped.push("repo");
  }
  if (had.files.length > 0 && given.files === undefined) {
    dropped.push("files");
  }
  return dropped;
}

/** A write kept for want of a key: what to run again, and the task whose start it is (if it is one). */
interface Held {
  readonly write: () => Promise<void>;
  readonly start?: string | undefined;
}

export class WorkLedgerDesk {
  readonly #host: WorkLedgerHost;
  /** Writes a key was missing for (and only those), each kept in the order it was queued, at most `MOST_KEPT`; tried again at the next read or write. */
  readonly #pending = new Map<number, Held>();
  /** The number of the last write queued: each write is kept under its own, so a later write of a run (its update, its end) never takes the place of its start. */
  #writes = 0;
  /** How many erasures there have been, and when each erased thread went (the count at its erasure): a write queued before it never brings the thread back. */
  #erasures = 0;
  readonly #erasedThreads = new Map<string, number>();
  /** The messages deleted: a message number is never given twice, so a write that copies its words is refused for good. */
  readonly #erasedSeqs = new Set<number>();
  /** A running task's last status the desk wrote, so an update that changes nothing writes nothing. */
  readonly #seen = new Map<string, LaneRow["status"]>();
  readonly #goals = new Map<string, GoalVerdict>();
  /** The tasks whose start proved clean (a turn that had read nothing from outside started them), until their `run_start` is heard. A lane not named here is marked. */
  readonly #cleanStarts = new Set<string>();
  /**
   * The tasks whose start write has been queued and has not yet run to the end of its turn on the ledger's line (done, kept for a key, or skipped). With the starts kept
   * in `#pending` (see `#startIsOnItsWay`) this is every start whose row is on its way. It holds no state of its own about a kept write, so a kept write that is dropped
   * (the queue overflowed, the ledger was cleared, the thread was erased) can't leave a task marked "on its way" forever.
   */
  readonly #queuedStarts = new Map<string, number>();
  /** What each turn has done here: the tasks it started and how many asks it filed. */
  readonly #turns = new Map<string, { lanes: string[]; asks: number; gen: number; touched: string[] }>();
  /**
   * What the desk knows without a read of the store, so asking for due holds costs nothing when none is: whether a hold may be due that no read has seen (true at
   * the start, after a task ends well, after a time falls due), and the earliest time a hold waits for. Both only ever cost one more read when wrong.
   */
  #dueMaybe: boolean = true;
  /**
   * The holds a turn took and gave back because it failed before it said anything. Offered again at once they would start turn after turn while the model is away or
   * the day's limit is reached, each with its notice, so they wait as the person's own messages do: for a turn of theirs that is answered, or the keys coming anew.
   */
  readonly #givenBack = new Set<string>();
  #nextWake: number | undefined;
  /** Due holds, as outcomes that start a turn in the hold's chat (see `work-ledger-wake.ts`). */
  readonly wakes: HoldWakes;

  constructor(host: WorkLedgerHost) {
    this.#host = host;
    this.wakes = new HoldWakes({
      now: () => host.now(),
      due: () => this.#dueHolds(),
      board: async (thread) => (await this.digest(thread))?.text,
      stamp: (ids, at) => this.#stamp(ids, at),
    });
  }

  // ----- Code's writes: tasks, and the floor under asks.

  /** The outcome check's last verdict for a task that is about to end, read by its `run_end` frame. Memory only: a restart in between closes the asks as before. */
  goalEnded(runId: string, goal: GoalVerdict): void {
    if (this.#host.enabled()) {
      this.#goals.set(runId, goal);
    }
  }

  /** A task's frame, from the seam that sends it. */
  frame(frame: {
    readonly type: string;
    readonly runId?: string;
    readonly title?: string;
    readonly thread?: string;
    readonly kind?: string;
    /** A run's source (an object); a message frame's `source` is a string and means nothing here. */
    readonly source?: string | { readonly app?: string };
    readonly state?: string;
    readonly outcome?: "done" | "failed" | "stopped";
    readonly at?: number;
    readonly summary?: string;
  }): void {
    if (!this.#host.enabled() || frame.runId === undefined) {
      return;
    }
    const { runId } = frame;
    if (frame.type === "run_start") {
      this.runStarted({
        runId,
        title: frame.title ?? "A task",
        thread: frame.thread,
        kind: frame.kind,
        app: typeof frame.source === "object" ? frame.source.app : undefined,
      });
    } else if (frame.type === "run_update" && frame.state !== undefined) {
      this.runUpdated({ runId, state: frame.state });
    } else if (frame.type === "run_end" && frame.outcome !== undefined) {
      const goal = this.#goals.get(runId);
      this.#goals.delete(runId);
      this.runEnded({ runId, outcome: frame.outcome, at: frame.at ?? this.#host.now(), summary: frame.summary, ...(goal === undefined ? {} : { goal }) });
    }
  }

  /**
   * The task `runId` is being started by a turn or a task that read nothing from outside, so its title is the person's and its lane row is clean (rule 1033).
   * Said by the seam that starts the task, just before it sends `run_start`. The mark is fail-closed: a lane is marked as every row written after outside
   * content is unless its start said so here, so a start path that never says anything (a run the host opens itself, one added later) can't write a clean
   * lane whose title is somebody else's words.
   */
  startingClean(runId: string): void {
    if (this.#host.enabled()) {
      this.#cleanStarts.add(runId);
    }
  }

  /**
   * A task started (`run_start`): its lane row, going, marked unless its start proved clean (`startingClean`). A helper, and the run of an import or of a
   * phone call (the call has its own record and card), is no lane of the person's work; `app` is where the run came from, as its frame says.
   */
  runStarted(frame: {
    readonly runId: string;
    readonly title: string;
    readonly thread?: string | undefined;
    readonly kind?: string | undefined;
    readonly app?: string | undefined;
  }): void {
    const outside = !this.#cleanStarts.delete(frame.runId);
    if (isApartRun(frame)) {
      return;
    }
    const at = this.#host.now();
    this.#seen.set(frame.runId, "going");
    this.#write(() => this.#startLane(frame, at, outside), frame.thread, frame.runId);
  }

  async #startLane(
    frame: { readonly runId: string; readonly title: string; readonly thread?: string | undefined },
    at: number,
    outside: boolean,
  ): Promise<void> {
    if ((await this.#host.store.get(frame.runId)) !== undefined) {
      return;
    }
    const lane: LaneRow = {
      kind: "lane",
      id: frame.runId,
      title: cut(frame.title, MAX_LANE_TITLE),
      status: "going",
      files: [],
      asks: [],
      ...(frame.thread === undefined ? {} : { thread: frame.thread }),
      at,
      updated: at,
      ...(outside ? { outside: true as const } : {}),
    };
    await this.#host.store.put(lane, at);
  }

  /** A task put a question to the person: it becomes a row of its own, open until the person's own words answer it or its task ends. */
  taskAsked(frame: { readonly runId: string; readonly words: string; readonly thread?: string | undefined; readonly said?: boolean | undefined }): void {
    if (!this.#host.enabled() || frame.words.trim() === "") {
      return;
    }
    this.#write(async () => {
      const { store } = this.#host;
      const now = this.#host.now();
      const held = (await store.open()).find((each): each is QuestionRow => each.kind === "question" && each.task === frame.runId);
      // A task waits on one question at a time: a new one takes the place of the one before it. It has not been put to the person yet (no `askedAt`) unless the
      // task said it in its own thread already (`said`: a lab task's question is a message of its own), when it is marked as asked from the start.
      const askedAt = frame.said === true ? { askedAt: now } : {};
      if (held !== undefined) {
        const { askedAt: _askedAt, ...unasked } = held;
        await store.put({ ...unasked, ...askedAt, words: cut(frame.words, MAX_ASK_WORDS), updated: now }, now);
        return;
      }
      const id = await store.nextId("question");
      const row: QuestionRow = {
        kind: "question",
        id,
        task: frame.runId,
        words: cut(frame.words, MAX_ASK_WORDS),
        status: "open",
        ...(frame.thread === undefined ? {} : { thread: frame.thread }),
        ...askedAt,
        at: now,
        updated: now,
        outside: true,
      };
      await store.put(row, now);
    }, frame.thread);
  }

  /** A task's state changed (`run_update`): waiting on someone, or working again. Only a change is written. */
  runUpdated(frame: { readonly runId: string; readonly state: string }): void {
    const status = laneStatusOfState(frame.state);
    if (status === undefined || this.#seen.get(frame.runId) === status) {
      return;
    }
    this.#seen.set(frame.runId, status);
    this.#write(async () => {
      if (await this.#apart(frame.runId)) {
        return;
      }
      const lane = await this.#host.store.get(frame.runId);
      if (lane?.kind === "lane" && isOpenRow(lane) && lane.status !== status) {
        await this.#host.store.put({ ...lane, status, updated: this.#host.now() }, this.#host.now());
      }
    });
  }

  /** A task ended (`run_end`): its lane closes, its asks close when every task of theirs finished well, and a hold waiting on it falls due. */
  runEnded(frame: {
    readonly runId: string;
    readonly outcome: "done" | "failed" | "stopped";
    readonly at: number;
    readonly summary?: string | undefined;
    /** The last verdict of the outcome check; a task that ended `done` with one that is not `done` closes its lane and leaves its asks open. */
    readonly goal?: GoalVerdict;
  }): void {
    this.#seen.delete(frame.runId);
    this.#write(async () => {
      if (await this.#apart(frame.runId)) {
        return;
      }
      await this.#ended(frame.runId, { outcome: frame.outcome, at: frame.at, summary: frame.summary, goal: frame.goal });
    });
  }

  /** Whether the run store says `runId` is an import's or a call's: read when the write runs, so a restart since its start changes nothing. */
  async #apart(runId: string): Promise<boolean> {
    const run = await this.#host.runOf(runId);
    return run !== undefined && isApartRun(run);
  }

  /**
   * The row of a task the desk never saw start (the ledger was cleared, or it began before the ledger did, or its start was dropped), made as it ends. It is
   * marked (nothing says its start was clean) and carries the thread the run ran in, so erasing the thread takes it; none when that thread is already erased.
   */
  async #unknownLane(runId: string, at: number): Promise<LaneRow | undefined> {
    const thread = (await this.#host.runOf(runId))?.thread;
    if (thread !== undefined && this.#erasedSince(thread, 0)) {
      return undefined;
    }
    return {
      kind: "lane",
      id: runId,
      title: "A task",
      status: "going",
      files: [],
      asks: [],
      ...(thread === undefined ? {} : { thread }),
      at,
      updated: at,
      outside: true,
    };
  }

  async #ended(
    runId: string,
    end: {
      readonly outcome: "done" | "failed" | "stopped";
      readonly at: number;
      readonly summary?: string | undefined;
      readonly goal?: GoalVerdict | undefined;
    },
  ): Promise<void> {
    const { store } = this.#host;
    const now = this.#host.now();
    const held = await store.get(runId);
    const lane = held?.kind === "lane" ? held : await this.#unknownLane(runId, end.at);
    if (lane === undefined) {
      return;
    }
    if (!isOpenRow(lane) && held !== undefined) {
      return;
    }
    const sha = end.outcome === "done" && end.summary !== undefined ? commitIn(end.summary) : undefined;
    const closed: LaneRow = {
      ...lane,
      status: laneStatusOf(end.outcome),
      endedAt: end.at,
      updated: now,
      ...(end.summary === undefined ? {} : { summary: cut(end.summary, MAX_LANE_SUMMARY) }),
      ...(sha === undefined ? {} : { sha }),
    };
    await store.put(closed, now);
    // Its question, if it was waiting on one, is moot.
    for (const row of await store.open()) {
      if (row.kind === "question" && row.task === runId) {
        await store.put({ ...row, status: "dropped", closedAt: now, updated: now }, now);
      }
    }
    if (end.outcome === "done") {
      await this.#closeAsksUnlessUndone(closed, end.goal, now);
      await this.#dueHoldsAfter(closed.id, now);
    }
  }

  /** The asks of a lane that ended well close, unless the outcome check found the task not done: the lane is closed, the ask still waits for an answer. */
  async #closeAsksUnlessUndone(closed: LaneRow, goal: GoalVerdict | undefined, now: number): Promise<void> {
    if (goal === undefined || goal === "done") {
      await this.#closeAsksOf(closed, now);
    }
  }

  /** The asks of a lane that ended well close once every task of theirs finished well. */
  async #closeAsksOf(closed: LaneRow, now: number): Promise<void> {
    const { store } = this.#host;
    for (const id of closed.asks) {
      const ask = await store.get(id);
      if (ask?.kind !== "ask" || ask.status !== "open") {
        continue;
      }
      const lanes = await Promise.all(ask.lanes.map((each) => (each === closed.id ? Promise.resolve(closed) : store.get(each))));
      if (lanes.every((each) => each?.kind === "lane" && each.status === "done")) {
        await store.put({ ...ask, status: "done", outcome: finished(closed.id), closedAt: now, updated: now }, now);
      }
    }
  }

  /** A hold waiting on this task falls due. Whether one did. */
  async #dueHoldsAfter(runId: string, now: number): Promise<boolean> {
    const { store } = this.#host;
    let flipped = false;
    for (const row of await store.open()) {
      if (row.kind === "hold" && row.status === "open" && row.after === runId) {
        await store.put({ ...row, status: "due", updated: now }, now);
        flipped = true;
      }
    }
    if (flipped) {
      // A hold that fell due wakes the chat: ask for a drive now, which finds it in the inbox.
      this.#dueMaybe = true;
      this.#host.wakeAt?.(now);
    }
    return flipped;
  }

  // ----- Holds that wake the chat (client protocol, rules 1033 and 1034).

  /**
   * The object started, or its keys came: counts what waits and sets the alarm for the earliest time. A store with no key answers nothing and is counted again
   * when the keys come.
   */
  wake(): void {
    if (!this.#host.enabled()) {
      return;
    }
    this.#dueMaybe = true;
    void this.#host
      .serialize(() => this.#arm())
      .catch((error: unknown) => {
        if (!this.#host.keyMissing(error)) {
          this.#host.failed(error);
        }
      });
  }

  /** The alarm: holds whose time has come fall due, and the next time is set. How many fell due. Costs nothing when no hold waits for a time. */
  wakeDue(now: number): Promise<number> {
    if (!this.#host.enabled()) {
      return Promise.resolve(0);
    }
    if (this.#nothingDue(now)) {
      // The object has one alarm and every alarm clears it: whichever rang, the earliest time a hold waits for is asked again (no read needed).
      if (this.#nextWake !== undefined) {
        this.#host.wakeAt?.(this.#nextWake);
      }
      return Promise.resolve(0);
    }
    return this.#host
      .serialize(async () => {
        const flipped = await this.#flipDue(now);
        await this.#arm();
        return flipped;
      })
      .catch((error: unknown) => {
        if (!this.#host.keyMissing(error)) {
          this.#host.failed(error);
        }
        return 0;
      });
  }

  /** Whether no read is needed to know that no hold is due at `now`: none may be due unseen, and the earliest time one waits for has not come. */
  #nothingDue(now: number): boolean {
    return !this.#dueMaybe && (this.#nextWake === undefined || now < this.#nextWake);
  }

  /** Every open hold that waits for a time that has come falls due. How many. */
  async #flipDue(now: number): Promise<number> {
    const { store } = this.#host;
    let n = 0;
    for (const row of await store.open()) {
      if (row.kind === "hold" && row.status === "open" && row.wake !== undefined && row.wake <= now) {
        await store.put({ ...row, status: "due", updated: now }, now);
        n += 1;
      }
    }
    if (n > 0) {
      this.#dueMaybe = true;
    }
    return n;
  }

  /** Reads the open holds once to know the earliest time one waits for, and asks the host to wake the object then (or now, when something is due). */
  async #arm(): Promise<void> {
    const rows = await this.#host.store.open();
    const now = this.#host.now();
    const waiting = rows.filter((row): row is HoldRow => row.kind === "hold" && row.status === "open" && row.wake !== undefined);
    const next = waiting.length === 0 ? undefined : Math.min(...waiting.map((row) => row.wake ?? Number.POSITIVE_INFINITY));
    this.#nextWake = next;
    const dueNow = rows.some((row) => this.#isOffered(row, now));
    this.#dueMaybe = dueNow;
    if (dueNow) {
      this.#host.wakeAt?.(now);
    } else if (next !== undefined) {
      this.#host.wakeAt?.(next);
    }
  }

  /**
   * The due holds not yet woken, oldest first: a hold whose time has come falls due here too, so a turn that starts before the alarm finds it. A hold marked
   * `outside` is never offered (a delayed instruction must not run with the person away), and nor is one that fell due long ago and was never taken.
   */
  async #dueHolds(): Promise<readonly HoldRow[]> {
    if (!this.#host.enabled()) {
      return [];
    }
    const now = this.#host.now();
    if (this.#nothingDue(now)) {
      return [];
    }
    return this.#host
      .serialize(async () => {
        await this.#flipDue(now);
        const rows = await this.#host.store.open();
        const due = rows.filter((row): row is HoldRow => this.#isOffered(row, now)).sort((a, b) => (a.wake ?? a.updated) - (b.wake ?? b.updated));
        const waiting = rows.filter((row): row is HoldRow => row.kind === "hold" && row.status === "open" && row.wake !== undefined);
        this.#nextWake = waiting.length === 0 ? undefined : Math.min(...waiting.map((row) => row.wake ?? Number.POSITIVE_INFINITY));
        this.#dueMaybe = due.length > 0;
        return due;
      })
      .catch((error: unknown) => {
        if (!this.#host.keyMissing(error)) {
          this.#host.failed(error);
        }
        return [];
      });
  }

  /** Whether a turn may take `row` now: a hold it may be handed (`offerable`) that no failed turn gave back since (`#givenBack`). */
  #isOffered(row: LedgerRow, now: number): row is HoldRow {
    return offerable(row, now) && !this.#givenBack.has(row.id);
  }

  /** The holds failed turns gave back may be taken again, and the object is asked to wake for them. */
  #offerAgain(): void {
    if (this.#givenBack.size > 0) {
      this.#givenBack.clear();
      this.wake();
    }
  }

  /** Stamps holds as woken (or not): each is read again first, so a hold erased since is not brought back. The ids that were still there. */
  #stamp(ids: readonly string[], at: number | undefined): Promise<readonly string[]> {
    return this.#host
      .serialize(async () => {
        const { store } = this.#host;
        const now = this.#host.now();
        const done: string[] = [];
        for (const id of ids) {
          const row = await store.get(id);
          if (row?.kind !== "hold" || (at === undefined) === (row.woke === undefined)) {
            continue;
          }
          const { woke: _gone, ...rest } = row;
          await store.put(at === undefined ? rest : { ...row, woke: at }, now);
          if (at === undefined) {
            this.#givenBack.add(id);
          }
          done.push(id);
        }
        this.#dueMaybe = true;
        return done;
      })
      .catch((error: unknown) => {
        if (!this.#host.keyMissing(error)) {
          this.#host.failed(error);
        }
        return [];
      });
  }

  /** A task the turn `turnId` started, so the floor under asks knows what the turn carried out. */
  turnStartedLane(turnId: string, runId: string): void {
    if (this.#host.enabled()) {
      this.#turnOf(turnId).lanes.push(runId);
    }
  }

  /**
   * A message turn ended. When it started tasks and filed no ask for them, the person's words become one ask, linked to those tasks: a task never exists
   * with nothing asked behind it. A turn that filed asks keeps its own.
   */
  settled(turn: {
    readonly turnId: string;
    readonly seqs: readonly number[];
    readonly said: string;
    readonly thread?: string | undefined;
    /** The tasks whose question the turn took and whose reply was spoken: their question rows are marked as put to the person (`QuestionRow.askedAt`). */
    readonly asked?: readonly string[] | undefined;
    /** Lab: a session ask of the turn that no word matched is tied to the one session the turn's own messages adopted (`#matchLoneSession`). */
    readonly loneSession?: true | undefined;
    /** Lab: question asks the plan filed open; closed answered once the turn has spoken, if still open. */
    readonly answeredAsks?: readonly string[] | undefined;
    /** Its reply was spoken: turns go through again, so a hold a failed one gave back is offered once more. */
    readonly spoken?: boolean;
  }): Promise<void> {
    if (turn.spoken === true) {
      this.#offerAgain();
    }
    if (turn.answeredAsks !== undefined && turn.answeredAsks.length > 0) {
      this.#closeAnswered(turn.answeredAsks, turn.thread);
    }
    const marked = this.#asked(turn);
    const state = this.#turns.get(turn.turnId);
    this.#turns.delete(turn.turnId);
    if (state !== undefined && state.touched.length > 0) {
      void this.#matchSessions(state.touched, turn.thread, turn.loneSession === true ? turn.seqs : undefined);
    }
    return marked.then(() => this.#floor(turn, state));
  }

  /** Closes the question asks `ids` as answered when they are still open and carry no task: queued behind the writes before it. */
  #closeAnswered(ids: readonly string[], thread: string | undefined): void {
    this.#write(async () => {
      const now = this.#host.now();
      for (const id of ids) {
        const row = await this.#rowIn(id, thread);
        if (row?.kind === "ask" && isOpenRow(row) && row.lanes.length === 0) {
          await this.#host.store.put({ ...row, status: "answered", closedAt: now, updated: now }, now);
        }
      }
    }, thread);
  }

  /** The coding sessions the asks of a turn name are adopted and tied to them (rule 241). Never fails the turn; the model can still name a session itself. */
  async #matchSessions(askIds: readonly string[], thread: string | undefined, loneSeqs?: readonly number[]): Promise<void> {
    const match = this.#host.remoteLanes?.match;
    if (match === undefined || !this.#host.enabled()) {
      return;
    }
    try {
      const { asks, linked } = await this.#host.serialize(async () => {
        const rows = await Promise.all(askIds.map((id) => this.#rowIn(id, thread)));
        const open = rows.filter((row): row is AskRow => row?.kind === "ask" && isOpenRow(row));
        const lanes = await Promise.all(open.flatMap((ask) => ask.lanes).map((id) => this.#rowIn(id, thread)));
        return { asks: open, linked: lanes.filter((row): row is LaneRow => row?.kind === "lane") };
      });
      if (asks.length === 0) {
        return;
      }
      const pairs = await match(asks, linked, thread);
      if (pairs.length === 0 && loneSeqs === undefined) {
        return;
      }
      await this.#host.serialize(async () => {
        const now = this.#host.now();
        for (const { ask, lane } of pairs) {
          await this.#link(lane, ask, now, thread);
        }
        if (loneSeqs !== undefined) {
          await this.#matchLoneSession(askIds, loneSeqs, now, thread);
        }
      });
    } catch (error) {
      if (!this.#host.keyMissing(error)) {
        this.#host.failed(error);
      }
    }
  }

  /**
   * Lab: a folder's words are not always in the ask ("start one in that folder"), so no word matches. When exactly one open ask of the turn is still tied to no lane, and exactly one open
   * coding-session lane of the chat carries all the turn's messages (`remote-commands.ts` adopts a session with the messages of the turn that touched it) and is tied to no ask, the two are
   * one: the ask-to-lane mapping a status answer stands on. Two of either, or none, tie nothing.
   */
  async #matchLoneSession(askIds: readonly string[], seqs: readonly number[], now: number, thread: string | undefined): Promise<void> {
    if (seqs.length === 0) {
      return;
    }
    const rows = await Promise.all(askIds.map((id) => this.#rowIn(id, thread)));
    const bare = rows.filter((row): row is AskRow => row?.kind === "ask" && isOpenRow(row) && row.lanes.length === 0);
    if (bare.length !== 1) {
      return;
    }
    const lanes = (await this.#inChat(0, thread)).filter(
      (row): row is LaneRow =>
        row.kind === "lane" &&
        row.thread === thread &&
        row.remote !== undefined &&
        isOpenRow(row) &&
        row.asks.length === 0 &&
        seqs.every((seq) => row.seqs?.includes(seq) === true),
    );
    const [ask] = bare;
    const [lane] = lanes;
    if (lanes.length === 1 && ask !== undefined && lane !== undefined) {
      await this.#link(lane.id, ask.id, now, thread);
    }
  }

  /** Ties the lane `laneId` and the ask `askId` to each other, if both are still there. */
  async #link(laneId: string, askId: string, now: number, thread: string | undefined): Promise<void> {
    const { store } = this.#host;
    const [lane, ask] = await Promise.all([this.#rowIn(laneId, thread), this.#rowIn(askId, thread)]);
    if (lane?.kind !== "lane" || ask?.kind !== "ask") {
      return;
    }
    if (!ask.lanes.includes(laneId)) {
      await store.put({ ...ask, lanes: [...ask.lanes, laneId].slice(-MAX_ROW_LINKS), updated: now }, now);
    }
    if (!lane.asks.includes(askId)) {
      await store.put({ ...lane, asks: [...lane.asks, askId].slice(-MAX_ROW_LINKS), updated: now }, now);
    }
  }

  /**
   * The questions a spoken reply carried are marked as put to the person, once: the board then tells every later turn not to raise them again unless the
   * person does. Only the open rows of the turn's own chat and only those not yet marked; a row already marked keeps its first time.
   */
  #asked(turn: { readonly asked?: readonly string[] | undefined; readonly thread?: string | undefined }): Promise<void> {
    const tasks = turn.asked ?? [];
    if (tasks.length === 0 || !this.#host.enabled()) {
      return Promise.resolve();
    }
    return this.#host
      .serialize(async () => {
        const { store } = this.#host;
        const now = this.#host.now();
        for (const row of await store.open()) {
          if (row.kind === "question" && row.askedAt === undefined && tasks.includes(row.task) && row.thread === turn.thread) {
            await store.put({ ...row, askedAt: now, updated: now }, now);
          }
        }
      })
      .catch((error: unknown) => this.#host.failed(error));
  }

  #floor(
    turn: { readonly turnId: string; readonly seqs: readonly number[]; readonly said: string; readonly thread?: string | undefined },
    state: { lanes: string[]; asks: number; gen: number; touched: string[] } | undefined,
  ): Promise<void> {
    if (state === undefined || state.lanes.length === 0 || state.asks > 0 || turn.said.trim() === "" || turn.seqs.length === 0) {
      return Promise.resolve();
    }
    // Words of a message deleted, or of a thread erased, since the turn began are not copied into a row.
    if (turn.seqs.some((seq) => this.#erasedSeqs.has(seq)) || this.#erasedSince(turn.thread, state.gen)) {
      return Promise.resolve();
    }
    return this.#host.serialize(() => this.#floorAsk(state.lanes, turn)).catch((error: unknown) => this.#host.failed(error));
  }

  async #floorAsk(
    lanes: readonly string[],
    turn: { readonly seqs: readonly number[]; readonly said: string; readonly thread?: string | undefined },
  ): Promise<void> {
    const { store } = this.#host;
    const now = this.#host.now();
    // Tasks that already carry an ask (filed by `sylo ledger lane` after the turn's own filing) are left to it.
    const bare: string[] = [];
    for (const id of lanes) {
      const lane = await store.get(id);
      if (lane?.kind === "lane" && lane.asks.length === 0) {
        bare.push(id);
      }
    }
    if (bare.length === 0) {
      return;
    }
    const carried = bare.slice(0, MAX_ROW_LINKS);
    const id = await store.nextId("ask");
    const seq = Math.min(...turn.seqs);
    const ask: AskRow = {
      kind: "ask",
      id,
      words: cut(turn.said, MAX_ASK_WORDS),
      status: "open",
      seq,
      ...seqsOf(turn.seqs),
      ...(turn.thread === undefined ? {} : { thread: turn.thread }),
      lanes: carried,
      again: 0,
      auto: true,
      at: now,
      updated: now,
    };
    await store.put(ask, now);
    for (const laneId of carried) {
      const lane = await store.get(laneId);
      if (lane?.kind === "lane") {
        await store.put({ ...lane, asks: [...lane.asks, id], updated: now }, now);
      }
    }
  }

  // ----- What the model reads.

  /**
   * The board after a message (its header and one line when nothing is open), or undefined when the ledger can't be read now. A task the ledger shows going that has in fact ended is closed first, so a
   * write that found no key, or an eviction between a task's end and its row, never leaves a lane going.
   */
  async digest(thread: string | undefined): Promise<Board | undefined> {
    return this.#host
      .serialize(async () => {
        await this.#flush();
        const open = await this.#reconcile();
        const { here, elsewhere } = await this.#chatRows(40, thread, open);
        const unsaid = new Set(
          await (this.#host.unsaid?.(thread) ?? Promise.resolve([])).catch((error: unknown) => {
            this.#host.failed(error);
            return [];
          }),
        );
        const board = ledgerDigest(
          here.map((row) => unsaidAsk(row, unsaid)),
          this.#host.now(),
          undefined,
          this.#titles(here, thread),
        );
        // What other chats hold is a number and nothing else: no id, no title, no word of theirs.
        const others = elsewhere.filter(isOpenRow).length;
        if (others > 0) {
          return { text: `${board.text}\n${otherChatsLine(others)}` };
        }
        return { text: await this.#withToday(board.text, thread, open) };
      })
      .catch((error: unknown) => {
        this.#host.failed(error);
        return undefined;
      });
  }

  /**
   * The `<tasks>` block of the intake call (`taskList`): this chat's own tasks that are going or waiting, with each one's title and brief. Rows come through `#chatRows` and are cut to
   * `thread` alone, so a chat never reads another's. Undefined when none is going or the ledger can't be read now.
   */
  async tasks(thread: string | undefined): Promise<string | undefined> {
    return this.#host
      .serialize(async () => {
        await this.#flush();
        const open = await this.#reconcile();
        const { here } = await this.#chatRows(0, thread, open);
        const lanes = here.filter((row) => row.thread === thread && row.kind === "lane");
        const details = new Map<string, TaskDetail>();
        for (const lane of lanes) {
          const origin = await this.#host.runOf(lane.id);
          if (origin !== undefined) {
            details.set(lane.id, { brief: origin.brief, page: origin.page, progress: origin.progress, touches: origin.touches });
          }
        }
        return taskList(lanes, this.#host.now(), details);
      })
      .catch((error: unknown) => {
        this.#host.failed(error);
        return undefined;
      });
  }

  /**
   * The latest steps of a going task of this chat, as text, for the start door's second read when its first could not tell (`StartGuard`): only a task of this chat's own rows,
   * never a coding session's, and none marked outside, whose steps may hold words from a page. Undefined for any other id. Bounded by the host (`RunOrigin.tail`).
   */
  async tail(thread: string | undefined, id: string): Promise<string | undefined> {
    return this.#host
      .serialize(async () => {
        const { here } = await this.#chatRows(0, thread, await this.#reconcile());
        const lane = here.find((row) => row.kind === "lane" && row.id === id && row.thread === thread);
        if (lane?.kind !== "lane" || lane.remote !== undefined || lane.outside === true || (lane.status !== "going" && lane.status !== "waiting")) {
          return undefined;
        }
        return (await this.#host.runOf(id, true))?.tail;
      })
      .catch((error: unknown) => {
        this.#host.failed(error);
        return undefined;
      });
  }

  /**
   * The main chat's board of a mode that coordinates its chats, with one line of the side chats that had work today (their titles and how long ago, never a word from inside
   * one) and one of the reminders due today. Each line is added only while the board stays inside `DIGEST_TOKENS`, so it is cut before any other line is.
   */
  async #withToday(text: string, thread: string | undefined, open: readonly LedgerRow[]): Promise<string> {
    if (!this.#sees(thread)) {
      return text;
    }
    let out = text;
    for (const line of [await this.#sideChatsToday(open), this.#remindersLine()]) {
      if (line === undefined) {
        continue;
      }
      if (estimateTokens(`${out}\n${line}`) > DIGEST_TOKENS) {
        break;
      }
      out = `${out}\n${line}`;
    }
    return out;
  }

  /** The line of the side chats (at most four) that had a row open or closed in the last day: the title the person gave and how long ago, and no word from inside. */
  async #sideChatsToday(rows: readonly LedgerRow[]): Promise<string | undefined> {
    const at = this.#host.now();
    const active: { title: string; at: number }[] = [];
    // The open rows are read once and only each chat's newest closed row after: every row is unsealed to be read, and an account with hundreds of side chats
    // that read them all for each one spent the object's whole CPU limit on one board, so its turns never began.
    const openAt = new Map<string, number>();
    for (const row of rows) {
      if (row.thread !== undefined) {
        openAt.set(row.thread, Math.max(openAt.get(row.thread) ?? 0, row.updated));
      }
    }
    for (const side of this.#scanned(openAt)) {
      const title = this.#host.chatTitle?.(side)?.trim();
      const last = title === undefined || title === "" ? 0 : await this.#lastRowOf(side, openAt.get(side) ?? 0);
      if (title !== undefined && title !== "" && at - last < TODAY_MS) {
        active.push({ title: cut(title, 40).replaceAll('"', "'").trim(), at: last });
      }
    }
    const named = active.sort((a, b) => b.at - a.at).slice(0, TODAY_CHATS);
    return named.length === 0 ? undefined : `side chats today: ${named.map((each) => `${each.title} (${agoWords(at - each.at)})`).join(", ")}`;
  }

  /**
   * The side chats worth one closed-row read: every one with an open row, and the `SIDE_SCAN` changed most recently. Each read unseals a row, and an account
   * with hundreds of side chats that read one per chat for every board spent the object's CPU limit, so the count is a constant, never the number of chats.
   */
  #scanned(openAt: ReadonlyMap<string, number>): readonly string[] {
    const all = this.#host.sideThreads?.() ?? [];
    this.#closedRead = new Set(all.slice(-SIDE_SCAN));
    return [...new Set([...all.filter((thread) => openAt.has(thread)), ...this.#closedRead])];
  }

  /** The side chats of the current scan whose closed rows may be read (`#scanned`); the others are dated by their open rows alone. */
  #closedRead: ReadonlySet<string> = new Set();

  /** When the side chat `thread` last had a row written, open (`openAt`) or, for a chat of the scan's closed reads, closed; 0 when it has none. */
  async #lastRowOf(thread: string, openAt: number): Promise<number> {
    if (!this.#closedRead.has(thread)) {
      // past the most recent SIDE_SCAN chats an open row dates the chat: reading its closed rows too is the per-chat read the bound exists to avoid
      return openAt;
    }
    const [newest] = await this.#host.store.closed(1, thread);
    return Math.max(openAt, newest?.updated ?? 0);
  }

  #remindersLine(): string | undefined {
    const due = this.#host.remindersToday?.() ?? 0;
    return due > 0 ? `reminders due today: ${due}` : undefined;
  }

  /**
   * The one place a reader's rows are chosen (client protocol rule 1033): a row belongs to the chat it was filed in (`thread`, none for the main chat), and
   * a chat reads only its own. Every read the desk does for a turn, a task or the board comes through `#chatRows`, `#inChat` or `#rowIn`; the rows of the
   * other chats come back apart so that only their number can be shown. Fails closed: a row of another chat is never in `here`.
   */
  async #chatRows(
    closed: number,
    thread: string | undefined,
    read?: readonly LedgerRow[],
  ): Promise<{ readonly here: readonly LedgerRow[]; readonly elsewhere: readonly LedgerRow[] }> {
    const { store } = this.#host;
    if (this.#sees(thread)) {
      // A main chat that coordinates reads the open rows of every chat, each tagged with its chat on the board; its closed rows are the main chat's own.
      return { here: [...(read ?? (await store.open())), ...(await store.closed(closed, thread))], elsewhere: [] };
    }
    // The store cuts the closed rows to this chat's before it returns them (`closed(limit, thread)`): the account's other closed rows are never read, and the
    // only use of what is elsewhere is the number of its open rows.
    const open = read ?? (await store.open());
    return {
      here: [...open.filter((row) => row.thread === thread), ...(await store.closed(closed, thread))],
      elsewhere: open.filter((row) => row.thread !== thread),
    };
  }

  async #inChat(closed: number, thread: string | undefined): Promise<readonly LedgerRow[]> {
    return (await this.#chatRows(closed, thread)).here;
  }

  /** Whether a turn answering in `thread` reads every chat's rows: the main chat's, in a mode that coordinates its chats (`seesSideChats`, the one predicate). */
  #sees(thread: string | undefined): boolean {
    return seesSideChats(this.#host.coordinates?.() === true, thread);
  }

  /** The titles of the side chats whose rows are in `rows`, for the board's tags; none unless this reader sees across chats. */
  #titles(rows: readonly LedgerRow[], thread: string | undefined): ReadonlyMap<string, string> | undefined {
    if (!this.#sees(thread)) {
      return undefined;
    }
    const titles = new Map<string, string>();
    for (const row of rows) {
      const title = row.thread === undefined ? undefined : this.#host.chatTitle?.(row.thread);
      if (row.thread !== undefined && title !== undefined) {
        titles.set(row.thread, title);
      }
    }
    return titles;
  }

  /** The row `id` when it is one of `thread`'s, or any chat's for a main chat that coordinates; a row of another chat answers as a row that is not there. */
  async #rowIn(id: string, thread: string | undefined): Promise<LedgerRow | undefined> {
    const row = await this.#host.store.get(id);
    return row !== undefined && (row.thread === thread || this.#sees(thread)) ? row : undefined;
  }

  /** Returns the open rows as they stand after its writes, so a caller reads the ledger's open rows once, not once per helper. */
  async #reconcile(): Promise<readonly LedgerRow[]> {
    const { store } = this.#host;
    const liveIds = this.#host.live();
    const live = new Set(liveIds);
    // A task that is live and has no row (its start was dropped: the ledger was full, or the kept writes overflowed) gets one now, marked, since nothing says
    // its start was clean. A full ledger leaves it out for now; it never takes the board away.
    for (const runId of liveIds) {
      if (!this.#startIsOnItsWay(runId) && (await store.get(runId)) === undefined) {
        await this.#backfill(runId);
      }
    }
    const first = await store.open();
    let wrote = false;
    for (const row of first) {
      // A coding session on a computer is no background run: it is never live here, and `RemoteLanes` closes it by its own rules (an offline computer closes nothing).
      if (row.kind !== "lane" || row.remote !== undefined || live.has(row.id)) {
        continue;
      }
      const ended = await this.#host.ended(row.id);
      // A task that is neither live nor kept ended while this object was away: stopped is the honest word.
      await this.#ended(row.id, ended ?? { outcome: "stopped", at: this.#host.now() });
      wrote = true;
    }
    // A write above can change which asks are open, so the remote pass reads again only then.
    const settled = wrote ? await store.open() : first;
    return (await this.#reconcileRemote(settled)) ? await store.open() : settled;
  }

  /** The coding session lanes change by their own rules (idle for days, a computer away for weeks, a run lost track of), never as a task's do. */
  async #reconcileRemote(open: readonly LedgerRow[]): Promise<boolean> {
    const keeper = this.#host.remoteLanes;
    if (keeper === undefined) {
      return false;
    }
    const { store } = this.#host;
    const lanes = open.filter((row): row is LaneRow => row.kind === "lane" && row.remote !== undefined);
    if (lanes.length === 0) {
      return false;
    }
    let wrote = false;
    const now = this.#host.now();
    const asks = new Set(open.filter((row) => row.kind === "ask").map((row) => row.id));
    for (const next of keeper.reconcile(lanes, asks, now)) {
      await store.put(next, now);
      wrote = true;
      if (next.status === "done") {
        await this.#dueHoldsAfter(next.id, now);
      }
    }
    return wrote;
  }

  // ----- Coding sessions on the person's computers (rule 241): lanes the edge's `RemoteLanes` writes and keeps.

  /** The next id of a coding session lane (`c1`, `c2`, ...). */
  nextCodingId(): Promise<string> {
    return this.#host.store.nextId("coding");
  }

  /** Writes a new coding session lane on the ledger's line (a full ledger refuses it, and nothing else is lost). */
  putRemoteLane(lane: LaneRow): void {
    if (!this.#host.enabled()) {
      return;
    }
    this.#write(async () => {
      try {
        await this.#host.store.put(lane, this.#host.now());
      } catch (error) {
        if (!(error instanceof LedgerRefused)) {
          throw error;
        }
      }
    }, lane.thread);
  }

  /**
   * Changes the coding session lane `id` of `thread` on the ledger's line: `change` is given the row as it stands and returns the row to keep (with its own `updated`: only a real
   * change moves it), or undefined to leave it. A hold waiting on the lane (`--after`) falls due when the lane ends well or a turn ends with the session (working, then ended); a
   * turn that leaves it idle is `settleRemoteLane`'s, once it has stayed idle. `changed` is told of every change that was kept, with the row before and after and whether a hold
   * fell due, so the wake for the finished turn is only the hold's own when there is one. A row that is not a coding session lane, or is another chat's, is left alone.
   */
  changeRemoteLane(
    id: string,
    thread: string | undefined,
    change: (lane: LaneRow) => LaneRow | undefined,
    changed?: (before: LaneRow, after: LaneRow, holdDue: boolean) => void,
  ): void {
    if (!this.#host.enabled()) {
      return;
    }
    this.#write(async () => {
      const held = await this.#rowIn(id, thread);
      if (held?.kind !== "lane" || held.remote === undefined) {
        return;
      }
      const next = change(held);
      if (next === undefined) {
        return;
      }
      const now = this.#host.now();
      await this.#host.store.put(next, now);
      const endedTurn = held.remote.state === "working" && next.remote?.state === "ended";
      const ended = isOpenRow(held) && next.status === "done";
      const holdDue = endedTurn || ended ? await this.#dueHoldsAfter(id, now) : false;
      changed?.(held, next, holdDue);
    }, thread);
  }

  /**
   * A coding session lane that finished a turn and has stayed idle since: a hold waiting on it falls due now. `settled` is told the lane, or undefined when it is not idle
   * now (it ended, or is gone), and whether a hold fell due.
   */
  settleRemoteLane(id: string, thread: string | undefined, settled: (lane: LaneRow | undefined, holdDue: boolean) => void): void {
    if (!this.#host.enabled()) {
      return;
    }
    this.#write(async () => {
      const held = await this.#rowIn(id, thread);
      const lane = held?.kind === "lane" && held.remote?.state === "idle" && isOpenRow(held) ? held : undefined;
      settled(lane, lane === undefined ? false : await this.#dueHoldsAfter(id, this.#host.now()));
    }, thread);
  }

  /** The coding session lane `id` of `thread` as it stands (after the writes before it), or undefined: another chat's lane answers as one that is not there. */
  async remoteLaneIn(id: string, thread: string | undefined): Promise<LaneRow | undefined> {
    return this.#serial(async () => {
      const row = await this.#rowIn(id, thread);
      return row?.kind === "lane" && row.remote !== undefined ? row : undefined;
    });
  }

  /** Every open coding session lane of the chat `thread` (all chats when `thread` is `"all"`), after the writes before it. */
  async openRemoteLanes(thread: string | undefined | "all"): Promise<readonly LaneRow[]> {
    return this.#serial(async () =>
      (await this.#host.store.open()).filter(
        (row): row is LaneRow => row.kind === "lane" && row.remote !== undefined && (thread === "all" || row.thread === thread),
      ),
    );
  }

  /** Waits for the writes queued so far. */
  async settleWrites(): Promise<void> {
    await this.#serial(async () => undefined).catch(() => undefined);
  }

  /** Deletes the coding session lanes `ids` (a computer was forgotten) and the links the asks hold to them. */
  async removeRemoteLanes(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const gone = new Set(ids);
    await this.#serial(async () => {
      const { store } = this.#host;
      const now = this.#host.now();
      for (const row of await store.open()) {
        if (row.kind === "ask" && row.lanes.some((lane) => gone.has(lane))) {
          await store.put({ ...row, lanes: row.lanes.filter((lane) => !gone.has(lane)), updated: now }, now);
        }
      }
      for (const id of ids) {
        const row = await store.get(id);
        if (row?.kind === "lane" && row.remote !== undefined) {
          await store.remove([id]);
        }
      }
    }).catch((error: unknown) => this.#host.failed(error));
  }

  /** Whether a start write of the task is still to run: queued behind the ledger's line, or kept for a key. Read off the queues themselves, so it can't drift from them. */
  #startIsOnItsWay(runId: string): boolean {
    if ((this.#queuedStarts.get(runId) ?? 0) > 0) {
      return true;
    }
    for (const held of this.#pending.values()) {
      if (held.start === runId) {
        return true;
      }
    }
    return false;
  }

  /** The lane of a live task the ledger has no row for: its title (as the run store keeps it), marked; none for an import's or a call's run, or one the store doesn't know. */
  async #backfill(runId: string): Promise<void> {
    const run = await this.#host.runOf(runId);
    if (run === undefined || isApartRun(run) || run.title === undefined) {
      return;
    }
    if (run.thread !== undefined && this.#erasedSince(run.thread, 0)) {
      return;
    }
    const at = run.startedAt ?? this.#host.now();
    const lane: LaneRow = {
      kind: "lane",
      id: runId,
      title: cut(run.title, MAX_LANE_TITLE),
      status: "going",
      files: [],
      asks: [],
      ...(run.thread === undefined ? {} : { thread: run.thread }),
      at,
      updated: this.#host.now(),
      outside: true,
    };
    try {
      await this.#host.store.put(lane, at);
    } catch (error) {
      if (!(error instanceof LedgerRefused)) {
        throw error;
      }
    }
  }

  /**
   * Tries the kept writes in the order they were kept. It stops, quietly, at the first that still finds no key (so a later one never runs ahead of an earlier
   * one). A kept write that now fails for any other reason is final: it is reported once and dropped, and the writes behind it go on, so one write that is
   * refused for good never holds up the rest.
   */
  async #flush(): Promise<void> {
    for (const [id, held] of [...this.#pending]) {
      try {
        await held.write();
      } catch (error) {
        if (this.#host.keyMissing(error)) {
          return;
        }
        this.#drop(id, held);
        this.#host.failed(error);
        continue;
      }
      // Gone once done, unless a newer write of the row was kept meanwhile.
      this.#drop(id, held);
    }
  }

  #drop(id: number, held: Held): void {
    if (this.#pending.get(id) === held) {
      this.#pending.delete(id);
    }
  }

  /**
   * Keeps a write behind the others. The queue is bounded: past `MOST_KEPT` the kept writes are dropped, as an eviction drops them, and `#reconcile` and
   * `#ended` repair the lanes from the run store as they do after one. Said once.
   */
  #keep(id: number, held: Held): void {
    this.#pending.set(id, held);
    if (this.#pending.size > MOST_KEPT) {
      this.#pending.clear();
      this.#host.failed(new Error("work ledger: too many writes waited for a key; dropped"));
    }
  }

  /** Tries the writes a missing key held up. */
  keysCame(): void {
    // Holds that wait for a time are counted again, and the alarm set, now that they can be read; one a failed turn gave back is tried again, as a device came.
    this.#givenBack.clear();
    this.wake();
    if (this.#pending.size > 0) {
      void this.#host.serialize(() => this.#flush()).catch((error: unknown) => this.#host.failed(error));
    }
  }

  // ----- Erasure (the client protocol, rule 1035). A failure is the caller's to see: the erasure is then tried again, never taken as done.

  /**
   * Every row of `thread` goes, and a write of it still waiting for a key never brings its words back: the thread is marked erased, and every write of it
   * that was queued or kept before the mark checks it when it runs (`#write`). `sylo ledger clear` has no thread to mark, so it drops what waits (`clear`).
   */
  eraseThread(thread: string): Promise<number> {
    this.#erasures += 1;
    this.#erasedThreads.set(thread, this.#erasures);
    return this.#erased(() => this.#host.store.eraseThread(thread, this.#host.said));
  }

  /** The asks of message `seq` go, and no row copies its words after this. */
  eraseMessage(seq: number): Promise<number> {
    this.#erasedSeqs.add(seq);
    return this.#erased(() => this.#host.store.eraseMessage(seq, this.#host.said));
  }

  /**
   * An erasure, queued with the writes. The host retracts what kept boards say of it once it has ended, when it touched a row or failed (a failed one may
   * have touched some): one that touched none changes nothing a board could have said, so it costs no turn its replayed boards. A turn's board is built
   * under the epoch read as the turn starts, so one built while the erasure ran is older than this retraction.
   */
  async #erased(erase: () => Promise<number>): Promise<number> {
    return this.#retracting(() => this.#host.serialize(erase));
  }

  async #retracting(erase: () => Promise<number>): Promise<number> {
    try {
      const touched = await erase();
      if (touched > 0) {
        this.#host.retracted();
      }
      return touched;
    } catch (error) {
      this.#host.retracted();
      throw error;
    }
  }

  /**
   * Whether a turn that has read `seqs`, and was shown the stretch `seen`, in `thread` (since `gen` erasures) may still write words: not once a message it
   * read or was shown was deleted, or its thread erased.
   */
  #erasedFor(seqs: readonly number[], seen: Range | undefined, thread: string | undefined, gen: number): boolean {
    const shown = seen !== undefined && [...this.#erasedSeqs].some((seq) => seen.from <= seq && seq <= seen.to);
    return seqs.some((seq) => this.#erasedSeqs.has(seq)) || shown || this.#erasedSince(thread, gen);
  }

  /**
   * Refuses the writing of the person's words by a turn that read none of their messages (nothing could name the words, so no deletion could find them)
   * and by one whose messages are gone; every writer of words goes through it, `writing` saying whether this call writes any.
   */
  #mayWrite(turn: TurnLedger, writing = true): void {
    if (!writing) {
      return;
    }
    const seqs = turn.seqs();
    if (seqs.length === 0) {
      throw notAllowed("This turn read none of their messages, so nothing is filed from it. File it when they say it.");
    }
    if (this.#erasedFor(seqs, turn.seen(), turn.thread(), this.#turnOf(turn.turnId).gen)) {
      throw notAllowed("A message this turn read was deleted, so nothing is filed from it.");
    }
  }

  /**
   * What a row a turn writes names of where its words come from: the messages the turn was given and took, the messages of the rows it builds on (they
   * copy the words of those rows, so deleting a message those came from takes the copy too), and the stretch of the chat it was shown, with that of the
   * rows it builds on. `built` are the rows the write links or cites.
   */
  #provenance(turn: TurnLedger, built: Built): Provenance {
    const rows = [...built.linked, ...built.cited].filter((row): row is LedgerRow => row !== undefined);
    const seen = mergeSeen(turn.seen(), ...rows.map(seenOf));
    return { ...seqsOf([...turn.seqs(), ...rows.flatMap((row) => messagesOf(row))]), ...seenOpt(seen) };
  }

  /** The outcome a close writes, with what it names (the `--from` rows `cited`), or nothing when it writes none. */
  #outcomeOf(
    turn: TurnLedger,
    outcome: string | undefined,
    cited: readonly LedgerRow[],
  ): { readonly outcome?: string; readonly outcomeSeqs?: number[]; readonly outcomeSeen?: Seen } {
    if (outcome === undefined) {
      return {};
    }
    return { outcome: cut(outcome, MAX_OUTCOME), ...this.#outcomeProvenance(this.#provenance(turn, { linked: [], cited })) };
  }

  /** What an outcome the turn writes names, as the row keeps it apart from the words of the row. */
  #outcomeProvenance(provenance: Provenance): { readonly outcomeSeqs: number[]; readonly outcomeSeen?: Seen } {
    return { outcomeSeqs: provenance.seqs, ...(provenance.seen === undefined ? {} : { outcomeSeen: provenance.seen }) };
  }

  /** The rows a write cites with `--from`: each must be there, and each is one the write builds on. */
  async #cited(ids: readonly string[] | undefined, thread: string | undefined): Promise<LedgerRow[]> {
    const rows: LedgerRow[] = [];
    for (const id of new Set(ids ?? [])) {
      const row = await this.#rowIn(id, thread);
      if (row === undefined) {
        throw missing(`No row ${id} in this chat's ledger.`, "Name with --from the rows whose words you build on; sylo ledger show lists the ids.");
      }
      rows.push(row);
    }
    return rows;
  }

  /** The turn's record here, made when the desk first hears of the turn: with the erasure count then, so a write of the turn knows if its thread was erased since. */
  #turnOf(turnId: string): { lanes: string[]; asks: number; gen: number; touched: string[] } {
    const held = this.#turns.get(turnId) ?? { lanes: [], asks: 0, gen: this.#erasures, touched: [] };
    this.#turns.set(turnId, held);
    return held;
  }

  #erasedSince(thread: string | undefined, gen: number): boolean {
    return thread !== undefined && (this.#erasedThreads.get(thread) ?? 0) > gen;
  }

  // ----- The commands.

  /** A command's run on the ledger's line, its refusals as the command's errors. */
  #serial<T>(task: () => Promise<T>): Promise<T> {
    // On the same line as the kept writes, and behind them: a command never runs ahead of a write that waits for the key.
    return this.#host
      .serialize(async () => {
        await this.#flush();
        return task();
      })
      .catch((error: unknown) => Promise.reject(this.#asCommandError(error)));
  }

  /** The conversation's way to the ledger: reads and writes. */
  forTurn(turn: TurnLedger): WorkLedger {
    const serial = <T>(task: () => Promise<T>): Promise<T> => this.#serial(task);
    return {
      show: (query) => serial(() => this.#show(query, turn.thread())),
      ask: (input) => serial(() => this.#ask(turn, input)),
      close: (input) => serial(() => this.#close(turn, input)),
      again: ({ id, add, from }) => serial(() => this.#again(turn, id, add, from)),
      hold: (input) => serial(() => this.#hold(turn, input)),
      lane: (input) => serial(() => this.#lane(turn, input)),
      noteOf: (id) =>
        serial(async () => {
          const row = await this.#rowIn(id, turn.thread());
          return row?.kind === "lane" ? row.note : undefined;
        }),
      clear: () =>
        serial(async () => {
          if (turn.outside()) {
            throw notAllowed(
              "The ledger is cleared only from their own words. This turn has read outside words, so ask them to say it in their message first.",
            );
          }
          this.#pending.clear();
          // Already on the ledger's line, so it asks the store itself, as `#erased` does for the erasures that come from outside.
          const n = await this.#retracting(() => this.#host.store.clear());
          return n === 0 ? "The ledger was empty." : `Cleared ${n} rows from the ledger.`;
        }),
    };
  }

  /** What `sylo ledger show` prints, and whether it prints words that came from outside: the command then marks the reader (`ctx.outsideRead`, as `schedule list` does). */
  async #show(query: Parameters<WorkLedger["show"]>[0], thread: string | undefined): Promise<Shown> {
    await this.#reconcile();
    const now = this.#host.now();
    if (query.id !== undefined) {
      return renderLedger(await this.#withLinked(query.id, thread), now, query);
    }
    // A search reads the whole shelf of the chat (up to the most it keeps), so an old ask is found as exactly as a new one.
    return renderLedger(await this.#inChat(query.find === undefined ? CLOSED_READ : MAX_CLOSED_ROWS, thread), now, query);
  }

  /**
   * What `show --id` prints from: the row `id` of `thread` (exact, one read, however old), the chat's open rows (a task's open question is among them), and the
   * tasks an ask names (its line says how each stands). A row of another chat answers as a row that is not there.
   */
  async #withLinked(id: string, thread: string | undefined): Promise<readonly LedgerRow[]> {
    const row = await this.#rowIn(id, thread);
    if (row === undefined) {
      return [];
    }
    const linked = await Promise.all((row.kind === "ask" ? row.lanes : []).map((lane) => this.#rowIn(lane, thread)));
    const open = (await this.#host.store.open()).filter((each) => each.thread === thread || this.#sees(thread));
    return [...new Map([...open, row, ...linked.flatMap((each) => each ?? [])].map((each) => [each.id, each] as const)).values()];
  }

  /**
   * Whether words a turn writes are outside words (client protocol rule 1033: the mark follows the words). They are when the turn read outside content (or has
   * words in view that are not the person's: `TurnLedger.outside`), or when they copy or build on a row that holds some (a row `cited` with `--from`: its marked
   * words, or a task's own words, its summary). A link (`--ask`, `--lane`, `--after`) copies no words and carries no mark either way: the person's own hold
   * after a marked task is their own. The only way a turn gets another's words in view is a `show` that prints them, and that marks the turn itself.
   */
  #marked(turn: TurnLedger, built: Built): boolean {
    return turn.outside() || built.cited.some(carriesOutside);
  }

  /**
   * The one way the words of a command reach the store: every row `forTurn` writes from the model's words goes through here, so the mark is on it by
   * construction and a command that forgets it can't exist. `row` is stored marked `outside` when `#marked` says so, and a row once marked stays marked
   * whatever updates it (`...row` carries it). A write that `adds` no words (a bare close, a count) marks nothing: the mark follows the words, and the
   * person's own ask stays theirs when a turn that read a page only closes it.
   */
  async #put(turn: TurnLedger, row: LedgerRow, built: Built, now: number, adds = true): Promise<void> {
    await this.#host.store.put(adds && this.#marked(turn, built) ? { ...row, outside: true as const } : row, now);
  }

  /** What a turn stamps on a row it files: the thread it answers in. */
  #threadOf(turn: TurnLedger): { readonly thread?: string } {
    const thread = turn.thread();
    return thread === undefined ? {} : { thread };
  }

  /** The plan's "done when" for the item it runs, cut to a row's size; none for a turn that has read outside words, whose rows are pointers and not words. */
  #planDone(turn: TurnLedger): string | undefined {
    const line = turn.done?.();
    return line === undefined || turn.outside() ? undefined : cut(line, MAX_ASK_DONE);
  }

  async #ask(
    turn: TurnLedger,
    { say, lane, from }: { readonly say: readonly string[]; readonly lane?: string; readonly from?: readonly string[] },
  ): Promise<string> {
    const { store } = this.#host;
    const now = this.#host.now();
    const seq = turn.seq();
    const state = this.#turnOf(turn.turnId);
    this.#mayWrite(turn);
    const carrier = lane === undefined ? undefined : await this.#rowIn(lane, turn.thread());
    if (lane !== undefined && carrier?.kind !== "lane") {
      throw missing(`No task ${lane}.`, "Use the id sylo task start gave.");
    }
    const built: Built = { linked: [carrier], cited: await this.#cited(from, turn.thread()) };
    const provenance = this.#provenance(turn, built);
    const ids: string[] = [];
    const done = this.#planDone(turn);
    for (const words of say) {
      const id = await store.nextId("ask");
      const ask: AskRow = {
        kind: "ask",
        id,
        words: cut(words, MAX_ASK_WORDS),
        ...(done === undefined ? {} : { done }),
        status: "open",
        ...(seq === undefined ? {} : { seq }),
        ...provenance,
        lanes: lane === undefined ? [] : [lane],
        again: 0,
        at: now,
        updated: now,
        ...this.#threadOf(turn),
      };
      await this.#put(turn, ask, built, now);
      ids.push(id);
    }
    if (carrier?.kind === "lane") {
      await store.put({ ...carrier, asks: [...carrier.asks, ...ids].slice(-MAX_ROW_LINKS), updated: now }, now);
    }
    state.asks += ids.length;
    state.touched.push(...ids);
    return carrier === undefined
      ? `Filed ${ids.join(", ")}. When you start a task for them, tie it to these: sylo ledger lane --id <task> --ask ${ids.join(" --ask ")}. Close each with sylo ledger close when it is answered or finished.`
      : `Filed ${ids.join(", ")}. Close each with sylo ledger close when it is answered or finished.`;
  }

  async #close(
    turn: TurnLedger,
    {
      id,
      status,
      outcome,
      from,
    }: {
      readonly id: string;
      readonly status?: "done" | "answered" | "dropped";
      readonly outcome?: string;
      readonly from?: readonly string[];
    },
  ): Promise<string> {
    const { store } = this.#host;
    const row = await this.#rowIn(id, turn.thread());
    if (row === undefined) {
      throw missing(`No row ${id} in this chat's ledger.`, "sylo ledger show lists the ids.");
    }
    if (row.kind === "lane") {
      throw notAllowed(`${id} is a task: it ends by itself, or stop it with sylo task cancel.`);
    }
    if (!isOpenRow(row)) {
      return `${id} is already ${row.status}.`;
    }
    const now = this.#host.now();
    this.#mayWrite(turn, outcome !== undefined);
    if (row.kind === "hold") {
      const hold: HoldRow = { ...row, status: status === "dropped" ? "dropped" : "done", closedAt: now, updated: now };
      await this.#put(turn, hold, nothingBuiltOn(), now, false);
      return `Closed ${id} as ${hold.status}.`;
    }
    const cited = outcome === undefined ? [] : await this.#cited(from, turn.thread());
    const built: Built = { linked: [], cited };
    const written = this.#outcomeOf(turn, outcome, cited);
    if (row.kind === "question") {
      const answered: QuestionRow = {
        ...row,
        status: status === "dropped" ? "dropped" : "answered",
        closedAt: now,
        updated: now,
        ...written,
      };
      await this.#put(turn, answered, built, now, outcome !== undefined);
      return `Closed ${id} as ${answered.status}. If it was answered, pass the answer on to task ${row.task} with sylo task steer.`;
    }
    const next: AskRow = {
      ...row,
      status: status ?? "done",
      closedAt: now,
      updated: now,
      ...written,
    };
    await this.#put(turn, next, built, now, outcome !== undefined);
    const lanes = await Promise.all(row.lanes.map((each) => store.get(each)));
    const going = lanes.filter((each) => each?.kind === "lane" && isOpenRow(each));
    return going.length > 0
      ? `Closed ${id} as ${next.status}. Its task is still going: stop it with sylo task cancel if they don't want it.`
      : `Closed ${id} as ${next.status}.`;
  }

  async #again(turn: TurnLedger, id: string, add?: string, from?: readonly string[]): Promise<string> {
    const row = await this.#rowIn(id, turn.thread());
    if (row?.kind !== "ask") {
      throw missing(`No ask ${id} in this chat's ledger.`, "sylo ledger show lists the ids.");
    }
    const now = this.#host.now();
    this.#mayWrite(turn, add !== undefined);
    const cited = add === undefined ? [] : await this.#cited(from, turn.thread());
    const built: Built = { linked: [], cited };
    const done = add === undefined ? undefined : this.#planDone(turn);
    const line = add === undefined ? undefined : { say: cut(add, MAX_ASK_ADD), ...(done === undefined ? {} : { done }), ...this.#provenance(turn, built) };
    const added = line === undefined ? row.added : [...(row.added ?? []), line].slice(-MAX_ASK_ADDED);
    await this.#put(
      turn,
      { ...row, again: Math.min(row.again + 1, 999), ...(added === undefined ? {} : { added }), updated: now },
      built,
      now,
      add !== undefined,
    );
    this.#turnOf(turn.turnId).touched.push(id);
    const where =
      row.lanes.length === 0
        ? "It has no task: start one if it needs work."
        : `Its task is ${row.lanes.join(", ")}: pass anything new on with sylo task steer, and start no new one.`;
    return `Noted: ${id} was asked ${row.again + 2} times. ${where}`;
  }

  async #hold(
    turn: TurnLedger,
    {
      until,
      todo,
      after,
      wake,
      ask,
      from,
    }: {
      readonly until: string;
      readonly todo: string;
      readonly after?: string;
      readonly wake?: number;
      readonly ask?: string;
      readonly from?: readonly string[];
    },
  ): Promise<string> {
    if (turn.outside()) {
      throw notAllowed(
        "A hold is set only from their own words. This turn has read outside words, so ask them to say it in their message first, and keep nothing like it meanwhile.",
      );
    }
    this.#mayWrite(turn);
    const { store } = this.#host;
    const now = this.#host.now();
    if (wake !== undefined) {
      await this.#mayWait(after, wake, now);
    }
    const { afterLane, asked } = await this.#holdLinks(turn.thread(), after, ask);
    const built: Built = { linked: [afterLane, asked], cited: await this.#cited(from, turn.thread()) };
    // The words of a hold follow the rows it cites: a row marked outside, or a task's own words, is no more the person's own for a hold that copies it.
    // A link (--after, --ask) copies no words and is no reason, so the answer says to drop --from alone: the trigger stays, and the person may have said it.
    if (this.#marked(turn, built)) {
      throw new CommandError({
        code: "not_allowed",
        message: "A hold is set only from their own words, and a row it cites with --from holds outside words.",
        hint: "If they said it in their own message, set it again without --from (keep --after and --ask); if not, ask them to say it.",
      });
    }
    const provenance = this.#provenance(turn, built);
    const id = await store.nextId("hold");
    const due = afterLane?.kind === "lane" && afterLane.status === "done";
    const hold: HoldRow = {
      kind: "hold",
      id,
      until: cut(until, MAX_HOLD_UNTIL),
      todo: cut(todo, MAX_HOLD_THEN),
      ...provenance,
      ...(after === undefined ? {} : { after }),
      ...(wake === undefined ? {} : { wake }),
      asks: ask === undefined ? [] : [ask],
      status: due ? "due" : "open",
      at: now,
      updated: now,
      ...this.#threadOf(turn),
    };
    await this.#put(turn, hold, built, now);
    if (wake !== undefined) {
      this.#nextWake = Math.min(this.#nextWake ?? wake, wake);
      this.#host.wakeAt?.(this.#nextWake);
    }
    if (due) {
      this.#dueMaybe = true;
      this.#host.wakeAt?.(now);
    }
    if (due) {
      return `Kept ${id}, and it is due now: its task already finished. Do it, then close it.`;
    }
    if (wake === undefined && after === undefined) {
      return `Kept ${id}. Nothing wakes this chat for it: it stays on the board, to do once it has happened.`;
    }
    // Session keys go an hour after the last device does, and a hold over a day late is never offered to a turn (`offerable`).
    const away =
      "With their devices away it waits for one to come back, and over a day late it only stays on the board: say so if they may be away, else only that it is set.";
    return wake === undefined
      ? `Kept ${id}. This chat wakes for it once its task finishes well, with the board as it stands then. ${away}`
      : `Kept ${id}. This chat wakes for it when its time comes, with the board as it stands then. ${away} Do not set it again or put today's status in it.`;
  }

  /** The task a hold waits for and the ask it belongs to, each found in the reader's chat or refused. */
  async #holdLinks(
    thread: string | undefined,
    after: string | undefined,
    ask: string | undefined,
  ): Promise<{ readonly afterLane: LedgerRow | undefined; readonly asked: LedgerRow | undefined }> {
    const afterLane = after === undefined ? undefined : await this.#rowIn(after, thread);
    if (after !== undefined && afterLane?.kind !== "lane") {
      throw missing(`No task ${after}.`, "Use the id sylo task start gave.");
    }
    const asked = ask === undefined ? undefined : await this.#rowIn(ask, thread);
    if (ask !== undefined && asked?.kind !== "ask") {
      throw missing(`No ask ${ask}.`, "sylo ledger show lists the ids.");
    }
    return { afterLane, asked };
  }

  /** A hold that waits for a time: not with a task, not past the farthest or nearer than the nearest, and not more than the most such holds open at once. */
  async #mayWait(after: string | undefined, wake: number, now: number): Promise<void> {
    if (after !== undefined) {
      throw notAllowed("A hold waits for a task or for a time, not both.");
    }
    if (wake < now + MIN_HOLD_WAIT_MS || wake > now + MAX_HOLD_WAIT_MS) {
      throw notAllowed("A hold waits at least a minute and at most 31 days.");
    }
    const timed = (await this.#host.store.open()).filter((row) => row.kind === "hold" && row.wake !== undefined).length;
    if (timed >= MAX_TIMED_HOLDS) {
      throw new LedgerRefused(`There are already ${MAX_TIMED_HOLDS} holds waiting for a time. Close some with sylo ledger close first.`);
    }
  }

  /** The asks `askIds` carried by the task `id`: each must exist, and learns of the task. */
  async #tie(id: string, askIds: readonly string[], now: number, thread: string | undefined): Promise<void> {
    const { store } = this.#host;
    for (const askId of askIds) {
      const held = await this.#rowIn(askId, thread);
      if (held?.kind !== "ask") {
        throw missing(`No ask ${askId}.`, "sylo ledger show lists the ids.");
      }
      if (!held.lanes.includes(id)) {
        await store.put({ ...held, lanes: [...held.lanes, id].slice(-MAX_ROW_LINKS), updated: now }, now);
      }
    }
  }

  async #lane(
    turn: TurnLedger,
    {
      id,
      ask,
      scope,
      repo,
      files,
      note,
      from,
    }: {
      readonly id: string;
      readonly from?: readonly string[];
      readonly ask?: readonly string[];
      readonly note?: string;
      readonly scope?: string;
      readonly repo?: string;
      readonly files?: readonly string[];
    },
  ): Promise<string> {
    const lane = await this.#rowIn(id, turn.thread());
    if (lane?.kind !== "lane") {
      throw missing(`No task ${id} in this chat's ledger.`, "Use the id sylo task start gave.");
    }
    const now = this.#host.now();
    const asks = [...new Set([...lane.asks, ...(ask ?? [])])].slice(-MAX_ROW_LINKS);
    await this.#tie(id, ask ?? [], now, turn.thread());
    const words = scope !== undefined || repo !== undefined || files !== undefined;
    this.#mayWrite(turn, words);
    const linked = await Promise.all((ask ?? []).map((each) => this.#rowIn(each, turn.thread())));
    const built: Built = words ? { linked, cited: await this.#cited(from, turn.thread()) } : nothingBuiltOn();
    const fresh = words ? this.#provenance(turn, built) : undefined;
    // The note is the model's own words and replaces the last; it is no message's words, so it names none and a turn that read outside content may still keep it.
    const { note: kept, ...bare } = lane;
    const written = note === undefined ? kept : cut(note.trim(), MAX_LANE_NOTE);
    const next: LaneRow = { ...bare, ...(written === undefined || written === "" ? {} : { note: written }), asks, updated: now };
    if (fresh === undefined) {
      // No words of the model's about the lane's messages: the links and the note alone, which mark nothing.
      await this.#put(turn, next, built, now, false);
      return `Noted for ${id}.`;
    }
    const { row, dropped } = this.#laneWords(next, lane, fresh, { scope, repo, files });
    // Words given for the lane after outside content was read, or built on such words, stay marked.
    await this.#put(turn, row, built, now);
    return dropped.length === 0
      ? `Noted for ${id}.`
      : `Noted for ${id}. Its earlier ${dropped.join(" and ")} were dropped, so one task never names more of their messages than a row can: say ${dropped.length === 1 ? "it" : "them"} again with sylo ledger lane if still true.`;
  }

  /**
   * `next` with the words of this write, and what they were written from added to what the lane's earlier words came from. A lane names at most `MAX_SEQS`
   * messages: when this write would pass it, the lane's older words (whatever this write does not replace) are dropped with their messages and the lane
   * names this write's alone, so a task that is updated over a long chat is never locked out; dropping words is always safe.
   */
  #laneWords(
    next: LaneRow,
    lane: LaneRow,
    fresh: Provenance,
    given: { readonly scope: string | undefined; readonly repo: string | undefined; readonly files: readonly string[] | undefined },
  ): { readonly row: LaneRow; readonly dropped: string[] } {
    const merged = [...new Set([...(lane.seqs ?? []), ...fresh.seqs])];
    const keep = merged.length <= MAX_SEQS;
    const { scope, repo, files, seqs: _seqs, seen: _seen, ...rest } = next;
    // What this write gives replaces the lane's; what it does not give stays only while the lane's messages still fit.
    const older = keep ? { scope, repo, files } : { scope: undefined, repo: undefined, files: [] };
    const words = laneWordsOf(older, given);
    const seen = keep ? mergeSeen(lane.seen, fresh.seen) : fresh.seen;
    return {
      row: {
        ...rest,
        ...(words.scope === undefined ? {} : { scope: words.scope }),
        ...(words.repo === undefined ? {} : { repo: words.repo }),
        files: words.files,
        ...seqsOf(keep ? merged : fresh.seqs),
        ...seenOpt(seen),
      },
      // What the lane had and this write does not give again, now gone: the model says it again if it still holds.
      dropped: keep ? [] : droppedOf({ scope, repo, files }, given),
    };
  }

  /**
   * A task's way to the ledger: it reads, and writes nothing. It reads the rows of the chat it ran in (`runOf`); a run the store does not know reads none.
   */
  forRun(runId: string): WorkLedger {
    // The hint says what to do instead, so a skill or a brief that says to file something costs a task one refused call and not a retry.
    const refuse = (): Promise<never> =>
      Promise.reject(
        new CommandError({
          code: "not_allowed",
          message: "A task can't change the ledger; only the conversation can.",
          hint: TASK_LEDGER_HINT,
        }),
      );
    // A task reads like a turn does, and the command marks it for what it reads (`ctx.outsideRead`): nothing here knows the task.
    const show = async (query: Parameters<WorkLedger["show"]>[0]): Promise<Shown> => {
      const origin = await this.#host.runOf(runId);
      return origin === undefined ? renderLedger([], this.#host.now(), query) : this.#show(query, origin.thread);
    };
    // Built from the one list; typed as `WorkLedger`, so a write added to the ledger and left off the list fails to compile here.
    const refused = Object.fromEntries(TASK_REFUSED_ACTIONS.map((action) => [action, refuse])) as Record<(typeof TASK_REFUSED_ACTIONS)[number], typeof refuse>;
    return { show: (query) => this.#serial(() => show(query)), ...refused };
  }

  // ----- Plumbing.

  #asCommandError(error: unknown): unknown {
    if (error instanceof LedgerRefused) {
      return new CommandError({ code: "not_allowed", message: error.message });
    }
    return error;
  }

  /**
   * Queues a write on the ledger's one line. A write that fails for want of a key is kept, in order (`#pending`); while any is kept, every later write is
   * kept behind it and the kept ones are tried first (`#flush`, which stops at the first that fails again), so nothing ever overtakes a kept write: a
   * run's end can never be written before the start it waits behind, and so can never birth the lane as "A task".
   */
  #write(write: () => Promise<void>, thread?: string, start?: string): void {
    const gen = this.#erasures;
    const id = ++this.#writes;
    if (start !== undefined) {
      this.#queuedStarts.set(start, (this.#queuedStarts.get(start) ?? 0) + 1);
    }
    // A thread erased after this was queued takes its place: nothing of it is written.
    const guarded = async (): Promise<void> => {
      if (!this.#erasedSince(thread, gen)) {
        await write();
      }
    };
    void this.#host
      .serialize(async () => {
        if (this.#pending.size > 0) {
          // Behind the kept writes: it takes its place in the queue, and runs when they have.
          this.#keep(id, { write: guarded, start });
          await this.#flush();
          return;
        }
        try {
          await guarded();
        } catch (error) {
          if (this.#host.keyMissing(error)) {
            // Kept, in order, for the key; said once, here.
            this.#keep(id, { write: guarded, start });
          }
          throw error;
        }
      })
      .catch((error: unknown) => this.#host.failed(error))
      .finally(() => {
        if (start !== undefined) {
          const left = (this.#queuedStarts.get(start) ?? 1) - 1;
          if (left > 0) {
            this.#queuedStarts.set(start, left);
          } else {
            this.#queuedStarts.delete(start);
          }
        }
      });
  }
}
