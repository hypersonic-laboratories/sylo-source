/**
 * The shell's last known state, drawn on the first frame: tier 1 of the app's local state (the sealed cache, ./cache.ts, is tier 2).
 *
 * The tab bar, the desktop rail and the sidebar's list of apps come from the person's record, and the Tasks and Chat badges and the sidebar's dot from the
 * session; both arrive only with the first sync, so a cold start drew the build's default order and no badges, then changed them. This holds just those
 * facts, from the last run, in the app's synchronous storage (MMKV on a phone, localStorage on the web and the desktop window), so the first frame is the
 * shell as the person left it and the sync only corrects it.
 *
 * It is not sealed, so it holds nothing a person wrote, asked or uses. What may be in it, and nothing else, is checked by `parseSnapshot` on every read and
 * built by `snapshotText` on every write (the one door each way):
 *   - the ids of apps THIS build ships (the registry's `appById`), each with one of three places, in order; a Hub tool app's id, or one this build does not ship, is never kept;
 *     none at all when the person's Sylo keeps no record of the bar (they never changed it), so the next launch draws the build's own order;
 *   - the two badges as the bar draws them ("1" to "9", "9+", and for Chat "" a dot) and the sidebar's dot as a yes or no;
 *   - when the badges were read, which build's protocol minor wrote it, and which account it is for (the first 16 bytes of the SHA-256 of the user id).
 *
 * It is a class with its storage and its vocabulary handed in (src/state/shell.ts hands in MMKV and the registry), because src/core is checked on its own and
 * imports neither. What it is never: a base for a change (the record's writers still refuse before the sync, apps/record.ts `writeTarget`), a card or an approval (it holds a count at
 * most), another account's (it is used only once `adopt` has matched it to the kept credential, and `forget` runs at sign-out and on every cache wipe), or written from what it
 * drew itself (only live state is handed to `keepApps` and `keepBadges`).
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type AppEntry, type AppPlace, appPlaces, appsProblem } from "@sylo/protocol/client/apps";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";

import { sha256 } from "../platform/sha256.ts";

/** The one key. */
export const SHELL_KEY = "sylo.shell";
/** The shape's version: any other is ignored and deleted, never read as this one. */
export const SHELL_VERSION = 1;
/** A change is written this long after it, so a burst is one write (the sealed cache's `WRITE_AFTER_MS`). */
export const SHELL_WRITE_AFTER_MS = 800;
/** Badges older than this are not drawn: a run or a card the app has not heard of for a day is not claimed (the session's `OPEN_KEEP_MS`). */
export const SHELL_BADGES_KEEP_MS = 24 * 60 * 60 * 1000;

/** The badges the bar draws, as strings: a count is "1" to "9" or "9+"; null is none (Chat's dot for an unseen reply is never kept). */
export type ShellBadges = { readonly chat: string | null; readonly tasks: string | null; readonly dot: boolean };
export type ShellApp = { readonly id: string; readonly place: AppPlace };

/** What the snapshot holds. Every field is a closed type: an id this build ships, a place, a count string, a yes or no, a whole number. */
export interface ShellSnapshotData {
  readonly v: typeof SHELL_VERSION;
  readonly owner: string;
  readonly build: number;
  /** When the badges were last read from live state (ms). */
  readonly at: number;
  readonly apps: readonly ShellApp[];
  readonly badges: ShellBadges;
}

export const NO_BADGES: ShellBadges = { chat: null, tasks: null, dot: false };

const COUNT = /^(?:[1-9]|9\+)$/;
const OWNER = /^[A-Za-z0-9_-]{22}$/;
const KEYS = ["v", "owner", "build", "at", "apps", "badges"] as const;
const APP_KEYS = ["id", "place"] as const;
const BADGE_KEYS = ["chat", "tasks", "dot"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => key in value);
};
const isPlace = (value: unknown): value is AppPlace => (appPlaces as readonly unknown[]).includes(value);
const isCount = (value: unknown): value is string => typeof value === "string" && COUNT.test(value);
const asEntries = (apps: readonly ShellApp[]): AppEntry[] => apps.map((app) => ({ app: app.id, place: app.place }));

function appsOf(value: unknown, isApp: (id: string) => boolean): ShellApp[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  // none: the person's Sylo keeps no record of the bar (they never changed it), so the build's own order is theirs
  if (value.length === 0) {
    return [];
  }
  const apps: ShellApp[] = [];
  for (const each of value as unknown[]) {
    if (!isRecord(each) || !hasOnly(each, APP_KEYS)) {
      return undefined;
    }
    const { id, place } = each;
    if (typeof id !== "string" || !isApp(id) || !isPlace(place)) {
      return undefined;
    }
    apps.push({ id, place });
  }
  return appsProblem(asEntries(apps)) === undefined ? apps : undefined;
}

function badgesOf(value: unknown): ShellBadges | undefined {
  if (!isRecord(value) || !hasOnly(value, BADGE_KEYS)) {
    return undefined;
  }
  const { chat, tasks, dot } = value;
  const chatOk = chat === null || isCount(chat);
  const tasksOk = tasks === null || isCount(tasks);
  return chatOk && tasksOk && typeof dot === "boolean" ? { chat, tasks, dot } : undefined;
}

/**
 * The snapshot `text` holds, or undefined for anything that is not exactly the closed shape of this version, from this build or an older one. `isApp` says
 * which ids this build ships: an id it does not (a newer app, a Hub tool app) refuses the whole snapshot.
 */
export function parseSnapshot(text: string | undefined, isApp: (id: string) => boolean): ShellSnapshotData | undefined {
  if (text === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !hasOnly(value, KEYS) || value.v !== SHELL_VERSION) {
    return undefined;
  }
  const { owner, build, at } = value;
  const apps = appsOf(value.apps, isApp);
  const badges = badgesOf(value.badges);
  if (
    typeof owner !== "string" ||
    !OWNER.test(owner) ||
    typeof build !== "number" ||
    !Number.isSafeInteger(build) ||
    build < 0 ||
    build > PROTOCOL_MINOR ||
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    apps === undefined ||
    badges === undefined
  ) {
    return undefined;
  }
  return { v: SHELL_VERSION, owner, build, at, apps, badges };
}

/** The text a snapshot is written as: rebuilt field by field, so nothing that is not in the closed shape can ride along. */
export function snapshotText(snapshot: ShellSnapshotData): string {
  return JSON.stringify({
    v: SHELL_VERSION,
    owner: snapshot.owner,
    build: snapshot.build,
    at: snapshot.at,
    apps: snapshot.apps.map((app) => ({ id: app.id, place: app.place })),
    badges: { chat: snapshot.badges.chat, tasks: snapshot.badges.tasks, dot: snapshot.badges.dot },
  });
}

/**
 * The account tag a snapshot is bound to: the first 16 bytes of the SHA-256 of the signed-in user's id, base64url, never the id. A dev token (a local or test
 * stack, which has no user id to name) is bound by the same hash of the token under its own prefix, which tells nothing of the token.
 */
export function shellOwnerOf(credential: { readonly kind: string; readonly user?: string; readonly token?: string } | undefined): string | undefined {
  if (credential === undefined || (credential.kind !== "session" && credential.kind !== "dev")) {
    return undefined;
  }
  const named = credential.kind === "session" ? credential.user : credential.token;
  if (typeof named !== "string" || named === "") {
    return undefined;
  }
  return encodeBase64url(sha256(new TextEncoder().encode(`${credential.kind}:${named}`)).slice(0, 16));
}

/** Badges are drawn only while they are recent (a time from a clock that has since moved back a long way counts as old). */
export function freshBadges(at: number, now: number): boolean {
  return now - at <= SHELL_BADGES_KEEP_MS && now - at > -60_000;
}

/**
 * What the bar draws: before the live badges are complete (the first sync in, its runs and decisions applied and drawn: nav/sylonav/shell-facts.ts), what the
 * last run left, whole, whatever the session has said so far (a chat restored from this device, a sync still coming in piece by piece, would change it one
 * badge at a time); with nothing left, the live ones. After, the live ones alone, in one swap, and none at all when they are the same.
 */
export function shownBadges(isSettled: boolean, live: ShellBadges, kept: ShellBadges | undefined): ShellBadges {
  return isSettled || kept === undefined ? live : kept;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The holder

/** Where the one key lives: the app's synchronous storage. */
export interface ShellStore {
  get(): string | undefined;
  set(text: string): void;
  remove(): void;
}

export interface ShellOptions {
  readonly store: ShellStore;
  /** Whether this build ships the app `id` (the registry). */
  readonly isApp: (id: string) => boolean;
  readonly now?: () => number;
}

export class ShellSnapshot {
  readonly #store: ShellStore;
  readonly #isApp: (id: string) => boolean;
  readonly #now: () => number;
  /** What the last run left, read once when this is made (before the first render) and dropped at a wipe or a mismatch. */
  #restored: ShellSnapshotData | undefined;
  /** The account this launch belongs to (`adopt`): until it is known, nothing is shown or written. */
  #owner: string | undefined;
  /** What is drawn from the last run: the snapshot while it is this account's, else nothing. Stable between changes, for `useSyncExternalStore`. */
  #view: ShellSnapshotData | undefined;
  #entries: { from: ShellSnapshotData | undefined; value: AppEntry[] | undefined } = { from: undefined, value: undefined };
  #badges: { from: ShellSnapshotData | undefined; value: ShellBadges | undefined } = { from: undefined, value: undefined };
  /** What the disk holds, and the live halves handed to the writer since. */
  #written: string | undefined;
  #liveApps: readonly ShellApp[] | undefined;
  #liveBadges: { readonly badges: ShellBadges; readonly at: number } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #listeners = new Set<() => void>();

  constructor(options: ShellOptions) {
    this.#store = options.store;
    this.#isApp = options.isApp;
    this.#now = options.now ?? Date.now;
    let text: string | undefined;
    try {
      text = this.#store.get();
    } catch {
      text = undefined;
    }
    this.#restored = parseSnapshot(text, this.#isApp);
    if (text !== undefined && this.#restored === undefined) {
      // something is kept that is not the closed shape (a newer build's, a damaged one, an id this build no longer ships): gone, and the bar draws its defaults
      this.#erase();
    }
    this.#written = this.#restored === undefined ? undefined : snapshotText(this.#restored);
  }

  #erase(): void {
    try {
      this.#store.remove();
    } catch {
      // a store that refuses a delete is refusing the write too
    }
  }

  #recompute(): void {
    const next = this.#restored !== undefined && this.#owner !== undefined && this.#restored.owner === this.#owner ? this.#restored : undefined;
    if (next !== this.#view) {
      this.#view = next;
      for (const listener of [...this.#listeners]) {
        listener();
      }
    }
  }

  #cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /**
   * The launch is for the account `tag` (`shellOwnerOf` of the kept credential), or for none (`undefined`: signed out). Called from the session's
   * load, before it publishes the kept sign-in, so the first frame of the bar is already this account's. A snapshot left by another account is deleted here.
   */
  adopt(tag: string | undefined): void {
    if (tag === undefined || (this.#restored !== undefined && this.#restored.owner !== tag)) {
      this.forget();
    }
    if (this.#owner !== tag) {
      this.#liveApps = undefined;
      this.#liveBadges = undefined;
      this.#cancel();
    }
    this.#owner = tag;
    this.#recompute();
  }

  /** Wipes it: the file, what was read, and anything still waiting to be written. Sign-out, a wiped cache, another account. */
  forget(): void {
    this.#cancel();
    this.#restored = undefined;
    this.#liveApps = undefined;
    this.#liveBadges = undefined;
    this.#written = undefined;
    this.#erase();
    this.#recompute();
  }

  /** The apps of the last run as a record's entries, once this launch's account is known to be theirs; undefined otherwise. Stable between changes. */
  entries = (): readonly AppEntry[] | undefined => {
    if (this.#entries.from !== this.#view) {
      const apps = this.#view?.apps;
      this.#entries = { from: this.#view, value: apps === undefined || apps.length === 0 ? undefined : asEntries(apps) };
    }
    return this.#entries.value;
  };

  /** The badges of the last run while they are recent; undefined when there is none to draw. Stable between changes. */
  badges = (): ShellBadges | undefined => {
    if (this.#badges.from !== this.#view) {
      this.#badges = { from: this.#view, value: this.#view !== undefined && freshBadges(this.#view.at, this.#now()) ? this.#view.badges : undefined };
    }
    return this.#badges.value;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  // -------------------------------------------------------------------------------------------------------------------------------------------
  // The writer

  /**
   * The apps of the record as the person's Sylo said it (live state, never what was drawn from this snapshot), or `null` when its sync read that it keeps none
   * (the build's own order is theirs, and so what the next launch draws first). An id this build does not ship (a Hub tool app) is left out. Written a moment later.
   */
  keepApps = (entries: readonly AppEntry[] | null): void => {
    if (entries === null) {
      this.#liveApps = [];
      this.#schedule();
      return;
    }
    const apps = entries.flatMap((entry): ShellApp[] => (this.#isApp(entry.app) ? [{ id: entry.app, place: entry.place }] : []));
    if (appsProblem(asEntries(apps)) !== undefined) {
      return;
    }
    this.#liveApps = apps;
    this.#schedule();
  };

  /** The badges as the bar draws them from live state (the sync has come in). Written a moment later. */
  keepBadges = (badges: ShellBadges): void => {
    this.#liveBadges = { badges: { chat: badges.chat, tasks: badges.tasks, dot: badges.dot }, at: this.#now() };
    this.#schedule();
  };

  #schedule(): void {
    if (this.#owner === undefined) {
      return;
    }
    this.#timer ??= setTimeout(this.flush, SHELL_WRITE_AFTER_MS);
  }

  /** Writes what is waiting (the app going to the background, or the timer). Nothing is written before the account is known or before something live was kept. */
  flush = (): void => {
    this.#cancel();
    const tag = this.#owner;
    if (tag === undefined || (this.#liveApps === undefined && this.#liveBadges === undefined)) {
      return;
    }
    // the half that has not been kept live this run stays as the last run left it, when it is this account's
    const last = this.#restored ?? parseSnapshot(this.#written, this.#isApp);
    const before = last !== undefined && last.owner === tag ? last : undefined;
    const apps = this.#liveApps ?? before?.apps;
    if (apps === undefined) {
      return;
    }
    const next: ShellSnapshotData = {
      v: SHELL_VERSION,
      owner: tag,
      build: PROTOCOL_MINOR,
      at: this.#liveBadges?.at ?? before?.at ?? 0,
      apps,
      badges: this.#liveBadges?.badges ?? before?.badges ?? NO_BADGES,
    };
    const text = snapshotText(next);
    // the writer is the boundary too: what it would write must read back as the closed shape, or nothing is written
    if (text === this.#written || parseSnapshot(text, this.#isApp) === undefined) {
      return;
    }
    try {
      this.#store.set(text);
      this.#written = text;
    } catch {
      // a store that is full or refuses the write keeps the last run's, which is still a closed shape
    }
  };
}
