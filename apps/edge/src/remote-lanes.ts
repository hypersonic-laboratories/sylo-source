// Coding sessions on the person's computers as lanes of the work ledger (the commands spec, rule 241; lab's ledger only). A session becomes a lane `c1`, `c2`, ... in
// one place (`adopt`), is moved by what its computer reports (`reported`, `away`, `back`), is closed by its own rules (`reconcile`), and goes with its computer
// (`forgetHost`). This file holds only ids and states: the routing index in object storage is content-free (host, session or run, lane id, chat), and a lane's row
// is written through the ledger desk's ordered queue, so it waits for keys like every other write. No line of a transcript is ever copied into a row or a log line.

import type { CodingSession, CodingState, RemoteLaneBook, RemoteLaneRef } from "@sylo/cli/context";
import { folderName, hasParts, hasWord } from "@sylo/loop/folder-words";
import type { PromptTask } from "@sylo/loop/prompt";
import { fitLines, GLIMPSE_MS, LANE_WAKE_GAP_MS, type LaneWake, type LaneWakeSource, RUN_FOLD_MS, WAKE_FOLD_MS, WAKE_LINES } from "@sylo/loop/remote-lane-wake";
import { seesSideChats } from "@sylo/loop/side-chats";
import type { WorkLedgerDesk } from "@sylo/loop/work-ledger-desk";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type AskRow, cut, DIGEST_TOKENS, type LaneRow, MAX_LANE_TITLE, MAX_SEQS, type RemoteLane, type RemoteState } from "@sylo/protocol/work-ledger";
import { agoWords } from "@sylo/protocol/work-ledger-text";
import type { Log } from "./log.ts";
import { proactiveWords } from "./proactive-words.ts";

/** The key of the routing index in object storage: ids only. */
export const REMOTE_LANES_KEY = "remote.lanes";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A coding session idle this long, with no open ask linked, is done. */
export const IDLE_DONE_MS = 48 * HOUR;
/** A computer away this long closes its lanes: stopped. */
export const AWAY_STOPPED_MS = 14 * DAY;
/** The most open coding session lanes: the oldest idle one is closed before another is adopted. */
export const MAX_OPEN_REMOTE = 12;
/** A folder's last part as a line names its session; "coding" for a folder with none. */
const folderLabel = (folder: string): string => oneLine(folder.replace(/\/+$/u, "").split("/").at(-1) ?? "").slice(0, 40) || "coding";
/** A session is matched to an ask only if it was active this recently, and at most this many are for one ask. */
const RECENT_MS = 6 * HOUR;
const MATCHES_PER_ASK = 2;
/** How many of their live sessions with no lane the board names. */
const UNLISTED_NAMED = 8;

/** A listed session's state in the words the board's unlisted line uses. */
const UNLISTED_STATE: Readonly<Record<CodingState, string>> = Object.freeze({
  working: "working",
  // A session between turns waits for nothing of theirs: its host reports `waiting` once its turn ends, even with a background shell still running.
  waiting: "idle",
  asking: "asking",
  needs_computer: "needs their computer",
  ended: "ended",
});
/** An index entry whose row is not open is dropped only after this long, so a row still on its way to the store is never lost. */
const ENTRY_GRACE_MS = 10 * 60_000;
/** A handover (`host_unit`) says a session has been quiet this long: it counts as idle only when no state report came in that span. */
export const HANDOVER_QUIET_MS = 30 * 60_000;

/** One open coding session lane in the routing index. */
interface Entry {
  readonly lane: string;
  readonly host: string;
  session?: string;
  run?: string;
  /** The chat the lane belongs to; absent for the main chat. */
  readonly thread?: string;
  readonly at: number;
  /** Your Sylo stopped the run: its end is `stopped`, not `done` or `failed`. */
  stopped?: boolean;
  /** When your Sylo last gave it words or started it, until its finished turn has been told (`RemoteLanes.scanFinished`). */
  gave?: number | undefined;
  /** When its computer last reported its state. */
  told?: number;
  /** When the chat was last woken for it (`LANE_WAKE_GAP_MS`). */
  woke?: number;
}

/** A lane that finished a turn at `at`: once it has stayed idle `WAKE_FOLD_MS`, the hold after it falls due or the chat is woken. Any other state drops it. */
interface Settling {
  readonly lane: string;
  readonly thread?: string;
  readonly at: number;
  /** When it falls due: `at` plus the fold its kind of lane has. Absent on one kept before it existed: `at + WAKE_FOLD_MS`. */
  until?: number;
  /** Its background tasks were looked at once already: it wakes at `until` whatever they say. */
  checked?: true;
  /** A run of the host's own, whose due time is checked against its background tasks. */
  run?: true;
}

/** What object storage keeps for the lanes: ids, counts and times only. */
interface Saved {
  readonly v: 1;
  entries: Entry[];
  /** The wakes not yet taken, and the number the next one gets. */
  wakes?: LaneWake[];
  next?: number;
  /** The finished turns waiting out the fold. */
  settling?: Settling[];
}

/** What a host's report of a session or a run tells a lane. */
export interface LaneReport {
  readonly run?: string;
  readonly session?: string;
  readonly state: CodingState;
  readonly exit?: number;
}

/** What `RemoteDesk` asks of the lanes. */
export interface RemoteLaneSink {
  /** Whether a lane stands for this run or session on this host. */
  knows(hostId: string, key: { readonly run?: string; readonly session?: string }): boolean;
  /** A host's report moves the lane that stands for the run or session, if one does. */
  reported(hostId: string, report: LaneReport): void;
  /** Your Sylo is stopping the run `id` on `hostId` (or, with `false`, did not): when it ends, its lane is `stopped`. */
  stopping?(hostId: string, id: string, on?: boolean): void;
}

export interface RemoteLanesHost {
  readonly desk: Pick<
    WorkLedgerDesk,
    "nextCodingId" | "putRemoteLane" | "changeRemoteLane" | "settleRemoteLane" | "remoteLaneIn" | "openRemoteLanes" | "settleWrites" | "removeRemoteLanes"
  >;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  readonly now: () => number;
  /** Whether lanes are kept here: the ledger runs and the person has Remote added. */
  readonly enabled: () => boolean;
  /** Whether the main chat sees the coding sessions of the side chats too. Absent: each chat sees its own. */
  readonly coordinates?: () => boolean;
  /** The title the person gave a side chat, for the tag on its sessions in the main chat's list. */
  readonly chatTitle?: (thread: string) => string | undefined;
  /** The computer's name as the person gave it. */
  readonly computerName: (hostId: string) => string | undefined;
  /** Asks the object to run its drive now: a wake is waiting for a turn. Absent where nothing starts a turn by itself. */
  readonly wakeNow?: () => void;
  /** Asks the object to run its drive at `at`, when a finished turn has waited out the fold. */
  readonly wakeAt?: (at: number) => void;
  /**
   * The last lines of the run or session `id` on `hostId` and whether a background task of it still runs, read within `signal`; undefined when it can't be read. Never logged.
   * Absent: a settled run wakes without the check and a wake carries no lines.
   */
  readonly glimpse?: (hostId: string, id: string, signal: AbortSignal) => Promise<{ readonly lines: readonly string[]; readonly running: boolean } | undefined>;
  /** The sessions of every computer, as `sylo remote list` shows them, or none when they cannot be listed in time. Absent: no session is matched to an ask. */
  readonly sessions?: () => Promise<readonly CodingSession[]>;
  /** The sessions the desk last listed, newest first, as the host gave them (folder, state and time only): the board names those it holds no lane for. Absent: none is named. */
  readonly listed?: () => readonly {
    readonly hostId: string;
    readonly id: string;
    readonly folder: string;
    readonly state: CodingState;
    readonly at: number;
  }[];
  /** Says one plain line in the chat `thread` (the main chat when absent), outside any turn; `id` makes it said once. Absent: finished turns are not told this way. */
  readonly notify?: (thread: string | undefined, text: string, id: string) => Promise<void>;
  /** The language the person set their app to (lab only), which that line is said in; none says it in English. */
  readonly language?: () => string | undefined;
  /** Whether the computer is connected now. */
  readonly online: (hostId: string) => boolean;
  /** The board of the chat `thread` as it stands now (the digest the person's next message would be sent), or undefined when the ledger can't be read. */
  readonly board: (thread: string | undefined) => Promise<string | undefined>;
  /** Whether the desk still keeps the run (undefined while its records cannot be read yet). */
  readonly runKept?: (run: string) => boolean | undefined;
  readonly log: Log;
}

/** What `adopt` is given: the session as `sylo remote` resolved it, and the work that made it a lane. */
export interface Adoption {
  readonly session: CodingSession;
  /** The session a run carries on (resume). */
  readonly carries?: string;
  /** The chat's thread; absent for the main chat. */
  readonly thread: string | undefined;
  /** The person's messages that made it a lane, for erasure (rule 1035). */
  readonly seqs: readonly number[];
  /** The ask it came from was marked outside by the ledger: the lane is outside too. Absent: not. */
  readonly outside?: boolean;
  /** Your Sylo gave it words or started it: a turn ending later wakes the chat. */
  readonly awaiting: boolean;
}

const oneLine = (words: string): string => words.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();

/** A session its computer calls working whose last activity is older than this is quiet: a busy flag the host never cleared is not work going. */
export const QUIET_MS = 10 * 60_000;

/** The lane's status for a state the computer reported; `idleMs`, how long ago the session was last active, turns a stale "working" into a wait. */
export function laneStatus(state: CodingState, whose: "sylo" | "theirs", exit: number | undefined, stopped: boolean, idleMs?: number): LaneRow["status"] {
  switch (state) {
    case "working":
      return idleMs !== undefined && idleMs > QUIET_MS ? "waiting" : "going";
    case "waiting":
    case "asking":
    case "needs_computer":
      return "waiting";
    case "ended":
      if (stopped) {
        return "stopped";
      }
      return whose === "sylo" && exit !== undefined && exit !== 0 ? "failed" : "done";
  }
}

const remoteStateOf = (state: CodingState): RemoteState => (state === "waiting" ? "idle" : state);

export class RemoteLanes implements RemoteLaneSink, LaneWakeSource {
  readonly #host: RemoteLanesHost;
  /** The routing index: per object, in an instance field and nowhere shared. */
  #entries: Entry[];
  #wakes: LaneWake[];
  #nextWake: number;
  #settling: Settling[];
  /** The lanes whose settling is on the ledger's line now: memory only, so one is never queued twice. */
  readonly #settlingNow = new Set<string>();
  /** The wakes a turn took, until it ends: a turn that fails puts them back. Memory only. */
  readonly #taken = new Map<number, LaneWake>();
  /** The open lanes as the prompt lists them: refreshed from the ledger after a write and at each board, never read from a store at the moment a prompt is built. */
  #view: readonly LaneRow[] = [];
  #refreshing: boolean = false;
  /** The adoptions under way, by host and session or run: a second call for the same one waits for the first. */
  readonly #adopting = new Map<string, Promise<string | undefined>>();

  constructor(host: RemoteLanesHost) {
    this.#host = host;
    const saved = readSaved(host.kv.get(REMOTE_LANES_KEY));
    this.#entries = saved.entries;
    this.#wakes = saved.wakes ?? [];
    this.#nextWake = saved.next ?? 1;
    this.#settling = saved.settling ?? [];
  }

  // ----- Adoption: the one way a session becomes a lane.

  /** The lane for `adoption.session`, made if there is none; its id, or undefined when lanes are not kept here, the chat's lanes are full, or it is another chat's. */
  async adopt(adoption: Adoption): Promise<string | undefined> {
    if (!this.#host.enabled()) {
      return undefined;
    }
    const { session } = adoption;
    const key = `${session.hostId}:${session.id}`;
    // Two calls for one session at once make one lane.
    const going = this.#adopting.get(key);
    if (going !== undefined) {
      return going.then(() => this.adopt(adoption));
    }
    const made = this.#adopt(adoption);
    this.#adopting.set(key, made);
    try {
      return await made;
    } finally {
      this.#adopting.delete(key);
    }
  }

  async #adopt(adoption: Adoption): Promise<string | undefined> {
    const { session } = adoption;
    // A run that carries on a session a lane stands for already becomes that lane's run.
    const found = this.#find(session.hostId, session.id) ?? (adoption.carries === undefined ? undefined : this.#find(session.hostId, adoption.carries));
    if (found !== undefined) {
      return this.#touch(found, adoption);
    }
    if (this.#entries.length >= MAX_OPEN_REMOTE && !(await this.#makeRoom())) {
      this.#host.log("remote.lane", { result: "refused", why: "full" });
      return undefined;
    }
    const lane = await this.#host.desk.nextCodingId();
    const now = this.#host.now();
    const run = session.whose === "run";
    const entry: Entry = {
      lane,
      host: session.hostId,
      ...(run ? { run: session.id } : { session: session.id }),
      ...(run && adoption.carries !== undefined ? { session: adoption.carries } : {}),
      ...(adoption.thread === undefined ? {} : { thread: adoption.thread }),
      at: now,
      ...(adoption.awaiting ? { gave: now } : {}),
    };
    this.#entries.push(entry);
    this.#save();
    this.#host.desk.putRemoteLane(this.#newRow(entry, adoption, now));
    this.#refreshSoon();
    this.#host.log("remote.lane", { result: "adopted", why: run ? "run" : "session" });
    return lane;
  }

  /** The row of a lane that is new. Its words are the session's listed title and folder, as `sylo remote list` shows them, and never a line of its transcript. */
  #newRow(entry: Entry, adoption: Adoption, now: number): LaneRow {
    const { session } = adoption;
    const seqs = adoption.seqs.slice(-MAX_SEQS);
    const status = laneStatus(session.state, session.whose === "run" ? "sylo" : "theirs", undefined, false, Math.max(0, now - session.at));
    return {
      kind: "lane",
      id: entry.lane,
      title: cut(oneLine(session.title) || "A coding session", MAX_LANE_TITLE),
      status,
      files: [],
      asks: [],
      ...(adoption.thread === undefined ? {} : { thread: adoption.thread }),
      ...(seqs.length === 0 ? {} : { seqs }),
      at: now,
      updated: now,
      ...(adoption.outside === true ? { outside: true as const } : {}),
      ...(status === "done" ? { endedAt: now } : {}),
      remote: this.#remoteOf(entry, session, adoption.awaiting ? now : undefined, now),
    };
  }

  #remoteOf(entry: Entry, session: CodingSession, awaiting: number | undefined, now: number): RemoteLane {
    const computer = this.#host.computerName(entry.host);
    return {
      host: entry.host,
      ...(entry.session === undefined ? {} : { session: entry.session }),
      ...(entry.run === undefined ? {} : { run: entry.run }),
      whose: session.whose === "run" ? "sylo" : "theirs",
      ...(computer === undefined ? {} : { computer: cut(oneLine(computer), 40) }),
      folder: cut(oneLine(session.folder) || "~", MAX_LANE_TITLE),
      state: remoteStateOf(session.state === "working" && now - session.at > QUIET_MS ? "waiting" : session.state),
      ...(session.online ? {} : { away: now }),
      ...(session.tainted === true ? { tainted: true as const } : {}),
      ...(awaiting === undefined ? {} : { awaiting }),
    };
  }

  /** A session that is a lane already: its id when the chat is the same, with a run attached when one carries it on, and `awaiting` set when your Sylo gave it words. */
  #touch(entry: Entry, adoption: Adoption): string | undefined {
    if (entry.thread !== adoption.thread) {
      return undefined;
    }
    const { session } = adoption;
    const byRun = session.whose === "run";
    const attach: { run?: string; session?: string } = {};
    if (byRun && entry.run === undefined) {
      attach.run = session.id;
      entry.run = session.id;
    }
    if (byRun && entry.session === undefined && adoption.carries !== undefined) {
      attach.session = adoption.carries;
      entry.session = adoption.carries;
    }
    if (attach.run !== undefined || attach.session !== undefined) {
      this.#save();
    }
    const tainted = session.tainted === true;
    if (adoption.awaiting) {
      entry.gave = this.#host.now();
      this.#save();
    }
    if (adoption.awaiting || tainted || attach.run !== undefined || attach.session !== undefined) {
      const awaiting = adoption.awaiting ? this.#host.now() : undefined;
      this.#change(entry.lane, entry.thread, (lane) =>
        lane.remote === undefined
          ? undefined
          : { ...lane, remote: { ...lane.remote, ...attach, ...(awaiting === undefined ? {} : { awaiting }), ...(tainted ? { tainted: true as const } : {}) } },
      );
    }
    return entry.lane;
  }

  /** Closes the oldest idle lane so another can be adopted; false when none is idle. */
  async #makeRoom(): Promise<boolean> {
    const lanes = await this.#host.desk.openRemoteLanes("all");
    const idle = lanes.filter((lane) => lane.remote?.state === "idle").sort((a, b) => a.updated - b.updated)[0];
    if (idle === undefined) {
      return false;
    }
    this.#close(idle.id, idle.thread, "done");
    return true;
  }

  #close(lane: string, thread: string | undefined, status: "done" | "stopped"): void {
    const now = this.#host.now();
    this.#change(lane, thread, (row) =>
      row.remote === undefined || (row.status !== "going" && row.status !== "waiting")
        ? undefined
        : { ...row, status, endedAt: now, updated: now, remote: { ...row.remote, state: "ended" } },
    );
    this.#drop((entry) => entry.lane === lane);
  }

  // ----- What the computers report.

  knows(hostId: string, key: { readonly run?: string; readonly session?: string }): boolean {
    return this.#host.enabled() && this.#find(hostId, key.run ?? key.session ?? "") !== undefined;
  }

  reported(hostId: string, report: LaneReport): void {
    const entry = this.#find(hostId, report.run ?? report.session ?? "");
    if (entry === undefined || !this.#host.enabled()) {
      return;
    }
    entry.told = this.#host.now();
    this.#save();
    this.#report(entry, report, false);
  }

  /**
   * A handover (`host_unit`) of the session `session`: the host's word that it has been quiet half an hour. A working lane whose computer has reported nothing in that span
   * counts as idle; one that reported since, or that asks, waits or ended, is left as its reports have it.
   */
  quiet(hostId: string, session: string): void {
    const entry = this.#find(hostId, session);
    if (entry === undefined || !this.#host.enabled()) {
      return;
    }
    if (entry.told !== undefined && this.#host.now() - entry.told < HANDOVER_QUIET_MS) {
      this.#host.log("remote.lane", { result: "quiet", why: "reported" });
      return;
    }
    this.#report(entry, { session, state: "waiting" }, true);
  }

  #report(entry: Entry, report: LaneReport, onlyWorking: boolean): void {
    const state = remoteStateOf(report.state);
    this.#change(
      entry.lane,
      entry.thread,
      (lane) => {
        const remote = lane.remote;
        if (remote === undefined || (lane.status !== "going" && lane.status !== "waiting") || (onlyWorking && remote.state !== "working")) {
          return undefined;
        }
        const now = this.#host.now();
        const status = laneStatus(report.state, remote.whose, report.exit, entry.stopped === true);
        const { away: _away, ...online } = remote;
        const next: LaneRow = {
          ...lane,
          status,
          updated: now,
          remote: { ...online, state },
          ...(report.state === "ended" ? { endedAt: now } : {}),
        };
        return remote.state === state && remote.away === undefined && lane.status === status ? undefined : next;
      },
      (before, after, holdDue) => this.#finished(before, after, holdDue),
    );
    if (report.state === "ended") {
      this.#drop((each) => each === entry);
    }
    this.#host.log("remote.lane", { result: "reported", why: state });
  }

  /** Your Sylo is stopping the run `id` on `hostId` (or, with `false`, did not): when it ends, its lane is `stopped`. Set before the call, as the host's report may come within it. */
  stopping(hostId: string, id: string, on = true): void {
    const entry = this.#find(hostId, id);
    if (entry !== undefined && (entry.stopped === true) !== on) {
      entry.stopped = on;
      this.#save();
    }
  }

  /** Your Sylo gave the session or run `id` words, or started it: the lane waits for it to finish its turn. */
  gaveWords(hostId: string, id: string): void {
    const entry = this.#find(hostId, id);
    if (entry === undefined) {
      return;
    }
    const now = this.#host.now();
    entry.gave = now;
    this.#save();
    this.#change(entry.lane, entry.thread, (lane) => (lane.remote === undefined ? undefined : { ...lane, remote: { ...lane.remote, awaiting: now } }));
  }

  /** A computer connected or went away: its open lanes say so, and no status changes with it. */
  hostPresence(hostId: string, online: boolean): void {
    if (!this.#host.enabled()) {
      return;
    }
    const now = this.#host.now();
    for (const entry of this.#entries.filter((each) => each.host === hostId)) {
      this.#change(entry.lane, entry.thread, (lane) => {
        const remote = lane.remote;
        if (remote === undefined) {
          return undefined;
        }
        if (online) {
          const { away: _away, ...rest } = remote;
          return remote.away === undefined ? undefined : { ...lane, remote: rest };
        }
        return remote.away === undefined ? { ...lane, remote: { ...remote, away: now } } : undefined;
      });
    }
  }

  /** Every computer that has an open lane says whether it is connected now. */
  presence(): void {
    for (const host of new Set(this.#entries.map((entry) => entry.host))) {
      this.hostPresence(host, this.#host.online(host));
    }
  }

  /** A computer was forgotten: its lanes and their index entries are deleted. */
  forgetHost(hostId: string): Promise<void> {
    const gone = this.#entries.filter((entry) => entry.host === hostId).map((entry) => entry.lane);
    this.#drop((entry) => entry.host === hostId);
    // Lanes already closed (no entry) go too, found on the ledger.
    return this.#host.desk
      .openRemoteLanes("all")
      .then((open) =>
        this.#host.desk.removeRemoteLanes([...new Set([...gone, ...open.filter((lane) => lane.remote?.host === hostId).map((lane) => lane.id)])]),
      );
  }

  // ----- Folder match: the end of a turn that filed an ask.

  /**
   * The sessions whose folder an ask names, adopted and paired with it. A session matches when it has not ended, was active in the last six hours, and the last segment of its
   * folder (four or more characters, and not a generic name) is a whole word of the ask's words or of what they added (or every part of it, split on `-`, `_` and `.` with the generic ones dropped, is such a word: `hasParts`), or is the repository of a lane the ask carries. At most two
   * for an ask. Nothing of a session but its listed title, folder and state is read; a lane is outside when its ask row was marked outside.
   */
  match = async (
    asks: readonly AskRow[],
    linked: readonly LaneRow[],
    thread: string | undefined,
  ): Promise<readonly { readonly ask: string; readonly lane: string }[]> => {
    if (!this.#host.enabled() || this.#host.sessions === undefined) {
      return [];
    }
    const now = this.#host.now();
    const live = (await this.#host.sessions()).filter((session) => session.state !== "ended" && now - session.at <= RECENT_MS);
    const pairs: { ask: string; lane: string }[] = [];
    for (const ask of asks) {
      const repos = linked.filter((lane) => ask.lanes.includes(lane.id) && lane.repo !== undefined).map((lane) => (lane.repo ?? "").toLowerCase());
      const said = [ask.words, ...(ask.added ?? []).map((each) => each.say)].join("\n");
      let adopted = 0;
      for (const session of live) {
        const segment = folderName(session.folder);
        if (
          adopted >= MATCHES_PER_ASK ||
          segment === undefined ||
          !(repos.includes(segment.toLowerCase()) || hasWord(said, segment) || hasParts(said, segment))
        ) {
          continue;
        }
        const lane = await this.adopt({ session, thread, seqs: ask.seqs, outside: ask.outside === true, awaiting: false });
        if (lane !== undefined) {
          pairs.push({ ask: ask.id, lane });
          adopted += 1;
        }
      }
    }
    return pairs;
  };

  // ----- Wakes: a session your Sylo gave words, or started, that finishes its turn.

  /**
   * A kept change. A lane that went from working to idle waits out the fold (`WAKE_FOLD_MS`) before anything wakes: working again within it folds that turn into the next.
   * One that ended after a turn, or while its finished turn waited out the fold, wakes at once. The wake goes when your Sylo had given it words or started it
   * (`awaiting`); a hold waiting on the lane (`--after`) that fell due carries the turn itself, so no second wake is made. A session of theirs nothing was given to wakes none.
   */
  #finished(before: LaneRow, after: LaneRow, holdDue: boolean): void {
    const was = before.remote;
    const now = after.remote;
    if (now === undefined) {
      return;
    }
    const folding = this.#settling.some((each) => each.lane === after.id);
    if (now.state === "idle" && was?.state === "working") {
      this.#startSettling(after);
      return;
    }
    if (now.state === "idle") {
      return;
    }
    if (folding) {
      this.#settling = this.#settling.filter((each) => each.lane !== after.id);
      this.#save();
    }
    if (now.state === "ended" && (was?.state === "working" || folding)) {
      this.#wake(after, "ended", holdDue);
      return;
    }
    // It stopped at something only the person's computer can answer: the host sends that at once, so there is nothing to fold.
    if ((now.state === "needs_computer" || now.state === "asking") && was?.state !== now.state) {
      this.#wake(after, "needs", holdDue);
    }
  }

  /** A lane that finished a turn waits out its fold: a run's host reports within a second, a session of theirs is held to its host's minute, and a lane woken a minute ago folds the long way. */
  #startSettling(after: LaneRow): void {
    const entry = this.#entries.find((each) => each.lane === after.id);
    const quick = entry?.run !== undefined && !(entry.woke !== undefined && after.updated - entry.woke < LANE_WAKE_GAP_MS);
    const until = after.updated + (quick ? RUN_FOLD_MS : WAKE_FOLD_MS);
    const settling: Settling = {
      lane: after.id,
      ...(after.thread === undefined ? {} : { thread: after.thread }),
      at: after.updated,
      until,
      ...(quick ? { run: true as const } : {}),
    };
    this.#settling = [...this.#settling.filter((each) => each.lane !== after.id), settling];
    this.#save();
    this.#host.wakeAt?.(until);
  }

  /** A turn of `lane` truly ended: the hold that fell due carries it, else the chat is woken when your Sylo was waiting for it. */
  #wake(lane: LaneRow, kind: "idle" | "ended" | "needs", holdDue: boolean): void {
    if (holdDue) {
      this.#clearAwaiting(lane.id, lane.thread);
      return;
    }
    // A run your Sylo stopped on the person's say-so ended as they asked, and the stop's own reply told them: no turn follows it.
    if (lane.status !== "stopped" && lane.remote?.awaiting !== undefined) {
      this.#offer(lane, kind);
    }
  }

  /** The finished turns that have waited out the fold, each checked on the ledger's line: still idle since, it falls due. */
  #settle(): void {
    const now = this.#host.now();
    for (const each of this.#settling) {
      const due = each.until ?? each.at + WAKE_FOLD_MS;
      if (now < due || (each.run === true && each.checked !== true)) {
        // An earlier alarm may have taken the place of this one's: it is asked for again. A run not yet looked at waits for `#check`.
        if (now < due) {
          this.#host.wakeAt?.(due);
        }
        continue;
      }
      if (this.#settlingNow.has(each.lane)) {
        continue;
      }
      this.#settlingNow.add(each.lane);
      this.#host.desk.settleRemoteLane(each.lane, each.thread, (lane, holdDue) => {
        this.#settlingNow.delete(each.lane);
        const kept = this.#settling.filter((other) => !(other.lane === each.lane && other.at === each.at));
        if (kept.length !== this.#settling.length) {
          this.#settling = kept;
          this.#save();
        }
        if (lane !== undefined) {
          this.#wake(lane, "idle", holdDue);
        }
      });
    }
  }

  /**
   * The runs whose short fold has fallen due are looked at once: a background task still running (a shell or agent the host lists) holds the wake to the long fold, since the
   * run's turn has ended but its work has not. A read that fails, times out or names no task lets it wake: an early wake is better than a silent one.
   */
  async #check(): Promise<void> {
    const now = this.#host.now();
    const glimpse = this.#host.glimpse;
    for (const each of this.#settling.filter((one) => one.run === true && one.checked !== true && now >= (one.until ?? one.at + WAKE_FOLD_MS))) {
      const entry = this.#entries.find((one) => one.lane === each.lane);
      const id = entry?.run ?? entry?.session;
      let running = false;
      if (glimpse !== undefined && entry !== undefined && id !== undefined) {
        running = (await this.#glimpse(entry.host, id))?.running === true;
      }
      const longer = each.at + WAKE_FOLD_MS;
      const next: Settling = { ...each, checked: true, until: running ? longer : (each.until ?? each.at + WAKE_FOLD_MS) };
      // Replaced only when still the same settling: a report in the meantime made a newer one.
      this.#settling = this.#settling.map((one) => (one.lane === each.lane && one.at === each.at ? next : one));
      this.#save();
      if (running) {
        this.#host.log("remote.lane", { result: "settle", why: "tasks" });
        this.#host.wakeAt?.(longer);
      }
    }
  }

  /** One bounded read of a run's or session's last lines and tasks; undefined when it can't be had in `GLIMPSE_MS`. */
  async #glimpse(hostId: string, id: string): Promise<{ readonly lines: readonly string[]; readonly running: boolean } | undefined> {
    if (this.#host.glimpse === undefined) {
      return undefined;
    }
    const signal = AbortSignal.timeout(GLIMPSE_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.#host.glimpse(hostId, id, signal),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), GLIMPSE_MS);
        }),
      ]);
    } catch {
      return undefined;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /** The kinds of the wakes not yet taken, oldest first: for tests. */
  wakeKinds(): readonly string[] {
    return this.#wakes.map((wake) => wake.kind ?? (wake.ended ? "ended" : "idle"));
  }

  /** The last lines of the session a wake is about, read as a turn takes it: in memory for that turn only, never stored or logged. */
  async tail(lane: string): Promise<readonly string[] | undefined> {
    const wake = this.#wakes.find((each) => each.lane === lane) ?? [...this.#taken.values()].find((each) => each.lane === lane);
    if (wake?.host === undefined || wake.target === undefined || !this.#host.enabled()) {
      return undefined;
    }
    const seen = await this.#glimpse(wake.host, wake.target);
    return seen === undefined ? undefined : fitLines(seen.lines.slice(-WAKE_LINES * 4));
  }

  /** Keeps a wake for `lane`, unless one is waiting for it already. */
  #offer(lane: LaneRow, kind: "idle" | "ended" | "needs"): void {
    const at = this.#host.now();
    if (this.#wakes.some((wake) => wake.lane === lane.id)) {
      return;
    }
    this.#told(lane.id);
    const entry = this.#entries.find((each) => each.lane === lane.id);
    if (entry !== undefined) {
      entry.woke = at;
    }
    const target = entry?.run ?? entry?.session;
    this.#wakes.push({
      id: this.#nextWake++,
      lane: lane.id,
      ...(lane.thread === undefined ? {} : { thread: lane.thread }),
      at,
      ended: kind === "ended",
      kind,
      ...(entry === undefined || target === undefined ? {} : { host: entry.host, target }),
    });
    this.#save();
    this.#host.log("remote.lane", { result: "wake", why: kind });
    this.#host.wakeNow?.();
  }

  #clearAwaiting(lane: string, thread: string | undefined): void {
    this.#change(lane, thread, (row) => {
      if (row.remote?.awaiting === undefined) {
        return undefined;
      }
      const { awaiting: _awaiting, ...rest } = row.remote;
      return { ...row, remote: rest };
    });
  }

  async due(): Promise<readonly { readonly wake: LaneWake; readonly lane: { readonly computer?: string; readonly folder: string } }[]> {
    // Each drive looks at the last listing for a finished turn no report showed (`scanFinished`).
    this.scanFinished();
    if (!this.#host.enabled() || (this.#wakes.length === 0 && this.#settling.length === 0)) {
      return [];
    }
    // Read first: without the key it throws, and no settling is queued for a key that isn't there.
    let open = await this.#host.desk.openRemoteLanes("all");
    if (this.#settling.length > 0) {
      await this.#check();
      const before = this.#wakes.length;
      this.#settle();
      await this.#host.desk.settleWrites();
      if (this.#wakes.length !== before) {
        open = await this.#host.desk.openRemoteLanes("all");
      }
    }
    if (this.#wakes.length === 0) {
      return [];
    }
    const out: { wake: LaneWake; lane: { computer?: string; folder: string } }[] = [];
    const seen = new Set<number>();
    for (const wake of this.#wakes) {
      const row = open.find((lane) => lane.id === wake.lane) ?? (await this.#host.desk.remoteLaneIn(wake.lane, wake.thread));
      const remote = row?.remote;
      if (row === undefined || remote === undefined) {
        // Erased or forgotten since: nothing to wake for.
        seen.add(wake.id);
        continue;
      }
      out.push({ wake, lane: { ...(remote.computer === undefined ? {} : { computer: remote.computer }), folder: remote.folder } });
    }
    if (seen.size > 0) {
      this.#wakes = this.#wakes.filter((wake) => !seen.has(wake.id));
      this.#save();
    }
    return out.sort((a, b) => a.wake.at - b.wake.at);
  }

  /** One listing of every computer's sessions, which the desk keeps for what reads `listed`. */
  async listSessions(): Promise<void> {
    await this.#host.sessions?.();
    this.scanFinished();
  }

  /**
   * Tells, in one fixed line and with no model turn, a session your Sylo gave words that has finished its turn, whether or not a report ever showed it working: its computer lists it
   * waiting (or ended) with activity after the words. Read from the last listing and the entries only (at most `MAX_OPEN_REMOTE`), so its cost is a constant. A session a wake is
   * waiting for, or settling, is the wake's. Told once per giving of words.
   */
  scanFinished(): void {
    if (!this.#host.enabled() || this.#host.notify === undefined || this.#host.listed === undefined) {
      return;
    }
    const listed = this.#host.listed();
    for (const entry of this.#entries) {
      if (entry.gave === undefined || this.#wakes.some((wake) => wake.lane === entry.lane) || this.#settling.some((each) => each.lane === entry.lane)) {
        continue;
      }
      const session = listed.find((each) => each.hostId === entry.host && each.id === (entry.session ?? entry.run));
      if (session === undefined || (session.state !== "waiting" && session.state !== "ended") || session.at <= entry.gave) {
        continue;
      }
      this.#notice(entry, session);
    }
  }

  #notice(entry: Entry, session: { readonly folder: string; readonly state: CodingState }): void {
    const notify = this.#host.notify;
    const gave = entry.gave;
    if (notify === undefined || gave === undefined) {
      return;
    }
    entry.gave = undefined;
    this.#save();
    const computer = this.#host.computerName(entry.host);
    const name = folderLabel(session.folder);
    const text = proactiveWords(this.#host.language?.()).session(
      name,
      computer === undefined ? undefined : oneLine(computer),
      session.state === "ended" ? "ended" : "finished",
    );
    this.#host.log("remote.lane", { result: "notice", why: session.state === "ended" ? "ended" : "idle" });
    void notify(entry.thread, text, `finished-${entry.lane}-${gave}`).catch(() => this.#host.log("remote.lane", { result: "notice", why: "failed" }));
  }

  /** The turn of `lane` is told by a wake: no fixed line follows. */
  #told(lane: string): void {
    const entry = this.#entries.find((each) => each.lane === lane);
    if (entry?.gave !== undefined) {
      entry.gave = undefined;
      this.#save();
    }
  }

  async board(thread: string | undefined): Promise<string | undefined> {
    return this.withUnlisted(await this.#host.board(thread));
  }

  /**
   * `board` with one more line: the live sessions of theirs it holds no lane for, each by its folder's last part and its state (host facts only: no title and no word of a
   * transcript), those working first, from the desk's last listing. Lab only (lanes are kept only there). At most `UNLISTED_NAMED` are named and the rest counted, fewer when the
   * board would pass `DIGEST_TOKENS`; the line is never dropped, and stands alone when there is no other board.
   */
  withUnlisted(board: string | undefined): string | undefined {
    if (!this.#host.enabled() || this.#host.listed === undefined) {
      return board;
    }
    const found = this.#unlistedSessions();
    if (found.size === 0) {
      return board;
    }
    const named = [...found].sort((a, b) => Number(b[1] === "working") - Number(a[1] === "working")).map(([name, state]) => `${name} ${UNLISTED_STATE[state]}`);
    const lineOf = (shown: number): string => {
      const more = named.length - shown;
      const head = shown === 0 ? `${named.length}` : `${named.slice(0, shown).join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
      return `Their sessions not on the board: ${head} (sylo remote list).`;
    };
    const base = board === undefined || board === "" ? "" : `${board}\n`;
    for (let shown = Math.min(UNLISTED_NAMED, named.length); shown > 0; shown -= 1) {
      if (estimateTokens(base + lineOf(shown)) <= DIGEST_TOKENS) {
        return base + lineOf(shown);
      }
    }
    return base + lineOf(0);
  }

  /** The live sessions of the desk's last listing that hold no lane, by their folders' last parts, and their states. */
  #unlistedSessions(): ReadonlyMap<string, CodingState> {
    const now = this.#host.now();
    const found = new Map<string, CodingState>();
    for (const session of this.#host.listed?.() ?? []) {
      if (session.state === "ended" || now - session.at > RECENT_MS || this.#find(session.hostId, session.id) !== undefined) {
        continue;
      }
      const name = Array.from(oneLine(session.folder.replace(/\/+$/u, "").split("/").at(-1) ?? ""))
        .slice(0, 40)
        .join("");
      if (name !== "" && !found.has(name)) {
        found.set(name, session.state);
      }
    }
    return found;
  }

  async take(ids: readonly number[]): Promise<void> {
    const taking = this.#wakes.filter((wake) => ids.includes(wake.id));
    if (taking.length === 0) {
      return;
    }
    this.#wakes = this.#wakes.filter((wake) => !ids.includes(wake.id));
    this.#save();
    for (const wake of taking) {
      this.#taken.set(wake.id, wake);
      // Once taken, the session is no longer waited for.
      this.#clearAwaiting(wake.lane, wake.thread);
    }
  }

  async restore(ids: readonly number[]): Promise<readonly number[]> {
    const back: number[] = [];
    for (const id of ids) {
      const wake = this.#taken.get(id);
      if (wake === undefined) {
        continue;
      }
      this.#taken.delete(id);
      this.#wakes.push(wake);
      back.push(id);
      const now = this.#host.now();
      this.#change(wake.lane, wake.thread, (row) => (row.remote === undefined ? undefined : { ...row, remote: { ...row.remote, awaiting: now } }));
    }
    if (back.length > 0) {
      this.#wakes.sort((a, b) => a.at - b.at);
      this.#save();
    }
    return back;
  }

  // ----- The digest's own rules for lanes: the one place a lane closes without a report.

  /**
   * The open coding session lanes that change at this digest, as the rows to keep (`WorkLedgerHost.remoteLanes`): a run the desk no longer keeps is `stopped` (lost
   * track), a session idle two days with no open ask is `done`, a computer away two weeks is `stopped`, and `away` follows whether the computer is connected. An offline
   * computer is never a reason for any other status.
   */
  reconcile = (lanes: readonly LaneRow[], openAsks: ReadonlySet<string>, now: number): readonly LaneRow[] => {
    const changed: LaneRow[] = [];
    const open = new Set(lanes.map((lane) => lane.id));
    this.#drop((entry) => !open.has(entry.lane) && now - entry.at > ENTRY_GRACE_MS);
    for (const lane of lanes) {
      const remote = lane.remote;
      if (remote === undefined) {
        continue;
      }
      const closing = this.#closing(lane, remote, openAsks, now);
      if (closing !== undefined) {
        changed.push({ ...lane, status: closing, endedAt: now, updated: now, remote: { ...remote, state: "ended" } });
        this.#drop((entry) => entry.lane === lane.id);
        continue;
      }
      const online = this.#host.online(remote.host);
      if (!online && remote.away === undefined) {
        changed.push({ ...lane, remote: { ...remote, away: now } });
      } else if (online && remote.away !== undefined) {
        const { away: _away, ...rest } = remote;
        changed.push({ ...lane, remote: rest });
      }
    }
    return changed;
  };

  /** How a lane closes at this digest, if it does: a run lost track of or a computer away for weeks is `stopped`, a session idle for days with no open ask is `done`. */
  #closing(lane: LaneRow, remote: RemoteLane, openAsks: ReadonlySet<string>, now: number): "stopped" | "done" | undefined {
    const lost = remote.run !== undefined && remote.session === undefined && this.#host.runKept?.(remote.run) === false;
    const gone = remote.away !== undefined && now - remote.away >= AWAY_STOPPED_MS;
    if (lost || gone) {
      return "stopped";
    }
    const stale = remote.state === "idle" && now - lane.updated >= IDLE_DONE_MS && !lane.asks.some((ask) => openAsks.has(ask));
    return stale ? "done" : undefined;
  }

  // ----- What the model reads.

  /** Reads the open lanes once the writes queued so far have run, for `promptTasks`. Never fails; the view keeps what it had when the store can't be read. */
  refresh(): Promise<void> {
    if (!this.#host.enabled()) {
      this.#view = [];
      return Promise.resolve();
    }
    return this.#host.desk
      .openRemoteLanes("all")
      .then((lanes) => {
        this.#view = lanes;
      })
      .catch(() => undefined);
  }

  /** A change to a lane on the ledger's line, with the prompt's view refreshed after it. */
  #change(
    id: string,
    thread: string | undefined,
    change: (lane: LaneRow) => LaneRow | undefined,
    changed?: (before: LaneRow, after: LaneRow, holdDue: boolean) => void,
  ): void {
    this.#host.desk.changeRemoteLane(id, thread, change, changed);
    this.#refreshSoon();
  }

  /** Refreshes the view after the writes now queued, without waiting for it. */
  #refreshSoon(): void {
    if (this.#refreshing) {
      return;
    }
    this.#refreshing = true;
    void this.#host.desk.settleWrites().then(() => {
      this.#refreshing = false;
      return this.refresh();
    });
  }

  /** The chat's open coding session lanes as the prompt's task list holds them (`PromptTask.coding`). */
  promptTasks(thread: string | undefined): readonly PromptTask[] {
    if (!this.#host.enabled()) {
      return [];
    }
    const across = seesSideChats(this.#host.coordinates?.() === true, thread);
    return this.#view
      .filter((lane) => (lane.thread === thread || across) && lane.remote !== undefined)
      .map((lane): PromptTask => {
        const remote = lane.remote as RemoteLane;
        return {
          id: lane.id,
          ...(lane.thread === thread || lane.thread === undefined ? {} : { chat: this.#host.chatTitle?.(lane.thread) ?? "" }),
          title: lane.title,
          waiting: remote.state === "asking",
          startedAt: lane.at,
          coding: {
            ...(remote.computer === undefined ? {} : { computer: remote.computer }),
            folder: remote.folder,
            state: remote.state,
            ...(remote.away === undefined ? {} : { away: true as const }),
            ...(lane.outside === true || remote.tainted === true ? { outside: true as const } : {}),
          },
        };
      });
  }

  /** The coding sessions the chat `thread` (absent: the main chat) holds as lanes, by their ids on `hostId`: what a follow-up of that chat is for. */
  ownedBy(hostId: string, thread: string | undefined): readonly { readonly run?: string; readonly session?: string }[] {
    return this.#entries
      .filter((entry) => entry.host === hostId && entry.thread === thread)
      .map((entry) => ({ ...(entry.run === undefined ? {} : { run: entry.run }), ...(entry.session === undefined ? {} : { session: entry.session }) }));
  }

  /** How many coding sessions are going in the chat `thread` (a side chat's id), for the main chat's list of its side chats. */
  goingIn(thread: string): number {
    return this.#host.enabled() ? this.#view.filter((lane) => lane.thread === thread && lane.remote !== undefined).length : 0;
  }

  /** The lanes as `ctx.lanes`, for the chat `thread` (a function: the thread of the turn or task that holds it). */
  book(thread: () => string | undefined): RemoteLaneBook {
    return {
      remoteOf: async (id) => this.#ref(id, thread()),
      lines: async () => this.lines(thread()),
      laneOf: async (hostId, id) => {
        await this.#host.desk.settleWrites();
        const entry = this.#find(hostId, id);
        return entry !== undefined && entry.thread === thread() ? entry.lane : undefined;
      },
    };
  }

  async #ref(id: string, thread: string | undefined): Promise<RemoteLaneRef | undefined> {
    if (!this.#host.enabled()) {
      return undefined;
    }
    const lane = await this.#host.desk.remoteLaneIn(id, thread);
    const remote = lane?.remote;
    if (lane === undefined || remote === undefined) {
      return undefined;
    }
    return {
      id: lane.id,
      hostId: remote.host,
      ...(remote.run === undefined ? {} : { run: remote.run }),
      ...(remote.session === undefined ? {} : { session: remote.session }),
    };
  }

  /** One line for each open coding session lane of the chat: built here, with no title for a session that read outside content. */
  async lines(thread: string | undefined): Promise<readonly string[]> {
    if (!this.#host.enabled()) {
      return [];
    }
    const now = this.#host.now();
    const lanes = [...(await this.#host.desk.openRemoteLanes(thread))].sort((a, b) => a.at - b.at);
    return lanes.map((lane) => peekLine(lane, now));
  }

  // ----- The index.

  #find(hostId: string, id: string): Entry | undefined {
    return id === "" ? undefined : this.#entries.find((entry) => entry.host === hostId && (entry.run === id || entry.session === id));
  }

  #drop(test: (entry: Entry) => boolean): void {
    const kept = this.#entries.filter((entry) => !test(entry));
    if (kept.length !== this.#entries.length) {
      this.#entries = kept;
      this.#save();
    }
  }

  #save(): void {
    this.#host.kv.put(REMOTE_LANES_KEY, {
      v: 1,
      entries: this.#entries,
      wakes: this.#wakes,
      next: this.#nextWake,
      ...(this.#settling.length === 0 ? {} : { settling: this.#settling }),
    } satisfies Saved);
  }
}

/** The words for a lane's state in a peek line. */
function stateWords(remote: RemoteLane, status: LaneRow["status"]): string {
  if (status === "done" || status === "failed" || status === "stopped") {
    return "ended";
  }
  switch (remote.state) {
    case "working":
      return "working";
    case "asking":
      return "asks at their computer";
    case "needs_computer":
      return "needs their computer";
    default:
      return "idle";
  }
}

/**
 * `c3: <title> (coding session on "<computer>" in ~/folder, working|idle, last active <ago>|asks at their computer|ended, <ago>[, computer offline <ago>])`. A session that read
 * outside content, or a lane whose ask was marked outside, leaves out its title and says where to read it.
 */
export function peekLine(lane: LaneRow, now: number): string {
  const remote = lane.remote;
  if (remote === undefined) {
    return `${lane.id}: a task`;
  }
  const computer = remote.computer === undefined ? "their computer" : `"${remote.computer.replaceAll('"', "'")}"`;
  const away = remote.away === undefined ? "" : `, computer offline ${agoWords(now - remote.away)}`;
  const outside = lane.outside === true || remote.tainted === true;
  const state = stateWords(remote, lane.status);
  const since = state === "idle" ? `last active ${agoWords(now - lane.updated)}` : agoWords(now - lane.updated);
  const where = `coding session on ${computer} in ${remote.folder}, ${state}, ${since}${away}`;
  return outside ? `${lane.id}: (${where}; outside: read it with sylo task read --id ${lane.id})` : `${lane.id}: ${lane.title} (${where})`;
}

function readSaved(value: unknown): Saved {
  const none: Saved = { v: 1, entries: [] };
  if (typeof value !== "object" || value === null) {
    return none;
  }
  const { v, entries, wakes, next, settling } = value as {
    v?: unknown;
    entries?: unknown;
    wakes?: unknown;
    next?: unknown;
    settling?: unknown;
  };
  if (v !== 1 || !Array.isArray(entries)) {
    return none;
  }
  const isEntry = (each: unknown): each is Entry =>
    typeof each === "object" &&
    each !== null &&
    typeof (each as Entry).lane === "string" &&
    typeof (each as Entry).host === "string" &&
    typeof (each as Entry).at === "number";
  const isWake = (each: unknown): each is LaneWake =>
    typeof each === "object" &&
    each !== null &&
    typeof (each as LaneWake).lane === "string" &&
    typeof (each as LaneWake).id === "number" &&
    typeof (each as LaneWake).at === "number";
  const isSettling = (each: unknown): each is Settling =>
    typeof each === "object" && each !== null && typeof (each as Settling).lane === "string" && typeof (each as Settling).at === "number";
  return {
    v: 1,
    entries: entries.filter(isEntry),
    ...(Array.isArray(wakes) ? { wakes: wakes.filter(isWake) } : {}),
    ...(typeof next === "number" ? { next } : {}),
    ...(Array.isArray(settling) ? { settling: settling.filter(isSettling) } : {}),
  };
}
