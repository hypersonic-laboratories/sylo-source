// The box's home folder kept between starts (the browser-box spec, rules 171 to 180; the architecture doc, "Your Sylo's computer"): your
// Sylo's side. The box seals each backup itself with the `workspace` scope's public key and writes it through the edge's route into the store,
// so no byte of it passes through here; this object only names the object and the token for each call, keeps the newest backup's ids, sizes
// and time (content-free), deletes the older ones, and wraps the newest one's key again to the box's restore key under a live intent.
//
// When: a restore before the first `sylo computer` call or coding run of a start (a browser-only start never waits for one); a backup as the
// box parks, every so often while calls and runs hold it, and soon after a coding program's sign-in file changed. A home is backed up only in a
// start that restored it, or one with nothing to restore, so a start that skipped the restore never puts an empty home over the person's.
//
// A backup is let go of only when it can never come back: the core refused it, which is what a tampered or cut backup always gets, or tar
// refused the bytes the core vouched for. A restore that failed for the box's own reasons (its disk, a killed tar, the swap, the store) keeps
// the record, so the backup is tried again. And the last backup that came back whole stays in the store until a newer one has come back too.
import type { BrowserAnswer } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type BoxHomeStatus, MAX_HOME_BACKUP_BYTES, MAX_HOME_HEADER_BYTES, readBoxHomeBegun, readBoxHomeKey, readBoxHomeStatus } from "@sylo/protocol/box/ops";
import type { Log } from "../log.ts";
import type { HomeRouteProps } from "./home-route.ts";
import type { Kept } from "./life.ts";

/** How often a home is backed up while calls or runs hold the box, at most (provisional). */
export const BACKUP_EVERY_MS = 20 * 60_000;
/** How long a park waits for its backup before the box goes anyway; the backup before it then stands. Under an alarm's 15 minutes. */
export const PARK_BACKUP_MS = 10 * 60_000;
/** How long a call waits for a restore at most, whatever its slice leaves (provisional). */
export const RESTORE_WAIT_MS = 5 * 60_000;
/** How often the box's `home_status` is asked while a backup or restore is waited for. */
export const POLL_MS = 1000;
/** The most restores one start begins: one that keeps failing for the box's own reasons waits for the next start, not the next call. */
export const MAX_RESTORES = 3;

const POINTER_KEY = "box.home";
const START_KEY = "box.home.start";
const PENDING_KEY = "box.home.pending";
const GOOD_KEY = "box.home.good";

/**
 * A backup, as this object keeps it (rule 180): its object's id, its backup's id, its size, its header's size, when it was kept, and whether a
 * restore of it has swapped it in whole. The newest is the record; the last one restored is kept beside it until the newest is restored too.
 */
export interface HomePointer {
  readonly object: string;
  readonly backup: string;
  readonly size: number;
  readonly header: number;
  readonly at: number;
  readonly restored?: true;
}

/**
 * Where the running start's home stands: `fresh`, not restored yet, so never backed up; `restored`, the newest backup swapped in; `empty`,
 * nothing to restore (no backup yet, or one that can't be opened), so its own home is the one to keep.
 */
export type HomeState = "fresh" | "restored" | "empty";

interface StartRecord {
  readonly start: string;
  readonly home: HomeState;
  /** The sign-in count (rule 178) the last backup of this start began at. */
  readonly signins: number;
  /** When the last backup of this start was kept, or the home was restored. */
  readonly keptAt?: number;
  /** A call or a run held the box since the last backup began. */
  readonly dirty?: true;
  /** The last backup was refused for its size (rule 179). */
  readonly tooLarge?: true;
  /** The restores begun in this start (at most `MAX_RESTORES`). */
  readonly tries?: number;
  /** The newest backup could not be opened (no device answered): this start runs on its own home and never backs up over it. */
  readonly held?: true;
}

interface Pending {
  readonly start: string;
  readonly op: "backup" | "restore";
  readonly object: string;
  readonly at: number;
  readonly signins: number;
  /** The backup's id the box answered a `home_backup` with, which its end must name. */
  readonly backup?: string;
}

/** What a computer call or a coding run waits on: the home's state for the start, or `plain` where no home is kept (a dev user's Sylo). */
export type HomeReadiness = HomeState | "plain";

/**
 * Why a call that needs the home can't go on: no device of the person's opened the backup, the restore is still going, or this start's restores
 * all failed for the box's own reasons, so the backup waits for the next start.
 */
export class HomeNotReady extends Error {
  readonly reason: "sealed" | "restoring" | "unavailable";

  constructor(reason: "sealed" | "restoring" | "unavailable") {
    super(`the home isn't back: ${reason}`);
    // biome-ignore lint/security/noSecrets: the error's own name, not a secret.
    this.name = "HomeNotReady";
    this.reason = reason;
  }
}

/** Your Sylo's keys as the home needs them; none for a Sylo that seals nothing. */
export interface HomeKeys {
  /** The `workspace` scope's current epoch key in the person's key bundle; undefined when the bundle lists none. */
  workspaceKey(): { readonly kem: number; readonly pk: Uint8Array } | undefined;
  /** Whether a live intent naming `workspace` is held, or one a device signs when asked comes within a short wait. */
  intent(): Promise<boolean>;
  /** One backup's key wrapped again to the box's restore key, under that intent (the crypto objects spec, rule 235). */
  rewrap(input: {
    readonly header: Uint8Array;
    readonly backup: Uint8Array;
    readonly to: { readonly kem: number; readonly pk: Uint8Array };
  }): { readonly ok: true; readonly header: Uint8Array } | { readonly ok: false; readonly code: string };
}

/** The store's few calls this object makes itself: none moves a backup's bytes but its header's. */
export interface HomeStore {
  /** An object's size, or undefined when there is none. */
  size(key: string): Promise<number | undefined>;
  /** An object's first `length` bytes, or undefined when there is none. */
  head(key: string, length: number): Promise<Uint8Array | undefined>;
  /** Deletes every object under `prefix` but those of `keep`. */
  sweep(prefix: string, keep: readonly string[]): Promise<void>;
}

/** The box as the home needs it. */
export interface HomeBox {
  /** The running start's id, or undefined while none runs. */
  start(): string | undefined;
  /** Whether the box's platform carries the route: the runtime's container does, a box in Docker doesn't. */
  routes(): boolean;
  /** Sets what the route allows now (rule 180), or closes it; false when it couldn't be set. */
  route(props: HomeRouteProps): Promise<boolean>;
  /** One of the home's own calls, which go out while no keys are held (rule 172). */
  call(op: string, args: Readonly<Record<string, string | number>>): Promise<BrowserAnswer>;
  /** Whether a coding run or a computer call holds the box now. */
  held(): boolean;
}

export interface HomeParts {
  readonly kept: Kept;
  readonly box: HomeBox;
  /** Undefined for a Sylo that seals nothing, which keeps no home. */
  readonly keys: HomeKeys | undefined;
  /** Undefined where the environment has no bucket bound yet. */
  readonly store: HomeStore | undefined;
  /** This Sylo's own place in the store, under which every object of its goes. */
  readonly prefix: string;
  now(): number;
  wait(ms: number): Promise<void>;
  random(bytes: number): Uint8Array;
  readonly log: Log;
  failed(error: unknown): void;
}

type Running = Extract<BoxHomeStatus, { readonly state: "backing_up" | "restoring" }>;
type Ended = Exclude<BoxHomeStatus, Running | { readonly state: "idle" }>;

export class BoxHome {
  readonly #parts: HomeParts;
  /** One backup or restore at a time, as the box takes one at a time (rule 172). */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(parts: HomeParts) {
    this.#parts = parts;
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Why no home is kept here, or undefined when one is. */
  #plain(): string | undefined {
    if (this.#parts.keys === undefined) {
      return "plain";
    }
    if (this.#parts.store === undefined) {
      return "no_store";
    }
    return this.#parts.box.routes() ? undefined : "no_route";
  }

  /** The running start's state: a new start's home is fresh. */
  #state(start: string): StartRecord {
    const kept = this.#parts.kept.get(START_KEY) as StartRecord | undefined;
    return kept?.start === start ? kept : { start, home: "fresh", signins: 0 };
  }

  #keepState(record: StartRecord): void {
    this.#parts.kept.put(START_KEY, record);
  }

  #pointer(): HomePointer | undefined {
    return pointerOf(this.#parts.kept.get(POINTER_KEY));
  }

  /** The last backup restored whole, kept while the newest one hasn't been. */
  #good(): HomePointer | undefined {
    return pointerOf(this.#parts.kept.get(GOOD_KEY));
  }

  #pending(start: string): Pending | undefined {
    const kept = this.#parts.kept.get(PENDING_KEY) as Pending | undefined;
    if (kept !== undefined && kept.start !== start) {
      // A call of a box that went: the box dropped what it had begun, and the store's own rule drops an upload left unfinished.
      this.#parts.kept.delete(PENDING_KEY);
      return undefined;
    }
    return kept;
  }

  #key(object: string): string {
    return `${this.#parts.prefix}/${object}`;
  }

  /** What this start's home is, for a computer call's first line; `plain` where no home is kept. */
  readiness(): HomeReadiness {
    const start = this.#parts.box.start();
    return this.#plain() !== undefined || start === undefined ? "plain" : this.#state(start).home;
  }

  /** Whether the last backup of this start was refused for its size (rule 179). */
  tooLarge(): boolean {
    const start = this.#parts.box.start();
    return start !== undefined && this.#state(start).tooLarge === true;
  }

  /** A call or a run holds the box: the home may change, so a backup is due in time. */
  touched(): void {
    const start = this.#parts.box.start();
    if (start !== undefined && this.#plain() === undefined) {
      this.#keepState({ ...this.#state(start), dirty: true });
    }
  }

  /**
   * Before the first computer call or coding run of a start: the newest backup restored, waited for until `deadline`. Settles on the start's own home, the backup kept, when no device
   * opens it; throws `HomeNotReady` when the restore is still going at the deadline; it goes on in the box either way.
   */
  ready(deadline: number): Promise<HomeReadiness> {
    return this.#serial(async () => {
      const start = this.#parts.box.start();
      if (this.#plain() !== undefined || start === undefined) {
        return "plain";
      }
      const home = this.#state(start).home;
      return home === "fresh" ? this.#restore(start, deadline) : home;
    });
  }

  async #restore(start: string, deadline: number): Promise<HomeReadiness> {
    if (this.#pending(start) !== undefined) {
      if ((await this.#until(deadline)) === "running") {
        throw new HomeNotReady("restoring");
      }
      const home = this.#state(start).home;
      if (home !== "fresh") {
        return home;
      }
    }
    const begun = await this.#beginRestore(start);
    if (begun !== "begun") {
      return begun;
    }
    if ((await this.#until(deadline)) === "running") {
      throw new HomeNotReady("restoring");
    }
    // A restore that ended without its swap and wasn't let go of (the route, the store or the box's disk failed, or a tar was killed) is
    // begun again at the next call, a few times in a start at most; one let go of for the backup restored before it begins that one.
    const state = this.#state(start);
    if (state.home === "fresh") {
      throw new HomeNotReady(this.#pointer() !== undefined && (state.tries ?? 0) >= MAX_RESTORES ? "unavailable" : "restoring");
    }
    return state.home;
  }

  /** The box's restore of the newest backup begun, or the start's home settled without one. */
  async #beginRestore(start: string): Promise<"begun" | HomeReadiness> {
    for (;;) {
      const pointer = this.#pointer();
      if (pointer === undefined) {
        return this.#settled(start, "empty", "none");
      }
      if ((this.#state(start).tries ?? 0) >= MAX_RESTORES) {
        this.#parts.log("box.home", { op: "restore", outcome: "tries_spent" });
        throw new HomeNotReady("unavailable");
      }
      const wrapped = await this.#wrapped(pointer);
      if (wrapped === "plain") {
        return "plain";
      }
      if (wrapped === "unopened") {
        return this.#held(start);
      }
      // A backup whose object is gone, or whose header no core opens, can never come back: the one restored before it is tried, if any.
      const begun = wrapped === "lost" ? this.#letGo(start, "unopened") : await this.#begun(start, pointer, wrapped);
      if (begun !== "again") {
        return begun;
      }
    }
  }

  /**
   * The newest backup let go of, as one that can never come back. The last one restored whole, when there is one, takes its place and is
   * restored instead (`again`); with none, the start keeps its own home. Its object goes at the next sweep.
   */
  #letGo(start: string, why: string): "again" | HomeState {
    const good = this.#good();
    this.#parts.kept.delete(GOOD_KEY);
    if (good !== undefined && good.object !== this.#pointer()?.object) {
      this.#parts.kept.put(POINTER_KEY, good);
      this.#parts.log("box.home", { op: "restore", outcome: why, home: "earlier" });
      return "again";
    }
    this.#parts.kept.delete(POINTER_KEY);
    return this.#settled(start, "empty", why);
  }

  /**
   * The newest backup's header, read from the store and wrapped again to a restore key the box made, under a live `workspace` intent; `lost`
   * when the store or the core says it never can be, `plain` for a box that runs no home op. Throws when a device or the box may yet answer.
   */
  async #wrapped(pointer: HomePointer): Promise<Uint8Array | "lost" | "plain" | "unopened"> {
    const header = pointer.header > MAX_HOME_HEADER_BYTES ? undefined : await this.#parts.store?.head(this.#key(pointer.object), pointer.header);
    if (header === undefined || header.length !== pointer.header) {
      this.#parts.log("box.home", { op: "restore", outcome: "missing" });
      return "lost";
    }
    if (!(await this.#parts.keys?.intent())) {
      return "unopened";
    }
    const key = await this.#parts.box.call("home_key", {});
    const made = key.outcome === "done" ? readBoxHomeKey(key.text) : undefined;
    if (made === undefined) {
      return this.#unanswered(key);
    }
    const backup = decodeBase64url(pointer.backup) ?? new Uint8Array();
    const wrapped = this.#parts.keys?.rewrap({ header, backup, to: made });
    if (wrapped?.ok === true) {
      return wrapped.header;
    }
    this.#parts.log("box.home", { op: "restore", outcome: "refused", code: wrapped?.code ?? "no_keys" });
    // The keys went between the intent and the wrap, or the epoch's secret wasn't released: a device's next intent brings it.
    if (wrapped === undefined || wrapped.code === "wrong_recipient") {
      throw new HomeNotReady("sealed");
    }
    return "lost";
  }

  /** The box's restore of the newest backup begun over a route of its own, or why not: a header its core refused can never be restored. */
  async #begun(start: string, pointer: HomePointer, header: Uint8Array): Promise<"begun" | "again" | HomeState> {
    const token = encodeBase64url(this.#parts.random(32));
    if (!(await this.#parts.box.route({ mode: "restore", key: this.#key(pointer.object), token }))) {
      this.#parts.log("box.home", { op: "restore", outcome: "no_route" });
      throw new HomeNotReady("restoring");
    }
    const begun = await this.#parts.box.call("home_restore", { header: encodeBase64url(header), token });
    if (begun.outcome === "done" && readBoxHomeBegun(begun.text) === pointer.backup) {
      this.#parts.kept.put(PENDING_KEY, { start, op: "restore", object: pointer.object, at: this.#parts.now(), signins: 0 } satisfies Pending);
      const state = this.#state(start);
      this.#keepState({ ...state, tries: (state.tries ?? 0) + 1 });
      return "begun";
    }
    await this.#close();
    this.#parts.log("box.home", { op: "restore", outcome: "not_begun", ...codeOf(begun) });
    if (begun.outcome === "refused" && begun.code === "bad_seal") {
      return this.#letGo(start, "unopened");
    }
    throw new HomeNotReady("restoring");
  }

  // An old box runs none of the home's ops: it keeps nothing, as a dev user's Sylo doesn't. Any other silence is asked again later.
  #unanswered(answer: BrowserAnswer): "plain" {
    this.#parts.log("box.home", { op: "restore", outcome: "unanswered", ...codeOf(answer) });
    if (answer.outcome === "refused" && answer.code === "unsupported") {
      return "plain";
    }
    throw new HomeNotReady("restoring");
  }

  /** No device signed for the backup: the start runs on its own home, and the backup stays sealed, in its pointer, for a later start. */
  #held(start: string): HomeState {
    this.#keepState({ ...this.#state(start), held: true });
    return this.#settled(start, "empty", "unopened");
  }

  #settled(start: string, home: HomeState, why: string): HomeState {
    this.#keepState({ ...this.#state(start), home, keptAt: this.#parts.now() });
    this.#parts.log("box.home", { op: "restore", outcome: why, home });
    return home;
  }

  /**
   * Asks the box how the backup or restore it began stands, until it ends or `deadline` passes: what ended is settled (its record kept, or
   * dropped), and `running` when it hadn't ended by then.
   */
  async #until(deadline: number): Promise<"ended" | "running" | "none"> {
    for (;;) {
      const status = await this.#status();
      const start = this.#parts.box.start();
      const pending = start === undefined ? undefined : this.#pending(start);
      if (start === undefined || pending === undefined) {
        return "none";
      }
      if (status === undefined) {
        // The box answered nothing readable: as one that stopped, which left nothing.
        await this.#drop(pending, "unanswered");
        return "ended";
      }
      if (status.state !== "backing_up" && status.state !== "restoring") {
        await this.#end(pending, status);
        return "ended";
      }
      if (this.#parts.now() + POLL_MS > deadline) {
        return "running";
      }
      await this.#parts.wait(POLL_MS);
    }
  }

  async #status(): Promise<BoxHomeStatus | undefined> {
    const answer = await this.#parts.box.call("home_status", {}).catch(() => undefined);
    return answer?.outcome === "done" ? readBoxHomeStatus(answer.text) : undefined;
  }

  async #end(pending: Pending, status: BoxHomeStatus): Promise<void> {
    await this.#close();
    this.#parts.kept.delete(PENDING_KEY);
    const state = this.#state(pending.start);
    if (status.state === "idle") {
      this.#parts.log("box.home", { op: pending.op, outcome: "lost" });
      return pending.op === "backup" ? this.#keepState({ ...state, dirty: true }) : undefined;
    }
    const ended = status as Ended;
    if (pending.op === "restore") {
      return await this.#restoreEnded(pending, state, ended);
    }
    return this.#backupEnded(pending, state, ended);
  }

  async #restoreEnded(pending: Pending, state: StartRecord, status: Ended): Promise<void> {
    const pointer = this.#pointer();
    if (status.state === "restored") {
      // The sign-in count stays where this start's last backup left it: a sign-in made before the restore, which the swap kept, is still to back up.
      this.#keepState({ ...state, home: "restored", keptAt: this.#parts.now() });
      this.#parts.log("box.home", { op: "restore", outcome: "restored", size: status.size, ms: this.#parts.now() - pending.at });
      if (pointer?.object === pending.object) {
        // The newest backup came back whole: it is the one to fall back on now, and the one restored before it may go.
        this.#parts.kept.put(POINTER_KEY, { ...pointer, restored: true } satisfies HomePointer);
        this.#parts.kept.delete(GOOD_KEY);
        await this.#sweep([this.#key(pointer.object)]);
      }
      return;
    }
    const code = status.state === "failed" ? status.code : "other";
    this.#parts.log("box.home", {
      op: "restore",
      outcome: "failed",
      code,
      ...(status.state === "failed" && status.detail !== undefined ? { detail: status.detail } : {}),
    });
    if ((code === "refused" || code === "archive") && pointer?.object === pending.object) {
      // Safe to let go of: the core authenticates every segment and the whole, so a backup someone changed, cut or swapped always ends
      // `refused`, and `archive` is tar or zstd refusing bytes the core vouched for as this box's own, which fail the same way at every try.
      // Every failure of the box's own (its disk, a killed tar, the swap, the store, a stop) keeps the record for the next try instead.
      this.#parts.failed(new Error(`the newest backup couldn't be restored: ${code}`));
      this.#letGo(pending.start, "unrestorable");
    }
  }

  async #backupEnded(pending: Pending, state: StartRecord, status: Ended): Promise<void> {
    if (status.state !== "backed_up") {
      const code = status.state === "failed" ? status.code : "other";
      this.#parts.log("box.home", { op: "backup", outcome: "failed", code });
      this.#keepState({ ...state, dirty: true, ...(code === "too_large" ? { tooLarge: true } : {}) });
      return;
    }
    if (pending.backup !== undefined && status.backup !== pending.backup) {
      // The box ended another backup than the one it began for this call: nothing is kept that the call didn't begin.
      this.#parts.log("box.home", { op: "backup", outcome: "other_backup" });
      this.#keepState({ ...state, dirty: true });
      return;
    }
    const key = this.#key(pending.object);
    const stored = await this.#parts.store?.size(key);
    if (stored !== status.size) {
      this.#parts.log("box.home", { op: "backup", outcome: "unstored" });
      this.#keepState({ ...state, dirty: true });
      return;
    }
    const { tooLarge: _tooLarge, ...rest } = state;
    const previous = this.#pointer();
    if (previous?.restored === true && previous.object !== pending.object) {
      this.#parts.kept.put(GOOD_KEY, previous);
    }
    const good = this.#good();
    this.#parts.kept.put(POINTER_KEY, {
      object: pending.object,
      backup: status.backup,
      size: status.size,
      header: status.header,
      at: this.#parts.now(),
    } satisfies HomePointer);
    this.#keepState({ ...rest, signins: pending.signins, keptAt: this.#parts.now() });
    this.#parts.log("box.home", { op: "backup", outcome: "kept", size: status.size, ms: this.#parts.now() - pending.at });
    // Every older backup goes once this one is kept, and anything of this Sylo's the store holds besides it, but the last one restored whole
    // until this one has been restored too (rule 180).
    await this.#sweep(good === undefined ? [key] : [key, this.#key(good.object)]);
  }

  async #sweep(keep: readonly string[]): Promise<void> {
    await this.#parts.store?.sweep(this.#parts.prefix, keep).catch((error: unknown) => {
      this.#parts.failed(error);
      this.#parts.log("box.home", { op: "sweep", outcome: "failed" });
    });
  }

  // A backup or restore the box no longer reports: nothing was kept, and the route closes.
  async #drop(pending: Pending, why: string): Promise<void> {
    await this.#close();
    this.#parts.kept.delete(PENDING_KEY);
    this.#parts.log("box.home", { op: pending.op, outcome: why });
    if (pending.op === "backup") {
      this.#keepState({ ...this.#state(pending.start), dirty: true });
    }
  }

  async #close(): Promise<void> {
    await this.#parts.box.route({ mode: "closed" }).catch((error: unknown) => this.#parts.failed(error));
  }

  /**
   * Before the box parks: the last backup, waited for until the park's deadline (rule 174). The person may have worked in the box's terminal,
   * which no hold tells of, so a start whose home came back is backed up at every park; one that was never restored only once a sign-in file
   * changed in it, after a restore that keeps that file.
   */
  beforePark(start: string): Promise<void> {
    return this.#serial(async () => {
      const skipped = this.#plain();
      if (skipped !== undefined || this.#parts.box.start() !== start) {
        this.#parts.log("box.home", { op: "backup", outcome: skipped ?? "gone", at: "park" });
        return;
      }
      const deadline = this.#parts.now() + PARK_BACKUP_MS;
      if (this.#pending(start) !== undefined) {
        await this.#until(deadline);
      }
      const status = await this.#status();
      if (!(await this.#restoredFor(start, status, deadline))) {
        this.#parts.log("box.home", { op: "backup", outcome: "not_restored", at: "park" });
        return;
      }
      if ((await this.#begin(start, status)) && (await this.#until(deadline)) === "running") {
        this.#parts.log("box.home", { op: "backup", outcome: "unfinished", at: "park" });
      }
    });
  }

  /**
   * The alarm's look while the box runs: a backup or restore begun is settled once it ended; a backup begins soon after a sign-in file changed,
   * and every so often while calls or runs held the box. It never waits for a backup to end: the next look settles it.
   */
  tick(): Promise<void> {
    return this.#serial(async () => {
      const start = this.#parts.box.start();
      if (start === undefined || this.#plain() !== undefined) {
        return;
      }
      if (this.#pending(start) !== undefined) {
        await this.#until(0);
        return;
      }
      const status = await this.#status();
      const state = this.#state(start);
      const signedIn = status !== undefined && status.signins > state.signins;
      const dirty = state.dirty === true || this.#parts.box.held();
      const due = state.home !== "fresh" && dirty && this.#parts.now() - (state.keptAt ?? 0) >= BACKUP_EVERY_MS;
      if ((due || signedIn) && (await this.#restoredFor(start, status, this.#parts.now() + RESTORE_WAIT_MS))) {
        await this.#begin(start, status);
      }
    });
  }

  /**
   * Whether this start's home may be backed up: one restored, or with nothing to restore. A start never restored is restored first only once a
   * coding program's sign-in changed in it, which the restore keeps (rule 176): else its home is the image's, which must not replace the person's.
   */
  async #restoredFor(start: string, status: BoxHomeStatus | undefined, deadline: number): Promise<boolean> {
    if (this.#state(start).home !== "fresh") {
      return true;
    }
    if (status === undefined || status.signins === 0) {
      return false;
    }
    try {
      return (await this.#restore(start, deadline)) !== "plain";
    } catch (error) {
      if (!(error instanceof HomeNotReady)) {
        throw error;
      }
      return false;
    }
  }

  /** A backup begun: its object, token and route; false when none could be. */
  async #begin(start: string, status: BoxHomeStatus | undefined): Promise<boolean> {
    if (this.#state(start).held === true) {
      this.#parts.log("box.home", { op: "backup", outcome: "held" });
      return false;
    }
    const key = this.#parts.keys?.workspaceKey();
    if (key === undefined) {
      this.#parts.log("box.home", { op: "backup", outcome: "no_scope" });
      return false;
    }
    if (status === undefined) {
      this.#parts.log("box.home", { op: "backup", outcome: "unanswered" });
      return false;
    }
    const object = encodeBase64url(this.#parts.random(16));
    const token = encodeBase64url(this.#parts.random(32));
    if (!(await this.#parts.box.route({ mode: "backup", key: this.#key(object), token, most: MAX_HOME_BACKUP_BYTES }))) {
      this.#parts.log("box.home", { op: "backup", outcome: "no_route" });
      return false;
    }
    const pending: Pending = { start, op: "backup", object, at: this.#parts.now(), signins: status.signins };
    this.#parts.kept.put(PENDING_KEY, pending);
    const { dirty: _dirty, ...state } = this.#state(start);
    this.#keepState(state);
    const begun = await this.#parts.box.call("home_backup", { kem: key.kem, pk: encodeBase64url(key.pk), token });
    const backup = begun.outcome === "done" ? readBoxHomeBegun(begun.text) : undefined;
    if (backup === undefined) {
      await this.#drop(pending, "not_begun");
      return false;
    }
    this.#parts.kept.put(PENDING_KEY, { ...pending, backup } satisfies Pending);
    this.#parts.log("box.home", { op: "backup", outcome: "begun" });
    return true;
  }

  /**
   * The account is purged, after its box went: every object of this Sylo's in the store goes, whatever its record names, and the record with
   * them. Rejects when the store couldn't, so the purge is asked again. An upload the box left unfinished goes by the store's own rule.
   */
  purge(): Promise<void> {
    return this.#serial(async () => {
      await this.#parts.store?.sweep(this.#parts.prefix, []);
      for (const key of [POINTER_KEY, GOOD_KEY, START_KEY, PENDING_KEY]) {
        this.#parts.kept.delete(key);
      }
      this.#parts.log("box.home", { op: "purge", outcome: this.#parts.store === undefined ? "no_store" : "deleted" });
    });
  }
}

function pointerOf(kept: unknown): HomePointer | undefined {
  const each = kept as Partial<HomePointer> | undefined;
  const fine = typeof each?.object === "string" && typeof each.backup === "string" && typeof each.size === "number" && typeof each.header === "number";
  return fine ? (each as HomePointer) : undefined;
}

function codeOf(answer: BrowserAnswer): Readonly<Record<string, string>> {
  return answer.outcome === "refused" || answer.outcome === "failed" ? { code: answer.code } : { code: answer.outcome };
}

/** The store over the environment's bucket: object sizes, a header's range, and deletes by prefix but the objects kept, a thousand at a time. */
export function bucketStore(bucket: R2Bucket): HomeStore {
  return {
    size: async (key) => (await bucket.head(key))?.size,
    head: async (key, length) => {
      const object = await bucket.get(key, { range: { offset: 0, length } });
      return object === null ? undefined : new Uint8Array(await object.arrayBuffer());
    },
    sweep: async (prefix, keep) => {
      let cursor: string | undefined;
      do {
        const listed = await bucket.list({ prefix: `${prefix}/`, ...(cursor === undefined ? {} : { cursor }) });
        const gone = listed.objects.map((object) => object.key).filter((key) => !keep.includes(key));
        if (gone.length > 0) {
          await bucket.delete(gone);
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor !== undefined);
    },
  };
}
