// Stills of the person's cloud browser tasks (the client protocol, rules 867 to 872; the browser-box spec, rule 157). A full device says it is
// looking at a screen that shows task stills; while one does, and a task works in the box, your Sylo asks the box for a small picture of that
// task's window, one task at a time and at most one every four seconds a task, seals it under the person's `conversation` keys at once, keeps
// only the envelope (one row a task, in this object's storage) and sends it on. The picture is a local variable between the box's answer and
// the seal; no log, error report or model call holds it, and nothing here runs while nobody watches (a task's end takes one last still).
import type { BrowserAnswer } from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { isJpegOfSize } from "@sylo/protocol/box/jpeg";
import {
  BOX_MAX_THUMB_WIDTH,
  BOX_STILL_MINOR,
  BOX_THUMB_MINOR,
  boxCodes,
  readBoxWindowStill,
  readBoxWindowThumb,
  STILL_PART_BYTES,
} from "@sylo/protocol/box/ops";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  looksBlank,
  MAX_STILL_SEALED_BYTES,
  MAX_THUMB_RUNS,
  MAX_THUMB_SEALED_BYTES,
  packStill,
  STILL_KEPT_MS,
  STILL_KEPT_RUNS,
  STILLS_PER_MINUTE,
  stillContext,
  THUMB_EVERY_MS,
  THUMB_KEPT_MS,
  THUMBS_PER_MINUTE,
  thumbContext,
} from "@sylo/protocol/client/thumbs";
import type { BoxBridge } from "../box-host.ts";
import type { Log } from "../log.ts";
import type { BoxLife } from "./life.ts";

/** How long your Sylo waits on the box for one still: a little past the box's own budget for it (3 seconds, the browser-box spec, rule 157), which it answers in about a tenth of. */
export const THUMB_CALL_MS = 4000;
/** The same for the last still of a task, counted from when the ask goes out to the box, not from when it is made. */
export const THUMB_LAST_MS = 3500;
/**
 * How long the last still of a task waits for its turn when the box is busy with another task's call (a page load can take most of 30 seconds), which
 * holds the task's window open meanwhile: a still that never goes out is a task that keeps no last page.
 */
export const THUMB_LAST_QUEUE_MS = 35_000;
/**
 * A task's last still that the box could not take as it was asked (its page busy, or moving on) is asked for once more after this pause, while the
 * budget holds: it is the only still a task nobody watched keeps.
 */
const LAST_RETRY_MS = 300;
/** The least budget left for which another try is worth making: the box answers a still within a step or so. */
const LAST_RETRY_LEAST_MS = 1200;
/** The least the last still waits for its turn, when its place in this object's own line used up the rest of the 35 seconds. */
const LAST_QUEUE_LEAST_MS = 1000;
/**
 * A task's last still is asked at the widest the box takes, not at its default 128: the person sees it whole once the browser has closed, and at 128
 * pixels that is a blur. A page too busy to fit the byte limit at that width (`too_large`) is asked again at the default.
 */
const LAST_WIDTH = BOX_MAX_THUMB_WIDTH;
/**
 * How long your Sylo waits on the box for a task's page at near full size, from when the ask goes out: a little past the box's own budget for it
 * (6 seconds, the browser-box spec, rule 181), which it answers in about a third of. Each of its parts is asked for within `STILL_PART_MS`.
 */
export const STILL_LAST_MS = 6500;
export const STILL_PART_MS = 5000;
/** The most a task's page still waits in all for its parts, once the box has the picture: a picture the box lets go of after three minutes is not waited for longer. */
const STILL_PARTS_MS = 60_000;
/** How long a task's window stays open for its page still's parts once the box holds the picture: a page that comes in this time is kept before the window goes. */
export const STILL_CLOSE_WAIT_MS = 1500;
/** The least time between two sweeps of stills past their day, when a task or a connection calls for one. */
const SWEEP_EVERY_MS = 60_000;
/** How often a watched round looks for the task whose turn it is; a task is asked no oftener than `THUMB_EVERY_MS`. */
export const THUMB_TICK_MS = 1000;

export const THUMB_SCHEMA = `
  CREATE TABLE IF NOT EXISTS box_thumbs (
    run TEXT PRIMARY KEY,
    thread TEXT,
    at INTEGER NOT NULL,
    w INTEGER NOT NULL,
    h INTEGER NOT NULL,
    kept_until INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS box_stills (
    run TEXT PRIMARY KEY,
    thread TEXT,
    at INTEGER NOT NULL,
    w INTEGER NOT NULL,
    h INTEGER NOT NULL,
    kept_until INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
`;

/** The tables the stills are written to, for checks that read all of a Sylo's storage. */
export const THUMB_TABLES = ["box_thumbs", "box_stills"] as const;

/** The length of a page still's part: the part size, and what is left for the last. */
function partLength(meta: { readonly size: number; readonly parts: number }, part: number): number {
  return part < meta.parts ? STILL_PART_BYTES : meta.size - STILL_PART_BYTES * (meta.parts - 1);
}

/** What the stills need of the browser tasks. */
export interface ThumbTasks {
  /** The host of the page a task is on now, as its address names it, when it has one: what a still is said to be of, never the page's words. */
  hostOf?(runId: string): string | undefined;
  /**
   * The browser tasks that hold the cloud box now (not one queued for it, nor one in the person's own browser), each with its side thread if it has one,
   * and `waiting` for one that waits on the person, whose page doesn't change.
   */
  working(): readonly { readonly runId: string; readonly thread?: string; readonly waiting?: boolean }[];
  /** The window a task works in, as a box call names it, or undefined when it has none yet; never gives it one. */
  windowOf(runId: string): { readonly window?: string } | undefined;
  /** The side thread of a task, if it has one. */
  threadOf(runId: string): string | undefined;
}

export interface ThumbsParts {
  readonly sql: SqlStorage;
  readonly box: Pick<BoxLife, "endpoint">;
  readonly bridge: Pick<BoxBridge, "browser" | "ended" | "connected" | "idle" | "minor">;
  readonly tasks: ThumbTasks;
  /**
   * Whether a task is still listed (its record is kept): a still never outlives its task, so one of a task whose record has gone (its thread erased,
   * its 400 days passed) goes with it, whatever thread it was filed under. Left out, the stills are kept to their own bounds alone.
   */
  listed?(runId: string): boolean;
  /** Whether the `conversation` scope's keys are held, which a picture is sealed under: with none, the box is not asked. */
  held(): boolean;
  /** Seals the picture under the `conversation` scope's keys; undefined while the keys aren't held. */
  seal(context: ReturnType<typeof thumbContext>, picture: Uint8Array): Uint8Array | undefined;
  /** Sends a frame on one client connection, written for its minor. */
  send(socket: WebSocket, frame: ServerFrame): void;
  readonly log: Log;
  failed(error: unknown): void;
  /** Whether a connection may have stills: a full device's, or a browser's whose grant names the `conversation` scope (rule 868). */
  allowed(socket: WebSocket): boolean;
  /** The connections that have stills on, which a Sylo that woke from hibernation still knows: the state is kept with each connection. */
  watching(): readonly WebSocket[];
  /** Keeps that a connection has stills on or no longer does. */
  mark(socket: WebSocket, on: boolean): void;
  now?(): number;
  /** Runs `run` after `ms`; what it returns cancels it. */
  later?(ms: number, run: () => void): () => void;
}

const RUNTIME = Object.freeze({
  now: (): number => Date.now(),
  later: (ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

interface KeptRow {
  readonly run: string;
  readonly at: number;
  readonly w: number;
  readonly h: number;
  readonly sealed: Uint8Array;
}

/** An answer the box may give differently a moment later: it failed or lost the still, or the page changed as it was taken. A refusal for what the page holds is final. */
function retryable(answer: BrowserAnswer): boolean {
  return answer.outcome === "failed" || answer.outcome === "lost" || (answer.outcome === "refused" && answer.code === "changed");
}

/** The box could not fit the picture in the byte limit at the width asked. */
function tooLarge(answer: BrowserAnswer): boolean {
  return answer.outcome === "failed" && answer.code === "too_large";
}

/** The box's own word for a refusal or failure, as the log of a call has it: a code it should not send is `other`. */
function codeOf(answer: BrowserAnswer): { readonly code?: string } {
  return answer.outcome === "done" || answer.outcome === "lost" ? {} : { code: (boxCodes as readonly string[]).includes(answer.code) ? answer.code : "other" };
}

export class BoxThumbs {
  readonly #parts: ThumbsParts;
  readonly #now: () => number;
  readonly #later: (ms: number, run: () => void) => () => void;
  /** When each task was last asked for a still, so none is asked within `THUMB_EVERY_MS`. */
  readonly #asked = new Map<string, number>();
  /** One still at a time, the last's end the next's start. */
  #line: Promise<unknown> = Promise.resolve();
  #busy: boolean = false;
  #stopTimer: (() => void) | undefined;
  #calls = 0;
  /** The call under way for a periodic still, which a task's end cuts short: its window is about to close. */
  #flight: AbortController | undefined;
  /** The side threads erased lately: a still that lands for one (a task's last, taken as its thread went) is dropped, not kept for a day. */
  readonly #erased = new Set<string>();
  /** The side thread of each browser task that began, noted while it still has one: a task's end finds it already gone from the live runs. */
  readonly #threads = new Map<string, string>();
  /** When each connection's `thumbs` with `on` were heard, for a minute's allowance. */
  readonly #heard = new WeakMap<WebSocket, number[]>();
  /** When each connection's `still_get` were heard, for a minute's allowance (rule 890). */
  readonly #stillAsks = new WeakMap<WebSocket, number[]>();
  /** The tasks whose page still at near full size is being taken, and the connections that asked for one meanwhile: they are sent it when it is kept (rule 890). */
  readonly #stillWaiting = new Map<string, Set<WebSocket>>();
  #swept = Number.NEGATIVE_INFINITY;

  constructor(parts: ThumbsParts) {
    this.#parts = parts;
    this.#now = parts.now ?? RUNTIME.now;
    this.#later = parts.later ?? RUNTIME.later;
    parts.sql.exec(THUMB_SCHEMA);
    this.sweep();
  }

  /** Whether any connection has stills on: the only thing that makes a timer run. */
  get watched(): boolean {
    return this.#parts.watching().length > 0;
  }

  /** A connection says it shows task stills or no longer does (rule 868). A repeat of the state it is in changes nothing. */
  watch(socket: WebSocket, on: boolean): void {
    if (!on) {
      this.closed(socket);
      this.#parts.mark(socket, false);
      return;
    }
    if (!this.#parts.allowed(socket) || this.#parts.watching().includes(socket)) {
      return;
    }
    // Each `on` sends every kept still again, so a connection that flips the state over and over is heard a few times a minute and then ignored (rule 868).
    const now = this.#now();
    const heard = (this.#heard.get(socket) ?? []).filter((at) => now - at < 60_000);
    if (heard.length >= THUMBS_PER_MINUTE) {
      this.#heard.set(socket, heard);
      this.#parts.log("box.thumb", { step: "limited" });
      return;
    }
    this.#heard.set(socket, [...heard, now]);
    this.#parts.mark(socket, true);
    this.sweep();
    for (const row of this.#rows()) {
      this.#send(socket, row);
    }
    this.#catchUp();
    this.wake();
  }

  // A task that waits on the person and has no still yet is pictured once, so a screen that shows it has a picture: the rest wait for no timer.
  #catchUp(): void {
    if (!this.#ready(true)) {
      return;
    }
    const kept = new Set(this.#rows().map((row) => row.run));
    for (const task of this.#parts.tasks
      .working()
      .filter((each) => each.waiting === true && !kept.has(each.runId) && this.#hasPage(each.runId, this.#parts.tasks.windowOf(each.runId)))) {
      const window = this.#parts.tasks.windowOf(task.runId);
      if (window !== undefined && this.#now() - (this.#asked.get(task.runId) ?? Number.NEGATIVE_INFINITY) >= THUMB_EVERY_MS) {
        this.#asked.set(task.runId, this.#now());
        void this.#serially(() =>
          this.#capture(task.runId, window, task.thread, "watch", THUMB_CALL_MS, this.#now() + THUMB_CALL_MS, this.#hostOf(task.runId)),
        );
      }
    }
  }

  /** A connection closed: its stills end with it, and the timer stops with the last. */
  closed(socket: WebSocket): void {
    for (const askers of this.#stillWaiting.values()) {
      askers.delete(socket);
    }
    if (this.#parts.watching().every((each) => each === socket)) {
      this.#disarm();
    }
  }

  /**
   * A Sylo that woke, a connection that now has stills on, a box that connected, or a run that changed (a task given back to, or answered): the timer
   * runs again if a connection has stills on and a task works in a box that can be asked. Otherwise no timer runs at all, so a Sylo with a screen of
   * stills open and nothing to picture sleeps (the Durable Object hibernates only with no timer).
   */
  wake(): void {
    if (this.#now() - this.#swept >= SWEEP_EVERY_MS) {
      this.sweep();
    }
    if (this.#wanted()) {
      this.#arm();
    }
  }

  /** A browser task began to work in the box: its side thread is noted while it has one, and the timer runs if a connection has stills on. */
  launched(runId: string): void {
    const thread = this.#parts.tasks.threadOf(runId);
    if (thread !== undefined) {
      this.#threads.set(runId, thread);
      // A task that never reaches its end hook (the box went) leaves no more than a few of these.
      for (const old of [...this.#threads.keys()].slice(0, Math.max(0, this.#threads.size - 64))) {
        this.#threads.delete(old);
      }
    }
    this.wake();
  }

  /**
   * A task is ending: one last still of its window, taken before the window closes, whether anyone watches or not (rule 870). Resolves when it is
   * kept or given up; never rejects. `window` is the window the task worked in, as it was before its end, and `host` the page it was on, which the
   * task's end knows and its live runs no longer do. A still under way for the same moment is cut short, so the window's close waits for this one only.
   * On a box of minor 23 a second picture follows the small one, the page at near full size (rules 181 and 890): the window's close waits for the box to
   * have it, not for its parts, which are taken after.
   */
  last(runId: string, window: { readonly window?: string }, thread?: string, host?: string): Promise<void> {
    this.#flight?.abort();
    // The run has left the live runs by now: its thread is the one its end names, else the one noted when it began (a task reloaded after a restart
    // was never launched here, so only its end knows).
    const side = thread ?? this.#threads.get(runId) ?? this.#parts.tasks.threadOf(runId);
    const page = host ?? this.#hostOf(runId);
    this.#threads.delete(runId);
    this.#asked.delete(runId);
    const deadline = this.#now() + THUMB_LAST_QUEUE_MS;
    // From now to the page still's parts being kept or given up, a device that asks is sent the full one when it lands.
    const full = (this.#parts.bridge.minor ?? 0) >= BOX_STILL_MINOR;
    if (full && !this.#stillWaiting.has(runId)) {
      this.#stillWaiting.set(runId, new Set());
    }
    return this.#serially(async () => {
      let scheduled = false;
      try {
        // Why a task that ended keeps no last page is in the log: its thread was erased, the keys or the box are not there to ask, or it read no page.
        const skipped = this.#noLastStill(runId, side, page, window);
        if (skipped !== undefined) {
          this.#parts.log("box.thumb", { step: "none", why: "end", outcome: skipped });
        } else {
          const small = await this.#capture(runId, window, side, "end", THUMB_LAST_MS, deadline, page);
          // A page the box refused to picture for what it holds is refused at any size: only a picture that failed or was lost is asked for again.
          if (full && small !== "refused") {
            scheduled = await this.#captureStill(runId, window, side, deadline, page);
          }
        }
      } finally {
        if (!scheduled) {
          this.#stillWaiting.delete(runId);
        }
      }
    });
  }

  /** Why a task's end takes no last still, or undefined when it does. */
  #noLastStill(runId: string, thread: string | undefined, host: string | undefined, window: { readonly window?: string }): string | undefined {
    if (thread !== undefined && this.#erased.has(thread)) {
      return "erased";
    }
    if (!this.#ready(false)) {
      return this.#parts.held() ? "box" : "keys";
    }
    // It read no page of its own: the window shows whatever was left in it, which is no picture of this task.
    return this.#hasPage(runId, window, host) ? undefined : "no_page";
  }

  /** A side thread was erased: the stills of the tasks that worked there go with it (rule 871). */
  erased(thread: string): void {
    this.#erased.add(thread);
    for (const old of [...this.#erased].slice(0, Math.max(0, this.#erased.size - 32))) {
      this.#erased.delete(old);
    }
    const gone = this.#parts.sql.exec("DELETE FROM box_thumbs WHERE thread = ?", thread).rowsWritten;
    this.#parts.sql.exec("DELETE FROM box_stills WHERE thread = ?", thread);
    for (const [run, each] of this.#threads) {
      if (each === thread) {
        this.#threads.delete(run);
      }
    }
    this.#dropUnlisted();
    if (gone > 0) {
      this.#parts.log("box.thumb", { step: "erased", count: gone });
    }
  }

  /** Lets go of the stills of tasks that are no longer listed (rule 871): their record went, so their picture goes. */
  #dropUnlisted(): void {
    const listed = this.#parts.listed;
    if (listed === undefined) {
      return;
    }
    for (const table of THUMB_TABLES) {
      for (const row of this.#parts.sql.exec(`SELECT run FROM ${table}`).toArray()) {
        if (typeof row.run === "string" && !listed(row.run)) {
          this.#parts.sql.exec(`DELETE FROM ${table} WHERE run = ?`, row.run);
        }
      }
    }
  }

  /** Lets go of every small still past its 24 hours and past the newest 20, and of every page still past its record's time and the newest 400 (rule 871). */
  sweep(): void {
    this.#swept = this.#now();
    this.#parts.sql.exec("DELETE FROM box_thumbs WHERE kept_until <= ?", this.#now());
    this.#parts.sql.exec("DELETE FROM box_thumbs WHERE run NOT IN (SELECT run FROM box_thumbs ORDER BY at DESC LIMIT ?)", MAX_THUMB_RUNS);
    this.#parts.sql.exec("DELETE FROM box_stills WHERE kept_until <= ?", this.#now());
    this.#parts.sql.exec("DELETE FROM box_stills WHERE run NOT IN (SELECT run FROM box_stills ORDER BY at DESC LIMIT ?)", STILL_KEPT_RUNS);
    this.#dropUnlisted();
  }

  /**
   * A device asks for the best page still of a task (rule 890): the page at near full size when its end took one, else the small picture a still
   * of it was, each with the host it was taken on, sealed as it was kept. `still_none` when none is held, when the keys are not, or past the
   * connection's allowance (rule 890): an answer that says nothing of why.
   */
  still(socket: WebSocket, runId: string): void {
    const now = this.#now();
    const heard = (this.#stillAsks.get(socket) ?? []).filter((at) => now - at < 60_000);
    const within = heard.length < STILLS_PER_MINUTE;
    // An ask past the allowance is not counted, so a device that was refused is heard again when the minute has passed.
    this.#stillAsks.set(socket, within ? [...heard, now] : heard);
    const heardOk = this.#parts.allowed(socket) && within && this.#parts.held();
    const row = heardOk ? this.#stillRow(runId) : undefined;
    if (heardOk && (row === undefined || row.w <= BOX_MAX_THUMB_WIDTH)) {
      // The full picture is still being taken for this task: this connection is sent it when it is kept.
      // A task that has not ended yet (a person who stopped it asks at once, before its end is heard) is waited for too.
      if (!this.#stillWaiting.has(runId) && this.#parts.tasks.working().some((each) => each.runId === runId)) {
        this.#stillWaiting.set(runId, new Set());
        for (const old of [...this.#stillWaiting.keys()].slice(0, Math.max(0, this.#stillWaiting.size - 64))) {
          this.#stillWaiting.delete(old);
        }
      }
      this.#stillWaiting.get(runId)?.add(socket);
    }
    if (row === undefined) {
      this.#parts.send(socket, { type: "still_none", runId });
      return;
    }
    this.#parts.send(socket, { type: "still", runId, at: row.at, w: row.w, h: row.h, sealed: encodeBase64url(row.sealed) });
  }

  #stillRow(runId: string): KeptRow | undefined {
    return this.#parts.sql
      .exec("SELECT run, at, w, h, sealed FROM box_stills WHERE run = ? AND kept_until > ?", runId, this.#now())
      .toArray()
      .flatMap((row) =>
        row.sealed instanceof ArrayBuffer
          ? [{ run: String(row.run), at: Number(row.at), w: Number(row.w), h: Number(row.h), sealed: new Uint8Array(row.sealed) }]
          : [],
      )[0];
  }

  /** Whether a picture of the task is kept in `table` now. */
  #holds(table: "box_thumbs" | "box_stills", runId: string): boolean {
    return this.#parts.sql.exec(`SELECT 1 FROM ${table} WHERE run = ? AND kept_until > ?`, runId, this.#now()).toArray().length > 0;
  }

  /** The host of the page a task is on, if the tasks know it. */
  #hostOf(runId: string): string | undefined {
    return this.#parts.tasks.hostOf?.(runId);
  }

  /**
   * Whether a task has a page of its own to picture: it has read one, or it works in a window of its own. The box's first window (the one that is
   * named by no window) is passed from one task to the next as it was left, and a task that has read no page yet holds one that may still show the
   * page of the task before it: a picture of that would be filed under this task, its row wearing another task's page. A named window was made for
   * its task. `host` is the page the caller already knows. Tasks that cannot say (`hostOf` left out) are not held back.
   */
  #hasPage(runId: string, window: { readonly window?: string } | undefined, host?: string): boolean {
    return window?.window !== undefined || this.#parts.tasks.hostOf === undefined || host !== undefined || this.#hostOf(runId) !== undefined;
  }

  /** The stills kept, newest first: the envelope and nothing of the picture. */
  #rows(): KeptRow[] {
    return this.#parts.sql
      .exec("SELECT run, at, w, h, sealed FROM box_thumbs WHERE kept_until > ? ORDER BY at DESC LIMIT ?", this.#now(), MAX_THUMB_RUNS)
      .toArray()
      .flatMap((row) =>
        row.sealed instanceof ArrayBuffer
          ? [{ run: String(row.run), at: Number(row.at), w: Number(row.w), h: Number(row.h), sealed: new Uint8Array(row.sealed) }]
          : [],
      );
  }

  #arm(): void {
    if (this.#stopTimer === undefined) {
      this.#stopTimer = this.#later(THUMB_TICK_MS, () => this.#tick());
    }
  }

  #disarm(): void {
    this.#stopTimer?.();
    this.#stopTimer = undefined;
  }

  // Whether a round has any use: a connection has stills on, a task works in the box, and the box is there to ask with keys to seal. Else no timer is left:
  // `wake` starts it again when one of those becomes so.
  #wanted(): boolean {
    // (a task that has read no page yet keeps the timer: nothing wakes it when its first page is read, and the round that finds it has one pictures it)
    return this.watched && this.#ready(false) && this.#parts.tasks.working().some((task) => task.waiting !== true);
  }

  // One round: the task longest without a still, if its four seconds are up and nothing else is under way.
  #tick(): void {
    this.#stopTimer = undefined;
    const working = this.#parts.tasks.working();
    for (const run of this.#asked.keys()) {
      if (!working.some((task) => task.runId === run)) {
        this.#asked.delete(run);
      }
    }
    if (!this.#wanted()) {
      return;
    }
    if (!this.#busy && this.#ready(true)) {
      const now = this.#now();
      const due = working
        .filter((task) => task.waiting !== true && this.#hasPage(task.runId, this.#parts.tasks.windowOf(task.runId)))
        .filter((task) => now - (this.#asked.get(task.runId) ?? Number.NEGATIVE_INFINITY) >= THUMB_EVERY_MS)
        .sort((a, b) => (this.#asked.get(a.runId) ?? 0) - (this.#asked.get(b.runId) ?? 0))[0];
      const window = due === undefined ? undefined : this.#parts.tasks.windowOf(due.runId);
      if (due !== undefined && window !== undefined) {
        this.#asked.set(due.runId, now);
        void this.#serially(() => this.#capture(due.runId, window, due.thread, "watch", THUMB_CALL_MS, this.#now() + THUMB_CALL_MS, this.#hostOf(due.runId)));
      }
    }
    this.#arm();
  }

  /** A box that runs, speaks windows' stills and is connected, and keys that seal; the periodic round also needs the bridge idle. It never starts or wakes anything. */
  #ready(periodic: boolean): boolean {
    const { bridge } = this.#parts;
    return (
      this.#parts.held() && this.#parts.box.endpoint() !== undefined && bridge.connected && (bridge.minor ?? 0) >= BOX_THUMB_MINOR && (!periodic || bridge.idle)
    );
  }

  #serially(task: () => Promise<unknown>): Promise<void> {
    const run = this.#line.then(task, task).then(() => undefined);
    this.#line = run.catch((error: unknown) => this.#parts.failed(error));
    return run.catch((error: unknown) => this.#parts.failed(error));
  }

  /**
   * One small still of a task's window, kept sealed and sent. `kept` when it was; `blank` when it was of a page that has not painted and a picture kept stays; `refused` when the box refused it for what the page holds (a refusal
   * that is final, retried at no size); `failed` for any other end of it.
   */
  async #capture(
    runId: string,
    window: { readonly window?: string },
    thread: string | undefined,
    why: "watch" | "end",
    waitMs: number,
    deadline: number,
    host: string | undefined,
  ): Promise<"kept" | "blank" | "refused" | "failed"> {
    this.#busy = true;
    const started = this.#now();
    try {
      // The last still's wait for its turn is counted from when `last` was called, so the line's own wait before this counts too.
      const queueLeft = (): number => (why === "end" ? Math.max(LAST_QUEUE_LEAST_MS, deadline - this.#now()) : waitMs);
      let asked = await this.#ask(window, waitMs, queueLeft(), why, why === "end" ? LAST_WIDTH : undefined);
      let { answer } = asked;
      // The budget is the box's time, from when the ask went out: one that never went out has none to spend on a second.
      const spent = (): number => this.#now() - (asked.sentAt ?? Number.NEGATIVE_INFINITY);
      if (why === "end" && retryable(answer) && waitMs - spent() >= LAST_RETRY_MS + LAST_RETRY_LEAST_MS) {
        this.#parts.log("box.thumb", { step: "again", outcome: answer.outcome, ...codeOf(answer) });
        await new Promise<void>((resolve) => this.#later(LAST_RETRY_MS, resolve));
        const left = waitMs - spent();
        asked = await this.#ask(window, left, queueLeft(), why, tooLarge(answer) ? undefined : LAST_WIDTH);
        answer = asked.answer;
      }
      if (answer.outcome !== "done") {
        // How long it waited for its turn and whether the line was busy then say why a still that was never taken was lost.
        this.#parts.log("box.thumb", { step: "none", why, outcome: answer.outcome, ...codeOf(answer), waited_ms: asked.waitedMs, busy: asked.busy });
        return answer.outcome === "refused" && !retryable(answer) ? "refused" : "failed";
      }
      const still = readBoxWindowThumb(answer.text);
      if (still === undefined) {
        this.#parts.log("box.thumb", { step: "none", why, outcome: "unreadable" });
        return "failed";
      }
      const at = this.#now();
      const blank = this.#keep(runId, thread, { at, w: still.w, h: still.h }, still.data, why, started, asked.waitedMs);
      // The small picture is also what the page still falls back to, with the host it was taken on: a caption never names another page than the
      // picture shows (rule 891).
      if (why === "end") {
        this.#keepStill(runId, thread, { at, w: still.w, h: still.h }, host, still.data, why);
      }
      return blank ? "blank" : "kept";
    } finally {
      this.#busy = false;
    }
  }

  /**
   * The page at near full size (rule 181), asked once the small still is kept: the box takes the picture and holds it for its parts, so the window
   * may close at once. Waits for its turn in the box's line as the small one does, up to the same deadline; a box that cannot, or a page it won't picture,
   * leaves the small still the page still of the task.
   */
  async #captureStill(
    runId: string,
    window: { readonly window?: string },
    thread: string | undefined,
    deadline: number,
    host: string | undefined,
  ): Promise<boolean> {
    this.#busy = true;
    const started = this.#now();
    try {
      let asked = await this.#call("window_still", { ...window }, STILL_LAST_MS, Math.max(LAST_QUEUE_LEAST_MS, deadline - this.#now()), "end");
      // A page that moved as the person handed the browser back, or a call the box dropped, is asked for once more as the small picture is (it is the
      // only chance: the box lets the window go with the task, and the small picture upscaled is the blur a stopped task's full view kept for good).
      // The box's own time is the budget, counted from when the ask went out: a box that never answered has spent all of it, and a second wait would
      // hold the window open as long again.
      const left = (): number => (asked.sentAt === undefined ? 0 : STILL_LAST_MS - (this.#now() - asked.sentAt));
      // (a page too large for the limit at every width the box tries is final: the same ask would end the same way)
      if (
        retryable(asked.answer) &&
        !tooLarge(asked.answer) &&
        left() >= LAST_RETRY_MS + LAST_RETRY_LEAST_MS &&
        deadline - this.#now() >= LAST_RETRY_MS + LAST_RETRY_LEAST_MS
      ) {
        this.#parts.log("box.thumb", { step: "again", why: "still", outcome: asked.answer.outcome, ...codeOf(asked.answer) });
        await new Promise<void>((resolve) => this.#later(LAST_RETRY_MS, resolve));
        asked = await this.#call("window_still", { ...window }, Math.max(0, left()), Math.max(LAST_QUEUE_LEAST_MS, deadline - this.#now()), "end");
      }
      const { answer } = asked;
      if (answer.outcome !== "done") {
        this.#parts.log("box.thumb", { step: "none", why: "still", outcome: answer.outcome, ...codeOf(answer), waited_ms: asked.waitedMs, busy: asked.busy });
        return false;
      }
      const meta = readBoxWindowStill(answer.text);
      if (meta === undefined) {
        this.#parts.log("box.thumb", { step: "none", why: "still", outcome: "unreadable" });
        return false;
      }
      // The box holds the picture now: its parts are taken after the window has closed, behind whatever the line holds. The moment is this one, not
      // the one the line gets to it.
      const at = this.#now();
      // The box that holds the picture is the one that answered: its parts are asked of no other start.
      const start = this.#parts.box.endpoint()?.start;
      // Its parts are asked for now, and the window's close waits for them no longer than STILL_CLOSE_WAIT_MS: a page that comes in that time is kept, and
      // sent to a device that asked for it, before the window goes. One that does not is still being taken, behind the line, as the close goes on.
      const taking = this.#takeStill(runId, thread, host, meta, started, at, start).catch((error: unknown) => this.#parts.failed(error));
      await new Promise<void>((resolve) => {
        const stop = this.#later(STILL_CLOSE_WAIT_MS, resolve);
        void taking.then(() => {
          stop();
          resolve();
        });
      });
      return true;
    } finally {
      this.#busy = false;
    }
  }

  /** A page still's parts, in order, joined and checked as a JPEG of the size the box said, then kept sealed. */
  async #takeStill(
    runId: string,
    thread: string | undefined,
    host: string | undefined,
    meta: NonNullable<ReturnType<typeof readBoxWindowStill>>,
    started: number,
    at: number,
    start: string | undefined,
  ): Promise<void> {
    try {
      const taken = await this.#partsOf(thread, meta, start);
      // Bytes that are not a JPEG of the size the box says are not a still: a compromised box does not get its own bytes sealed into every device's image decoder.
      if (taken === undefined) {
        return;
      }
      if (!isJpegOfSize(taken.bytes, meta.w, meta.h)) {
        this.#parts.log("box.thumb", { step: "none", why: "still", outcome: "unreadable" });
        return;
      }
      this.#keepStill(runId, thread, { at, w: meta.w, h: meta.h }, host, taken.bytes, "end", { started, waitedMs: taken.waitedMs });
    } finally {
      this.#stillWaiting.delete(runId);
    }
  }

  /** The parts of a page still the box holds, one after the other, each of the length its place gives; undefined, and logged, for any part that is not. */
  async #partsOf(
    thread: string | undefined,
    meta: NonNullable<ReturnType<typeof readBoxWindowStill>>,
    start: string | undefined,
  ): Promise<{ readonly bytes: Uint8Array; readonly waitedMs: number } | undefined> {
    const deadline = this.#now() + STILL_PARTS_MS;
    // The picture is held by the box that took it: a box that has started again since holds none, and a part it gave would be another picture's.
    // The size is the box's word: nothing past the page still's cap is allocated for it, which `readBoxWindowStill` held it to.
    const bytes = new Uint8Array(meta.size);
    let waitedMs = 0;
    for (let part = 1; part <= meta.parts; part++) {
      if (!this.#ready(false) || (thread !== undefined && this.#erased.has(thread)) || this.#parts.box.endpoint()?.start !== start) {
        this.#parts.log("box.thumb", { step: "none", why: "still", outcome: this.#parts.held() ? "box" : "keys" });
        return undefined;
      }
      const asked = await this.#call("still_part", { still: meta.still, part }, STILL_PART_MS, Math.max(LAST_QUEUE_LEAST_MS, deadline - this.#now()), "end");
      waitedMs += asked.waitedMs;
      const piece = asked.answer.outcome === "done" ? decodeBase64url(asked.answer.text) : undefined;
      if (piece === undefined || piece.length !== partLength(meta, part)) {
        this.#parts.log("box.thumb", { step: "none", why: "still", outcome: asked.answer.outcome, ...codeOf(asked.answer), part });
        return undefined;
      }
      bytes.set(piece, (part - 1) * STILL_PART_BYTES);
    }
    return { bytes, waitedMs };
  }

  // The picture is sealed here and goes no further: only the envelope is kept, logged by its size and sent.
  #keep(
    runId: string,
    thread: string | undefined,
    still: { at: number; w: number; h: number },
    picture: Uint8Array,
    why: "watch" | "end",
    started: number,
    waitedMs: number,
  ): boolean {
    // The thread went while the picture was being taken: nothing of its task is kept.
    if (thread !== undefined && this.#erased.has(thread)) {
      this.#parts.log("box.thumb", { step: "none", why, outcome: "erased" });
      return false;
    }
    // A page that has not painted (a flat colour) never takes the place of a picture of the task that is kept: the last one with something on it stays.
    if (looksBlank(picture.length, still.w, still.h) && this.#holds("box_thumbs", runId)) {
      this.#parts.log("box.thumb", { step: "none", why, outcome: "blank" });
      return true;
    }
    const sealed = this.#parts.seal(thumbContext(runId, still.at), picture);
    if (sealed === undefined || sealed.length > MAX_THUMB_SEALED_BYTES) {
      this.#parts.log("box.thumb", { step: "none", why, outcome: sealed === undefined ? "keys" : "too_large" });
      return false;
    }
    this.#parts.sql.exec(
      // A task's last still keeps the thread an earlier one noted if the end finds none.
      `INSERT INTO box_thumbs (run, thread, at, w, h, kept_until, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run) DO UPDATE SET thread = COALESCE(excluded.thread, box_thumbs.thread), at = excluded.at, w = excluded.w, h = excluded.h,
         kept_until = excluded.kept_until, sealed = excluded.sealed`,
      runId,
      thread ?? null,
      still.at,
      still.w,
      still.h,
      still.at + THUMB_KEPT_MS,
      sealed.slice().buffer,
    );
    this.sweep();
    this.#parts.log("box.thumb", {
      step: "kept",
      why,
      bytes: sealed.length,
      ms: this.#now() - started,
      waited_ms: waitedMs,
      watchers: this.#parts.watching().length,
    });
    const row: KeptRow = { run: runId, ...still, sealed };
    for (const socket of this.#parts.watching()) {
      this.#send(socket, row);
    }
    return false;
  }

  // The page still is sealed here and goes no further: the host the picture was taken on and the picture, one envelope, one row a task. A small picture never
  // takes the place of one at near full size, and one of a task whose thread went is not kept.
  #keepStill(
    runId: string,
    thread: string | undefined,
    still: { at: number; w: number; h: number },
    host: string | undefined,
    picture: Uint8Array,
    why: "watch" | "end",
    took?: { readonly started: number; readonly waitedMs: number },
  ): void {
    if (thread !== undefined && this.#erased.has(thread)) {
      this.#parts.log("box.thumb", { step: "none", why, outcome: "erased" });
      return;
    }
    // The same for a page still, small or at near full size (the cut has a figure for each): a blank one never replaces a kept page, nor
    // stands in for the page the task's kept thumb shows.
    if (looksBlank(picture.length, still.w, still.h) && (this.#holds("box_stills", runId) || this.#holds("box_thumbs", runId))) {
      this.#parts.log("box.thumb", { step: "none", why, outcome: "blank" });
      return;
    }
    const packed = packStill(host ?? "", picture) ?? packStill("", picture);
    const sealed = packed === undefined ? undefined : this.#parts.seal(stillContext(runId, still.at), packed);
    if (sealed === undefined || sealed.length > MAX_STILL_SEALED_BYTES) {
      this.#parts.log("box.thumb", { step: "none", why, outcome: sealed === undefined ? "keys" : "too_large" });
      return;
    }
    const changes = this.#parts.sql.exec(
      `INSERT INTO box_stills (run, thread, at, w, h, kept_until, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run) DO UPDATE SET thread = COALESCE(excluded.thread, box_stills.thread), at = excluded.at, w = excluded.w, h = excluded.h,
         kept_until = excluded.kept_until, sealed = excluded.sealed
       WHERE box_stills.w <= ? OR excluded.w > ?`,
      runId,
      thread ?? null,
      still.at,
      still.w,
      still.h,
      still.at + STILL_KEPT_MS,
      sealed.slice().buffer,
      BOX_MAX_THUMB_WIDTH,
      BOX_MAX_THUMB_WIDTH,
    ).rowsWritten;
    if (changes > 0) {
      this.sweep();
      this.#pushStill(runId, still, sealed);
    }
    if (took !== undefined) {
      this.#parts.log("box.thumb", {
        step: "kept",
        why: "still",
        bytes: sealed.length,
        ms: this.#now() - took.started,
        waited_ms: took.waitedMs,
        replaced: changes > 0,
      });
    }
  }

  /** A page still that was kept goes to the connections that asked for the task's while it was being taken. */
  #pushStill(runId: string, still: { at: number; w: number; h: number }, sealed: Uint8Array): void {
    const askers = this.#stillWaiting.get(runId);
    if (askers === undefined) {
      return;
    }
    for (const socket of askers) {
      if (this.#parts.allowed(socket)) {
        this.#parts.send(socket, { type: "still", runId, at: still.at, w: still.w, h: still.h, sealed: encodeBase64url(sealed) });
      }
    }
  }

  #send(socket: WebSocket, row: KeptRow): void {
    this.#parts.send(socket, { type: "thumb", runId: row.run, at: row.at, w: row.w, h: row.h, sealed: encodeBase64url(row.sealed) });
  }

  /**
   * One of your Sylo's own calls, which no task's count holds; a box that can't be reached is a call with no result. `queueMs` bounds the wait for its
   * turn in the box's line and `sendMs` the box's time once it has gone out, so a still that waited behind a page load still has its whole budget.
   */
  async #ask(window: { readonly window?: string }, sendMs: number, queueMs: number, why: "watch" | "end", width?: number): Promise<Asked> {
    return this.#call("window_thumb", { ...window, ...(width === undefined ? {} : { width }) }, sendMs, queueMs, why);
  }

  async #call(
    op: "window_thumb" | "window_still" | "still_part",
    args: { readonly [name: string]: string | number },
    sendMs: number,
    queueMs: number,
    why: "watch" | "end",
  ): Promise<Asked> {
    this.#calls += 1;
    const work: Work = { id: `box-thumb-${this.#calls}`, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
    const flight = why === "watch" ? new AbortController() : undefined;
    // only a periodic call is cut short by a task's end: a page still's parts, which run beside whatever the line holds, never take its place
    if (flight !== undefined) {
      this.#flight = flight;
    }
    const made = this.#now();
    const busy = !this.#parts.bridge.idle;
    const limit = new AbortController();
    let sentAt: number | undefined;
    let stop = this.#later(queueMs, () => limit.abort());
    try {
      const signal = flight === undefined ? limit.signal : AbortSignal.any([limit.signal, flight.signal]);
      const sent = (): void => {
        sentAt = this.#now();
        stop();
        // A periodic still keeps its four seconds in all, so the next task's call is held up no longer than before.
        stop = this.#later(why === "watch" ? Math.max(0, sendMs - (sentAt - made)) : sendMs, () => limit.abort());
      };
      const answer = await this.#parts.bridge.browser(work).call({ op, args }, { signal, sent });
      return { answer, sentAt, waitedMs: (sentAt ?? this.#now()) - made, busy };
    } catch {
      return { answer: { outcome: "lost" }, sentAt, waitedMs: (sentAt ?? this.#now()) - made, busy };
    } finally {
      stop();
      if (flight !== undefined && this.#flight === flight) {
        this.#flight = undefined;
      }
      this.#parts.bridge.ended(work.id);
    }
  }
}

/** How an ask for a still went: the box's answer, when it went out (none if it never did), how long it waited for its turn, and whether the line was busy. */
interface Asked {
  readonly answer: BrowserAnswer;
  readonly sentAt: number | undefined;
  readonly waitedMs: number;
  readonly busy: boolean;
}
