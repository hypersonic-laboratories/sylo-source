// Your Sylo's browser box: the container its Durable Object owns, from a start to a stop. A box comes up with a browser task, a coding run or a
// `sylo computer` call, and stays up while any of them, or a viewer, holds it. Once none does it parks after a tail: 30 minutes after the last
// hold went, 35 while a browser task waits on the person. What the parking hooks save goes first, then the box. The answer to a waiting task
// starts it again. A page read in the box brings it up too, or keeps an idle one up 30 minutes more. Its time is booked to the person's day
// every few minutes while it runs, except a task's idle tail, against the account's spend ceiling, the one limit on it. The platform (platform.ts) is the runtime's container on Cloudflare
// and a box in Docker locally; nothing here reads the person's data, and what it keeps (the start, its secret, times, counts and the holders'
// ids) says nothing of them.
import { dayKey } from "@sylo/loop/extract";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { BOX_PATH, BOX_PORT, COMPUTER_JOB_MAX_MS, LOGINS_COMING_ENV, SECRET_ENV, START_ENV } from "@sylo/protocol/box/ops";
import { CODE_HOST_ID_ENV, CODE_HOST_SECRET_ENV } from "@sylo/protocol/host/ops";
import type { Log } from "../log.ts";
import {
  type BoxEndpoint,
  type BoxIdentity,
  type BoxPlatform,
  type BoxUnavailable,
  boxEndpoint,
  type CodeHostEndpoint,
  codeHostEndpoint,
  INSTANCE_USD_PER_SECOND,
  NEKO_PORT,
} from "./platform.ts";
import type { BoxReach } from "./reach.ts";
import { VIEWER_RELAY_TTL_S } from "./relay.ts";

/** How long a box stays up after its task ends, and while its task waits on the person, before it parks. */
export const TASK_TAIL_MS = 30 * 60_000;
export const WAITING_TAIL_MS = 35 * 60_000;
/**
 * While a box runs, the object's alarm comes at least this often. A deploy shuts a live object down about 5 minutes after it, and a pending
 * `monitor()` holds one at most 15 minutes; nothing wakes it after either but an alarm, which then reattaches.
 */
export const KEEPALIVE_MS = 4 * 60_000;
/** The backstop: the container stops this long after the object goes inactive, which the alarm above never lets happen while it runs. */
export const INACTIVITY_TIMEOUT_MS = 10 * 60_000;
/** Chrome's first start on a machine new to the image took up to 33 s in the platform test; past this a start has failed. */
export const HEALTH_DEADLINE_MS = 90_000;
/**
 * How many starts a task's box gets: one that exits or stays silent past the deadline is stopped and started once more, as the next start
 * on staging came up in 20 s after one that never answered. Both deadlines fit well inside the slice a task's first browser command waits in.
 */
export const TASK_START_TRIES = 2;
const HEALTH_POLL_MS = 250;
/**
 * How long neko's page may answer without the broker before the box counts as one with no broker of its own. neko is up about a second into a
 * start while Chrome, which the broker waits for, may take its whole 30-second deadline (apps/browser chrome.ts) and more on a host new to the image.
 */
export const BROKER_GRACE_MS = 40_000;
/** A port nobody listens on yet can hold a request until it opens, so each probe has a deadline of its own. */
const PROBE_MS = 5000;
/** `running` read false for the first seconds of one cold start in the platform test, so only after this does it mean the box went. */
export const START_GRACE_MS = 30_000;
/** How long after a stop that failed the alarm tries again. */
const STOP_RETRY_MS = 60_000;

const RECORD_KEY = "box";
const METER_KEY = "box.meter";
const METER_MONTHS = 13;

/** What browser tasks hold a running box up with: a task working in it, a task waiting on the person, or nothing (its tail runs). */
export type BoxHold = "task" | "waiting" | "idle";

/** What else holds a running box up, each by its holder's own id: a coding run, a `sylo computer` call, or a job that goes on after its call. */
export type HoldKind = "code" | "computer" | "job";

/**
 * How long a hold of each kind lasts at most, for a holder that never says it ended: the code host's own cap on a run (the device-host spec,
 * rule 44), and the longest a `sylo computer` run may go (the commands spec, rule 123), and the longest the box lets a job run (the browser-box spec, rule 195),
 * which is a day's worth of the box's time. Past it the hold goes as if dropped, and is logged.
 */
export const HOLD_BOUND_MS: Readonly<Record<HoldKind, number>> = Object.freeze({ code: 2 * 60 * 60_000, computer: 120_000, job: COMPUTER_JOB_MAX_MS });

const HOLD_KINDS: readonly HoldKind[] = Object.freeze(["code", "computer", "job"]);

/**
 * One of the holds besides the browser's, as the record keeps it: its kind, its holder's id and when it was taken, and whose work it is: the Hub app whose task took it,
 * none for the person's own (a coding run of theirs, a turn's `sylo computer` call), so what keeps the box up is booked to whom it is up for (`BoxHolders`). The app and
 * not the run, because the hold may outlast its run (a job goes on after its task ends) and the app is all that makes the run's guards.
 */
interface Hold {
  readonly kind: HoldKind;
  readonly id: string;
  readonly at: number;
  readonly app?: string;
}

/**
 * What keeps a running box up for a while without anyone to say it ended, each with its own end: a page read in it (the 30 minutes its tail runs, which the same reader's next
 * read starts again) and the tail a hold leaves when it is the last to let go (30 minutes, or what a task waiting on the person leaves). The box's record keeps them with the holds,
 * so who the box is up for in any span is read from the record alone, and it survives a restart.
 */
export type LeaseKind = "read" | "tail";

interface Lease {
  readonly kind: LeaseKind;
  /** A reader is its Hub app's or the person's (`readerId`); a tail is its hold's. */
  readonly id: string;
  readonly at: number;
  /** Up to when it holds the box up: it lets go then, whether or not anyone tells the box. */
  readonly until: number;
  readonly app?: string;
}

/** Who keeps the box up, for a booking of its running seconds: one holder, its kind and the Hub app whose work it is (none: the person's own). */
export interface BoxHolder {
  readonly kind: "browser" | HoldKind | LeaseKind;
  readonly id: string;
  readonly app?: string;
  /** A browser holder only: the browser tasks that held the box in the span, as its record named them then. Absent when none had claimed it (a start ahead of a task). */
  readonly tasks?: readonly string[];
}

/**
 * Everything that kept the box up in the span a booking covers, as the box's record had it then, and nothing else knows: a browser task (always the person's: a Hub app's task
 * never browses), each coding run, computer call and job, each read on its tail and the tail a hold left. A booking is shared evenly among them (`bookBox`); none, it is the person's.
 */
export type BoxHolders = readonly BoxHolder[];

/** The most browser tasks a box's record names: far more than the browser tasks the runs let run at once. */
export const MOST_BOX_TASKS = 16;

/** When, in milliseconds from the start, a start was first seen running and first seen with neko's page answering; unset while not. */
interface StartPhases {
  running_ms?: number;
  display_ms?: number;
}

/** Notes the first time `seen` holds, and leaves a phase already noted as it was. */
function noteFirst(phases: StartPhases, phase: keyof StartPhases, seen: boolean, ms: number): void {
  if (seen) {
    phases[phase] ??= ms;
  }
}

/** What answered the health wait: the broker, or for an image without one yet, neko's page alone. */
export type BoxHealth = "broker" | "display";

/** Why a start failed: no answer in time, the box exited, it holds another start's secret, or the platform refused the start. */
export type BoxFailure = "unhealthy" | "exited" | "wrong_start" | "start_refused";

/** Why a running box stops: its tail ended, someone asked, a task's start moves it to a new image, its start failed, or the account's ceiling stopped a job it ran. */
export type StopReason = "tail" | "asked" | "image" | "failed" | "cap";

/** A box's state, content-free: what the developer route answers, and what a task's start learns. */
export type BoxStatus =
  | { readonly state: "none" }
  | { readonly state: "unavailable"; readonly reason: BoxUnavailable | "no_image" | "no_sparks" }
  | {
      readonly state: "running";
      /** `chrome` is the person's own browser, which tasks route to while it is connected and they chose it. */
      readonly platform: BoxPlatform["kind"] | "chrome";
      readonly held: BoxHold;
      /** How many coding runs and `sylo computer` calls hold it, when any does. */
      readonly holds?: Readonly<Partial<Record<HoldKind, number>>>;
      readonly startedAt: number;
      readonly tailEndsAt?: number;
      readonly health?: BoxHealth;
      /** The image's digest, or the local tag: never the registry's path, which names the account. */
      readonly image: string;
    }
  | { readonly state: "failed"; readonly code: BoxFailure };

/** One probe of a running box's ports: whether the broker answers with this start's secret, and whether neko's page is up. */
export interface BoxProbe {
  readonly broker: "up" | "wrong_start" | "down";
  readonly display: boolean;
}

/** Each month's starts and running time, by `YYYY-MM` in UTC, the latest 13: what metering a person's box keeps. */
export type BoxMeter = Readonly<Record<string, { readonly starts: number; readonly ms: number }>>;

/** Where a later lane saves what must outlive a box, and brings it back, and learns of a box that went without a stop. */
export interface BoxHooks {
  /**
   * A start for a task is about to create its container: what `afterStart` will need that does not depend on the box can be fetched meanwhile. Called
   * again for each try of one start, and it must not wait. It says whether `afterStart` will load the person's logins, so the box starts Chrome with them.
   */
  starting?(): { readonly logins: boolean } | undefined;
  /** A start that came to nothing before the box was up, so what `starting` fetched is not needed. */
  startFailed?(): void;
  /** After a start for a task, or once a task first holds a box that started for something else. */
  afterStart(box: BoxEndpoint): Promise<void>;
  /** Before a planned stop of a box a task has held. */
  beforeStop(box: BoxEndpoint, why: StopReason): Promise<void>;
  /** Before every planned stop, whatever held the box, after `beforeStop`: where what its home holds is saved first. Absent, nothing is. */
  beforePark?(box: BoxEndpoint, why: StopReason): Promise<void>;
  lost(why: "exited" | "gone"): void;
  /** After every start that came up healthy, whatever it was for: the box's code host may be reached now. */
  ready?(): void;
  /** After every end of a box, a stop or one found gone: what ran in it went with it, the code host's runs too. */
  ended?(): void;
}

export const NO_HOOKS: BoxHooks = Object.freeze({ afterStart: async () => undefined, beforeStop: async () => undefined, lost: () => undefined });

/** What a browser task asks of its box. */
export interface BoxAccess {
  /**
   * A task starts: the box comes up, or a running one is held, on the newest image when nothing else held it. The record names `runId` among the tasks holding it from here, so the
   * seconds the box runs are booked to the tasks that held it in each span (`holdersAt`). A start ahead of a task (`BrowserTasks.expect`) names none.
   */
  taskStarted(runId?: string): Promise<BoxStatus>;
  /**
   * Every task working in it waits on the person: the box parks 35 minutes from now unless the answer comes first. `left` is a task that ended as the box began to wait, and
   * is no longer among those holding it, in the same step, so no span is booked to a set that holds neither.
   */
  taskWaiting(left?: string): Promise<void>;
  /** The person answered: the waiting task `runId` goes on, in the same box or, once it parked, a new one. With `ifUp`, only in the same box: `none` once it parked. */
  taskResumed(runId?: string, options?: { readonly ifUp: boolean }): Promise<BoxStatus>;
  /** The task `runId` ended, and no other holds the box: it parks 30 minutes from now unless another task starts. Without a task, every task is let go of. */
  taskEnded(runId?: string): Promise<void>;
  /**
   * The task `runId` ended while another task holds the box: it is no longer among those the box's seconds are booked to, from here. With `alone`, the caller knows of no
   * other task working in the box (after a restart it knows none): when `runId` was also the last one named, the box's tail starts, as at a task's end.
   */
  taskLeft(runId: string, options?: { readonly alone: boolean }): Promise<void>;
  /** How to reach the broker while a box runs. */
  endpoint(): BoxEndpoint | undefined;
}

/** What a coding run or a `sylo computer` call asks of the box: a hold for as long as it works, named by its own id. */
export interface BoxHolds {
  /**
   * The box comes up, or a running one is held, until the hold is dropped or its bound passes. `app` is the Hub app whose task's work the hold is, so the seconds it keeps
   * the box up are booked as the app's too; none for the person's own.
   */
  takeHold(kind: HoldKind, id: string, app?: string): Promise<BoxStatus>;
  /** The holder ended: once nothing else holds the box, it parks after the task's tail. */
  dropHold(kind: HoldKind, id: string): Promise<void>;
}

/** The object's synchronous key-value storage, as much of it as the box keeps. */
export interface Kept {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
}

export interface BoxHost {
  reach(): BoxReach;
  readonly kept: Kept;
  readonly log: Log;
  readonly hooks: BoxHooks;
  now(): number;
  /** Resolves after `ms`: between the health wait's tries. */
  wait(ms: number): Promise<void>;
  /** Resolves after `ms`: a probe's deadline, which a request that answers sooner leaves unused. */
  timeout(ms: number): Promise<void>;
  wakeAt(at: number): void;
  random(bytes: number): Uint8Array;
  /** The person's time zone as a device last gave it, which pages in the box then see. */
  zone(): string | undefined;
  /** The person's language as a BCP 47 tag, such as es-MX, when your Sylo knows it: Chrome's, and so what sites are asked for. */
  language?(): string | undefined;
  /** Revokes a relay credential the box or a viewer streamed through, which a stop leaves unused. */
  revoke(username: string): Promise<void>;
  failed(error: unknown): void;
  /** Whether the person has Sparks left: a box is not started for one who has none. Absent, always. */
  allows?(): boolean;
  /** Books the dollars a box's running time cost against the person's Sparks, with what kept the box up in that span: every few minutes while it runs, at each change of who holds it, and the rest when it stops. */
  book?(usd: number, holders: BoxHolders): void;
  /** The id your Sylo lists the box's code host by, which each start gives the host (browser-box spec, rule 167). Absent, none is given. */
  codeHostId?(): string;
}

/** The box as the object's storage keeps it: content-free, so that a restarted object reaches it again (browser-box spec, rule 4). */
interface BoxRecord extends BoxIdentity {
  readonly image: string;
  readonly startedAt: number;
  readonly held: BoxHold;
  readonly tailEndsAt?: number;
  /** When it was last seen running: what a box found gone is metered to. */
  readonly seenAt: number;
  /** The username of the relay credential its views stream through, set ahead of the first view or with it and kept while the box runs; a stop revokes it (browser-box spec, rule 48). */
  readonly relay?: string;
  /** The usernames of the relay credentials lent to viewers and not yet revoked, each with when: a restarted object revokes those an earlier instance left, and the stop the rest. */
  readonly lent?: readonly LentRelay[];
  readonly health?: BoxHealth;
  /**
   * No task has held it yet: it started for a read or the developer route. The person's logins come in when a task first holds it, and a
   * box without them saves none back at its stop. A record without this member is a task's.
   */
  readonly taskless?: true;
  /** The view ids handed out in this start, as a prefix and a count, so a restarted object can close those an earlier instance opened. */
  readonly views?: { readonly prefix: string; readonly count: number };
  /** The browser tasks that hold it (`held` says whether they work or wait): run ids alone, at most `MOST_BOX_TASKS`. Absent while none has claimed it. */
  readonly tasks?: readonly string[];
  /** The coding runs, `sylo computer` calls and jobs that hold it, besides the browser's `held`; absent while none does. */
  readonly holds?: readonly Hold[];
  /** What holds it up until a time of its own: the reads on their tails and the tail a hold left (`Lease`). Together with `held` and `holds` it is all that keeps the box up, and who it is up for. */
  readonly leases?: readonly Lease[];
  /** Up to when its running time is booked to the person's day: what its stop books is only the time after. Absent, nothing is booked yet. */
  readonly bookedTo?: number;
  /** Its tail is a stop that failed, which the next alarm tries again: a viewer doesn't move it on. */
  readonly stopRetry?: true;
}

/** A viewer's relay credential by the username that revokes it, and when it was lent. */
interface LentRelay {
  readonly username: string;
  readonly at: number;
}

/** Who reads a page: a Hub app's task or the person's own (`undefined`), the one reader each makes however many pages. */
interface Reader {
  readonly id: string;
  readonly app?: string;
}

/** A start that holds the box as it comes up: the browser's hold, and for a coding run or a `sylo computer` call, that hold too, or the read it comes up for. */
interface StartFor {
  readonly held: BoxHold;
  readonly hold?: Hold;
  readonly read?: Reader;
  /** The browser task the start is for, when it is one's. */
  readonly task?: string;
}

const HOLDS: readonly BoxHold[] = Object.freeze(["task", "waiting", "idle"]);

function readHold(value: unknown): Hold | undefined {
  const hold = value as Partial<Hold> | undefined;
  const fine = HOLD_KINDS.includes(hold?.kind as HoldKind) && typeof hold?.id === "string" && typeof hold.at === "number";
  return fine
    ? { kind: hold.kind as HoldKind, id: hold.id as string, at: hold.at as number, ...(typeof hold.app === "string" ? { app: hold.app } : {}) }
    : undefined;
}

function readLent(value: unknown): LentRelay | undefined {
  const lent = value as Partial<LentRelay> | undefined;
  return typeof lent?.username === "string" && typeof lent.at === "number" ? { username: lent.username, at: lent.at } : undefined;
}

function readLease(value: unknown): Lease | undefined {
  const lease = value as Partial<Lease> | undefined;
  const fine =
    (lease?.kind === "read" || lease?.kind === "tail") && typeof lease.id === "string" && typeof lease.at === "number" && typeof lease.until === "number";
  return fine
    ? {
        kind: lease.kind as LeaseKind,
        id: lease.id as string,
        at: lease.at as number,
        until: lease.until as number,
        ...(typeof lease.app === "string" ? { app: lease.app } : {}),
      }
    : undefined;
}

function readRecord(value: unknown): BoxRecord | undefined {
  const record = value as Partial<BoxRecord> | undefined;
  const fine =
    typeof record?.start === "string" &&
    typeof record.secret === "string" &&
    typeof record.image === "string" &&
    typeof record.startedAt === "number" &&
    typeof record.seenAt === "number" &&
    HOLDS.includes(record.held as BoxHold);
  if (!fine) {
    return undefined;
  }
  // A hold kept in a shape this code can't read is let go, as one past its bound would be: the box then parks after its tail.
  const { holds, leases, tasks, lent, ...rest } = record as BoxRecord;
  const viewers = Array.isArray(lent) ? lent.flatMap((each) => readLent(each) ?? []) : [];
  const read = Array.isArray(holds) ? holds.flatMap((hold) => readHold(hold) ?? []) : [];
  const leased = Array.isArray(leases) ? leases.flatMap((lease) => readLease(lease) ?? []) : [];
  const named = Array.isArray(tasks) ? [...new Set(tasks.filter((id): id is string => typeof id === "string" && id !== ""))].slice(0, MOST_BOX_TASKS) : [];
  return {
    ...rest,
    ...(named.length > 0 ? { tasks: named } : {}),
    ...(read.length > 0 ? { holds: read } : {}),
    ...(leased.length > 0 ? { leases: leased } : {}),
    ...(viewers.length > 0 ? { lent: viewers } : {}),
  };
}

/** How long the tail of a box nothing holds up runs: 35 minutes while a browser task waits on the person, 30 otherwise. */
function tailLength(held: BoxHold): number {
  return held === "waiting" ? WAITING_TAIL_MS : TASK_TAIL_MS;
}

function tailFor(held: BoxHold, now: number): number | undefined {
  return held === "task" ? undefined : now + tailLength(held);
}

/** Whether something keeps the box up with no tail: a browser task working in it, a coding run or a `sylo computer` call. */
function heldUp(record: Pick<BoxRecord, "held" | "holds">): boolean {
  return record.held === "task" || (record.holds?.length ?? 0) > 0;
}

/** When a hold lets go of the box whether or not its holder says so: its bound after it was taken. */
function holdEnds(hold: Hold): number {
  return hold.at + HOLD_BOUND_MS[hold.kind];
}

/**
 * Whether the box is in the idle tail a task left behind at `at`: nothing holds it (a hold past its bound does not) and no read keeps it up, and no task waits on the person.
 * That time is ours, not the person's: it is metered but not booked to their Sparks. A box a read or the developer route started (`taskless`) has no
 * task behind it and books as it always did, and so does one a read keeps up on the tail: from the read until its own tail ends.
 */
function inIdleTail(record: BoxRecord, at: number): boolean {
  if (record.held !== "idle" || record.taskless === true) {
    return false;
  }
  return !(record.holds ?? []).some((hold) => at < holdEnds(hold)) && !(record.leases ?? []).some((lease) => lease.kind === "read" && at < lease.until);
}

function sameHold(a: Pick<Hold, "kind" | "id">, b: Pick<Hold, "kind" | "id">): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/**
 * Who keeps `record`'s box up at `at`, read from the record alone: a browser task working in it or waiting on the person (the person's: a Hub app's task never browses), each
 * hold not past its bound, and each read or tail still running, each with whose work it is.
 */
function holdersAt(record: BoxRecord, at: number): BoxHolders {
  const tasks = record.tasks ?? [];
  const holders: BoxHolder[] = record.held === "idle" ? [] : [{ kind: "browser", id: "browser", ...(tasks.length === 0 ? {} : { tasks }) }];
  const live = [...(record.holds ?? []).filter((hold) => at < holdEnds(hold)), ...(record.leases ?? []).filter((lease) => at < lease.until)];
  for (const each of live) {
    holders.push({ kind: each.kind, id: each.id, ...(each.app === undefined ? {} : { app: each.app }) });
  }
  return holders;
}

/** The moments in the span after `from` up to `to` at which a hold or a lease of `record` lets go: a booking of the span is of those who held it before each, and after. */
function letGos(record: BoxRecord, from: number, to: number): readonly number[] {
  const ends = [
    ...(record.holds ?? []).flatMap((hold) => [holdEnds(hold), holdEnds(hold) + TASK_TAIL_MS]),
    ...(record.leases ?? []).map((lease) => lease.until),
  ];
  return [...new Set(ends.filter((end) => end > from && end <= to))].sort((x, y) => x - y);
}

/** Whether the box at `at` is held up by the same, and in the same state, in two records of one start: a booking is of one set of holders, so the span before a change is booked to the set it had. */
function sameState(a: BoxRecord, b: BoxRecord, at: number): boolean {
  // A box held ahead of any task (`BrowserTasks.expect`) is the first task's from the start: the first task to claim it changes nothing of who the span before is booked to.
  const unclaimed = holdersAt(a, at).some((holder) => holder.kind === "browser" && holder.tasks === undefined);
  const had = holderKeys(holdersAt(a, at), unclaimed);
  const has = holderKeys(holdersAt(b, at), unclaimed);
  return inIdleTail(a, at) === inIdleTail(b, at) && had.length === has.length && had.every((key, i) => key === has[i]);
}

/** The holders as a set: a reader that reads again moves its lease in the list, which is no change of who holds the box. A browser holder is its tasks too, unless `unclaimed`: the box was held ahead of any task, so the first to claim it changes nothing. */
function holderKeys(holders: BoxHolders, unclaimed: boolean): readonly string[] {
  return holders
    .map((holder) =>
      JSON.stringify([holder.kind, holder.id, holder.app ?? null, holder.kind === "browser" && !unclaimed ? [...(holder.tasks ?? [])].sort() : null]),
    )
    .sort();
}

/** The reader a Hub app's task is, or the person's own turn (`undefined`): one each, so the same reader's next read starts its own tail again. */
function readerOf(app: string | undefined): Reader {
  return app === undefined ? { id: "person" } : { id: `app:${app}`, app };
}

/** The lease of a read made at `at`: its tail runs from then. */
function readLeaseOf(reader: Reader, at: number): Lease {
  return { kind: "read", id: reader.id, at, until: at + TASK_TAIL_MS, ...(reader.app === undefined ? {} : { app: reader.app }) };
}

/**
 * The record's leases as of `at`, and `tail` if a hold's last let go begins one: those past their end are gone; reads stay, and tails only while a tail runs (while something holds
 * the box up, or a browser task waits on the person, nobody's tail is it). The tail is the dropped hold's, so the time it leaves a box nothing else holds is booked to the app
 * whose work that hold was.
 */
function leasesAt(record: BoxRecord, at: number, tail?: Lease): readonly Lease[] {
  const tailRuns = !heldUp(record) && record.tailEndsAt !== undefined && record.held === "idle";
  const kept = (record.leases ?? []).filter((lease) => lease.until > at && (lease.kind === "read" || tailRuns));
  return tail !== undefined && tailRuns ? [...kept.filter((lease) => lease.kind === "read"), tail] : kept;
}

/** The record with these leases, none when there are none. */
function withLeases(record: BoxRecord, leases: readonly Lease[]): BoxRecord {
  const { leases: _leases, ...rest } = record;
  return leases.length > 0 ? { ...rest, leases } : rest;
}

/**
 * The record with these holds, and its tail as they leave it: none while anything holds it up, else the one running or a new one from `now`. `dropped` is the hold whose
 * letting go this is: when it was the last and a tail begins, the tail is its, so the app whose work it was keeps paying for the time it leaves.
 */
function withHolds(record: BoxRecord, holds: readonly Hold[], now: number, dropped?: Hold): BoxRecord {
  const { holds: _holds, tailEndsAt, ...rest } = record;
  const next: BoxRecord = { ...rest, ...(holds.length > 0 ? { holds } : {}) };
  let tail = heldUp(next) ? undefined : (tailEndsAt ?? tailFor(next.held, now));
  if (record.stopRetry === true) {
    // A stop that failed keeps its retry, whatever lets go meanwhile.
    tail = tailEndsAt;
  }
  const tailed: BoxRecord = tail === undefined ? next : { ...next, tailEndsAt: tail };
  const left =
    dropped === undefined || tail === undefined
      ? undefined
      : ({
          kind: "tail",
          id: `${dropped.kind}:${dropped.id}`,
          at: now,
          until: tail,
          ...(dropped.app === undefined ? {} : { app: dropped.app }),
        } satisfies Lease);
  return withLeases(tailed, leasesAt(tailed, now, left));
}

/** A change to the browser tasks the record names: one joins, one leaves, or (`all`, with the box idle) every one is let go of. */
interface TaskChange {
  readonly add?: string;
  readonly drop?: string;
  readonly all?: boolean;
}

function tasksAfter(tasks: readonly string[] | undefined, change: TaskChange | undefined): readonly string[] {
  if (change?.all === true) {
    return [];
  }
  const kept = (tasks ?? []).filter((id) => id !== change?.drop && id !== change?.add);
  return change?.add === undefined ? kept : [...kept, change.add].slice(-MOST_BOX_TASKS);
}

/** A new start's record, kept before the container starts: a box no task holds yet is marked so. */
function startRecord(start: StartFor & { readonly identity: BoxIdentity; readonly image: string; readonly startedAt: number }): BoxRecord {
  const tailEndsAt = start.hold === undefined ? tailFor(start.held, start.startedAt) : undefined;
  return {
    ...start.identity,
    image: start.image,
    startedAt: start.startedAt,
    held: start.held,
    seenAt: start.startedAt,
    ...(tailEndsAt === undefined ? {} : { tailEndsAt }),
    ...(start.held === "task" ? {} : { taskless: true }),
    ...(start.task === undefined ? {} : { tasks: [start.task] }),
    ...(start.hold === undefined ? {} : { holds: [start.hold] }),
    ...(start.read === undefined ? {} : { leases: [readLeaseOf(start.read, start.startedAt)] }),
  };
}

/** What a status may show of an image: its digest after `@`, or the whole of a local tag. */
function shownImage(image: string): string {
  const at = image.lastIndexOf("@");
  return at === -1 ? image : image.slice(at + 1);
}

function brokerAnswer(status: number | undefined): BoxProbe["broker"] {
  if (status === undefined) {
    return "down";
  }
  return status === 401 ? "wrong_start" : "up";
}

const LANGUAGE_TAG = /^([a-z]{2,3})(?:-([A-Z]{2}))?$/;

/** Chrome's language from a tag, as Linux names it in the environment: `es_MX:es` and `es_MX.UTF-8` for es-MX; none for a tag it can't name. */
export function languageEnv(tag: string | undefined): Record<string, string> {
  if (tag === undefined || !LANGUAGE_TAG.test(tag)) {
    return {};
  }
  const [language = "", region] = tag.split("-");
  const locale = region === undefined ? language : `${language}_${region}`;
  return { LANGUAGE: region === undefined ? language : `${locale}:${language}`, LANG: `${locale}.UTF-8` };
}

function monthOf(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}

export class BoxLife implements BoxAccess, BoxHolds {
  readonly #host: BoxHost;
  /** Starting, stopping and the alarm's checks, one at a time: a start waits up to the health deadline, and nothing may interleave with it. */
  #queue: Promise<unknown> = Promise.resolve();
  /** The start this instance set the inactivity timeout for: a restarted object sets it again. */
  #attached: string | undefined;
  /** The start whose `monitor()` this instance holds, and the last start seen to stop on its own. */
  #monitoring: string | undefined;
  #exited: string | undefined;
  /** How many of the live view's viewers are connected to the box now: memory only, as the views are. */
  #viewers = 0;

  /** Whether a browser task has taken the box since this object started: until one has, a record that says one works in it is what an earlier instance left. */
  #claimed: boolean = false;

  constructor(host: BoxHost) {
    this.#host = host;
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(
      () => this.#told(task),
      () => this.#told(task),
    );
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Every change of the record starts from one that has been told of the holds past their bound, each at its own end: a hold lets go of the box at its bound whether or not
   * its holder said so, and what follows (a hold taken or dropped, a read, a task's end) begins from the box as it was then, not as the next alarm finds it.
   */
  #told<T>(task: () => Promise<T>): Promise<T> {
    this.#tell();
    return task();
  }

  /**
   * Whether the box ran up to now as far as this object can tell: the platform reports it running, or it was watched to its exit (it ran until now). A box that is not there
   * (gone unwatched, not up yet or not reachable) ran only as far as it was last seen, and nothing is booked or let go of beyond that.
   */
  #ranUntilNow(record: BoxRecord): boolean {
    const reach = this.#host.reach();
    return "platform" in reach && (reach.platform.running() || this.#exited === record.start);
  }

  /**
   * Tells the record of the holds past their bound, when the box ran up to now (`#ranUntilNow`). A let-go never books beyond when the box was last seen running, or watched
   * to its exit: a box that is not there (gone, not up yet or not reachable) is left as it is, and `#reattach` meters it to `seenAt` and forgets it, or the next alarm that
   * finds it running tells the record then.
   */
  #tell(): void {
    const record = this.#record();
    const now = this.#host.now();
    if (record?.holds?.some((hold) => now >= holdEnds(hold)) !== true) {
      return;
    }
    if (this.#ranUntilNow(record)) {
      this.#lapsed(record);
    }
  }

  /** Never rejects: what fails is reported, and the next alarm looks again. */
  #safely(task: () => Promise<void>): Promise<void> {
    return this.#serial(task).catch((error: unknown) => this.#host.failed(error));
  }

  #record(): BoxRecord | undefined {
    return readRecord(this.#host.kept.get(RECORD_KEY));
  }

  /**
   * Keeps `record`. A box's seconds are booked to those that held it, so a change of who holds it (or of the state it ran in) books the span before it first, as the record
   * it replaces had it, up to `at` (now; the moment a hold let go of the box, when it lapsed): held time is booked, idle tail time is not, and what is booked is shared among
   * those that held the box in that time, not those that hold it after. A box that did not run up to now (`#ranUntilNow`) is booked no further than it was last seen, whichever
   * write this is, so a write that did not look at the box first (a hold dropped, a view, a relay) can never book a gone box past `seenAt`. The record is the one place this is read from.
   */
  #keep(record: BoxRecord, at = this.#host.now()): void {
    const was = this.#record();
    if (was !== undefined && was.start === record.start) {
      const from = was.bookedTo ?? was.startedAt;
      const to = Math.max(from, this.#ranUntilNow(was) ? at : Math.min(at, was.seenAt));
      if (letGos(was, from, to).length > 0 || !sameState(was, record, to)) {
        this.#accrue(was, to);
        this.#host.kept.put(RECORD_KEY, { ...record, bookedTo: to });
        return;
      }
    }
    this.#host.kept.put(RECORD_KEY, record);
  }

  /** At the object's start: a box that outlived the last instance gets its timeout and, while a task runs, its `monitor()` again. */
  wake(): Promise<void> {
    return this.#safely(async () => {
      const record = this.#record();
      if (record === undefined) {
        return;
      }
      const reached = await this.#reattach(record);
      const kept = this.#record();
      if (reached !== "gone" && kept !== undefined) {
        this.#schedule(kept);
      }
    });
  }

  /**
   * The keep-alive and the tails: reattaches, lets go of holds past their bound, parks a box whose tail ended, books the time it ran since the
   * last tick, parks one a job holds once the person has no Sparks left, and sets the next alarm while one runs.
   */
  alarm(): Promise<void> {
    return this.#safely(async () => {
      const record = this.#record();
      if (record === undefined) {
        return;
      }
      const reached = await this.#reattach(record);
      if (reached === "gone") {
        return;
      }
      if (reached === "not_yet") {
        // The box was not reached, so no hold is let go of on it (`#tell`'s rule): the next alarm that reaches it tells the record then.
        this.#schedule(this.#record() ?? record);
        return;
      }
      this.#leftBehind();
      const kept = this.#watched(this.#lapsed(this.#record() ?? record));
      if (kept.tailEndsAt !== undefined && kept.tailEndsAt <= this.#host.now()) {
        await this.#stop(reached, kept, "tail");
        return;
      }
      const booked = this.#bookRunning(kept);
      // A job goes on with nobody waiting on it, so its cost is bounded here, by the account's ceiling: the Sparks the person has left (rule 196).
      if (this.#spendsOnJob(booked) && this.#host.allows?.() === false) {
        await this.#stop(reached, booked, "cap");
        return;
      }
      this.#schedule(booked);
    });
  }

  /**
   * A box held as working by a task that an earlier instance of this object ran, and none has taken since: its tail starts, or nothing would ever end it (that task may
   * have ended unseen, or never launched). It is the waiting tail while the record names a task, which takes the box back with its next use. Asked at the first alarm:
   * an object nobody is connected to starts anew for each one. A box whose stop failed keeps its retry.
   */
  #leftBehind(): void {
    const record = this.#record();
    if (this.#claimed || record?.held !== "task" || record.stopRetry === true) {
      return;
    }
    if ((record.tasks?.length ?? 0) > 0) {
      this.#setHeld("waiting");
    } else {
      this.#setHeld("idle", undefined, true);
    }
    this.#host.log("box.task", { step: "left_behind" });
  }

  /** Whether a job holds the box now (rule 196): nothing but a person's Sylo's own work with no one waiting on it goes on for hours. */
  #spendsOnJob(record: BoxRecord): boolean {
    return record.holds?.some((hold) => hold.kind === "job") === true;
  }

  /**
   * The live view's viewers connected to the box now. While any is, a tail never runs out; once the last leaves, the box parks after the
   * tail from then (35 minutes while a task waits on the person, 30 otherwise), unless something holds it or the person answers first.
   */
  viewers(count: number): void {
    this.#tell();
    const was = this.#viewers;
    this.#viewers = count;
    const record = this.#record();
    if (record === undefined || record.tailEndsAt === undefined || record.stopRetry === true || (count === 0 && was === 0)) {
      return;
    }
    const kept: BoxRecord = { ...record, tailEndsAt: Math.max(record.tailEndsAt, this.#host.now() + tailLength(record.held)) };
    this.#keep(kept);
    this.#schedule(kept);
  }

  /** The record with its tail moved on while a viewer is connected: the alarm comes back before it could run out. */
  #watched(record: BoxRecord): BoxRecord {
    if (this.#viewers === 0 || record.tailEndsAt === undefined || record.stopRetry === true) {
      return record;
    }
    const kept: BoxRecord = { ...record, tailEndsAt: Math.max(record.tailEndsAt, this.#host.now() + tailLength(record.held)) };
    this.#keep(kept);
    return this.#record() ?? kept;
  }

  /**
   * The record without the holds past their bound, each logged: a holder that never said it ended lets go of the box this way. Each hold lets
   * go at its own bound, not when the alarm finds it, so what it kept the box up is booked up to there and the tail it leaves starts there.
   */
  #lapsed(record: BoxRecord): BoxRecord {
    const now = this.#host.now();
    const holds = record.holds ?? [];
    const gone = holds.filter((hold) => now >= holdEnds(hold)).sort((x, y) => holdEnds(x) - holdEnds(y));
    if (gone.length === 0 && (heldUp(record) || record.tailEndsAt !== undefined)) {
      return record;
    }
    let current = record;
    for (const hold of gone) {
      const at = holdEnds(hold);
      const left = (current.holds ?? []).filter((each) => !sameHold(each, hold));
      this.#keep(withHolds(current, left, at, hold), at);
      // As stored: crossing into the tail settles the span before it, and a record without that booking would meter it again.
      current = this.#record() ?? current;
      this.#host.log("box.hold", { kind: hold.kind, step: "lapsed", ms: at - hold.at, holds: left.length });
    }
    // A box nothing holds up has a tail, one whose holds were kept in a shape this code can't read included.
    this.#keep(withHolds(current, current.holds ?? [], now), now);
    return this.#record() ?? current;
  }

  /** The username of the relay credential the box's views stream through, kept with its record so a stop revokes it; undefined clears it. */
  keepRelay(username: string | undefined): void {
    this.#tell();
    const record = this.#record();
    if (record !== undefined) {
      const { relay: _, ...rest } = record;
      this.#keep(username === undefined ? rest : { ...rest, relay: username });
    }
  }

  /** The relay credential the box's views stream through now, if one is set. */
  keptRelay(): string | undefined {
    return this.#record()?.relay;
  }

  /** A viewer was lent the relay credential `username`: kept with the box's record until it is revoked, and no longer than it lives. */
  lendRelay(username: string): void {
    this.#tell();
    const record = this.#record();
    if (record !== undefined) {
      const now = this.#host.now();
      const alive = (record.lent ?? []).filter((each) => each.username !== username && now - each.at < VIEWER_RELAY_TTL_S * 1000);
      this.#keep({ ...record, lent: [...alive, { username, at: now }] });
    }
  }

  /** The viewers' credentials lent in this start and not yet revoked, those an earlier instance of this object lent included. */
  lentRelays(): readonly string[] {
    return (this.#record()?.lent ?? []).map((each) => each.username);
  }

  /** The viewer's credential `username` was revoked. */
  relayRevoked(username: string): void {
    if (!this.lentRelays().includes(username)) {
      return;
    }
    this.#tell();
    const record = this.#record();
    if (record !== undefined) {
      this.#keep({ ...record, lent: (record.lent ?? []).filter((each) => each.username !== username) });
    }
  }

  /** A new view's id, unique in the start of the box that runs: content-free, kept as a count; undefined while no box runs. */
  nextView(): string | undefined {
    this.#tell();
    const record = this.#record();
    if (record === undefined) {
      return undefined;
    }
    const views = { prefix: record.views?.prefix ?? this.#randomText(6), count: (record.views?.count ?? 0) + 1 };
    this.#keep({ ...record, views });
    return `${views.prefix}-${views.count}`;
  }

  /** Every view id handed out in the start of the box that runs, whether or not its view is still open. */
  startViews(): readonly string[] {
    const views = this.#record()?.views;
    return views === undefined ? [] : Array.from({ length: views.count }, (_, at) => `${views.prefix}-${at + 1}`);
  }

  taskStarted(runId?: string): Promise<BoxStatus> {
    this.#claimed = true;
    return this.#serial(() =>
      this.#startOrHold({ held: "task", ...(runId === undefined ? {} : { task: runId }) }, (platform, record) => this.#holdForTask(platform, record, runId)),
    );
  }

  taskResumed(runId?: string, options?: { readonly ifUp: boolean }): Promise<BoxStatus> {
    this.#claimed = true;
    return this.#serial(async () => {
      const record = this.#record();
      const reached = record === undefined ? "gone" : await this.#reattachCurrent(record);
      const kept = this.#record();
      if (reached === "stuck") {
        return { state: "failed", code: "start_refused" };
      }
      if (reached === "gone" || kept === undefined) {
        if (options?.ifUp === true) {
          // (asked here, behind a park that is still under way, so a box on its way out never reads as up)
          return { state: "none" };
        }
        return this.#start({ held: "task", ...(runId === undefined ? {} : { task: runId }) });
      }
      if (reached === "not_yet") {
        return { state: "unavailable", reason: "not_yet" };
      }
      return this.#holdForTask(reached, kept, runId);
    });
  }

  /**
   * A coding run or a `sylo computer` call holds the box: it comes up when none runs, holding none of the person's logins until a browser
   * task holds it, and a running one stays up, with no tail, until every hold is dropped. Taking the same hold again changes nothing but its time.
   */
  takeHold(kind: HoldKind, id: string, app?: string): Promise<BoxStatus> {
    return this.#serial(() => {
      const hold: Hold = { kind, id, at: this.#host.now(), ...(app === undefined ? {} : { app }) };
      return this.#startOrHold({ held: "idle", hold }, (platform, record) => this.#addHold(platform, record, hold));
    });
  }

  /**
   * A start that holds the box: a new box when none runs, the running one moved to the newest image first when nothing held it, else the
   * running one held as `holding` says.
   */
  async #startOrHold(start: StartFor, holding: (platform: BoxPlatform, record: BoxRecord) => Promise<BoxStatus> | BoxStatus): Promise<BoxStatus> {
    const record = this.#record();
    const reached = record === undefined ? "gone" : await this.#reattachCurrent(record);
    const kept = this.#record();
    if (reached === "stuck") {
      return { state: "failed", code: "start_refused" };
    }
    if (reached === "gone" || kept === undefined) {
      return this.#start(start);
    }
    if (reached === "not_yet") {
      return { state: "unavailable", reason: "not_yet" };
    }
    // A new image only at a start: a box nothing held moves to it now, before the task begins in it.
    if (this.#movesImage(reached, kept)) {
      if (!(await this.#stop(reached, kept, "image"))) {
        return { state: "failed", code: "start_refused" };
      }
      return this.#start(start);
    }
    return holding(reached, kept);
  }

  /** A coding run's or a computer call's hold on a running box, which keeps it up with no tail, a stop that failed and waits for its retry included. */
  #addHold(platform: BoxPlatform, record: BoxRecord, hold: Hold): BoxStatus {
    const { stopRetry: _retry, ...unretried } = record;
    const holds = [...(record.holds ?? []).filter((each) => !sameHold(each, hold)), hold];
    const held = withHolds(unretried, holds, hold.at);
    this.#keep(held);
    this.#monitor(platform, held.start);
    this.#schedule(held);
    this.#host.log("box.hold", { kind: hold.kind, step: "taken", holds: holds.length });
    return this.#status(platform, held);
  }

  /** The holder ended: its hold goes, and once nothing else holds the box, the task's tail starts (35 minutes while a browser task waits). */
  dropHold(kind: HoldKind, id: string): Promise<void> {
    return this.#serial(async () => {
      const record = this.#record();
      const holds = record?.holds ?? [];
      const left = holds.filter((each) => !sameHold(each, { kind, id }));
      const dropped = holds.find((each) => sameHold(each, { kind, id }));
      if (record === undefined || dropped === undefined) {
        return;
      }
      const kept = withHolds(record, left, this.#host.now(), dropped);
      this.#keep(kept);
      this.#schedule(kept);
      this.#host.log("box.hold", {
        kind,
        step: "dropped",
        holds: left.length,
        ...(kept.tailEndsAt === undefined ? {} : { tail_ms: kept.tailEndsAt - this.#host.now() }),
      });
    });
  }

  /**
   * A page read in the box, by the Hub app whose task reads (none: the person's own turn): a box comes up on its idle tail when none runs, holding no logins until a task holds it,
   * and an idle box's tail starts again, so the read's next pages find it up. A task's hold stays as it is. The read is a hold of its own, the reader's, for the 30 minutes its tail
   * runs (the same reader's next read starts them again), so what the box costs in that time is shared with whoever else holds it, and no longer.
   */
  readStarted(app?: string): Promise<BoxStatus> {
    return this.#serial(async () => {
      const reader = readerOf(app);
      const record = this.#record();
      const reached = record === undefined ? "gone" : await this.#reattachCurrent(record);
      const kept = this.#record();
      if (reached === "stuck") {
        return { state: "failed", code: "start_refused" };
      }
      if (reached === "gone" || kept === undefined) {
        return this.#start({ held: "idle", read: reader });
      }
      if (reached === "not_yet") {
        return { state: "unavailable", reason: "not_yet" };
      }
      return kept.held === "idle" ? this.#hold(reached, kept, "idle", reader) : this.#read(reached, kept, reader);
    });
  }

  /** The box kept up by a task takes the read as one more holder, its tail as it was. */
  #read(platform: BoxPlatform, record: BoxRecord, reader: Reader): BoxStatus {
    const kept = this.#withRead(record, reader, this.#host.now());
    this.#keep(kept);
    return this.#status(platform, this.#record() ?? kept);
  }

  /** The record with `reader`'s read at `now`: its lease begins its 30 minutes again, and those of other readers are as they were. */
  #withRead(record: BoxRecord, reader: Reader, now: number): BoxRecord {
    const others = (record.leases ?? []).filter((lease) => lease.id !== reader.id || lease.kind !== "read");
    return withLeases(
      record,
      [...others, readLeaseOf(reader, now)].filter((lease) => lease.until > now),
    );
  }

  taskWaiting(left?: string): Promise<void> {
    return this.#serial(async () => this.#setHeld("waiting", undefined, false, left === undefined ? undefined : { drop: left }));
  }

  taskEnded(runId?: string): Promise<void> {
    // The tail a task leaves is the task's and free, whoever read a page before it ended: a read's own tail begins again only with a read after it. The span before it is booked
    // to the task first (`#keep`), and none holds the box after.
    return this.#serial(async () => this.#setHeld("idle", undefined, true, runId === undefined ? { all: true } : { drop: runId, all: true }));
  }

  taskLeft(runId: string, options?: { readonly alone: boolean }): Promise<void> {
    return this.#serial(async () => {
      const record = this.#record();
      if (record?.tasks?.includes(runId) !== true) {
        return;
      }
      const last = options?.alone === true && record.tasks.every((id) => id === runId);
      this.#setHeld(last ? "idle" : record.held, undefined, last, { drop: runId });
    });
  }

  /** A box for the developer route: the running one, or a new one on its idle tail, which parks by itself. */
  startForDev(): Promise<BoxStatus> {
    return this.#serial(async () => {
      const record = this.#record();
      const reached = record === undefined ? "gone" : await this.#reattach(record);
      const kept = this.#record();
      if (reached === "gone" || kept === undefined) {
        return this.#start({ held: "idle" });
      }
      return reached === "not_yet" ? { state: "unavailable", reason: "not_yet" } : this.#status(reached, kept);
    });
  }

  /**
   * Parks the box now, hooks first. While a coding run or a `sylo computer` call holds it, which an opened browser's close or the developer's
   * stop doesn't end, only the browser's hold goes and the box stays up for them.
   */
  stop(): Promise<BoxStatus> {
    return this.#serial(async () => {
      const record = this.#record();
      if (record === undefined) {
        return { state: "none" };
      }
      const reached = await this.#reattach(record);
      if (reached === "not_yet") {
        return { state: "unavailable", reason: "not_yet" };
      }
      if (reached !== "gone" && (this.#record()?.holds?.length ?? 0) > 0) {
        return this.#hold(reached, this.#record() ?? record, "idle");
      }
      if (reached !== "gone") {
        const kept = this.#record() ?? record;
        if (!(await this.#stop(reached, kept, "asked"))) {
          return this.#status(reached, kept);
        }
      }
      return { state: "none" };
    });
  }

  /** For a wipe of the object: the box goes with no hook run, and so does one this object no longer keeps a record of. */
  discard(): Promise<void> {
    return this.#serial(async () => {
      const record = this.#record();
      const reach = this.#host.reach();
      if ("platform" in reach && (record !== undefined || (reach.platform.identity() === undefined && reach.platform.running()))) {
        // The wipe goes on whatever the container says: the inactivity timeout stops a box that outlives it.
        await reach.platform.destroy().catch((error: unknown) => this.#host.failed(error));
      }
      if (record !== undefined) {
        await this.#ended(record, this.#host.now() - record.startedAt);
        this.#host.log("box.stopped", { reason: "discarded", ms: this.#host.now() - record.startedAt });
      }
    });
  }

  /** The box's state, without waiting for a start or stop under way; with `probe`, its ports asked once. */
  async status(probe: boolean): Promise<BoxStatus & { readonly probe?: BoxProbe }> {
    const record = this.#record();
    const reach = this.#host.reach();
    if (record === undefined) {
      if ("unavailable" in reach) {
        return { state: "unavailable", reason: reach.unavailable };
      }
      return { state: "none" };
    }
    if ("unavailable" in reach) {
      return { state: "unavailable", reason: reach.unavailable };
    }
    const status = this.#status(reach.platform, record);
    return probe ? { ...status, probe: await this.#probe(reach.platform, record) } : status;
  }

  meter(): BoxMeter {
    const kept = this.#host.kept.get(METER_KEY);
    return typeof kept === "object" && kept !== null ? (kept as BoxMeter) : {};
  }

  /** Whether a coding run or a `sylo computer` call holds the running box now. */
  holding(): boolean {
    return (this.#record()?.holds?.length ?? 0) > 0;
  }

  endpoint(): BoxEndpoint | undefined {
    const record = this.#record();
    const reach = this.#host.reach();
    return record === undefined || "unavailable" in reach ? undefined : boxEndpoint(reach.platform, record);
  }

  /** How to reach the box's code host while a box runs (browser-box spec, rule 168). */
  codeHost(): CodeHostEndpoint | undefined {
    const record = this.#record();
    const reach = this.#host.reach();
    return record === undefined || "unavailable" in reach ? undefined : codeHostEndpoint(reach.platform, record);
  }

  /**
   * Whether the box here has a code host your Sylo can reach: the runtime's container, or one that isn't there yet. A box in Docker publishes
   * the broker's port alone. Sparks are asked only when one starts.
   */
  hasCodeHost(): boolean {
    const reach = this.#host.reach();
    return "unavailable" in reach ? reach.unavailable === "not_yet" : reach.platform.kind === "container";
  }

  #status(platform: BoxPlatform, record: BoxRecord): BoxStatus {
    const holds: Partial<Record<HoldKind, number>> = {};
    for (const hold of record.holds ?? []) {
      holds[hold.kind] = (holds[hold.kind] ?? 0) + 1;
    }
    return {
      state: "running",
      platform: platform.kind,
      held: record.held,
      ...(record.holds === undefined ? {} : { holds }),
      startedAt: record.startedAt,
      ...(record.tailEndsAt === undefined ? {} : { tailEndsAt: record.tailEndsAt }),
      ...(record.health === undefined ? {} : { health: record.health }),
      image: shownImage(record.image),
    };
  }

  /**
   * Finds the kept box on the platform: a running one is reattached (its timeout set again by a new instance, `monitor()` held while a task
   * runs), one that went while nothing watched is metered and forgotten, and a platform that has no container yet leaves the record kept.
   */
  async #reattach(record: BoxRecord): Promise<BoxPlatform | "gone" | "not_yet"> {
    const reach = this.#host.reach();
    if ("unavailable" in reach) {
      this.#host.log("box.unavailable", { reason: reach.unavailable });
      return "not_yet";
    }
    const platform = reach.platform;
    const now = this.#host.now();
    if (!platform.running()) {
      if (now - record.startedAt < START_GRACE_MS && this.#exited !== record.start) {
        return platform;
      }
      await this.#lost(record, this.#exited === record.start ? "exited" : "gone");
      return "gone";
    }
    this.#keep({ ...record, seenAt: now });
    if (this.#attached !== record.start) {
      await this.#limitIdle(platform);
      this.#attached = record.start;
      this.#host.log("box.reattached", { platform: platform.kind, held: record.held, ...(record.holds === undefined ? {} : { holds: record.holds.length }) });
    }
    if (heldUp(record)) {
      this.#monitor(platform, record.start);
    }
    return platform;
  }

  /**
   * `#reattach` for a start that is about to be used: a box that is up but answers with another start's secret (rule 7's 401) restarted
   * under this object's record, and no link to it would ever be accepted. It is let go of, so what follows starts a new box with a secret of
   * its own; `stuck` when it couldn't be let go of, which the alarm tries again. A box in Docker keeps the secret its runner gave it, so
   * its next start finds the same answer and fails as `wrong_start`, in words instead of a link refused later.
   */
  async #reattachCurrent(record: BoxRecord): Promise<BoxPlatform | "gone" | "not_yet" | "stuck"> {
    const reached = await this.#reattach(record);
    if (reached === "gone" || reached === "not_yet") {
      return reached;
    }
    const answer = brokerAnswer(await this.#ask(reached, BOX_PORT, BOX_PATH, { headers: { authorization: `Bearer ${record.secret}` } }));
    if (answer !== "wrong_start") {
      return reached;
    }
    try {
      await reached.destroy();
    } catch (error) {
      this.#host.failed(error);
      this.#host.log("box.stop_failed", { platform: reached.kind, reason: "restarted" });
      // As a stop that failed: the alarm comes back and parks it.
      this.#keep({ ...record, tailEndsAt: this.#host.now(), stopRetry: true });
      this.#host.wakeAt(this.#host.now() + STOP_RETRY_MS);
      return "stuck";
    }
    const ms = this.#host.now() - record.startedAt;
    await this.#ended(record, ms);
    this.#host.log("box.lost", { reason: "restarted", ms });
    this.#host.hooks.lost("gone");
    return "gone";
  }

  /**
   * Holds `monitor()` on a start, once per instance. It settles when the box stops, resolving for a destroy and for an exit with code 0 alike,
   * so a box still kept when the queue gets to it went on its own: a stop deletes the record before anything queued after it runs.
   */
  #monitor(platform: BoxPlatform, start: string): void {
    if (this.#monitoring === start) {
      return;
    }
    this.#monitoring = start;
    const settled = (): void => {
      if (this.#monitoring === start) {
        this.#monitoring = undefined;
      }
      if (platform.running()) {
        return;
      }
      this.#exited = start;
      void this.#safely(async () => {
        const record = this.#record();
        if (record?.start === start) {
          await this.#lost(record, "exited");
        }
      });
    };
    platform.monitor().then(settled, settled);
  }

  #schedule(record: BoxRecord): void {
    const keepalive = this.#host.now() + KEEPALIVE_MS;
    this.#host.wakeAt(record.tailEndsAt === undefined ? keepalive : Math.min(keepalive, record.tailEndsAt));
  }

  /** The browser tasks' hold: its tail starts from now once nothing else holds the box up, and none runs while something does. `reader` is a read that begins its tail here. */
  #setHeld(held: BoxHold, reader?: Reader, endsTask = false, tasks?: TaskChange): void {
    const record = this.#record();
    if (record === undefined) {
      return;
    }
    const { tailEndsAt: _ended, stopRetry: _retry, tasks: _tasks, ...rest } = record;
    const now = this.#host.now();
    const named = tasksAfter(record.tasks, tasks);
    const next: BoxRecord = { ...rest, held, ...(held === "idle" || named.length === 0 ? {} : { tasks: named }) };
    const tailEndsAt = heldUp(next) ? undefined : tailFor(held, now);
    const tailed: BoxRecord = { ...next, ...(tailEndsAt === undefined ? {} : { tailEndsAt }) };
    // Reads are cleared only when the task's free tail follows: while a hold keeps the box up there is no tail, and the reader still holds its share.
    const unread =
      endsTask && !heldUp(tailed)
        ? withLeases(
            tailed,
            (tailed.leases ?? []).filter((lease) => lease.kind !== "read"),
          )
        : tailed;
    const kept = withLeases(unread, leasesAt(reader === undefined ? unread : this.#withRead(unread, reader, now), now));
    this.#keep(kept);
    this.#schedule(kept);
    if (record.holds !== undefined) {
      // Only beside another hold: a browser task's own steps are logged by its runs.
      this.#host.log("box.hold", { kind: "browser", step: held, holds: record.holds.length });
    }
  }

  #hold(platform: BoxPlatform, record: BoxRecord, held: BoxHold, reader?: Reader, tasks?: TaskChange): BoxStatus {
    this.#setHeld(held, reader, false, tasks);
    const kept = this.#record() ?? record;
    if (held === "task") {
      this.#monitor(platform, kept.start);
    }
    return this.#status(platform, kept);
  }

  // A task holds the box; the first in a box a read or the developer started brings the person's logins in first, as a start for a task does.
  async #holdForTask(platform: BoxPlatform, record: BoxRecord, runId?: string): Promise<BoxStatus> {
    if (record.taskless === true) {
      const { taskless: _taskless, ...tasked } = record;
      this.#keep(tasked);
      await this.#hook("after_start", () => this.#host.hooks.afterStart(boxEndpoint(platform, tasked)));
    }
    return this.#hold(platform, this.#record() ?? record, "task", undefined, runId === undefined ? undefined : { add: runId });
  }

  #randomText(bytes: number): string {
    return encodeBase64url(this.#host.random(bytes));
  }

  /**
   * The container's environment: the start's id and secret, neko's logins for this start alone, the time zone, Chrome's sandbox on, and whether the
   * person's logins are coming, which Chrome then starts with (the browser-box spec, rule 47). No relay:
   * the box gets one with `relay_set` ahead of its first view or with it, so no credential sits in the container's environment where every process in the box can read it.
   */
  #startEnv(identity: BoxIdentity, logins: boolean): Record<string, string> {
    const hostId = this.#host.codeHostId?.();
    return {
      [START_ENV]: identity.start,
      [SECRET_ENV]: identity.secret,
      ...(identity.code === undefined ? {} : { [CODE_HOST_SECRET_ENV]: identity.code }),
      ...(identity.code === undefined || hostId === undefined ? {} : { [CODE_HOST_ID_ENV]: hostId }),
      NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: this.#randomText(18),
      NEKO_MEMBER_MULTIUSER_USER_PASSWORD: this.#randomText(18),
      TZ: this.#host.zone() ?? "UTC",
      ...languageEnv(this.#host.language?.()),
      CHROME_SANDBOX: "1",
      ...(logins ? { [LOGINS_COMING_ENV]: "1" } : {}),
    };
  }

  /** Why no box may start now: the person's Sparks used up. */
  #refused(): BoxStatus | undefined {
    // Before anything else: a Sylo that lives on the person's computer never starts a box, whatever its Sparks or its day (rule 214).
    const reach = this.#host.reach();
    if ("unavailable" in reach && reach.unavailable === "home") {
      this.#host.log("box.unavailable", { reason: "home" });
      return { state: "unavailable", reason: "home" };
    }
    if (this.#host.allows?.() === false) {
      this.#host.log("box.unavailable", { reason: "no_sparks" });
      return { state: "unavailable", reason: "no_sparks" };
    }
    return undefined;
  }

  async #start(start: StartFor): Promise<BoxStatus> {
    const { held, hold } = start;
    const refused = this.#refused();
    if (refused !== undefined) {
      return refused;
    }
    const reach = this.#host.reach();
    if ("unavailable" in reach) {
      this.#host.log("box.unavailable", { reason: reach.unavailable });
      return { state: "unavailable", reason: reach.unavailable };
    }
    const platform = reach.platform;
    const image = platform.image();
    if (image === undefined) {
      this.#host.log("box.unavailable", { reason: "no_image" });
      return { state: "unavailable", reason: "no_image" };
    }
    const given = platform.identity();
    // A box this object lost its record of, as a wipe of its storage leaves, still holds the container, and start() refuses a running one.
    if (given === undefined && platform.running()) {
      await platform.destroy();
    }
    // Only a task, a coding run or a computer call waits for a second start: a read gives up on the first within a minute and the next read
    // starts its own, the developer route shows a start as it went, and a box in Docker is the one its runner started.
    const tries = (held === "task" || hold !== undefined) && given === undefined ? TASK_START_TRIES : 1;
    for (let attempt = 1; ; attempt += 1) {
      const identity = given ?? { start: this.#randomText(16), secret: this.#randomText(32), code: this.#randomText(32) };
      const { status, again } = await this.#startOnce(platform, { ...start, identity, image }, attempt);
      if (!again || attempt >= tries) {
        return status;
      }
    }
  }

  /**
   * One start, with its own id and secret, up to its health. `again` says a failed one may be tried anew: its box exited or stayed silent,
   * and was stopped, so the next start finds no container running and no relay kept.
   */
  async #startOnce(
    platform: BoxPlatform,
    start: StartFor & { readonly identity: BoxIdentity; readonly image: string },
    attempt: number,
  ): Promise<{ readonly status: BoxStatus; readonly again: boolean }> {
    const { identity, image, held, hold, read, task } = start;
    const startedAt = this.#host.now();
    const record = startRecord({
      identity,
      image,
      held,
      ...(task === undefined ? {} : { task }),
      startedAt,
      ...(hold === undefined ? {} : { hold: { ...hold, at: startedAt } }),
      ...(read === undefined ? {} : { read }),
    });
    // Kept before the start, so an object restarted mid-start finds the box, reattaches or meters it.
    this.#keep(record);
    const logins = held === "task" && this.#host.hooks.starting?.()?.logins === true;
    try {
      platform.start({ image, env: this.#startEnv(identity, logins) });
    } catch (error) {
      this.#host.failed(error);
      await this.#ended(record, 0);
      this.#host.hooks.startFailed?.();
      this.#host.log("box.start_failed", { platform: platform.kind, code: "start_refused", attempt });
      return { status: { state: "failed", code: "start_refused" }, again: false };
    }
    this.#meter(startedAt, { starts: 1 });
    this.#exited = undefined;
    this.#attached = undefined;
    this.#host.wakeAt(startedAt + KEEPALIVE_MS);
    const limited = await this.#limitIdle(platform);
    this.#attached = identity.start;
    if (heldUp(record)) {
      this.#monitor(platform, identity.start);
    }
    const phases: StartPhases = {};
    const waited = await this.#waitHealthy(platform, identity, startedAt, phases);
    if ("failed" in waited) {
      this.#host.log("box.start_failed", { platform: platform.kind, code: waited.failed, ms: this.#host.now() - startedAt, attempt });
      this.#host.hooks.startFailed?.();
      const kept = this.#record();
      // A stop that failed keeps the record for the alarm to try again, and start() refuses a container that still runs: no second start then.
      const stopped = kept?.start === identity.start && (await this.#stop(platform, kept, "failed"));
      return { status: { state: "failed", code: waited.failed }, again: stopped && (waited.failed === "unhealthy" || waited.failed === "exited") };
    }
    if (!limited) {
      await this.#limitIdle(platform);
    }
    const ready: BoxRecord = { ...(this.#record() ?? record), health: waited.health, seenAt: this.#host.now() };
    this.#keep(ready);
    this.#host.log("box.started", {
      platform: platform.kind,
      held,
      ...(hold === undefined ? {} : { hold: hold.kind }),
      health: waited.health,
      ready_ms: this.#host.now() - startedAt,
      ...phases,
      attempt,
    });
    if (held === "task") {
      await this.#hook("after_start", () => this.#host.hooks.afterStart(boxEndpoint(platform, identity)));
    }
    this.#host.hooks.ready?.();
    this.#schedule(ready);
    return { status: this.#status(platform, ready), again: false };
  }

  /**
   * The runtime's own stop for a box nothing reaches, a net under the alarm's. It may be refused while a start is still being placed, as right
   * after a new image: that start goes on, and asks again once the box answers.
   */
  async #limitIdle(platform: BoxPlatform): Promise<boolean> {
    try {
      await platform.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
      return true;
    } catch (error) {
      this.#host.failed(error);
      return false;
    }
  }

  async #hook(hook: "after_start" | "before_stop" | "before_park", run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.#host.failed(error);
      this.#host.log("box.hook_failed", { hook });
    }
  }

  /**
   * Waits until the broker answers with this start's secret, or until neko's page has answered for a while without one, which is an image
   * with no broker yet. A box that exits, answers with another start's secret, or stays silent past the deadline has failed.
   */
  async #waitHealthy(
    platform: BoxPlatform,
    identity: BoxIdentity,
    startedAt: number,
    phases: StartPhases,
  ): Promise<{ readonly health: BoxHealth } | { readonly failed: BoxFailure }> {
    let displaySince: number | undefined;
    for (;;) {
      // Where a cold start's time goes, for the log: the platform placing and booting the container, then neko, then the broker. A probe may
      // hold up to its deadline, so "running" is read before it and the page after.
      noteFirst(phases, "running_ms", platform.running(), this.#host.now() - startedAt);
      const probe = await this.#probe(platform, identity);
      const now = this.#host.now();
      noteFirst(phases, "display_ms", probe.display, now - startedAt);
      if (probe.broker !== "down") {
        return probe.broker === "up" ? { health: "broker" } : { failed: "wrong_start" };
      }
      displaySince = probe.display ? (displaySince ?? now) : undefined;
      if (displaySince !== undefined && now - displaySince >= BROKER_GRACE_MS) {
        return { health: "display" };
      }
      const failed = this.#startFailed(platform, identity, now - startedAt);
      if (failed !== undefined) {
        return { failed };
      }
      await this.#host.wait(HEALTH_POLL_MS);
    }
  }

  /** Whether a start still waiting for its health has failed: its box exited, or the deadline passed. */
  #startFailed(platform: BoxPlatform, identity: BoxIdentity, waited: number): BoxFailure | undefined {
    if (this.#exited === identity.start || (waited >= START_GRACE_MS && !platform.running())) {
      return "exited";
    }
    return waited >= HEALTH_DEADLINE_MS ? "unhealthy" : undefined;
  }

  /**
   * One look at the box's ports. The broker answers a plain request for its connection's path that carries the start's secret with 400 (not
   * an upgrade) and one with another start's with 401 (rule 7), so any answer but 401 means it's up and holds this start.
   */
  async #probe(platform: BoxPlatform, identity: BoxIdentity): Promise<BoxProbe> {
    const [broker, display] = await Promise.all([
      this.#ask(platform, BOX_PORT, BOX_PATH, { headers: { authorization: `Bearer ${identity.secret}` } }),
      this.#ask(platform, NEKO_PORT, "/health"),
    ]);
    return { broker: brokerAnswer(broker), display: display !== undefined && display >= 200 && display < 300 };
  }

  async #ask(platform: BoxPlatform, port: number, path: string, init?: RequestInit): Promise<number | undefined> {
    const asked = platform.fetch(port, path, init).then(
      async (response) => {
        await response.body?.cancel();
        return response.status;
      },
      () => undefined,
    );
    return Promise.race([asked, this.#host.timeout(PROBE_MS).then(() => undefined)]);
  }

  /** Stops a running box: the hooks first for a planned stop, then the container. False when it couldn't be stopped, which the alarm retries. */
  async #stop(platform: BoxPlatform, record: BoxRecord, why: StopReason): Promise<boolean> {
    // A box no task held has none of the person's logins: saving its own would put an empty profile in place of theirs.
    if (why !== "failed" && record.taskless !== true) {
      await this.#hook("before_stop", () => this.#host.hooks.beforeStop(boxEndpoint(platform, record), why));
    }
    const beforePark = this.#host.hooks.beforePark;
    if (why !== "failed" && beforePark !== undefined) {
      await this.#hook("before_park", () => beforePark(boxEndpoint(platform, record), why));
    }
    try {
      await platform.destroy();
    } catch (error) {
      this.#host.failed(error);
      this.#host.log("box.stop_failed", { platform: platform.kind, reason: why });
      const retry: BoxRecord = { ...(this.#record() ?? record), tailEndsAt: this.#host.now(), stopRetry: true };
      this.#keep(retry);
      this.#host.wakeAt(this.#host.now() + STOP_RETRY_MS);
      return false;
    }
    const ms = this.#host.now() - record.startedAt;
    await this.#ended(record, ms);
    this.#host.log("box.stopped", { platform: platform.kind, reason: why, ms });
    return true;
  }

  /** Whether a start finds a box nothing holds, on an older image than the newest: it moves to the new one before it is held. */
  #movesImage(platform: BoxPlatform, record: BoxRecord): boolean {
    const image = platform.image();
    return record.held === "idle" && record.holds === undefined && this.#viewers === 0 && image !== undefined && image !== record.image;
  }

  /** A box that went without a stop: metered to when it was last seen (or now, for one that exited while watched), then forgotten. */
  async #lost(record: BoxRecord, why: "exited" | "gone"): Promise<void> {
    const ms = (why === "exited" ? this.#host.now() : record.seenAt) - record.startedAt;
    await this.#ended(record, ms);
    this.#host.log("box.lost", { reason: why, ms });
    this.#host.hooks.lost(why);
  }

  async #ended(record: BoxRecord, ms: number): Promise<void> {
    // The relay as kept now: views open and close while a stop waits on its hooks.
    const current = this.#record();
    const { relay, lent = [] } = current ?? record;
    // What the ticks booked while it ran is not booked again: the stop books the rest of `ms`.
    const last = current?.start === record.start ? current : record;
    const bookedTo = last.bookedTo ?? record.bookedTo ?? record.startedAt;
    this.#host.kept.delete(RECORD_KEY);
    this.#attached = undefined;
    this.#monitoring = undefined;
    this.#viewers = 0;
    this.#accrue({ ...last, bookedTo }, record.startedAt + Math.max(0, ms), true);
    this.#host.hooks.ended?.();
    await Promise.all([...(relay === undefined ? [] : [relay]), ...lent.map((each) => each.username)].map((username) => this.#revoke(username)));
  }

  async #revoke(username: string): Promise<void> {
    try {
      await this.#host.revoke(username);
    } catch (error) {
      this.#host.failed(error);
      this.#host.log("box.relay", { outcome: "unrevoked" });
    }
  }

  /** Books the time a running box ran since it was last booked, as the keep-alive comes: a long run is counted to the day as it goes. */
  #bookRunning(record: BoxRecord): BoxRecord {
    const now = this.#host.now();
    const ms = now - (record.bookedTo ?? record.startedAt);
    if (ms <= 0) {
      return record;
    }
    // The leases that ended in the span are booked by it and gone from the record after.
    const kept: BoxRecord = withLeases({ ...record, bookedTo: now }, leasesAt(record, now));
    this.#host.kept.put(RECORD_KEY, kept);
    this.#accrue(record, now);
    return kept;
  }

  /**
   * Meters the time `record` ran up to `to` since it was last booked, and books it to the person's day unless it is idle tail: each stretch of it to those that held the box in
   * it, so a hold that let go in the span (its bound, a read's tail) is booked only up to there.
   */
  #accrue(record: BoxRecord, to: number, final = false): void {
    const from = record.bookedTo ?? record.startedAt;
    if (!(to > from)) {
      return;
    }
    this.#meter(this.#host.now(), { ms: to - from });
    const edges = [from, ...letGos(record, from, to), to];
    for (const [i, at] of edges.slice(0, -1).entries()) {
      if (!inIdleTail(record, at)) {
        this.#book((edges[i + 1] ?? to) - at, final, holdersAt(record, at));
      }
    }
  }

  /** Books `ms` of the box's time to the person's day: the dollars against their Sparks, under the account's ceiling, and a line saying so. */
  #book(ms: number, final: boolean, holders: BoxHolders): void {
    if (!(ms > 0)) {
      return;
    }
    const usd = (ms / 1000) * INSTANCE_USD_PER_SECOND;
    this.#host.book?.(usd, holders);
    // The box's own line among the day's spend, so the person's record names what the dollars went on (client protocol, rule 166).
    this.#host.log("spend.box", {
      day: dayKey(this.#host.now()),
      usd: Math.round(usd * 1e6) / 1e6,
      ms,
      final,
      tasks: holders.find((holder) => holder.kind === "browser")?.tasks?.length ?? 0,
    });
  }

  #meter(at: number, add: { readonly starts?: number; readonly ms?: number }): void {
    const month = monthOf(at);
    const meter = { ...this.meter() };
    const was = meter[month] ?? { starts: 0, ms: 0 };
    meter[month] = { starts: was.starts + (add.starts ?? 0), ms: was.ms + (add.ms ?? 0) };
    const kept = Object.keys(meter).sort().slice(-METER_MONTHS);
    this.#host.kept.put(METER_KEY, Object.fromEntries(kept.map((key) => [key, meter[key]])));
  }
}
