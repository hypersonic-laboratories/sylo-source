/**
 * Remote's state: the source's snapshot, and for the session open now its lines, what was sent from here, and the notes the person's own acts leave.
 *
 *   const { sessions } = useCode((s) => s.snapshot);
 *   useCode.getState().open(key);          // reads it, and keeps reading while it works
 *   useCode.getState().send("Run the tests too");
 *
 * The thread never blocks the composer: words sent while the program works are accepted and shown at once, delivered when the host takes them (the
 * app's hard rail: later words steer a run that is going). A read that fails leaves what was shown; the next one picks up where the cursor stood.
 */
import { t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { REMOTE_TRANSIENT_CODES } from "@sylo/protocol/client/remote-budget";
import { create } from "zustand";

import { flushedCache, isCacheOpen, onCacheOpen, readCached } from "@/core/cache/cache";
import { newId } from "@/core/platform/random";
import { MOVING_QUIET_READS, threadDelay } from "./cadence";
import { settingsFor, usePicks } from "./choices";
import { planeListHosts } from "./data/list-source";
import { harnessOf } from "./harness";
import { isKeeping, keepThread, keptHostOf, readKeptThread } from "./kept";
import { hasKeptList, type KeptList, useListKept } from "./listKept";
import { atsOf, type LineAt, type Marker, type Sent, type SentMark, type Session, type SyloMark } from "./model";
import { overLimit } from "./outbox";
import { awayOf, unlistedOf } from "./presence";
import type { Elsewhere } from "./readiness";
import { isNotSent, NOT_SENT_RETRY_MS, noteMiss, saysMiss } from "./readMiss";
import {
  awaitsConnection,
  type CameBack,
  covers,
  coversHost,
  definiteOf,
  isOpen,
  next,
  notFoundDetail,
  PROBE_MS,
  queued,
  type RowEvent,
  type RowState,
  type RowTo,
  refusedBeforeWords,
  sending,
  type Waits,
  waitsOf,
} from "./send-row";
import { settleSent } from "./sent";
import {
  type Ask,
  type Change,
  type CodeSource,
  type CodeTask,
  EMPTY,
  isRefused,
  type Moved,
  type Outcome,
  type ReadAnswer,
  type ReadRefused,
  type ReadResult,
  type Snapshot,
  type StartArgs,
} from "./source";
import { afterRestart, isKeptWords, useWords, WORDS_SLOT } from "./words";

export interface Thread {
  /** What the person typed to start the run, whole (the host's title is its first 80 characters). */
  readonly first?: string;
  readonly lines: readonly string[];
  /** The model the computer says the session last answered with (capability `remote_model`): the one a session started there is set to, which no line of it says. */
  readonly model?: string;
  /** The lines among `lines` that your Sylo sent (capability `remote_by_sylo`), kept by their place in the count a row is keyed by (`top` plus the index). */
  readonly syloSaid?: readonly SyloMark[];
  /** When each of `lines` that the computer's records date was said (capability `remote_line_times`), by the same count as `syloSaid`: the time a row of history carries, so the time between messages is the chat's own. */
  readonly ats?: readonly LineAt[];
  /**
   * The lines among `lines` that took words sent from this device (`./sent.ts`), kept by the same count as `syloSaid`: the row of such a line is the send's own, so
   * the bubble the person saw stays one bubble, with its pictures, and the session's note about the files is never drawn. In memory only; a fresh read clears it.
   */
  readonly taken?: readonly SentMark[];
  readonly cursor: number;
  readonly more: boolean;
  readonly sent: readonly Sent[];
  readonly markers: readonly Marker[];
  /** The first read has come. */
  readonly loaded: boolean;
  /** The first read is on its way: the only time the thread shows its bones. */
  readonly asking: boolean;
  /** The last read was refused or not answered, and why: a thread with no lines says it in words and offers to try again, one with lines keeps them and says it under them. */
  readonly refusal?: ReadRefused | undefined;
  /** The session had ended when the last line was read: nothing more will come, so the thread stops asking. */
  readonly final: boolean;
  /** How many of `lines` the session held when it was opened (counted from the first line then held): those rows are history, never an arrival. */
  readonly baseline: number;
  /**
   * The place of `lines[0]` in the count a row is keyed by: 0 when the thread was opened, and lower by the lines of each page read in above it. The host's lines
   * are only those it describes, so a line's number in the transcript says nothing of where it is in `lines`; this count cannot drift from it, and a row on
   * screen keeps its key whatever comes in above (earlier rows are keyed below 0).
   */
  readonly top: number;
  /** The first read, and the pages that follow it, are all in. */
  readonly settled: boolean;
  /** When the first read came (ms). */
  readonly loadedAt: number;
  /** The session this run carries on, as it stood before the run: its last lines, read once from the session's own transcript (client protocol, rule 844 `resumes`). */
  readonly earlier: readonly string[];
  /** When each of `earlier` was said, by the count `earlierTop` starts (as `ats` for `lines`). */
  readonly earlierAts?: readonly LineAt[];
  /** The earlier conversation is in (or there is none to read): until it is, the thread is not shown, so what it adds above never moves what the person reads. */
  readonly earlierDone: boolean;
  /** The last words to this session were not taken: why, as the wire gave it, until words go through (the thread says it, and the words can be sent again). */
  readonly problem?: { readonly code: string; readonly detail?: string | undefined; readonly waitsFor?: Waits; readonly continued?: true } | undefined;
  /** What `refusal` waits for before it is stale (the computer or the link coming back): set with it, from the host the read went to. */
  readonly refusalWaits?: Waits | undefined;
  /** A session opened at its end (client protocol, rule 844): the line the page above `lines` ends before, and whether anything is above it. */
  readonly above?: number | undefined;
  /** Lines lie above `above` and are not held yet (named for what it says: `earlier` above is the conversation a run carries on, a list of lines, a different thing). */
  readonly hasEarlier: boolean;
  /** The page above is on its way (of the thread's own lines, or of the conversation a run carries on): one at a time. */
  readonly paging: boolean;
  /** The conversation a run carries on is read from its end like a session's lines: the line the page above `earlier` ends before, whether anything is above it, and where `earlier[0]` is in the count its rows are keyed by (as `top`). */
  readonly earlierAbove?: number | undefined;
  readonly earlierHas: boolean;
  readonly earlierTop: number;
  /** The background tasks the host named at the last read (client protocol, rule 844): the badge counts the running ones, the sheet lists them all. */
  readonly tasks: readonly CodeTask[];
  /** The lines were painted from the cache (./kept.ts) and no read has settled them yet: the next read from the end is told by line number what stands. */
  readonly cached?: true | undefined;
}

/** The most lines of the conversation a run carries on that the run's thread keeps above its own. */
export const EARLIER_LINES = 600;
/** The most pages of a carried-on session read forward from its first line, for a connection that cannot read from the end. */
const FORWARD_PAGES = 40;
/** The cursor Sylo gives for a transcript of this many lines or more, which it cannot count past: a session that long is shown at its end and not followed. */
const TAIL_CURSOR_CAP = 1_000_000;

const BLANK: Thread = {
  lines: [],
  cursor: 0,
  more: false,
  sent: [],
  markers: [],
  loaded: false,
  asking: false,
  final: false,
  baseline: 0,
  top: 0,
  settled: false,
  loadedAt: 0,
  earlier: [],
  earlierDone: true,
  hasEarlier: false,
  paging: false,
  earlierHas: false,
  earlierTop: 0,
  tasks: [],
};

/** Whether the app is in front, and when it comes back: the polls rest while it is not. Remote's layout says (CodeApp.tsx); the default is always. */
export interface Foreground {
  active(): boolean;
  onActive(listener: () => void): () => void;
}
let foreground: Foreground = { active: () => true, onActive: () => () => {} };
/** What the data-plane thread asks before it draws: whether Remote's tab is in front, and when it comes back. */
export const currentForeground = (): Foreground => foreground;
export function setForeground(next: Foreground | undefined): void {
  foreground = next ?? { active: () => true, onActive: () => () => {} };
}

export { QUIET_READS, THREAD_IDLE_MS, THREAD_POLL_MS, THREAD_QUIET_MS } from "./cadence";
/**
 * The list is asked again this often while nobody looks at it (a phone's drawer shut), this often while it is on screen (`setListSeen`; the edge keeps a
 * computer's list for 5 s, so asking sooner brings nothing), and after a miss at 5 s, doubling to 30 s. The list is asked at once when it comes on screen.
 */
export const LIST_POLL_MS = 30_000;
export const LIST_SEEN_MS = 5000;
/**
 * The list of a computer that pushes it (the data plane's list channel) is kept fresh by the push; the ask is only a resync for what the push does not carry,
 * so it is made this often. A computer that came back, a link that reconnected, the list coming on screen and the app coming forward ask at once.
 */
export const LIST_PUSHED_MS = 60_000;
const LIST_RETRY_MS = 5000;
const LIST_RETRY_MAX_MS = 30_000;

interface CodeState {
  source: CodeSource | undefined;
  snapshot: Snapshot;
  /** The key of the session open now. */
  openKey: string | undefined;
  threads: Readonly<Record<string, Thread>>;
  /** When each session was last opened (ms), for the unread dot. */
  seen: Readonly<Record<string, number>>;
  /** Hosts and programs a start was refused for lack of a sign-in (`host:program`), until a start goes through. */
  unsigned: Readonly<Record<string, true>>;
  /** The sessions the list showed running in another program on their computer, by key: a session that drops out of the list's marks while here stopped there. */
  elsewhere: Readonly<Record<string, Elsewhere>>;
  /** The person carried the session on here: it is its own again. */
  carryOn: (key: string) => void;
  attach: (source: CodeSource) => void;
  detach: () => void;
  open: (key: string | undefined) => void;
  refresh: () => Promise<void>;
  /** Brings in the page above what the open session shows, when it was opened at its end and has more above. One page a call; whether one landed. */
  showEarlier: () => Promise<boolean>;
  /** Asks again for the open session's lines, after a read that was refused or not answered. */
  tryAgain: () => Promise<void>;
  /**
   * Words to the open session. What they go with (a mode and a model picked for them) is decided here, from the host's own word of how it runs and the pick.
   * `attachments`: the pictures and files that go with them, already kept by your Sylo (their ids are what travels). `key`: the session they are
   * for, when the one open may have changed since they were written (a send that waited for its pictures).
   */
  send: (text: string, attachments?: readonly AttachmentRef[], key?: string) => Promise<Outcome | undefined>;
  retry: (id: string) => Promise<void>;
  /** Delete under "Not sent": the row leaves this thread on this device. A later line from the computer carrying the words still shows as theirs. */
  discard: (id: string) => void;
  interrupt: () => Promise<void>;
  answer: (ask: Ask, answer: "allow" | "deny", then?: string) => Promise<Outcome>;
  start: (args: StartArgs) => Promise<Outcome>;
}

let unsubscribe: (() => void) | undefined;
let reading: Promise<void> | undefined;
let again = false;
let poll: ReturnType<typeof setTimeout> | undefined;
let threadPoll: ReturnType<typeof setTimeout> | undefined;
let appState: (() => void) | undefined;
let offHeld: (() => void) | undefined;
/** A read that could not leave this device is asked again soon (the connection's return, or this timer, whichever comes first): `readOpen`, `NOT_SENT_RETRY_MS`. */
let unsentRetry: ReturnType<typeof setTimeout> | undefined;
let offMoved: (() => void) | undefined;
let offCameBack: (() => void) | undefined;
let listing: { source: CodeSource; done: Promise<void> } | undefined;

/** Refusals that come before a start reaches the host: they say nothing of whether an earlier try with the key began a run. */
const BEFORE_THE_HOST: ReadonlySet<string> = new Set(["no_keys", "offline", "unsupported"]);
/** How long the host keeps a start's key (device-host spec, rule 73): a key older than that names nothing. */
const KEY_KEPT_MS = 24 * 60 * 60_000;
/** The longest a Retry waits for its row to be on the disk before the words go (`retry`). */
export const WRITE_AHEAD_MS = 2000;
/**
 * The key of the start last tried, kept for as long as its arguments stand: trying the same start again is the run it started, and any change to it
 * is a start of its own. Kept here, not in the sheet that asked, and past Remote being closed and opened again (the person leaving it, the link changing),
 * so a start that had no answer is the same run however the person comes back to it. A key names a run only on the person's own host.
 */
let attempt: { readonly of: string; readonly key: string; readonly at: number; unsure?: true } | undefined;

/**
 * The computer whose lines are on each session's thread (`painter`): set by the cache's seed and by every read that lands, cleared when the thread starts over.
 * The session's own computer, once the list says it, must be that one; a read that is refused or dropped leaves it as it was.
 */
const painter = new Map<string, string>();
/** The computer the read now on its way was sent to. */
let readingFrom: string | undefined;
/** The session the read now on its way is for. */
let readingKey: string | undefined;
/** The open sessions whose last read said `follows` (capability `remote_follow`): the computer tells when each moves, so they are read then and not on a timer. */
const following = new Set<string>();
/** The wait for the cache to open that paints an opened session's kept lines (and takes back the words kept for it). */
let waitingSeed: (() => void) | undefined;
/**
 * Words restored into a thread that were not drawn against the lines it holds (a reload): they stand at the end of the thread's lines when the first read lands, not
 * at the count they had when they were sent, which was of lines another read held.
 */
const pinned = new Set<string>();
/** The ids of kept words that a read could not settle (a line of them may come before the thread's place): a read after their `seen` is owed (`settleOwed`). */
const owed = new Set<string>();
const settlingOwed = new Set<string>();
/** The most pages one read for owed words follows. */
const OWED_PAGES = 5;

/** Reads in a row, by session, that brought nothing new: the poll slows down on them. Not in the store: a read that changes nothing touches nothing. */
const quietReads = new Map<string, number>();
/** Threads that are moving: lines just came, or the person's words were just taken. They are read at the quick pace until `MOVING_QUIET_READS` quiet reads in a row. */
const moving = new Set<string>();
function quietRead(key: string): void {
  const count = (quietReads.get(key) ?? 0) + 1;
  quietReads.set(key, count);
  if (count >= MOVING_QUIET_READS) moving.delete(key);
}
/**
 * Reads in a row, by session, that came to nothing for now (`REMOTE_TRANSIENT_CODES`), and when the first of them was: the thread says it could not be read only
 * once `MISSES_BEFORE_NOTE` follow one another or the first is `MISS_NOTE_AFTER_MS` old, and a miss is not a quiet read, so the poll does not slow down on it.
 * A read that brings anything, or a definite refusal, ends the run.
 */
const readMisses = new Map<string, { readonly count: number; readonly since: number }>();
/** The state each open session was last seen in, so a change of it is told from a list that says the same again. */
const standing = new Map<string, string | undefined>();
/** Asks the thread poll to look at its pace again: the session's state, or what the person did, may have made it quicker. */
let rearmPoll: (() => void) | undefined;
/** The list is on screen: the sidebar docked on a wide window, or the phone's drawer open (./CodeSidebarColumn.tsx says). */
let listSeen = false;
/** Every computer linked pushes its list (there is at least one): nothing is left for the ask to find between resyncs. */
const pushedAll = (hosts: Snapshot["hosts"]): boolean => hosts.length > 0 && planeListHosts(hosts, { scripted: false }).size === hosts.length;
/** Asks the list now and sets the pace again; none while no source is attached. */
let listNow: (() => void) | undefined;
export function setListSeen(seen: boolean): void {
  if (seen === listSeen) return;
  listSeen = seen;
  if (seen) listNow?.();
}
/** Sets the thread poll to the pace it now has, slower or quicker: a thread that became followed (or stopped being) is no longer on the pace it was armed for. */
let settlePoll: (() => void) | undefined;

/**
 * How long a thread that has lines to show says nothing of `offline`: a computer that restarts is not reachable for a few seconds, and the person who is
 * reading its thread should not be told it is idle for that. A thread with nothing to show says it at once (it has nothing else to say).
 */
export const OFFLINE_NOTE_AFTER_MS = 10_000;
const sameRefusal = (a: ReadRefused | undefined, b: ReadRefused): boolean => a !== undefined && a.code === b.code && a.detail === b.detail;

function sameTasks(a: readonly CodeTask[], b: readonly CodeTask[]): boolean {
  return (
    a.length === b.length && a.every((task, i) => task.id === b[i]?.id && task.kind === b[i]?.kind && task.state === b[i]?.state && task.text === b[i]?.text)
  );
}

/** What a read that came to nothing is, from a source that gave nothing at all. */
const NO_ANSWER: ReadRefused = { ok: false, code: "no_answer" };

/**
 * What a read from the session's end makes of lines the cache painted: the newest page takes their place whole. The page runs to the session's end, and the lines
 * held are of an earlier read, but there is no telling which of them the page repeats: the host numbers a transcript's RAW lines and describes only some, so the number
 * of the page's first line is no index into the lines held, and keeping a count of them in front of the page showed lines twice. (A session that is no more than a page
 * ahead of the lines painted is not read this way: it is carried on from the host's cursor, `readOpen`, and no line is laid over another.)
 */
export function reconciled(
  _held: Pick<Thread, "lines" | "above" | "hasEarlier">,
  got: Pick<ReadResult, "lines" | "first" | "earlier">,
): Pick<Thread, "lines" | "above" | "hasEarlier"> & { readonly joined: boolean } {
  return { lines: [...got.lines], above: got.first, hasEarlier: got.earlier === true, joined: false };
}

/**
 * The one place a read's lines land in a thread: the first read of a session opened at its end (`fromEnd`: the newest page, which replaces the lines held, or,
 * for lines the cache painted, is settled with them by line number) or any read from the cursor on (its lines are added after the last). The words the person
 * sent that these lines say are done with, and a thread that could not be read says so no more.
 */
export function landed(
  thread: Thread,
  got: ReadResult,
  how: {
    readonly fromEnd: boolean;
    readonly unfollowable: boolean;
    readonly parse: Parameters<typeof settleSent>[2];
    /** The host's record number the read's lines come after: the cursor it was asked from, or, for a page from the end, the line before its first. Words made past it are not settled by it. */
    readonly after?: number;
    /** Words that stand at the end of the lines this read brings (see `pinned`). */
    readonly pinned?: ReadonlySet<string>;
  },
): Thread {
  const { fromEnd, unfollowable } = how;
  const ended = got.state === "ended" && !got.more;
  const settledWith = fromEnd && thread.cached === true ? reconciled(thread, got) : undefined;
  // the page takes the held lines' place whole: what was put at the end of them (the words just sent, a note) stays at the end of the page, as far from it as it was
  const moved = settledWith === undefined ? 0 : settledWith.lines.length - thread.lines.length;
  const top = fromEnd && settledWith?.joined !== true ? 0 : thread.top;
  // a read that settles what the cache painted (the newest page in its place, or the lines after it): none of what it brings is an arrival
  const cachedRead = thread.cached === true;
  const lines = settledWith?.lines ?? (fromEnd ? [...got.lines] : got.lines.length === 0 ? thread.lines : [...thread.lines, ...got.lines]);
  // what stays of the lines held, and so of their marks: the held lines before the page on a join, every held line on a read from the cursor, none on a fresh read
  const keptLines = settledWith?.joined === true ? settledWith.lines.length - got.lines.length : fromEnd ? 0 : thread.lines.length;
  const keeps = !fromEnd || settledWith?.joined === true;
  const syloSaid: readonly SyloMark[] = [
    ...(keeps ? (thread.syloSaid ?? []).filter((mark) => mark.line < top + keptLines) : []),
    ...(got.bySylo ?? []).map((mark) => ({ line: top + keptLines + mark.at, ...(mark.from === undefined ? {} : { from: mark.from }) })),
  ];
  // when the lines were said travel with the lines, as their marks do
  const ats: readonly LineAt[] = [...(keeps ? (thread.ats ?? []).filter((mark) => mark.line < top + keptLines) : []), ...atsOf(got.times, top + keptLines)];
  const shift = <T extends { readonly after: number }>(each: readonly T[]): readonly T[] =>
    moved === 0 ? each : each.map((one) => ({ ...one, after: Math.min(lines.length, Math.max(0, one.after + moved)) }));
  const placed = shift(thread.sent).map((each) => (how.pinned?.has(each.id) ? { ...each, after: lines.length } : each));
  const settled = settleSent(placed, got.lines, how.parse, how.after);
  const taken: readonly SentMark[] = [
    ...(keeps ? (thread.taken ?? []).filter((mark) => mark.line < top + keptLines) : []),
    ...settled.took.map(({ at, block, sent }) => ({
      line: top + keptLines + at,
      block,
      id: sent.id,
      ...(sent.attachments === undefined || sent.attachments.length === 0 ? {} : { attachments: sent.attachments }),
    })),
  ];
  return {
    ...thread,
    lines,
    syloSaid,
    ats,
    taken,
    sent: settled.left,
    markers: shift(thread.markers),
    cursor: fromEnd && thread.cached === true ? got.cursor : Math.max(got.cursor, thread.cursor),
    more: got.more,
    loaded: true,
    asking: false,
    refusal: undefined,
    refusalWaits: undefined,
    cached: undefined,
    final: ended || unfollowable,
    // the thread's first line is the key count's 0 again when a read replaces what is held; lines the cache painted that the read keeps (it joins on to them) stay
    // where they are in the count, so no row on screen changes its key when the read settles them
    top,
    baseline: cachedRead
      ? top + lines.length
      : thread.settled
        ? thread.baseline
        : fromEnd
          ? got.lines.length
          : thread.top + thread.lines.length + got.lines.length,
    settled: thread.settled || !(got.more && got.lines.length > 0),
    loadedAt: thread.loaded ? thread.loadedAt : Date.now(),
    // the host names the tasks at every read it can; a read that names none (an older Sylo or Mac) leaves what was said
    ...(got.tasks === undefined ? {} : { tasks: got.tasks }),
    ...(got.model === undefined ? {} : { model: got.model }),
    ...(fromEnd
      ? {
          above: settledWith === undefined ? got.first : settledWith.above,
          hasEarlier: settledWith === undefined ? got.earlier === true : settledWith.hasEarlier,
        }
      : {}),
  };
}

/**
 * The snapshots that are the kept list (./listKept.ts) and not a computer's answer: a picture of the sessions as they were last seen, drawn until the source's
 * own first list. Nothing acts on one: no session of it is sent to, answered or read as listed, and no computer in it is online.
 */
const keptViews = new WeakSet<Snapshot>();
let lastView: { readonly of: Snapshot; readonly list: KeptList; readonly value: Snapshot } | undefined;

/**
 * What the screens read as the snapshot: the source's own once its first list has come, and until then (also while Remote can't be reached) the list last seen.
 */
export function shownSnapshot(snap: Snapshot, list: KeptList): Snapshot {
  if ((snap.loaded && !snap.unavailable) || !hasKeptList(list)) return snap;
  if (lastView?.of === snap && lastView.list === list) return lastView.value;
  const told = new Set(snap.hosts.map((h) => h.id));
  // a picture, not a claim: a computer is not drawn online, and a session that was working or asking is drawn waiting (no spinner, no needs-you dot, nothing to stop or answer)
  const value: Snapshot = {
    ...snap,
    // while no computer has been heard from and nothing is missed yet, a kept computer's presence is unknown, not off (./presence.ts)
    hosts: [
      ...snap.hosts,
      ...list.hosts
        .filter((h) => !told.has(h.id))
        .map((h) => ({ ...h, online: false, ...(h.label === "" ? { label: t`Your Mac`, unnamed: true as const } : {}) }))
        .map((h) => (snap.hosts.length === 0 && !snap.unavailable ? { ...h, unheard: true as const } : h)),
    ],
    sessions: list.sessions.map((s) =>
      s.state === "working" || s.state === "asking" || s.state === "needs_computer" ? { ...s, state: "waiting" as const } : s,
    ),
    asks: [],
  };
  keptViews.add(value);
  lastView = { of: snap, list, value };
  return value;
}

let remembered: Pick<Snapshot, "hosts" | "sessions"> | undefined;
/** A list the source gave is the one to draw next launch: kept, once for each change of it (the snapshot shares what did not change). */
function rememberList(snap: Snapshot): void {
  if (!snap.loaded || snap.unavailable) return;
  if (remembered?.hosts === snap.hosts && remembered.sessions === snap.sessions) return;
  remembered = { hosts: snap.hosts, sessions: snap.sessions };
  useListKept.getState().keep(snap);
}

/** Whether a snapshot is the kept list (./listKept.ts) and not a computer's answer. */
export function isKeptView(snap: Snapshot): boolean {
  return keptViews.has(snap);
}

/** Whether the computer's own list names this very session now: a kept list, a list that could not be had, a computer that is away and a stand-in answer nothing. */
export function listNames(snap: Snapshot, session: Session): boolean {
  if (!snap.loaded || snap.unavailable || keptViews.has(snap) || snap.sessions.find((s) => s.key === session.key) !== session) return false;
  return awayOf(snap.hosts.find((h) => h.id === session.hostId)) === undefined;
}

/**
 * The record of sessions seen running elsewhere after a list lands: those the list marks are added, those the list no longer names are dropped (a kept picture
 * is not a list and changes nothing). Same object back when nothing changed.
 */
function elsewhereAfter(was: Readonly<Record<string, Elsewhere>>, snap: Snapshot): Readonly<Record<string, Elsewhere>> {
  if (!snap.loaded || snap.unavailable) return was;
  const next: Record<string, Elsewhere> = {};
  const listed = new Set<string>();
  for (const s of snap.sessions) {
    listed.add(s.key);
    if (s.deliver) continue;
    if (s.elsewhere) next[s.key] = s.elsewhere;
    else if (was[s.key]) next[s.key] = was[s.key] as Elsewhere;
  }
  const keys = Object.keys(next);
  if (keys.length === Object.keys(was).length && keys.every((k) => was[k] === next[k])) return was;
  return next;
}

export const useCode = create<CodeState>((set, get) => {
  const shown = (snap: Snapshot): Snapshot => shownSnapshot(snap, useListKept.getState().list);
  // the kept list, drawn before any source is attached: no black first frame, and the thread of the session left open opens on its kept lines
  const paintKept = () => {
    if (get().source !== undefined) return;
    const next = shown(EMPTY);
    if (get().snapshot !== next) set({ snapshot: next });
  };
  useListKept.subscribe(paintKept);
  const sessionOf = (key: string | undefined) => {
    const { snapshot } = get();
    return keptViews.has(snapshot) ? undefined : snapshot.sessions.find((s) => s.key === key);
  };
  const keptSessionOf = (key: string | undefined): Session | undefined => {
    const { snapshot } = get();
    return keptViews.has(snapshot) ? snapshot.sessions.find((s) => s.key === key) : undefined;
  };
  /** A session the list does not name while its computer is away or a send of it is open: where its words go, so the thread keeps its composer (./presence.ts). */
  const standInOf = (key: string | undefined): Session | undefined => {
    const { snapshot, threads } = get();
    if (key === undefined || keptViews.has(snapshot) || !snapshot.loaded) return undefined;
    return unlistedOf({ key, sent: threads[key]?.sent ?? [], keptHost: keptHostOf(key), hosts: snapshot.hosts }).session;
  };
  /**
   * The session a read of `key` is for: the list's own, or, before the list has come, one made of the computer the cache index names for it, so the read need not
   * wait for the list (a session of the person's own, which is the only kind the index holds). With no kept computer it waits for the list.
   */
  const readSession = (key: string | undefined): Session | undefined => {
    const listed = sessionOf(key);
    if (listed !== undefined || key === undefined || get().snapshot.loaded || get().source?.kind !== "live") return listed;
    // the kept list names the computer of a session of the person's own, as the cache's index does
    const host = get().snapshot.sessions.find((x) => x.key === key && x.session !== undefined && x.run === undefined)?.hostId ?? keptHostOf(key);
    return host === undefined
      ? undefined
      : { key, hostId: host, run: undefined, session: key, folder: "", title: "", state: "waiting", at: 0, harness: "claude" };
  };
  const patch = (key: string, change: (t: Thread) => Thread) => set((s) => ({ threads: { ...s.threads, [key]: change(s.threads[key] ?? BLANK) } }));
  /** The thread's lines are another computer's: it starts over, and nothing is painted for it until a read of the computer the list names comes. */
  const startOver = (key: string): void => {
    painter.delete(key);
    patch(key, (t) => ({
      ...t,
      lines: [],
      syloSaid: [],
      ats: [],
      taken: [],
      cursor: 0,
      top: 0,
      baseline: 0,
      above: undefined,
      hasEarlier: false,
      loaded: false,
      settled: false,
      cached: undefined,
    }));
  };
  /**
   * What the person said here is kept on this device (not a scripted host's): the words sent to a run or to a session of their own, every row in its state, so a
   * reload does not lose a message that went or did not. The notes of the person's acts are a run's alone (their place is a place in the run's lines).
   */
  const keep = (key: string) => {
    const session = sessionOf(key);
    const thread = get().threads[key];
    if (get().source?.kind !== "live" || thread === undefined) return;
    const host = session?.hostId ?? thread.sent[0]?.to.host ?? useWords.getState().runs[key]?.host;
    if (host === undefined) return;
    const isRun = session !== undefined ? session.run !== undefined : thread.sent.some((m) => m.to.run !== undefined);
    useWords.getState().keep(key, host, () => ({ sent: thread.sent, ...(isRun ? { markers: thread.markers } : {}) }));
  };
  /** One list at a time: a tick that finds one still on its way waits for the next. */
  async function relist(source: CodeSource): Promise<void> {
    if (listing?.source === source) return listing.done;
    const done = source.refresh();
    listing = { source, done };
    try {
      await done;
    } finally {
      if (listing?.done === done) listing = undefined;
    }
  }

  /**
   * The page above the lines a session opened at its end shows: the one read that ends before the first line held, put in front of the lines. One page at a
   * time, and only when the person has scrolled to the top (the list asks, ./RemoteThread.tsx). What was sent from here and the notes of the person's acts
   * stay at the lines they were put at, so nothing the person reads moves.
   */
  async function loadEarlier(key: string): Promise<boolean> {
    const { source } = get();
    const session = sessionOf(key);
    const held = get().threads[key];
    if (!source?.readTail || !session || held?.above === undefined || !held.hasEarlier || held.paging) return false;
    const before = held.above;
    patch(key, (t) => ({ ...t, paging: true }));
    let page: ReadAnswer | undefined;
    try {
      page = await source.readTail(session, { before });
    } catch {
      page = undefined;
    }
    // the thread moved on meanwhile (another source, or the newest page came and took the lines held, with another place above them): an answer is not for it, and the
    // page it was is over, so the next can be asked for (a thread left `paging` could never read above again, and held its rows in place for good)
    if (get().source !== source) return false;
    if (get().threads[key]?.above !== before) {
      patch(key, (t) => ({ ...t, paging: false }));
      return false;
    }
    // a page that fails leaves the thread as it was, and the next time the top is reached asks again; one that reaches no further up is the end of what is above
    if (page === undefined || isRefused(page) || page.first === undefined) {
      patch(key, (t) => ({ ...t, paging: false }));
      return false;
    }
    const got = page;
    const first = page.first;
    if (first >= before) {
      patch(key, (t) => ({ ...t, paging: false, hasEarlier: false }));
      return false;
    }
    const added = got.lines.length;
    patch(key, (t) => ({
      ...t,
      lines: [...got.lines, ...t.lines],
      syloSaid: [
        ...(got.bySylo ?? []).map((mark) => ({ line: t.top - added + mark.at, ...(mark.from === undefined ? {} : { from: mark.from }) })),
        ...(t.syloSaid ?? []),
      ],
      ats: [...atsOf(got.times, t.top - added), ...(t.ats ?? [])],
      top: t.top - added,
      sent: t.sent.map((s) => ({ ...s, after: s.after + added })),
      markers: t.markers.map((m) => ({ ...m, after: m.after + added })),
      above: first,
      hasEarlier: got.earlier === true,
      paging: false,
    }));
    return true;
  }

  /**
   * Reads the open session from its cursor, one read at a time; a change that comes during one asks for another. A session the person started opens with one
   * call, the `last` read; a read that brings nothing new touches nothing.
   */
  function readAgainUnsent(key: string): void {
    if (unsentRetry !== undefined) return;
    unsentRetry = setTimeout(() => {
      unsentRetry = undefined;
      if (get().openKey === key && foreground.active()) void readOpen();
    }, NOT_SENT_RETRY_MS);
  }

  async function readOpen(moved = false): Promise<void> {
    if (reading !== undefined) {
      // a session the list has not placed is read by the read on its way; nothing else asks for a second (a move told is news, and is read after)
      if (!moved && sessionOf(get().openKey) === undefined && readingKey === get().openKey) return;
      again = true;
      return;
    }
    const { source, openKey } = get();
    const session = readSession(openKey);
    // a session whose folder is not turned on is listed and never read: the computer answers it as one that is not there
    if (!source || !session || !openKey || session.readable === false) return;
    // a thread that is still being read in for the first time is not news: only lines that come to one already on screen make it move
    const onScreen = (get().threads[openKey] ?? BLANK).loaded;
    readingKey = openKey;
    reading = (async () => {
      let more = true;
      while (more) {
        let thread = get().threads[openKey] ?? BLANK;
        // lines painted for another computer's session of this id are not this one's: it starts over (the cache's, or a read sent before the list placed it)
        const paintedFrom = painter.get(openKey);
        if (paintedFrom !== session.hostId && (thread.cached === true || paintedFrom !== undefined)) {
          startOver(openKey);
          thread = get().threads[openKey] ?? BLANK;
        }
        // A session the person started is opened at its end: its newest page in one call (client protocol, rule 844). A source or a Mac that cannot says so by
        // giving nothing, or `unsupported`, or a page from the start with no word of what is above, and the read goes on from the first line as ever.
        // (lines the cache painted are settled the same way: by the newest page, line by line)
        const opening =
          ((!thread.loaded && thread.cursor === 0 && thread.lines.length === 0) || thread.cached === true) &&
          session.session !== undefined &&
          session.run === undefined;
        // the bones are for the first read only: a read that is asked again after a refusal does not bring them back
        if (!thread.loaded && !thread.asking && thread.refusal === undefined) patch(openKey, (t) => ({ ...t, asking: true }));
        // the thread asks to be told when its session grows, where the connection can: a session of the person's own, never a run
        const follow = source.takesFollow?.() === true && session.session !== undefined && session.run === undefined;
        readingFrom = session.hostId;
        let answer: ReadAnswer | undefined;
        let askedLast = false;
        // lines the cache painted are carried on from the host's own cursor they were read to, when what came after them is one page or less: those lines are exactly the
        // ones that follow, none twice and none left out (a page of the newest lines could only be laid over them by a number, and the host's numbers are raw line numbers,
        // which the count of lines held is not). More than a page behind, or when the lines painted do not say where the page above them begins (a slot that left lines out), the newest page, asked at the same time, takes their place.
        let resumed = false;
        try {
          const newest =
            opening && source.readTail !== undefined
              ? follow
                ? source.readTail(session, { last: true }, true)
                : source.readTail(session, { last: true })
              : undefined;
          const resume =
            opening && thread.cached === true && thread.cursor > 0 && thread.cursor < TAIL_CURSOR_CAP && (thread.above !== undefined || !thread.hasEarlier)
              ? follow
                ? source.read(session, thread.cursor, true)
                : source.read(session, thread.cursor)
              : undefined;
          const [next, tail] = await Promise.all([resume?.catch(() => undefined), newest]);
          if (next !== undefined && !isRefused(next) && !next.more && next.cursor >= thread.cursor) {
            answer = next;
            resumed = true;
          } else if (tail !== undefined) {
            answer = tail;
            if (isRefused(answer) && answer.code === "unsupported") answer = undefined;
            else askedLast = answer !== undefined;
          }
          answer ??= await (follow ? source.read(session, thread.cursor, true) : source.read(session, thread.cursor));
        } catch {
          answer = NO_ANSWER;
        }
        // an answer that comes after the source was swapped or the thread's place moved is not this thread's: nothing is added twice or out of place
        if (get().source !== source || (get().threads[openKey] ?? BLANK).cursor !== thread.cursor) return;
        // the list came while the read was on its way and put the session on another computer: this answer is that computer's no longer; the next read starts over
        if (sessionOf(openKey) !== undefined && sessionOf(openKey)?.hostId !== session.hostId) {
          again = true;
          return;
        }
        const now = get().threads[openKey] ?? BLANK;
        // whatever this read brings, the thread's lines are from this computer from here on
        if (!isRefused(answer)) painter.set(openKey, session.hostId);
        // the host's word that it tells when this session moves (a refusal or an answer without it is not followed: the timers read it, as ever)
        if (!isRefused(answer) && answer.follows === true) {
          if (!following.has(openKey)) {
            following.add(openKey);
            settlePoll?.();
          }
        } else if (following.delete(openKey)) settlePoll?.();
        if (isRefused(answer)) {
          // a read that never left this device is no miss of the computer: nothing is counted or said (the app's connection bar speaks for a dropped connection), and it
          // is asked again when the connection is back
          if (isNotSent(answer.code)) {
            readAgainUnsent(openKey);
            return;
          }
          // a miss for now (the line was busy, the answer late) is tried again soon and says nothing until it repeats; the thread keeps what it had either way
          if (REMOTE_TRANSIENT_CODES.has(answer.code)) {
            const run = noteMiss(readMisses.get(openKey), Date.now());
            readMisses.set(openKey, run);
            if (!saysMiss(run, Date.now())) {
              rearmPoll?.();
              return;
            }
          } else if (answer.code === "offline" && now.refusal === undefined && (now.loaded || now.cached === true)) {
            // a thread with lines to show that finds its computer unreachable: that is a restart until it lasts, so it is tried again within seconds and says nothing
            // for the first `OFFLINE_NOTE_AFTER_MS` (a count of 1 keeps the quick retry pace of a miss, however many reads it takes)
            const since = readMisses.get(openKey)?.since ?? Date.now();
            if (Date.now() - since < OFFLINE_NOTE_AFTER_MS) {
              readMisses.set(openKey, { count: 1, since });
              rearmPoll?.();
              return;
            }
            readMisses.delete(openKey);
            quietRead(openKey);
          } else {
            // a definite word of the computer or your Sylo: said at once, and read again slowly
            readMisses.delete(openKey);
            quietRead(openKey);
          }
          // the same refusal again is no news
          if (now.asking || !sameRefusal(now.refusal, answer))
            patch(openKey, (t) => ({
              ...t,
              asking: false,
              refusal: { ok: false, code: answer.code, detail: answer.detail },
              refusalWaits: waitsOf(answer.code, session.hostId),
            }));
          return;
        }
        readMisses.delete(openKey);
        const got = answer;
        // a Mac that cannot read from the end answers `last` with a page from the first line: nothing the cache painted lines up with it, so the thread starts over
        if (thread.cached === true && askedLast && got.first === undefined) {
          patch(openKey, (t) => ({
            ...t,
            lines: [],
            syloSaid: [],
            ats: [],
            taken: [],
            cursor: 0,
            top: 0,
            baseline: 0,
            above: undefined,
            hasEarlier: false,
            loaded: false,
            settled: false,
            cached: undefined,
          }));
          continue;
        }
        const fromEnd = opening && got.first !== undefined;
        const unfollowable = fromEnd && got.cursor >= TAIL_CURSOR_CAP;
        const ended = got.state === "ended" && !got.more;
        if (
          !fromEnd &&
          !resumed &&
          now.loaded &&
          now.refusal === undefined &&
          got.lines.length === 0 &&
          got.cursor <= now.cursor &&
          got.more === now.more &&
          ended === now.final &&
          (got.tasks === undefined || sameTasks(got.tasks, now.tasks)) &&
          (got.model === undefined || got.model === now.model)
        ) {
          // nothing came: no line, no change of state, no move of the cursor. The thread is not touched, and the poll slows down.
          quietRead(openKey);
          return;
        }
        quietReads.delete(openKey);
        // lines that come to a thread already on screen: the next read is not ten seconds away, because more are likely to follow (a session driven from
        // elsewhere never says it is working)
        if (onScreen && !opening && got.lines.length > 0) moving.add(openKey);
        const parse = harnessOf(session.harness).parse;
        // the host's record number these lines come after: words made past it are not settled by a line of this read, which may predate them
        const readAfter = fromEnd ? Math.max(0, (got.first ?? 1) - 1) : thread.cursor;
        const tooLong = t`This conversation is too long to follow here. Its newest lines are shown.`;
        patch(openKey, (t) => {
          const next = landed(t, got, { fromEnd, unfollowable, parse, after: readAfter, pinned });
          return unfollowable
            ? {
                ...next,
                markers: [...t.markers, { id: newId(), text: tooLong, after: got.lines.length }],
              }
            : next;
        });
        const landedSent = get().threads[openKey]?.sent ?? [];
        for (const m of thread.sent) pinned.delete(m.id);
        // words whose line may be among those this read passed (made when the thread held lines past where it began) are owed a read after their own place
        for (const m of landedSent) if (m.state.kind !== "not_sent" && (m.seen ?? 0) > readAfter) owed.add(m.id);
        if (landedSent.length !== thread.sent.length) keep(openKey);
        if (owed.size > 0) void settleOwed(openKey, session, source);
        rearmPoll?.();
        // a read that moved the cursor on is the only one that may be followed by another: a host that keeps saying more from the same place ends it
        more = got.more && got.lines.length > 0 && got.cursor > thread.cursor && !unfollowable;
      }
    })().finally(() => {
      reading = undefined;
      readingFrom = undefined;
      readingKey = undefined;
      if (again) {
        again = false;
        void readOpen();
      }
    });
    await reading;
  }

  /**
   * Reads, for words that a read could not settle (`owed`), the lines after the place the thread stood at when they were sent, and lets those lines settle them. The
   * lines are not added to the thread (the poll and the page it holds have them already, or will); they only end the words they say. One read for each place, the
   * oldest first, so words are only ever settled by lines known to come after them. A read that fails leaves them owed, for the next one that lands.
   */
  async function settleOwed(key: string, session: Session, source: CodeSource): Promise<void> {
    if (settlingOwed.has(key)) return;
    settlingOwed.add(key);
    try {
      for (const id of [...owed]) if (!(get().threads[key]?.sent ?? []).some((m) => m.id === id)) owed.delete(id);
      const ids = new Set(owed);
      const places = [...new Set((get().threads[key]?.sent ?? []).filter((m) => ids.has(m.id)).map((m) => m.seen ?? 0))].sort((a, b) => a - b);
      const parse = harnessOf(session.harness).parse;
      for (const place of places) {
        const lines: string[] = [];
        let cursor = place;
        for (let page = 0; page < OWED_PAGES; page += 1) {
          let answer: ReadAnswer;
          try {
            answer = await source.read(session, cursor);
          } catch {
            return;
          }
          if (get().source !== source) return;
          if (isRefused(answer)) return;
          lines.push(...answer.lines);
          if (!answer.more || answer.lines.length === 0 || answer.cursor <= cursor) break;
          cursor = answer.cursor;
        }
        const thread = get().threads[key];
        if (thread === undefined) return;
        const settled = settleSent(thread.sent, lines, parse, place);
        const gone = new Set(thread.sent.filter((m) => !settled.left.includes(m)).map((m) => m.id));
        for (const m of thread.sent) if ((m.seen ?? 0) <= place) owed.delete(m.id);
        if (gone.size > 0) {
          patch(key, (t) => ({ ...t, sent: t.sent.filter((m) => !gone.has(m.id)) }));
          keep(key);
        }
      }
    } finally {
      settlingOwed.delete(key);
    }
  }

  /**
   * The conversation a run carries on: the session it resumed, read from its own transcript (the same `remote_read` any session has), and only its last
   * lines kept. It is read from its end, in one call; a connection or a Mac that cannot read from the end (below minor 229) gets it read forward from the first
   * line, a page at a time, as before. A session that cannot be read (older than the week the host lists, or gone) leaves the run's own lines alone.
   */
  async function readEarlier(key: string): Promise<void> {
    const { source } = get();
    const run = sessionOf(key);
    if (!source || run?.resumes === undefined) return;
    const target = carriedOn(run, run.resumes);
    patch(key, (t) => ({ ...t, earlierDone: false }));
    let newest: ReadAnswer | undefined;
    try {
      newest = source.readTail === undefined ? undefined : await source.readTail(target, { last: true });
    } catch {
      newest = undefined;
    }
    if (get().source !== source) return;
    let lines: string[] = [];
    // when each of `lines` was said (0: not known), kept in step with them
    let times: number[] = [];
    let above: { readonly first: number; readonly has: boolean } | undefined;
    if (newest !== undefined && !isRefused(newest) && newest.first !== undefined) {
      lines = [...newest.lines];
      times = newest.lines.map((_, i) => newest.times?.[i] ?? 0);
      above = { first: newest.first, has: newest.earlier === true };
    } else if (newest === undefined || (isRefused(newest) && newest.code === "unsupported") || (!isRefused(newest) && newest.first === undefined)) {
      let cursor = 0;
      for (let page = 0; page < FORWARD_PAGES; page++) {
        let result: ReadAnswer | undefined;
        try {
          result = await source.read(target, cursor);
        } catch {
          result = undefined;
        }
        if (get().source !== source) return;
        if (result === undefined || isRefused(result)) break;
        lines = [...lines, ...result.lines].slice(-EARLIER_LINES);
        times = [...times, ...result.lines.map((_, i) => result.times?.[i] ?? 0)].slice(-EARLIER_LINES);
        cursor = Math.max(result.cursor, cursor);
        if (!result.more || result.lines.length === 0) break;
      }
    }
    patch(key, (t) => ({
      ...t,
      earlier: lines.slice(-EARLIER_LINES),
      earlierAts: atsOf(times.slice(-EARLIER_LINES), 0),
      earlierTop: 0,
      earlierAbove: above?.first,
      earlierHas: above?.has ?? false,
      earlierDone: true,
    }));
  }

  /** The session a run carries on, as the list names it, or as it stood when the run began. */
  function carriedOn(run: Session, key: string): Session {
    return (
      sessionOf(key) ?? {
        key,
        hostId: run.hostId,
        run: undefined,
        session: key,
        resumes: undefined,
        folder: run.folder,
        title: run.title,
        state: "ended",
        at: run.at,
        harness: run.harness,
      }
    );
  }

  /** The page above the conversation a run carries on, as `loadEarlier` brings the page above a session's lines: one at a time, put in front, nothing on screen moved. */
  async function loadCarried(key: string): Promise<boolean> {
    const { source } = get();
    const run = sessionOf(key);
    const held = get().threads[key];
    if (!source?.readTail || run?.resumes === undefined || held?.earlierAbove === undefined || !held.earlierHas || held.paging) return false;
    const before = held.earlierAbove;
    patch(key, (t) => ({ ...t, paging: true }));
    let page: ReadAnswer | undefined;
    try {
      page = await source.readTail(carriedOn(run, run.resumes), { before });
    } catch {
      page = undefined;
    }
    // as `loadEarlier`: an answer for a thread that has moved on is let go, and the page it was is over
    if (get().source !== source) return false;
    if (get().threads[key]?.earlierAbove !== before) {
      patch(key, (t) => ({ ...t, paging: false }));
      return false;
    }
    if (page === undefined || isRefused(page) || page.first === undefined) {
      patch(key, (t) => ({ ...t, paging: false }));
      return false;
    }
    const got = page;
    const first = page.first;
    if (first >= before) {
      patch(key, (t) => ({ ...t, paging: false, earlierHas: false }));
      return false;
    }
    patch(key, (t) => ({
      ...t,
      earlier: [...got.lines, ...t.earlier],
      earlierAts: [...atsOf(got.times, t.earlierTop - got.lines.length), ...(t.earlierAts ?? [])],
      earlierTop: t.earlierTop - got.lines.length,
      earlierAbove: first,
      earlierHas: got.earlier === true,
      paging: false,
    }));
    return true;
  }

  /** What words to `session` go with now: the change its chips say (./choices.ts `settingsFor`), or nothing. */
  function changeFor(session: Session, lines: readonly string[], model?: string, forks?: boolean): Change | undefined {
    return settingsFor(session, lines, usePicks.getState().by[session.key], model, forks).change;
  }

  /**
   * The one way words go to a session, whichever path asks (a send, a try again, the words that answer a question): they go with `change`, the thread keeps
   * why they were not taken when they were not.
   */
  async function deliver(
    source: CodeSource,
    session: Session,
    words: string,
    change: Change | undefined,
    attachments?: readonly AttachmentRef[],
    /** The request id these words go under: the same id again is the same send, which the computer answers once. */
    key?: string,
    again?: "send",
  ): Promise<Outcome> {
    const ids = attachments === undefined || attachments.length === 0 ? undefined : attachments.map((each) => each.id);
    const outcome =
      key === undefined
        ? ids === undefined
          ? await source.send(session, words, change)
          : await source.send(session, words, change, ids)
        : again === undefined
          ? await source.send(session, words, change, ids, key)
          : await source.send(session, words, change, ids, key, again);
    // only a definite no is said under the composer, with what it waits for to be stale; words that may have landed are checked, and say so on their row (./send-row.ts)
    // (a `not_found` of words that carried pictures or files is told as theirs: the wire has no detail for it, so the thread marks it itself)
    patch(session.key, (t) => {
      // words that wait for a connection say so on their row and in the thread's top bar, not under the composer as a refusal
      if (outcome.ok || !definiteOf(outcome) || awaitsConnection(outcome)) return { ...t, problem: undefined };
      const waitsFor = waitsOf(outcome.code, session.hostId);
      const detail = notFoundDetail(outcome.code, outcome.detail, ids === undefined ? undefined : "attached");
      return { ...t, problem: { code: outcome.code, detail, ...(waitsFor === undefined ? {} : { waitsFor }) } };
    });
    return outcome;
  }

  /**
   * The open session's lines are kept in the cache from the moment its computer is known (./kept.ts): only a session of the person's own, which is the only
   * kind read from its end and the only kind a later visit could settle by line number.
   */
  function keepOpen(key: string | undefined, opened = false): void {
    const session = sessionOf(key);
    if (key === undefined || session === undefined || session.session === undefined || session.run !== undefined) return;
    // by computer and session: one id on another computer is another slot. A slot the index gave back is kept again when its session is next opened; a
    // change of the list leaves one that is kept as it is (opening it again is what makes it the newest)
    if (!opened && isKeeping(session.hostId, key)) return;
    keepThread(useCode, key, session.hostId, () => sessionOf(key)?.hostId);
  }

  /**
   * Takes back the words kept for a session (./words.ts): a reload while the computer is away keeps the row, in doubt, never on its way forever. They are read from the
   * store, and from the sealed slot itself when the cache is open, since the store may have been written to before it opened. A row the thread holds is not added
   * twice, and an open one is in doubt (`load`): nothing is checked or sent until the computer is back (`checkUnknown` asks only when it is up).
   */
  function restoreSaid(key: string): void {
    const now = Date.now();
    const mem = useWords.getState().runs[key];
    const disk = isCacheOpen() ? readCached(WORDS_SLOT, isKeptWords)?.runs[key] : undefined;
    const kept = [mem, disk === undefined ? undefined : { ...disk, sent: afterRestart(disk.sent, disk.host, key, now) }].filter((run) => run !== undefined);
    if (kept.length === 0) return;
    const held = get().threads[key]?.sent ?? [];
    const have = new Set(held.map((m) => m.id));
    const rows: Sent[] = [];
    for (const run of kept)
      for (const m of run.sent) {
        if (have.has(m.id)) continue;
        have.add(m.id);
        rows.push(isOpen(m.state) ? { ...m, state: next(m.state, { on: "load", now }).state } : m);
      }
    const said = kept[0];
    if (rows.length === 0 && said?.first === undefined && (said?.markers.length ?? 0) === 0) return;
    for (const m of rows) pinned.add(m.id);
    patch(key, (t) => ({
      ...t,
      first: t.first ?? said?.first,
      sent: rows.length === 0 ? t.sent : [...rows.map((m) => ({ ...m, after: t.lines.length })), ...t.sent].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)),
      markers: t.markers.length === 0 ? [...(said?.markers ?? [])] : t.markers,
    }));
    if (rows.length > 0) keep(key);
    checkUnknown(undefined, key);
    void flushQueued(key);
  }

  /**
   * Paints what the cache holds of a session that has no lines yet, in the frame it opens in: no read is waited for. The `last` read that follows settles the
   * lines by line number (`landed`). A cache that is not open yet (a launch still reading its shelf) paints them the moment it is, if the thread has nothing then.
   */
  function seedFromCache(key: string): void {
    waitingSeed?.();
    waitingSeed = undefined;
    if (!isCacheOpen()) {
      const stop = onCacheOpen(() => {
        stop();
        waitingSeed = undefined;
        if (get().openKey === key) {
          restoreSaid(key);
          seedFromCache(key);
        }
      });
      waitingSeed = stop;
      return;
    }
    const held = get().threads[key] ?? BLANK;
    if (held.loaded || held.lines.length > 0 || held.cursor !== 0) return;
    const session = sessionOf(key);
    if (session !== undefined && (session.session === undefined || session.run !== undefined)) return;
    // the session's own computer, when the list has it; before it has, the one the index names for this session
    const host = session?.hostId ?? keptHostOf(key);
    const kept = host === undefined ? undefined : readKeptThread(key, host);
    if (host === undefined || kept === undefined) return;
    painter.set(key, host);
    patch(key, (t) => ({
      ...t,
      lines: [...kept.lines],
      // words restored before the lines were painted (a reload: the cache opens after, or just before, the thread) stand after the last of them
      sent: t.sent.map((m) => (pinned.has(m.id) ? { ...m, after: kept.lines.length } : m)),
      cursor: kept.cursor,
      // 0 is "not known" (a slot that left lines out): nothing is read above until the newest page says where it begins
      above: kept.above === 0 ? undefined : kept.above,
      hasEarlier: kept.earlier,
      loaded: true,
      asking: false,
      settled: true,
      loadedAt: Date.now(),
      top: kept.top ?? 0,
      syloSaid: kept.sylo ?? [],
      ats: kept.ats ?? [],
      baseline: (kept.top ?? 0) + kept.lines.length,
      earlierDone: true,
      final: false,
      more: false,
      cached: true,
    }));
  }

  /**
   * A read sent before the list came (to the computer the cache names) is the open's read: a change that is not the list asks for no second, and a list that places
   * the session on the computer that read went to (or painted) asks for none either. A list that places it elsewhere is read on, after the thread starts over.
   */
  function readStands(key: string | undefined, listWas: boolean): boolean {
    if (key === undefined) return false;
    const thread = get().threads[key];
    const listed = sessionOf(key);
    if (listed === undefined) return (reading !== undefined && readingKey === key) || thread?.loaded === true || thread?.refusal !== undefined;
    if (listWas) return false;
    if (reading !== undefined && readingKey === key && readingFrom === listed.hostId) return true;
    return painter.get(key) === listed.hostId && thread?.loaded === true && thread.refusal === undefined;
  }

  /**
   * The source whose push came while Remote was not in front (another tab, the app away): nothing Remote draws is on show, so the push is not published, and the
   * latest state is read from the source when Remote comes back (`foreground.onActive`), in one set. What stays live while hidden is the source's own, not the screens'.
   */
  let pushHeld: CodeSource | undefined;

  /** `read`: read the open thread when the push calls for one. The come-back path reads it itself, so it publishes with `read` false. */
  function onChange(source: CodeSource, read = true): void {
    if (!foreground.active()) {
      pushHeld = source;
      return;
    }
    const listWas = get().snapshot.loaded;
    const was = new Set(
      get()
        .snapshot.hosts.filter((h) => h.online)
        .map((h) => h.id),
    );
    const told = source.snapshot();
    set({ snapshot: shown(told), elsewhere: elsewhereAfter(get().elsewhere, told) });
    rememberList(told);
    // lines of another computer than the one the list now names are not shown, whatever read is on its way or whether any can start
    for (const [key, host] of [...painter]) {
      const listed = sessionOf(key);
      if (listed !== undefined && listed.hostId !== host) startOver(key);
    }
    keepOpen(get().openKey);
    // the first list in: words kept from before (a run's) that are in doubt are checked with the computer, which is there now
    if (!listWas && told.loaded) checkUnknown(undefined);
    // a computer that is listed online now and was not: the words in doubt for it are checked and the ones that wait go. Its return can be told before this list is published
    // (the app was not in front, or the list came after the word), when `onCameBack` found it still away, and nothing else would ask again: a row is never left in doubt
    if (told.hosts.some((h) => h.online && !was.has(h.id))) {
      checkUnknown(undefined);
      flushAll();
    }
    // the session's state moved (it began to work, or stopped): what was quiet before is not news about what is quiet now
    const { openKey } = get();
    const state = sessionOf(openKey)?.state;
    if (openKey !== undefined && state !== standing.get(openKey)) {
      standing.set(openKey, state);
      quietReads.delete(openKey);
    }
    // a thread that shows a refusal is never one `readStands` holds back, so the computer's return reads it (a read already on its way takes the one more that
    // follows it, however many times the computer came back meanwhile)
    // (and a read that could not leave this device is asked again by anything the connection tells, not only by its own timer)
    if (read && (unsentRetry !== undefined || !readStands(openKey, listWas))) void readOpen();
    // a session that began to work is read every two seconds from here, not when the slow poll next comes round
    rearmPoll?.();
  }

  /** The computer told that the open session grew: it is read now (a burst is one read on its way and one after: `readOpen`'s own). Any other session's news is not this thread's. */
  function onMoved(source: CodeSource, moved: Moved): void {
    const { openKey } = get();
    if (get().source !== source || openKey === undefined || !foreground.active()) return;
    const session = readSession(openKey);
    if (session === undefined || session.run !== undefined || session.session !== moved.session || session.hostId !== moved.hostId) return;
    void readOpen(true);
  }

  /**
   * Every kept word of a run still on its way when its source goes is in doubt: its answer and its check go with the source, so it is looked into again (`unknown`)
   * when the computer is next reached. Nothing is sent: a check never writes.
   */
  function parkKept(): void {
    const { runs, keep: kept } = useWords.getState();
    const now = Date.now();
    for (const [key, run] of Object.entries(runs)) {
      if (!run.sent.some((m) => isOpen(m.state))) continue;
      kept(key, run.host, (was) => ({ sent: (was?.sent ?? []).map((m) => ({ ...m, state: next(m.state, { on: "load", now }).state })) }));
    }
  }

  /** Whether the link to Sylo and this computer are both up now: the only time a check can be asked. The link is read from the link, not from the last list, which says it was up while the device is offline. */
  const isUp = (host: string): boolean => {
    const { snapshot, source } = get();
    return (
      source?.welcomed?.() !== false &&
      !keptViews.has(snapshot) &&
      snapshot.loaded &&
      !snapshot.unavailable &&
      snapshot.hosts.some((h) => h.id === host && h.online)
    );
  };

  /**
   * The session a row's words go to: the row's own handle, but re-resolved from the list at each send, check and Retry, so a run that was carried on or rebuilt is addressed
   * by its CURRENT run (or its session when it has none), never by a dead run id the computer answers `not_found` to. A session the list does not name keeps the row's handle,
   * so a check never depends on the list still naming it.
   */
  const targetOf = (key: string, to: RowTo): Session => {
    const listed =
      sessionOf(key) ?? (to.session === undefined ? undefined : get().snapshot.sessions.find((s) => s.hostId === to.host && s.session === to.session));
    return {
      ...(listed ?? { key, folder: "", title: "", state: "waiting" as const, at: 0, harness: "claude" as const }),
      key,
      hostId: to.host,
      run: listed === undefined ? to.run : listed.run,
      session: listed === undefined ? to.session : (listed.session ?? to.session),
    };
  };

  /**
   * The one place a row's delivery changes: the event goes through the machine (./send-row.ts), and the store keeps what it comes to and runs the checks it asks for.
   * An event for a row that is gone (its line came and ended it) is nothing.
   */
  function rowEvent(key: string, id: string, event: RowEvent): void {
    const row = get().threads[key]?.sent.find((m) => m.id === id);
    if (row === undefined) return;
    const { state, effects } = next(row.state, event);
    if (state !== row.state) {
      patch(key, (t) => ({ ...t, sent: t.sent.map((m) => (m.id === id ? { ...m, state } : m)) }));
      keep(key);
    }
    for (const effect of effects) void (effect.do === "check" ? runCheck(key, id, effect.key) : runResend(key, id, effect.key));
  }

  /**
   * The same words go again under the same key, once, for a computer that keeps no record of keys but still answers a repeat of the call from its last ten minutes
   * (`RESEND_WITHIN_MS`): the machine only asks for it inside that time. The answer goes to the row as a send's own does.
   */
  const resent = new Set<string>();
  async function runResend(key: string, id: string, under: string): Promise<void> {
    const { source } = get();
    const row = get().threads[key]?.sent.find((m) => m.id === id);
    if (!source || row === undefined) return;
    resent.add(under);
    const outcome = await deliver(source, targetOf(key, row.to), row.text, row.change, row.attachments, under);
    answered(targetOf(key, row.to), id, under, source, outcome, row.to);
    void flushQueued(key);
    if (get().source === source) keep(key);
    if (get().openKey === key) void readOpen();
  }

  /** Words that waited past the outbox's count or span are "Not sent": the person sends them again, under a key of its own, when they choose. */
  function trimOutbox(key: string): void {
    const given = overLimit(get().threads[key]?.sent ?? [], Date.now());
    if (given.length === 0) return;
    patch(key, (t) => ({ ...t, sent: t.sent.map((m) => (given.includes(m.id) ? { ...m, state: { kind: "not_sent" as const, reason: "outbox" } } : m)) }));
    keep(key);
  }

  /** Asks the computer, under the key the words went with, whether it has them (`check`, which never writes), and gives the machine its word. */
  async function runCheck(key: string, id: string, under: string): Promise<void> {
    const { source } = get();
    const row = get().threads[key]?.sent.find((m) => m.id === id);
    if (!source || row === undefined) return;
    const ids = row.attachments === undefined || row.attachments.length === 0 ? undefined : row.attachments.map((each) => each.id);
    let answer: Outcome;
    try {
      answer = await source.send(targetOf(key, row.to), row.text, row.change, ids, under, "check");
    } catch {
      answer = { ok: false, code: "no_answer" };
    }
    if (get().source !== source) return;
    rowEvent(key, id, { on: "checked", key: under, answer, now: Date.now(), up: isUp(row.to.host), ...(resent.has(under) ? { resent: true as const } : {}) });
    // the row is settled or handed to the person: the words that waited behind it go
    void flushQueued(key);
    // a refusal the words met, learned by a check, is said under the composer as a send's own refusal is: a row never turns to "Not sent" with no reason given
    if (!answer.ok && refusedBeforeWords(answer))
      patch(key, (t) => ({
        ...t,
        problem: { code: answer.code, detail: notFoundDetail(answer.code, answer.detail, ids === undefined ? undefined : "attached") },
      }));
    if (get().openKey === key) void readOpen();
  }

  /**
   * Every row in doubt that goes to a computer `came` covers (every computer when none is named) and that is reachable now is checked. A row still sending is never
   * checked: one ask goes under a key at a time, so every answer under it is about the key. A send whose connection closed is answered at the reconnect (`live.ts`).
   */
  const probed = new Map<string, number>();
  function checkUnknown(came: CameBack | undefined, only?: string): void {
    for (const [key, thread] of Object.entries(get().threads)) {
      if (only !== undefined && key !== only) continue;
      for (const m of thread.sent) {
        // time alone ends the doubt, whatever the link says: a row is never left "Checking" for want of an answer
        if (m.state.kind === "unknown" || m.state.kind === "checking") {
          const now = Date.now();
          // counted from the row's own persisted time, not from when this tab first saw it: a reload or a probe does not give it a new wait
          rowEvent(key, m.id, { on: "tick", now, since: m.state.at });
        }
        const row = get().threads[key]?.sent.find((x) => x.id === m.id);
        if (row === undefined || !(came === undefined || coversHost(came, row.to.host)) || !isUp(row.to.host)) continue;
        if (row.state.kind === "unknown") rowEvent(key, row.id, { on: "cameBack", now: Date.now() });
        else if (row.state.kind === "manual" && row.state.doubt === true) {
          // a row handed over for doubt is asked about again when the computer or the link comes back, and every PROBE_MS while both are up
          const last = probed.get(row.id);
          if (came !== undefined || last === undefined || Date.now() - last >= PROBE_MS) {
            probed.set(row.id, Date.now());
            rowEvent(key, row.id, { on: "cameBack", now: Date.now() });
          }
        }
      }
    }
  }

  /** Whether the computer is known to be away now (the link down, or the list says it is off), so words are not even asked: a computer not heard from yet is not away. */
  const isAway = (host: string): boolean => {
    const { snapshot } = get();
    const h = snapshot.hosts.find((x) => x.id === host);
    return keptViews.has(snapshot) || snapshot.unavailable || (h !== undefined && h.online === false && h.unheard !== true);
  };
  /** Waits (bounded) for the cache to hold the row's new state, so words that left on a try are never on disk as ones that had not. */
  async function writtenAhead(): Promise<void> {
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      flushedCache().catch(() => undefined),
      new Promise<void>((resolve) => {
        giveUp = setTimeout(resolve, WRITE_AHEAD_MS);
      }),
    ]);
    clearTimeout(giveUp);
  }
  const flushing = new Set<string>();
  const inFlight = (kind: RowState["kind"]): boolean => kind === "sending" || kind === "unknown" || kind === "checking";
  /**
   * The words that wait for a computer go, oldest first and one at a time, each under the key it was made with, once the computer and the link are up: the next
   * goes only when the one before was taken, so they reach the program in the order they were written, and a key is asked once (the computer answers a key once).
   * Words that meet no connection again go back to waiting and the rest wait behind them.
   */
  async function flushQueued(key: string): Promise<void> {
    if (flushing.has(key)) return;
    flushing.add(key);
    try {
      for (;;) {
        trimOutbox(key);
        const { source } = get();
        const rows = get().threads[key]?.sent ?? [];
        const at = rows.findIndex((m) => m.state.kind === "queued");
        const row = rows[at];
        // one in flight and the next only once it is settled: an earlier row still sending or in doubt holds the rest (its answer or check wakes this again)
        if (!source || row === undefined || row.state.kind !== "queued" || !isUp(row.to.host) || rows.slice(0, at).some((m) => inFlight(m.state.kind))) return;
        rowEvent(key, row.id, { on: "go", now: Date.now() });
        const session = targetOf(key, row.to);
        await writtenAhead();
        if (get().source !== source) return;
        const outcome = await deliver(source, session, row.text, row.change, row.attachments, row.state.key);
        if (get().source !== source) return;
        answered(session, row.id, row.state.key, source, outcome, row.to);
        keep(key);
        if (get().threads[key]?.sent.find((m) => m.id === row.id)?.state.kind === "queued") return;
        if (outcome.ok) {
          quietReads.delete(key);
          moving.add(key);
          rearmPoll?.();
        }
        if (get().openKey === key) void readOpen();
      }
    } finally {
      flushing.delete(key);
    }
  }
  const flushAll = (): void => {
    for (const [key, thread] of Object.entries(get().threads)) if (thread.sent.some((m) => m.state.kind === "queued")) void flushQueued(key);
  };

  /**
   * A computer or the link came back: the one handler. The list and the open thread are read now, not at the next tick; notes that waited for what came back go; and
   * the words in doubt on a computer it covers are checked with it.
   */
  function onCameBack(source: CodeSource, came: CameBack): void {
    if (get().source !== source) return;
    // the words in doubt are checked before anything else is asked: the edge's line to the computer serves one call at a time in the order they are asked, and a row's
    // check is not worth less than a list that waits (`isUp` reads the link and the computer, not the list)
    checkUnknown(came);
    flushAll();
    listNow?.();
    void readOpen();
    for (const [key, thread] of Object.entries(get().threads)) {
      const noteGone = thread.problem?.waitsFor !== undefined && covers(came, thread.problem.waitsFor);
      const refusalGone = thread.refusal !== undefined && thread.refusalWaits !== undefined && covers(came, thread.refusalWaits);
      if (noteGone || refusalGone)
        patch(key, (t) => ({
          ...t,
          ...(noteGone ? { problem: undefined } : {}),
          ...(refusalGone ? { refusal: undefined, refusalWaits: undefined } : {}),
        }));
    }
  }

  /** What the host's answer to words makes of their row. A source that was swapped or left since is not the row's: its words are in doubt (`parkKept`) and a check settles them. */
  function answered(session: Session, id: string, tried: string, source: CodeSource, outcome: Outcome, to: RowTo): void {
    if (get().source !== source) return;
    rowEvent(session.key, id, { on: "answer", key: tried, answer: outcome, now: Date.now(), up: isUp(to.host) });
  }

  return {
    source: undefined,
    snapshot: shown(EMPTY),
    openKey: undefined,
    threads: {},
    seen: {},
    unsigned: {},
    elsewhere: {},
    carryOn: (key) =>
      set((s) => {
        if (!(key in s.elsewhere)) return s;
        const { [key]: _gone, ...rest } = s.elsewhere;
        return { elsewhere: rest };
      }),
    attach: (source) => {
      get().detach();
      unsubscribe = source.subscribe(() => onChange(source));
      // back in the foreground, what the source said meanwhile is published at once, in one set (a scripted source has no polls and is published here alone)
      offHeld = foreground.onActive(() => {
        if (pushHeld !== source) return;
        pushHeld = undefined;
        onChange(source, false);
      });
      set({
        source,
        snapshot: shown(source.snapshot()),
        threads: {},
        openKey: undefined,
        elsewhere: elsewhereAfter({}, source.snapshot()),
      });
      rememberList(source.snapshot());
      if (source.kind !== "live") {
        void source.refresh();
        // the scripted host drops and brings back a computer too: its return wakes the outbox as the live one's does
        offCameBack = source.cameBack?.((came) => onCameBack(source, came));
      }
      // a live source is asked again now and then; a scripted one pushes
      if (source.kind === "live") {
        let misses = 0;
        const afterList = () => {
          if (get().source !== source) return;
          // words in doubt whose last check was lost while everything is up are asked about again (./send-row.ts `LOST_CHECKS`): nothing else would wake them
          checkUnknown(undefined);
          flushAll();
          misses = source.snapshot().unavailable ? misses + 1 : 0;
          const seenWait = pushedAll(source.snapshot().hosts) ? LIST_PUSHED_MS : LIST_SEEN_MS;
          const wait = misses === 0 ? (listSeen ? seenWait : LIST_POLL_MS) : Math.min(LIST_RETRY_MS * 2 ** (misses - 1), LIST_RETRY_MAX_MS);
          // one timer: a list asked on top of one on its way (the list came on screen) leaves the later pace
          if (poll) clearTimeout(poll);
          poll = setTimeout(() => {
            if (!foreground.active()) return afterList();
            void relist(source).then(afterList);
          }, wait);
        };
        void relist(source).then(afterList);
        listNow = () => {
          if (get().source !== source || !foreground.active()) return;
          if (poll) clearTimeout(poll);
          poll = undefined;
          void relist(source).then(afterList);
        };
        // The open thread is read every two seconds while its session works or asks or the thread is moving (./cadence.ts), every ten otherwise and every thirty
        // once six reads in a row brought nothing.
        let armedWait = Number.POSITIVE_INFINITY;
        const waitNow = () => {
          const { openKey } = get();
          const key = openKey ?? "";
          return threadDelay({
            state: sessionOf(openKey)?.state,
            quiet: quietReads.get(key) ?? 0,
            moving: moving.has(key),
            follows: following.has(key),
            misses: readMisses.get(key)?.count ?? 0,
          });
        };
        const arm = () => {
          if (get().source !== source) return;
          if (threadPoll) clearTimeout(threadPoll);
          armedWait = waitNow();
          threadPoll = setTimeout(() => {
            // a read still on its way is not asked again; a finished thread asks nothing. The next wait is decided once this read has said whether it brought news.
            const asks = foreground.active() && reading === undefined && !(get().threads[get().openKey ?? ""]?.final ?? false);
            checkUnknown(undefined);
            void (asks ? readOpen() : Promise.resolve()).then(arm);
          }, armedWait);
        };
        // a pace that became quicker is taken at once; a slower one waits for the timer that is running
        rearmPoll = () => {
          if (waitNow() < armedWait) arm();
        };
        arm();
        settlePoll = arm;
        offMoved = source.moved?.((moved) => onMoved(source, moved));
        offCameBack = source.cameBack?.((came) => onCameBack(source, came));
        // back in the foreground, the list and the open thread are read at once from where they stood
        appState = foreground.onActive(() => {
          // the time away is not a miss of the computer: a run of misses from before the app left says nothing of the read that follows
          readMisses.clear();
          void relist(source);
          void readOpen();
        });
      }
    },
    detach: () => {
      unsubscribe?.();
      unsubscribe = undefined;
      if (poll) clearTimeout(poll);
      if (threadPoll) clearTimeout(threadPoll);
      if (unsentRetry) clearTimeout(unsentRetry);
      unsentRetry = undefined;
      quietReads.clear();
      readMisses.clear();
      moving.clear();
      standing.clear();
      appState?.();
      offHeld?.();
      offHeld = undefined;
      pushHeld = undefined;
      poll = threadPoll = appState = rearmPoll = settlePoll = listNow = undefined;
      painter.clear();
      pinned.clear();
      owed.clear();
      readingKey = undefined;
      following.clear();
      offMoved?.();
      offMoved = undefined;
      offCameBack?.();
      offCameBack = undefined;
      waitingSeed?.();
      waitingSeed = undefined;
      // words still on their way when their source goes have nothing left to answer them: they are in doubt, and are checked, never sent again
      parkKept();
      get().source?.dispose();
      set({ source: undefined, snapshot: shown(EMPTY), openKey: undefined, threads: {}, elsewhere: {} });
    },
    open: (key) => {
      set((s) => ({ openKey: key, seen: key ? { ...s.seen, [key]: Date.now() } : s.seen }));
      if (key) {
        const seeded = get().source?.seed?.(key).markers;
        if (seeded && (get().threads[key] ?? BLANK).markers.length === 0) patch(key, (t) => ({ ...t, markers: [...seeded] }));
        // what the person said here before the app was closed, whether or not a source is attached; again when the cache opens (`seedFromCache`), if it is not open yet
        restoreSaid(key);
        // words in doubt from before the app was closed are checked now when the computer is there; else when it is next reached
        checkUnknown(undefined, key);
        quietReads.delete(key);
        readMisses.delete(key);
        moving.delete(key);
        following.delete(key);
        standing.set(key, sessionOf(key)?.state);
        keepOpen(key, true);
        seedFromCache(key);
        void readOpen();
        rearmPoll?.();
        // a run that carries a session on shows that session's conversation above its own lines, once
        if ((get().threads[key] ?? BLANK).earlier.length === 0 && sessionOf(key)?.resumes !== undefined) void readEarlier(key);
      }
    },
    refresh: async () => {
      const { source } = get();
      if (source) await relist(source);
    },
    send: async (text, attachments, key) => {
      const { source } = get();
      const openKey = key ?? get().openKey;
      // a kept view (no list yet, or no way to one) still takes words: they wait in the outbox for the computer
      const session = sessionOf(openKey) ?? standInOf(openKey) ?? keptSessionOf(openKey);
      const words = text.trim();
      // pictures and files go with the words to any session that takes words: a run, or a session of the person's own (the source says whether it can)
      const carried = attachments !== undefined && attachments.length > 0 ? attachments : undefined;
      // words are required, but for a send of pictures or files alone (capability `remote_attach_alone`, the source's to say)
      if (
        !source ||
        !session ||
        !openKey ||
        (words === "" && (carried === undefined || source.takesAttachmentsAlone?.() !== true)) ||
        session.readable === false
      )
        return undefined;
      const id = newId();
      const to: RowTo = { host: session.hostId, run: session.run, session: session.session };
      // (a flush under way holds the oldest as `sending` for a moment: words written then still go behind it)
      const waits =
        get().threads[openKey]?.sent.some((m) => m.state.kind === "queued" || inFlight(m.state.kind)) === true ||
        flushing.has(openKey) ||
        isAway(session.hostId);
      // placed where the transcript stands now: a session of the person's own writes the words into its transcript when the program takes them, and the
      // bubble is gone when that line is read (./sent.ts), so the words are never in the thread twice
      const lines = (get().threads[openKey] ?? BLANK).lines;
      const after = lines.length;
      // and by the host's own count: a line of the transcript settles these words only if it is known to come after the line the thread ended at now
      const seen = (get().threads[openKey] ?? BLANK).cursor;
      const reported = (get().threads[openKey] ?? BLANK).model;
      // what the words go with is the one decision, here: a model picked that the host has not said the session is on, and for a session being carried on
      // the model it will run on. A change stays with the words, so trying them again sends the same.
      const change = changeFor(session, lines, reported, source.takesFork?.() === true);
      patch(openKey, (t) => ({
        ...t,
        sent: [
          ...t.sent,
          {
            id,
            text: words,
            after,
            seen,
            to,
            // the id this send goes under, which a check asks the computer about; only a Retry or a Send again makes another (./send-row.ts). Words written while the
            // computer is away, or behind words that wait, join the outbox and are not asked at all: they go in the order they were written
            state: waits ? queued(id, Date.now()) : sending(id, Date.now()),
            at: Date.now(),
            ...(change ? { change } : {}),
            ...(carried ? { attachments: carried } : {}),
          },
        ],
      }));
      trimOutbox(openKey);
      keep(openKey);
      // the person did something here: the thread is read at the quick pace until it settles again
      quietReads.delete(openKey);
      rearmPoll?.();
      if (waits) {
        void flushQueued(openKey);
        return { ok: false, code: "offline", refused: true };
      }
      const outcome = await deliver(source, session, words, change, carried, id);
      answered(session, id, id, source, outcome, to);
      void flushQueued(openKey);
      if (get().source === source) keep(openKey);
      // words to a session that had ended carry it on as a run of its own: the person's first words open that run's thread
      if (outcome.ok && outcome.runId !== undefined) {
        // the run has the host's word of its own; what was picked for the ended session was said to it
        usePicks.getState().clear(openKey);
        if (source.kind === "live" && words !== "") useWords.getState().keep(outcome.runId, session.hostId, () => ({ first: words }));
      }
      // words the host took are followed at once, and then at the quick pace, whatever state the session says it is in
      if (outcome.ok && get().source === source) {
        quietReads.delete(openKey);
        moving.add(openKey);
        rearmPoll?.();
      }
      void readOpen();
      void relist(source);
      return outcome;
    },
    showEarlier: async () => {
      const key = get().openKey;
      if (key === undefined) return false;
      return (get().threads[key]?.earlierHas ?? false) && !(get().threads[key]?.hasEarlier ?? false) ? loadCarried(key) : loadEarlier(key);
    },
    tryAgain: async () => {
      const key = get().openKey;
      if (key === undefined) return;
      quietReads.delete(key);
      readMisses.delete(key);
      patch(key, (t) => ({ ...t, refusal: undefined, refusalWaits: undefined, asking: !t.loaded }));
      await readOpen();
    },
    discard: (id) => {
      const { openKey } = get();
      if (!openKey) return;
      const row = (get().threads[openKey] ?? BLANK).sent.find((m) => m.id === id);
      // only a row the person is shown "Not sent" on goes; a delivered one stays; one still queued is cancelled with its row
      if (row === undefined || row.state.kind === "delivered") return;
      patch(openKey, (t) => ({ ...t, sent: t.sent.filter((m) => m.id !== id) }));
      keep(openKey);
    },
    retry: async (id) => {
      const { source, openKey } = get();
      if (!source || !openKey) return;
      const message = (get().threads[openKey] ?? BLANK).sent.find((m) => m.id === id);
      // only a row the person is shown a button for goes again: "Not sent" (Retry) or "Couldn't confirm" (Send again). Any other press is nothing, and a key is made here and
      // nowhere else, so words in doubt are never sent a second time
      const sameKey =
        message?.state.kind === "manual" ||
        message?.state.kind === "unknown" ||
        message?.state.kind === "checking" ||
        message?.state.kind === "sending" ||
        message?.state.kind === "queued";
      if (message === undefined || (message.state.kind !== "not_sent" && !sameKey)) return;
      // "Send again" on a row in doubt reuses the row's own key: the computer that did get the words answers the repeat from its record of the key, so they are never written twice.
      // "Not sent" is a definite no (the key was never used), and its Retry takes a key of its own.
      const fresh = "key" in message.state && sameKey ? message.state.key : newId();
      rowEvent(openKey, id, sameKey ? { on: "sendAgain", key: fresh, now: Date.now() } : { on: "retry", key: fresh, now: Date.now() });
      // write ahead: the row going under its new key is on the device's disk before the words leave it. An app closed in between reopens on a row that is in doubt under that
      // key (`load`), which a check settles, and never on one still "Not sent" beside words that were written, whose Retry would write them twice.
      // (bounded: a disk that never answers must not leave the row sending with nothing out, so the words go after `WRITE_AHEAD_MS` as they do when the write fails)
      await writtenAhead();
      if (get().source !== source) return;
      // the same words with the same mode and model: a try again never sends less than the person picked
      const outcome = await deliver(source, targetOf(openKey, message.to), message.text, message.change, message.attachments, fresh);
      answered(targetOf(openKey, message.to), id, fresh, source, outcome, message.to);
      if (get().source === source) keep(openKey);
      void readOpen();
    },
    interrupt: async () => {
      const { source, openKey } = get();
      const session = sessionOf(openKey);
      if (!source || !session || !openKey) return;
      const outcome = await source.interrupt(session);
      if (outcome.ok) {
        const after = (get().threads[openKey] ?? BLANK).lines.length;
        const ended = t`You ended this turn.`;
        patch(openKey, (t) => ({ ...t, markers: [...t.markers, { id: newId(), text: ended, after, mark: "ended" }] }));
        keep(openKey);
      }
      void readOpen();
    },
    answer: async (ask, answer, then) => {
      const { source } = get();
      if (!source) return { ok: false, code: "unavailable" };
      const outcome = await source.answer(ask, answer);
      // the reply that follows an answer is followed at once, and then at the quick pace (as words are)
      if (outcome.ok && get().source === source) {
        quietReads.delete(ask.run);
        moving.add(ask.run);
        rearmPoll?.();
      }
      if (outcome.ok && then !== undefined) {
        const session = sessionOf(ask.run);
        if (session)
          await deliver(
            source,
            session,
            then,
            changeFor(session, (get().threads[ask.run] ?? BLANK).lines, (get().threads[ask.run] ?? BLANK).model, source.takesFork?.() === true),
          );
      }
      void readOpen();
      void relist(source);
      return outcome;
    },
    start: async (args) => {
      const { source } = get();
      if (!source) return { ok: false, code: "unavailable" };
      const of = JSON.stringify([args.hostId, args.harness, args.folder, args.text, args.model ?? null, args.attachments ?? null]);
      if (attempt?.of !== of || Date.now() - attempt.at > KEY_KEPT_MS) attempt = { of, key: newId(), at: Date.now() };
      const tried = attempt;
      const outcome = await source.start({ ...args, key: args.key ?? tried.key });
      // A refusal is the answer for that key for minutes (the edge keeps it): after one, the next try is a start of its own. Where the host failed after it began,
      // or said nothing, the key stays, so a retry is the run it may have made; a refusal from before the host (offline) is no news of an earlier try either way.
      if (outcome.ok) attempt = undefined;
      else if (outcome.refused === true) {
        if (!(tried.unsure === true && BEFORE_THE_HOST.has(outcome.code)) && attempt === tried) attempt = undefined;
      } else tried.unsure = true;
      const mark = `${args.hostId}:${args.harness}`;
      if (outcome.ok) {
        set((s) => ({ unsigned: Object.fromEntries(Object.entries(s.unsigned).filter(([k]) => k !== mark)) }));
        // the words typed to start it are the person's own, kept whole (the host's title is cut to 80 characters)
        if (source.kind === "live" && outcome.runId !== undefined) useWords.getState().keep(outcome.runId, args.hostId, () => ({ first: args.text }));
        await relist(source);
      } else if (outcome.code === "needs_permission" && outcome.detail === "claude_login") {
        set((s) => ({ unsigned: { ...s.unsigned, [mark]: true } }));
      }
      return outcome;
    },
  };
});

/** What any frame's answer tells the app about the computer: a start or a send the computer took clears its sign-in mark, and one refused as signed out sets it. */
export function noteAnswer(hostId: string, a: { state: string; code?: string | undefined; detail?: string | undefined }): void {
  const mark = `${hostId}:claude`;
  if (a.state === "written") {
    if (useCode.getState().unsigned[mark]) useCode.setState((s) => ({ unsigned: Object.fromEntries(Object.entries(s.unsigned).filter(([k]) => k !== mark)) }));
  } else if (a.state === "refused" && a.code === "needs_permission" && a.detail === "claude_login")
    useCode.setState((s) => ({ unsigned: { ...s.unsigned, [mark]: true } }));
}

/** Forgets what the person said in their sessions, kept on this device: Remote turned off. */
export function clearWords(): void {
  useWords.getState().clear();
}

export function resetCode(): void {
  useCode.getState().detach();
  listSeen = false;
  useCode.setState({ seen: {}, unsigned: {}, elsewhere: {} });
}

/** Forgets the key of a start that had no answer: only a test, or the person signing out, has reason to. */
export function forgetStartKey(): void {
  attempt = undefined;
}
