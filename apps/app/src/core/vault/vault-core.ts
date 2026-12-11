// The vault on this device (crypto objects spec, rules 119 to 124 and 174 to 195): the person's logins, their authenticators' seeds and the
// sites they never want filled, kept as `vault` records only their full devices open and synced through the backend, which can't open them,
// and your Sylo never reads. It holds each record's envelope and the labels the core opens alone (rules 179 and 195); a saved login or a seed's
// code is sealed for a fill inside the core, an allowance and an import are written there, and a password reaches this code only when the
// person asks to see it. A seed's secret never does: it is read from its key URI inside the core, which keeps no way to give it back.
// Nothing here is kept on the device but the highest version met of each record (content-free ids and numbers). What a read, a write or a
// fill stopped at goes to the app's own log as codes (core/diagnostics/app-log.ts): never a site, a username, a password or an item.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { type AuditSink, emitSafely } from "@sylo/protocol/client/audit-sink";
import { type Applied, newChangesetId } from "../devices/backend.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { randomBytes } from "../platform/random.ts";
import { monotonicNow, yieldNow } from "../platform/yield-now.ts";
import { type BackendTarget, BackendUnreachable, fetchChain, postHead } from "../recovery/backend.ts";
import {
  covers,
  fits,
  hostFrom,
  hostOf,
  itemOf,
  type LoginFields,
  loginContents,
  neverFillContents,
  type OpenedLogin,
  originFrom,
  present,
  SECURITY_VERSION,
} from "./items.ts";
import type {
  Answer,
  ExportFile,
  FillTarget,
  HeldLogin,
  ImportCounts,
  ImportedRecord,
  KeyUriLabels,
  LoginFills,
  OriginMatch,
  PageCheck,
  PresenceClass,
  ProvenRequest,
  SeedLabels,
  SignInMethod,
  VaultItem,
  VaultItemContents,
  VaultKeys,
  VaultKind,
  VaultLabels,
  VaultRecord,
} from "./keys.ts";
import { checkPerson, type PersonCheck } from "./person-check.ts";
import type { FeedChange, VaultRecords } from "./records.ts";
import type { CopiedKind, VaultCopy } from "./vault-copy.ts";
/**
 * Where the vault stands: being read (`loading`); read (`ready`); the backend not reached (`offline`, what was read before still shown);
 * this device can't hold a vault (`unavailable`: no crypto core, no keys, a companion); or the account's vault is of a newer format than
 * this build reads, so it reads and writes nothing until the app is updated (`update`, rule 120).
 */
export type VaultStatus = "loading" | "ready" | "offline" | "unavailable" | "update";

/** A login's pod copy as `sealPod` gives it: the members of a `pod_login_put` (client protocol, rule 1091), or the core's code when it was not made. */
export type PodSealed =
  | { readonly ok: true; readonly item: string; readonly version: number; readonly epoch: number; readonly domains: readonly string[]; readonly sealed: string }
  | { readonly ok: false; readonly code: string };

/**
 * What `adoptPod` came to: the login is in the Vault (written here, or by another device first), or the core's code when it was not. It has no member that could hold a
 * password or a username: the login's secret goes from the pod's copy to the vault record inside the core.
 */
export type PodAdopted = { readonly ok: true; readonly item: string } | { readonly ok: false; readonly code: string };

/** A login as a screen shows it: where it fills and what the person calls it, never its password. */
export interface LoginView {
  readonly id: string;
  readonly origins: readonly string[];
  /** The site a screen names it by: its first origin's host. */
  readonly site: string;
  readonly username?: string;
  readonly title?: string;
  /** How the person signs in there, where the login says; absent for one saved before this existed (read as a password login). */
  readonly method?: SignInMethod;
  /** Who the account is with, for `social`. */
  readonly provider?: string;
  /** Whether it holds a password. A site with none is a login too. */
  readonly hasPassword: boolean;
  /** `site` when the person allowed it on every page of its registrable domain (rule 181); an allowance an older build wrote, which the core now reads for every login. */
  readonly allow?: "site";
  /** Who answers a sign-in with it, where the login says (rule 122, `ext.fills`): `ask` the person first, `own` its Sylo on its own; absent, the level decides. */
  readonly fills?: LoginFills;
  /** When its version was written. */
  readonly at: number;
}

/** An authenticator's seed as a screen shows it (rule 179): where its code fills, its length and step, and its labels, never its secret. */
export interface SeedView {
  readonly id: string;
  readonly origins: readonly string[];
  /** The site a screen names it by: its first origin's host. */
  readonly site: string;
  readonly digits: number;
  readonly period: number;
  readonly issuer?: string;
  readonly username?: string;
  readonly title?: string;
  /** The login it goes with on screen: it grants nothing (rule 174). */
  readonly login?: string;
  readonly allow?: "site";
  readonly at: number;
}

/** A login or a seed, as the allowance prompt names one (client protocol, rule 741). */
export type AllowableView = ({ readonly kind: "login" } & LoginView) | ({ readonly kind: "otp" } & SeedView);

/** A site the person never wants filled: a host, which covers its subdomains too. */
export interface NeverFillView {
  readonly id: string;
  readonly host: string;
  readonly at: number;
}

export interface VaultSnapshot {
  readonly status: VaultStatus;
  readonly logins: readonly LoginView[];
  readonly seeds: readonly SeedView[];
  readonly neverFill: readonly NeverFillView[];
  /** The presence key that checks the person here: a saved login is shown or used only on a device with a biometric one. */
  readonly presence: PresenceClass;
}

/**
 * Why the vault didn't do what was asked: what was typed for the site isn't one (`site`) or another field breaks its rule (`text`); the site is
 * one no login is kept for (`never_fill`: the person's own list); the item isn't in the vault any more (`gone`); a login that holds
 * no password has none to show (`no_password`: it signs in another way, which its labels say); the person
 * dismissed the check (`cancelled`) or it said no (`failed`, the page's own check); this device checks with a passcode, which waits the vault's delay (`passcode`); no biometric check is
 * set up now (`no_check`); what was scanned or typed for a seed is no key (`key`) or one of a kind no code is made for (`unsupported_key`,
 * such as a counter's); an export file that isn't one the core reads (`file`) or is too large (`too_large`, as is an allowance for an item that holds 16 origins); or the vault can't be written now
 * (`unavailable`, the crypto core's refusal among them, `offline`, `update`, `refused` with the backend's answer).
 */
export type VaultRefusal =
  | "site"
  | "text"
  | "never_fill"
  | "gone"
  | "no_password"
  | "cancelled"
  | "failed"
  | "passcode"
  | "no_check"
  | "key"
  | "unsupported_key"
  | "file"
  | "too_large"
  | "unavailable"
  | "offline"
  | "update"
  | "refused"
  /** The Codes tab's check was not passed, or has ended. */
  | "locked";

/** A seed's code for its step (rule 229): the digits, when the step ends (ms), and the seed's length and step in seconds. */
export interface ShownCode {
  readonly code: string;
  readonly ends: number;
  readonly digits: number;
  readonly period: number;
}

/** How long after a passed check a seed's next codes come without another: two steps of a thirty-second code. */
export const CODE_WINDOW_MS = 60_000;

/** How long one check on the Codes tab shows every code at most (crypto objects spec, rule 229): leaving the tab or the app ends it sooner. */
export const CODES_UNLOCK_MS = 5 * 60_000;

/** What an import came to (crypto objects spec, rule 193): the core's counts, and how many of the records it sealed weren't stored. */
export interface ImportReport {
  /**
   * The core's counts, with `logins`, `codes` and `restored` as stored: a record that wasn't stored is in `unsaved`, never also counted kept. So
   * `logins`, `restored`, `duplicate`, `repeated`, `merged`, `other`, `notWebsite`, `unreadable` and `neverFill` and `unsaved` add up to `rows`.
   */
  readonly counts: ImportCounts;
  /** Logins (and held logins given a password) the import made and could not store: each is a row of the file, so import again to try them. */
  readonly unsaved: number;
  /**
   * Authenticator codes made and not stored. A code is sent in the changeset of its login, so one is never stored while its login is lost:
   * a code is lost with its login, or alone when it goes with a login the Vault already held.
   */
  readonly unsavedCodes: number;
  /** Records sealed to store: the logins and codes kept, and the passwords given held logins. */
  readonly records: number;
  /** Present when the person stopped the import: what was sealed and not yet stored was never sent, and counts as `unsaved`. */
  readonly stopped?: true;
}

/** Where an import stands, for the screen: the file being read and sealed (one step, no count yet), then the records being stored. */
export type ImportProgress = { readonly stage: "reading" } | { readonly stage: "saving"; readonly saved: number; readonly total: number };

/** What an import may be given: a way to tell the screen how far it is, and a signal that stops it between changesets (never inside one). */
export interface ImportOptions {
  readonly onProgress?: (progress: ImportProgress) => void;
  readonly signal?: AbortSignal;
}

/** Records stored in one changeset (backend API spec, rule 37 allows 100 and 4 MiB of envelopes; the budget leaves room for the headers). */
const IMPORT_BATCH_RECORDS = 100;
const IMPORT_BATCH_BYTES = 3 * 1024 * 1024;
/** Changesets in flight at once: they are records of different ids, so none waits on another. */
const IMPORT_BATCHES_AT_ONCE = 4;
/**
 * The refusals that can be about the records one changeset holds and no others (the envelope, the context it was sealed for, the request's
 * shape, its size: a lone record over the limit is lost alone): the changeset is halved until the record is alone, so one bad record never costs its neighbours. Any other failure (an outage, a
 * 5xx, the token, the proof or the clock, an epoch that turned, the quota, a rate limit) is shared by every changeset: sending stops, and the
 * person is told to import again, instead of splitting each of them down to single records against a backend that can't answer.
 */
const IMPORT_HALVING_CODES: ReadonlySet<string> = new Set(["invalid_envelope", "wrong_context", "invalid_request", "too_large"]);
/**
 * The failures a retry settles: an answer lost after the backend wrote, which the same changeset id answers as the first send did (rule 39). The backend's own
 * catch-all (`internal`, a 500, which includes a commit whose connection dropped after it wrote) and `unavailable` (a 503) are such answers too.
 */
const IMPORT_RETRY_CODES: ReadonlySet<string> = new Set(["network", "unexpected", "internal", "unavailable"]);

/** The records of an import that go in one changeset or none: a login with its authenticator codes, or one record alone. */
type ImportUnit = readonly ImportedRecord[];

/** What storing some units came to: how many records were stored, which were not, and whether sending ended. */
interface BatchResult {
  readonly stored: number;
  readonly lost: readonly ImportedRecord[];
  readonly halted: boolean;
}

/** What an import's storing shares between its changesets. */
interface ImportRun {
  readonly signal: AbortSignal | undefined;
  /** A record's version had moved (another device wrote it): the vault is read again once the import is over. */
  conflicted: boolean;
  /** The person stopped it. */
  stopped: boolean;
}

export type VaultOutcome<T = Readonly<Record<never, never>>> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: VaultRefusal };

/** Where a login fills: the site as the person typed it (`netflix.com`), or an origin exactly, as a sign-in request names one. */
export type LoginWhere = { readonly site: string } | { readonly origin: string };

/** What the vault needs: this device's keys for the session's account, the backend, and where the versions met are kept. */
export interface VaultCoreInput {
  /** This device's vault keys while it is the session's account's, or undefined where it can't hold a vault. */
  readonly keys: () => Promise<VaultKeys | undefined>;
  readonly records: VaultRecords;
  /** The backend, for the head that adds the vault to an older account (rule 119). */
  readonly target: BackendTarget;
  readonly store: DeviceStore;
  readonly now?: () => number;
  /** A new record id: 16 random bytes in base64url (rule 121). */
  readonly newId?: () => string;
  /** Where the vault's audit events go (client protocol, rule 654): metadata of what was added or deleted, never a secret; none when absent. */
  readonly audit?: AuditSink;
  /**
   * The page's own check of the person, for a device whose keys ask nobody (the web and desktop builds): what shows a password on screen asks it
   * there. A phone checks with its biometric key and never asks this.
   */
  readonly pageCheck?: (prompt: string) => Promise<PageCheck>;
  /**
   * What this device keeps of its Vault between launches (./vault-copy.ts), resolved once: the records sealed by this device, and the change
   * feed's cursor they are as new as. None on a device that keeps nothing (the web), which reads the backend for what it holds.
   */
  readonly copy?: () => Promise<VaultCopy | undefined>;
  /** How long a read of records may hold the thread, and how it gives the thread up between slices: the defaults keep a slice to about 8 ms. */
  readonly slice?: { readonly budgetMs: number; readonly clock: () => number; readonly pause: () => Promise<void> };
}

interface Entry {
  readonly record: VaultRecord;
  readonly envelope: Uint8Array;
}

/** A write the vault refused, as the app's log tells it: what it was for, the step it stopped at, what the person was told and why, as codes. */
interface Refused {
  readonly op: VaultKind | "delete" | "allow" | "import";
  readonly step: "contents" | "keys" | "seal" | "put";
  readonly refusal: VaultRefusal;
  readonly code?: string | undefined;
  readonly detail?: string | undefined;
}

/** Whether the keys can write, from the chain's security version they see (rule 120): `code` says why not, content-free. */
type Security = { readonly state: "ready" | "update" | "unavailable" | "none"; readonly code?: string };

const SEEN_KEY = "sylo.vault.seen";
/** How long records are opened before the thread is given back: a frame is about 16 ms, and a long task is 50. */
const SLICE_MS = 8;
/** A read that changed something tells the screens at most this often while it goes on, the first time at once. */
const PUBLISH_EVERY_MS = 120;
/** The kinds a read lists: the card store keeps its own. */
const READ_KINDS: readonly VaultKind[] = ["login", "never-fill", "otp"];
/** More changed records than this since the copy's cursor are listed again whole, which is cheaper than asking for each. */
const FEED_FETCH_MAX = 400;
/** Records fetched at once when the feed names the ones that changed. */
const FEED_FETCH_AT_ONCE = 6;
/** A soft refresh (`refresh({ soft: true })`) within this long of a read that ended ready asks the backend nothing. */
const FRESH_MS = 3000;
/** After a read that failed, a soft refresh waits 2 s, then 4, 8 and so on up to a minute, before the backend is asked again. */
const BACKOFF_FIRST_MS = 2000;
const BACKOFF_MAX_MS = 60_000;
/** How long a change to the records stays unwritten to the copy: a burst of them is one write. */
const COPY_WRITE_AFTER_MS = 600;
/** Another device's head landing between this device's look and its post: the chain taken and looked at again, this many times at most. */
const HEAD_ATTEMPTS = 3;
const NO_LOGINS: readonly LoginView[] = Object.freeze([]);
const NO_SEEDS: readonly SeedView[] = Object.freeze([]);
const NO_SITES: readonly NeverFillView[] = Object.freeze([]);
const NO_ALLOWABLE: readonly AllowableView[] = Object.freeze([]);
const textCollator = typeof Intl === "object" && typeof Intl.Collator === "function" ? new Intl.Collator() : undefined;
/** Words in the person's own order of letters: one collator made once, which is several times quicker than `localeCompare` for every pair. */
const compareText = (a: string, b: string): number => (textCollator === undefined ? a.localeCompare(b) : textCollator.compare(a, b));
/** Newest first, then by site: how logins and seeds are listed. */
const bySite = (a: { readonly at: number; readonly site: string }, b: { readonly at: number; readonly site: string }): number =>
  b.at - a.at || compareText(a.site, b.site);
const byHost = (a: NeverFillView, b: NeverFillView): number => compareText(a.host, b.host);

/** Two sorted lists made one, each element once in order (the second list's after an equal one of the first). */
function merged<T>(first: readonly T[], second: readonly T[], compare: (a: T, b: T) => number): T[] {
  const into: T[] = [];
  let a = 0;
  let b = 0;
  while (a < first.length && b < second.length) {
    const next = compare(second[b] as T, first[a] as T) < 0 ? second[b++] : first[a++];
    into.push(next as T);
  }
  while (a < first.length) {
    into.push(first[a++] as T);
  }
  while (b < second.length) {
    into.push(second[b++] as T);
  }
  return into;
}

/** Whether two envelopes are the same bytes. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let at = 0; at < a.length; at += 1) {
    if (a[at] !== b[at]) {
      return false;
    }
  }
  return true;
}

/** What a read made of the records it opened: how many it could not, the first one's code, and how many never-fill sites were among them. */
interface Tally {
  unopened: number;
  first: string | undefined;
}

/** A record of the three kinds as a read hands it on: where it is and its envelope. */
interface Held {
  readonly kind: VaultKind;
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** A stretch of work on the thread and when it began: the vault gives the thread back when it has held it for its budget. */
interface Pace {
  started: number;
}

/** How the vault's labels are kept in order for the screens: a sorted list a read adds to by merging, never by sorting everything again. */
interface Ordered<T> {
  list: readonly T[];
  /** The ids added, replaced or removed since `list` was made. */
  readonly changed: Set<string>;
}

/** A member after an edit: kept when the edit leaves it out, taken off for `null`, else the new value. */
function after<T>(kept: T | undefined, change: T | null | undefined): T | undefined {
  return change === undefined ? kept : (change ?? undefined);
}

/** Why a write did not end with its item held: the write's own refusal, or `unavailable` when it ended without the item to show. */
function refusalOf(written: VaultOutcome, kept: unknown): VaultRefusal | undefined {
  if (!written.ok) {
    return written.code;
  }
  return kept === undefined ? "unavailable" : undefined;
}

/** How the trail tells an outcome: done; refused for what was typed or a site never filled; failed for anything else (rule 654). */
function auditOutcomeOf(code: VaultRefusal | undefined): "done" | "refused" | "failed" {
  if (code === undefined) {
    return "done";
  }
  return code === "text" || code === "site" || code === "never_fill" ? "refused" : "failed";
}

function newRecordId(): string {
  return encodeBase64url(randomBytes(16));
}

export class VaultCore {
  readonly #input: VaultCoreInput;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  readonly #entries = new Map<string, Entry>();
  readonly #logins = new Map<string, LoginView>();
  readonly #seeds = new Map<string, SeedView>();
  readonly #sites = new Map<string, NeverFillView>();
  /** The highest version met of each record, by id: an older one the backend serves is refused (rule 123, `stale_item`). */
  #seen: Map<string, number> | undefined;
  #keys: VaultKeys | undefined;
  #status: VaultStatus = "loading";
  /** Whether this build's core was found to lack `adoptPodLogin`: a phone's native module made before it. */
  #adoptUnsupported: boolean = false;
  #addingLogins: Promise<boolean> | undefined;
  /** Why the last read didn't end ready, a content-free code: what a write refused for it tells the log. */
  #readCode: string | undefined;
  #snapshot: VaultSnapshot;
  #reading: Promise<void> | undefined;
  /** Seeds whose code the person checked in for, and until when (`showCode`): never persisted, and gone with the vault. */
  readonly #codeWindows = new Map<string, number>();
  /** How many times each seed's code was hidden: a check still open when it was hidden does not start a window. */
  readonly #codeHides = new Map<string, number>();
  /** Until when the Codes tab's one check shows every seed's code (`unlockCodes`): never persisted, and read by nothing but `tabCode`. */
  #codesUntil = 0;
  /** How many times the Codes tab was locked: a check still open when it was locked opens nothing. */
  #codesLocks = 0;
  /** The ids this device wrote or deleted since the read on its way began: a listing made before the write must not undo it. */
  readonly #touched = new Set<string>();
  /** Whether the labels held are of an earlier read or the copy, so the next read only brings what changed. */
  #warm: boolean = false;
  /** The change feed's cursor the records held are as new as; undefined when they are of no known point. */
  #cursor: number | undefined;
  /** The copy this device keeps (resolved once), and when its writing is due. */
  #copy: Promise<VaultCopy | undefined> | undefined;
  #copyHeld: VaultCopy | undefined;
  #copyTimer: ReturnType<typeof setTimeout> | undefined;
  /** Never-fill records that could not be opened and are not held: while there are any, the person's list is not known. */
  readonly #sitesUnopened = new Set<string>();
  /** A whole listing is under way: the copy is written after it, not during. */
  #listingAll: boolean = false;
  readonly #loginOrder: Ordered<LoginView> = { list: NO_LOGINS, changed: new Set() };
  readonly #seedOrder: Ordered<SeedView> = { list: NO_SEEDS, changed: new Set() };
  readonly #siteOrder: Ordered<NeverFillView> = { list: NO_SITES, changed: new Set() };
  #publishedAt = Number.NEGATIVE_INFINITY;
  /** When a read last ended ready, and how many have failed since, on the clock that only goes forward (`slice.clock`). */
  #readyAt: number | undefined;
  #failures = 0;
  #retryAt = 0;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The versions met, saved one write after another (see `#saveSeen`). */
  #seenSaving: Promise<void> = Promise.resolve();
  #disposed: boolean = false;
  /** Whether a read listed the never-fill sites and opened every one: the list this device holds is the person's, as of that read, even if the next reads fail. */
  #neverFillRead: boolean = false;

  constructor(input: VaultCoreInput) {
    this.#input = input;
    this.#now = input.now ?? Date.now;
    this.#newId = input.newId ?? newRecordId;
    this.#snapshot = { status: "loading", logins: NO_LOGINS, seeds: NO_SEEDS, neverFill: NO_SITES, presence: "none" };
  }

  getSnapshot = (): VaultSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * A small note this device keeps beside the vault, in the device's own store: read and written whole, and never anything secret (the sign-in
   * cards keep the ids of the tasks that ran on a computer, so a relaunch does not lift what they refuse).
   */
  note(name: string): { readonly read: () => Promise<string | undefined>; readonly write: (text: string) => Promise<void> } {
    const key = `sylo.vault.note.${name}`;
    return { read: () => this.#input.store.get(key), write: (text) => this.#input.store.set(key, text) };
  }

  /**
   * Reads the vault again from the backend; a read already on its way is the one waited for. Only what changed since the last read is asked of
   * the backend (the change feed), and only a vault this device holds nothing of is read whole.
   *
   * A `soft` refresh is for a caller that asks often (a sign-in request, a connection coming back): it asks the backend nothing while a read
   * ended ready a moment ago, and none while reads are failing and the wait since the last one is not over (2 s, doubling to a minute); when it
   * is held back for that, the read is made once when the wait ends.
   */
  refresh(options?: { readonly soft?: boolean }): Promise<void> {
    if (this.#reading === undefined && options?.soft === true) {
      const held = this.#heldBack();
      if (held) {
        return Promise.resolve();
      }
    }
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  /** Whether a soft refresh asks nothing now: the vault was read a moment ago, or reads are failing and their wait isn't over. */
  #heldBack(): boolean {
    const clock = this.#slice().clock;
    const now = clock();
    if (this.#failures > 0 && now < this.#retryAt) {
      this.#retryTimer ??= setTimeout(() => {
        this.#retryTimer = undefined;
        if (!this.#disposed) {
          void this.refresh({ soft: true }).catch(() => undefined);
        }
      }, this.#retryAt - now);
      return true;
    }
    return this.#failures === 0 && this.#status === "ready" && this.#readyAt !== undefined && now - this.#readyAt < FRESH_MS;
  }

  #slice(): NonNullable<VaultCoreInput["slice"]> {
    return this.#input.slice ?? { budgetMs: SLICE_MS, clock: monotonicNow, pause: yieldNow };
  }

  /** Drops everything held: the labels, the envelopes and the keys' handle. */
  dispose(): void {
    this.#disposed = true;
    this.lockCodes();
    // the copy's lifetime is this vault's: what it waits to keep is written now (a few milliseconds' worth at a time when that is a lot) and it is let go
    // of, so a read still under way, a flush the timer queued or a cursor told later reaches it no more. A copy that was wiped meanwhile (signing out)
    // takes nothing.
    clearTimeout(this.#copyTimer);
    this.#copyTimer = undefined;
    const copy = this.#copyHeld;
    this.#copyHeld = undefined;
    if (copy !== undefined) {
      const { budgetMs, clock, pause } = this.#slice();
      void copy.close(pause, { budgetMs, clock });
    }
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#entries.clear();
    this.#logins.clear();
    this.#seeds.clear();
    this.#sites.clear();
    this.#loginOrder.list = NO_LOGINS;
    this.#seedOrder.list = NO_SEEDS;
    this.#siteOrder.list = NO_SITES;
    this.#neverFillRead = false;
    this.#codeWindows.clear();
    this.#codeHides.clear();
    this.#keys = undefined;
    this.#listeners.clear();
  }

  /**
   * The logins offered for a password field in a frame of `origin` on a page of `top` (rules 127 and 184): those that hold a password and name
   * `origin` or whose allowance takes it in, unless a never-fill site covers either. A login with no password is not offered: it has none
   * to fill, and rule 126 leaves that field to the person.
   */
  loginsFor(origin: string, top: string): readonly LoginView[] {
    return this.loginsAt(origin, top).filter((login) => login.hasPassword);
  }

  /**
   * Every login that names `origin` or whose allowance takes it in, on a page of `top`, whether it holds a password or not, unless a never-fill
   * site covers either: how many accounts the person keeps there. Answering by itself counts these, so a site with a login that signs in another
   * way and one with a password is two accounts, never one.
   */
  loginsAt(origin: string, top: string): readonly LoginView[] {
    if (this.neverFilled(origin) || this.neverFilled(top)) {
      return NO_LOGINS;
    }
    return [...this.#logins.values()].filter((login) => takes(this.#match(login, origin)));
  }

  /** The seeds offered for a code field in a frame of `origin` on a page of `top` (client protocol, rule 737), as `loginsFor` offers logins. */
  seedsFor(origin: string, top: string): readonly SeedView[] {
    if (this.neverFilled(origin) || this.neverFilled(top)) {
      return NO_SEEDS;
    }
    return [...this.#seeds.values()].filter((seed) => takes(this.#match(seed, origin)));
  }

  /**
   * What the allowance prompt may offer for a field of `field` in a frame of `origin` on a page of `top` (client protocol, rule 741): the
   * logins (a password's field) or seeds (a code's) of the same registrable domain, only when none of them takes `origin` in already, and
   * never for a site never filled.
   */
  allowableFor(field: "password" | "code", origin: string, top: string): readonly AllowableView[] {
    if (this.neverFilled(origin) || this.neverFilled(top)) {
      return NO_ALLOWABLE;
    }
    const items: readonly AllowableView[] =
      field === "password"
        ? [...this.#logins.values()].filter((login) => login.hasPassword).map((login) => ({ kind: "login" as const, ...login }))
        : [...this.#seeds.values()].map((seed) => ({ kind: "otp" as const, ...seed }));
    const matches = items.map((item) => ({ item, match: this.#match(item, origin) }));
    if (matches.some(({ match }) => takes(match))) {
      return NO_ALLOWABLE;
    }
    return matches.filter(({ match }) => match === "sibling").map(({ item }) => item);
  }

  /** The registrable domain of `origin`'s host, by the list the core carries (rule 180): for the words "every page of example.com". */
  domainOf(origin: string): string | undefined {
    const found = this.#keys?.registrableDomain(hostOf(origin));
    return found?.ok === true ? found.domain : undefined;
  }

  /** What an item's origins and allowance take in of `origin` (rule 181), as `#match` asks the core: for how near a login is (change `signin-exact-first`). */
  matchAt(item: { readonly origins: readonly string[]; readonly allow?: "site" }, origin: string): OriginMatch {
    return this.#match(item, origin);
  }

  /**
   * Whether a frame of `origin` on a page of `top` is of one login site (client protocol rule 593, change `signin-exact-first`): the page's origin, as a
   * login's only origin, takes in the frame's as anything but `none` (crypto objects rule 181). So a frame of one customer's host on a page of another's,
   * on a host the core lists as shared, is two sites, though both have one registrable domain. Where the core can't say, only the same origin is one.
   */
  oneSite(origin: string, top: string): boolean {
    return this.#match({ origins: [top] }, origin) !== "none";
  }

  /** What an item's origins and allowance take in of `origin` (rule 181), asked of the core; its own origins alone when the core can't say. */
  #match(item: { readonly origins: readonly string[]; readonly allow?: "site" }, origin: string): OriginMatch {
    const found = this.#keys?.loginMatch({ origins: item.origins, allow: item.allow ?? null, origin });
    if (found?.ok === true) {
      return found.match;
    }
    return item.origins.includes(origin) ? "exact" : "none";
  }

  /**
   * Whether this device holds the person's never-fill list: some read ended ready with every never-fill record opened. A device that never read one, or
   * whose read left one it could not open, knows nothing about what the person never fills, so `neverFilled` saying no is not an answer (rule 739).
   */
  neverFillRead(): boolean {
    return this.#neverFillRead;
  }

  /** Whether `origin`'s host is a site no login is kept or sealed for: one of the person's never-fill sites. */
  neverFilled(origin: string): boolean {
    const host = hostOf(origin);
    return [...this.#sites.values()].some((site) => covers(site.host, host));
  }

  /**
   * Whether any site of the person's never-fill list stands on `origin`'s registrable domain: a page of it, or another host of it. A link the
   * site emailed may open on any host of its domain, so the page's own host being clear is not enough (rule 739). A domain the core cannot name is taken to be one.
   */
  neverFilledAcross(origin: string): boolean {
    if (this.neverFilled(origin)) {
      return true;
    }
    const domain = this.domainOf(origin);
    if (domain === undefined) {
      return true;
    }
    const sameDomain = (host: string): boolean => {
      const found = this.#keys?.registrableDomain(host);
      return found?.ok === true && found.domain === domain;
    };
    return [...this.#sites.values()].some((site) => sameDomain(site.host));
  }

  /** The keys the vault was last read with, for sealing a fill: undefined until a read found them. */
  get keys(): VaultKeys | undefined {
    return this.#keys;
  }

  /**
   * The logins that say "On its own" (`ext.fills` `own`, rule 122) and the version each stands at: what the pod keeps copies of (client protocol, rule 1092).
   * Undefined until a read ended ready and opened every never-fill site, so a device that has not met its Vault drops no copy and makes none.
   */
  ownLogins(): readonly { readonly id: string; readonly version: number }[] | undefined {
    if (this.#status !== "ready" || !this.#neverFillRead) {
      return undefined;
    }
    return [...this.#logins.values()].flatMap((login) => {
      const entry = this.#entries.get(login.id);
      return login.fills === "own" && entry !== undefined ? [{ id: login.id, version: entry.record.version }] : [];
    });
  }

  /**
   * The person's own never-fill hosts as one text, in a fixed order, or undefined until a read opened every never-fill record: what a pod copy's `never` is made from (crypto
   * objects spec, rule 299). It moves when a site is added or removed, which moves no login's version, so a copy made before is stale (client protocol, rule 1092).
   */
  neverSet(): string | undefined {
    return this.#neverFillRead
      ? [...this.#sites.values()]
          .map((site) => site.host)
          .sort()
          .join("\n")
      : undefined;
  }

  /** The current epoch of `logins` this device's chain lists, or undefined before the first login was turned to `own`: a copy on an older epoch is put again (client protocol, rule 1092). */
  loginsEpoch(): number | undefined {
    return this.#keys?.loginsEpoch(this.#now());
  }

  /**
   * The pod copy of login `id` made in one call of the core (crypto objects spec, rule 300): the password reaches no code of the app. Adds the `logins` epoch
   * to the account's bundle in a head of this device's own when the chain has none, the first time a login is put (rule 25; the person's passkey check that
   * turned the login to `own` covers it). The copy is made again for each version of the login that says `own`.
   */
  async sealPod(id: string): Promise<PodSealed> {
    const entry = this.#entries.get(id);
    const keys = this.#keys;
    if (entry === undefined || keys === undefined || entry.record.kind !== "login" || !this.#neverFillRead) {
      return { ok: false, code: "unavailable" };
    }
    const seal = () =>
      keys.sealPodLogin({
        record: entry.record,
        seen: this.#seen?.get(id),
        envelope: entry.envelope,
        neverFill: [...this.#sites.values()].map((site) => site.host),
        now: this.#now(),
      });
    let sealed = seal();
    if (!sealed.ok && sealed.code === "no_current_epoch" && keys.loginsEpoch(this.#now()) === undefined) {
      const failed = await this.#addLogins(keys);
      if (failed !== undefined) {
        appLog.record("vault.pod", { outcome: "refused", step: "epoch", code: logCode(failed) });
        return { ok: false, code: failed };
      }
      sealed = seal();
    }
    if (!sealed.ok) {
      appLog.record("vault.pod", { outcome: "refused", step: "seal", code: logCode(sealed.code), detail: sealed.detail });
      return { ok: false, code: sealed.code };
    }
    return { ok: true, item: id, version: entry.record.version, epoch: sealed.epoch, domains: sealed.domains, sealed: encodeBase64url(sealed.sealed) };
  }

  /** Whether the Vault holds a record at `id`, of any kind: a made login this device has already adopted, or one another device did. */
  holds(id: string): boolean {
    return this.#entries.has(id);
  }

  /** Whether this build's core can adopt a pod copy (`adoptPod`); false until the Vault has keys, and for a native core made before the operation. */
  canAdoptPod(): boolean {
    if (this.#keys === undefined || this.#adoptUnsupported) {
      return false;
    }
    if (!this.#keys.canAdoptPod()) {
      this.#noteUnsupported();
      return false;
    }
    return true;
  }

  #noteUnsupported(): void {
    if (!this.#adoptUnsupported) {
      this.#adoptUnsupported = true;
      appLog.record("vault.pod", { outcome: "skipped", step: "adopt", code: "unsupported" });
    }
  }

  /**
   * Adopts the login your Sylo made into the Vault (crypto objects spec, rule 362): the core opens the pod's copy `sealed` of `item` and gives the vault record's envelope,
   * which is written as a new record at `item`, version 1; the password reaches no code of the app. A record another device wrote at `item` first is not an error: it is
   * the login adopted, and it is read in. Refused with the core's code, or `unsupported`, `network` or `refused` when the record could not be written.
   */
  async adoptPod(item: string, version: number, sealed: string): Promise<PodAdopted> {
    if (this.#entries.has(item)) {
      return { ok: true, item };
    }
    const bytes = decodeBase64url(sealed);
    if (bytes === undefined) {
      return { ok: false, code: "invalid_object" };
    }
    const ready = await this.#ready();
    if (!ready.ok || this.#adoptUnsupported) {
      return { ok: false, code: ready.ok ? "unsupported" : "unavailable" };
    }
    const { keys } = ready;
    const adopted = keys.adoptPodLogin({ item, version, sealed: bytes, now: this.#now() });
    if (!adopted.ok) {
      if (adopted.code === "unsupported") {
        this.#noteUnsupported();
      } else {
        appLog.record("vault.pod", { outcome: "refused", step: "adopt", code: logCode(adopted.code), detail: adopted.detail });
      }
      return { ok: false, code: adopted.code };
    }
    return this.#adoptWrite(keys, item, adopted.envelope);
  }

  /** Writes the adopted login as a new record at `item`, version 1: a record already there is another device's adoption, which is read in and is no error. */
  async #adoptWrite(keys: VaultKeys, item: string, envelope: Uint8Array): Promise<PodAdopted> {
    const record: VaultRecord = { kind: "login", id: item, version: 1 };
    const applied = await this.#input.records.change({ op: "put", ...record, envelope }, (request) => keys.requestProof(request));
    if (!applied.ok) {
      if (applied.code === "version_conflict") {
        void this.refresh();
        return { ok: true, item };
      }
      appLog.record("vault.pod", { outcome: "refused", step: "adopt-put", code: logCode(applied.code) });
      return { ok: false, code: applied.code === "network" ? "network" : "refused" };
    }
    await this.#stored(keys, record, envelope);
    appLog.record("vault.pod", { outcome: "adopted", step: "adopt" });
    return { ok: true, item };
  }

  /**
   * Makes sure this device's chain lists an epoch of `logins` (rule 25), adding it in a head of this device's own as the first `own` login does, so an intent that names `logins`
   * can be deposited for: false when the Vault cannot be written now, or the head was refused.
   */
  ensureLoginsEpoch(): Promise<boolean> {
    this.#addingLogins ??= this.#ensureLogins().finally(() => {
      this.#addingLogins = undefined;
    });
    return this.#addingLogins;
  }

  async #ensureLogins(): Promise<boolean> {
    const ready = await this.#ready();
    if (!ready.ok) {
      return false;
    }
    if (ready.keys.loginsEpoch(this.#now()) !== undefined) {
      return true;
    }
    const failed = await this.#addLogins(ready.keys);
    if (failed !== undefined) {
      appLog.record("vault.pod", { outcome: "refused", step: "epoch", code: logCode(failed) });
    }
    return failed === undefined;
  }

  /** Signs and stores the head adding the epoch of `logins`, or takes the chain whose head another device stored first, until the chain lists one; why not, when it did not. */
  async #addLogins(keys: VaultKeys): Promise<string | undefined> {
    for (let attempt = 0; attempt < HEAD_ATTEMPTS; attempt += 1) {
      if (keys.loginsEpoch(this.#now()) !== undefined) {
        return undefined;
      }
      if (!(await keys.dropLapsedAt(this.#input.target))) {
        return "head:lapsed";
      }
      const next = keys.headAddingLogins();
      if (next === undefined) {
        return "head:unsigned";
      }
      const posted = await postHead(this.#input.target, next.head);
      if (posted === "stored") {
        await next.keep();
      } else if (posted !== "conflict") {
        return `head:post:${posted.refused}`;
      } else if (!(await keys.adoptChain(await fetchChain(this.#input.target)))) {
        return "head:not_adopted";
      }
    }
    return keys.loginsEpoch(this.#now()) === undefined ? "head:attempts" : undefined;
  }

  /**
   * Login `id` sealed for one fill of a sign-in request, straight from its envelope inside the core (rule 143): its password never reaches
   * this code. Undefined when no login of that id is held here, there are no keys, or the request's frame or page is never filled.
   */
  sealLogin(id: string, target: FillTarget): Answer<{ readonly sealed: Uint8Array }> | undefined {
    const entry = this.#entries.get(id);
    const keys = this.#keys;
    // Never for a frame or a page of a site never filled, whatever the request names (rule 127).
    if (entry === undefined || keys === undefined || entry.record.kind !== "login" || this.neverFilled(target.origin) || this.neverFilled(target.top)) {
      return undefined;
    }
    const sealed = keys.sealSaved({ record: entry.record, seen: this.#seen?.get(id), envelope: entry.envelope, ...target });
    if (!sealed.ok) {
      appLog.record("vault.fill", {
        outcome: "refused",
        step: "seal",
        code: logCode(sealed.code),
        detail: sealed.detail,
        ...keysFacts(keys),
        status: this.#status,
      });
    }
    return sealed;
  }

  /**
   * The code of seed `id` at this device's clock, sealed for one fill of a code's sign-in request inside the core (crypto objects spec, rule
   * 178): neither the seed nor the code reaches this code. Undefined as `sealLogin` is.
   */
  sealCode(id: string, target: Omit<FillTarget, "exp">): Answer<{ readonly sealed: Uint8Array }> | undefined {
    const entry = this.#entries.get(id);
    const keys = this.#keys;
    if (entry === undefined || keys === undefined || entry.record.kind !== "otp" || this.neverFilled(target.origin) || this.neverFilled(target.top)) {
      return undefined;
    }
    const { id: recordId, version } = entry.record;
    const sealed = keys.sealSeedCode({ record: { id: recordId, version }, seen: this.#seen?.get(id), envelope: entry.envelope, ...target });
    if (!sealed.ok) {
      appLog.record("vault.fill", {
        outcome: "refused",
        step: "seal_code",
        code: logCode(sealed.code),
        detail: sealed.detail,
        ...keysFacts(keys),
        status: this.#status,
      });
    }
    return sealed;
  }

  /**
   * What a key URI or a key the person scanned or typed says (crypto objects spec, rule 175), for them to check before it is added: who
   * issued it, the account, its length and step, never its secret. `key` or `unsupported_key` for text that isn't one a code is made from.
   */
  previewSeed(text: string): VaultOutcome<{ readonly labels: KeyUriLabels }> {
    const keys = this.#keys;
    if (keys === undefined) {
      return { ok: false, code: "unavailable" };
    }
    const read = keys.readKeyUri(text);
    if (!read.ok) {
      return { ok: false, code: keyRefusal(read.code) };
    }
    const { algorithm, digits, period, issuer, username } = read;
    return { ok: true, labels: { algorithm, digits, period, issuer, username } };
  }

  /**
   * Keeps an authenticator's seed for `where`, sealed straight from the key URI or key `text` inside the core (rules 174 and 175), which is
   * never kept here: only the record's envelope and its labels are. Refused for a site no login is kept for, before anything is sealed.
   */
  async addSeed(
    where: LoginWhere,
    text: string,
    choices: { readonly title?: string; readonly login?: string } = {},
  ): Promise<VaultOutcome<{ readonly seed: SeedView }>> {
    const place = this.#seedPlace(where, choices.title);
    if (!place.ok) {
      this.#audit("vault.add", "other", { code: place.code });
      return place;
    }
    const ready = await this.#ready();
    if (!ready.ok) {
      return this.#refused({ op: "otp", step: "keys", refusal: ready.refusal, code: ready.code });
    }
    const { keys } = ready;
    const record: VaultRecord = { kind: "otp", id: this.#newId(), version: 1 };
    const login = choices.login !== undefined && this.#logins.has(choices.login) ? { login: choices.login } : {};
    const seedChoices = { origins: [place.origin], ...(place.title === undefined ? {} : { title: place.title }), ...login };
    const sealed = keys.sealSeed({ id: record.id, version: 1, text, choices: seedChoices, now: this.#now() });
    if (!sealed.ok) {
      const refusal = keyRefusal(sealed.code);
      this.#audit("vault.add", "other", { code: refusal });
      return this.#refused({ op: "otp", step: "seal", refusal, code: sealed.code, detail: sealed.detail }, keys);
    }
    const put = await this.#put(keys, record, sealed.envelope);
    const seed = put.ok ? this.#seeds.get(record.id) : undefined;
    const code = refusalOf(put, seed);
    this.#audit("vault.add", "other", { ...(code === undefined ? {} : { code }), item: record.id });
    return code === undefined && seed !== undefined ? { ok: true, seed } : { ok: false, code: code ?? "unavailable" };
  }

  /** Where a new seed fills and what it is called, checked before anything is sealed: a site, no site never filled, a title that fits. */
  #seedPlace(where: LoginWhere, title: string | undefined): VaultOutcome<{ readonly origin: string; readonly title?: string }> {
    const origin = "origin" in where ? where.origin : originFrom(where.site);
    if (origin === undefined || originFrom(origin) !== origin) {
      return { ok: false, code: "site" };
    }
    if (this.neverFilled(origin)) {
      return { ok: false, code: "never_fill" };
    }
    const named = title?.trim();
    if (named === undefined || named === "") {
      return { ok: true, origin };
    }
    return fits.title(named) ? { ok: true, origin, title: named } : { ok: false, code: "text" };
  }

  /**
   * At the person's yes, login or seed `id` made to name `origin`, another port of the site it is kept for or another page of it (rule 181; change
   * `allow-origin-site-once`): its origin added as its next version inside the core in one step (crypto objects spec, rule 182), its password or secret never
   * reaching this code, so the next fill there is `exact`. Never for a site never filled; one of its own origins is left as it is. An item that holds 16
   * origins already is `too_large`. The allowance for a whole domain is no longer written.
   */
  async allow(id: string, origin: string): Promise<VaultOutcome<{ readonly item: AllowableView }>> {
    if (this.neverFilled(origin)) {
      return { ok: false, code: "never_fill" };
    }
    const ready = await this.#ready();
    if (!ready.ok) {
      return this.#refused({ op: "allow", step: "keys", refusal: ready.refusal, code: ready.code });
    }
    const { keys } = ready;
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.record.kind === "never-fill") {
      return { ok: false, code: "gone" };
    }
    const allowed = keys.allowOrigin({ record: entry.record, seen: this.#seen?.get(id), envelope: entry.envelope, origin, scope: "origin", now: this.#now() });
    if (!allowed.ok) {
      return allowed.code === "already_allowed" ? this.#allowableOutcome(id) : this.#allowRefused(keys, allowed);
    }
    const put = await this.#put(keys, { ...entry.record, version: allowed.version }, allowed.envelope);
    const item = put.ok ? this.#allowable(id) : undefined;
    const code = refusalOf(put, item);
    this.#audit("vault.edit", entry.record.kind === "login" ? "login" : "other", { ...(code === undefined ? {} : { code }), item: id });
    return code === undefined && item !== undefined ? { ok: true, item } : { ok: false, code: code ?? "unavailable" };
  }

  #allowRefused(keys: VaultKeys, refused: { readonly code: string; readonly detail?: string }): { readonly ok: false; readonly code: VaultRefusal } {
    // the core's `invalid_object` here is the item's seventeenth origin (rule 48): the caller may still seal another page of the site it takes in
    const refusals: Readonly<Record<string, VaultRefusal>> = { wrong_origin: "site", invalid_object: "too_large" };
    const refusal: VaultRefusal = refusals[refused.code] ?? "unavailable";
    return this.#refused({ op: "allow", step: "seal", refusal, code: refused.code, detail: refused.detail }, keys);
  }

  #allowableOutcome(id: string): VaultOutcome<{ readonly item: AllowableView }> {
    const item = this.#allowable(id);
    return item === undefined ? { ok: false, code: "gone" } : { ok: true, item };
  }

  #allowable(id: string): AllowableView | undefined {
    const login = this.#logins.get(id);
    if (login !== undefined) {
      return { kind: "login", ...login };
    }
    const seed = this.#seeds.get(id);
    return seed === undefined ? undefined : { kind: "otp", ...seed };
  }

  /**
   * Another password manager's export file, which the person picked on this device, read and sealed inside the core (crypto objects spec,
   * rules 190 to 194): this code passes its path on a phone and never reads it, and nothing of it leaves the device but the sealed records,
   * stored here as any vault record. A login the vault holds, and one for a site never filled, are left out by the core and counted.
   */
  async importFile(file: ExportFile, options: ImportOptions = {}): Promise<VaultOutcome<{ readonly report: ImportReport }>> {
    options.onProgress?.({ stage: "reading" });
    // The core reads and seals the whole file in one call that holds this thread: the screen gets its turn to say so first.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const ready = await this.#ready();
    if (!ready.ok) {
      return this.#refused({ op: "import", step: "keys", refusal: ready.refusal, code: ready.code });
    }
    const { keys } = ready;
    // Every login brings its stored record, so a row is compared with it by value and a password the file gives one with none is written to it as
    // its next version (rule 192, step 6). Each is read from the records held, which every listed login is one of, so none is ever offered
    // without the record it would be compared with. The crypto layer holds them in the core a few at a time (rule 194), so a Vault of any size
    // reaches the import in calls of one call's size: this passes them all.
    const held: HeldLogin[] = [...this.#entries.values()].flatMap((entry) => {
      const login = this.#logins.get(entry.record.id);
      if (login === undefined) {
        return [];
      }
      const record = { id: login.id, version: entry.record.version, seen: this.#seen?.get(login.id) ?? null, envelope: entry.envelope };
      return login.origins.map((origin) => ({ origin, username: login.username ?? null, hasPassword: login.hasPassword, record }));
    });
    const neverFill = [...new Set([...this.#sites.values()].map((site) => site.host))];
    const imported = keys.importLogins({ file, held, neverFill, now: this.#now() });
    if (!imported.ok) {
      const refusal = IMPORT_REFUSALS[imported.code] ?? "unavailable";
      return this.#refused({ op: "import", step: "seal", refusal, code: imported.code, detail: imported.detail }, keys);
    }
    const { lost, stopped, conflicted } = await this.#storeAll(keys, imported.records, options);
    // Read again once, after every write is done: a listing made while four changesets were writing could hold a version from before one.
    if (conflicted || lost.length > 0) {
      void this.refresh();
    }
    const lostOf = (test: (record: ImportedRecord) => boolean) => lost.filter(test).length;
    const unsavedLogins = lostOf((record) => record.kind === "login" && record.version === 1);
    const unsavedRestores = lostOf((record) => record.kind === "login" && record.version > 1);
    const unsavedCodes = lostOf((record) => record.kind === "otp");
    const unsaved = unsavedLogins + unsavedRestores;
    const outcome = importOutcome(stopped, lost.length);
    appLog.record("vault.write", {
      outcome,
      op: "import",
      records: imported.records.length,
      unsaved: lost.length,
    });
    const { counts } = imported;
    // What is counted kept is what was stored: a record that wasn't is in `unsaved` alone, never also "added" or "kept".
    const kept = { ...counts, logins: counts.logins - unsavedLogins, codes: counts.codes - unsavedCodes, restored: counts.restored - unsavedRestores };
    return { ok: true, report: { counts: kept, unsaved, unsavedCodes, records: imported.records.length, ...(stopped ? { stopped: true as const } : {}) } };
  }

  /**
   * Stores each record an import sealed, telling the screens once: how many weren't stored, and how many stored records gave a login you
   * already had its password. A record of a new id is its version 1; a held login given a password is its next version, an edit of it.
   *
   * The records go a changeset at a time (up to `IMPORT_BATCH_RECORDS`, and a few changesets at once), each applied whole or not at all, so a
   * thousand logins are ten round trips and a stop between two leaves no record half written. A login goes with its authenticator codes in the
   * same changeset and the same half of a halved one, so a code is never stored while its login is lost. The signal is looked at before a
   * changeset is sent, never inside one: a request already sent is waited for, so what is stored is always what this device holds.
   */
  async #storeAll(
    keys: VaultKeys,
    records: readonly ImportedRecord[],
    options: ImportOptions,
  ): Promise<{ readonly lost: readonly ImportedRecord[]; readonly stopped: boolean; readonly conflicted: boolean }> {
    const queue = importBatches(importUnits(keys, records));
    const total = records.length;
    const lost: ImportedRecord[] = [];
    const run: ImportRun = { signal: options.signal, conflicted: false, stopped: false };
    let saved = 0;
    let halted = false;
    options.onProgress?.({ stage: "saving", saved, total });
    const work = async (): Promise<void> => {
      while (!halted && !run.stopped) {
        if (options.signal?.aborted === true) {
          run.stopped = true;
          return;
        }
        const batch = queue.shift();
        if (batch === undefined) {
          return;
        }
        const done = await this.#putBatch(keys, batch, run);
        saved += done.stored;
        lost.push(...done.lost);
        halted ||= done.halted;
        options.onProgress?.({ stage: "saving", saved, total });
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(IMPORT_BATCHES_AT_ONCE, queue.length) }, work));
    } finally {
      // Whatever happened, what was stored is held and shown, and what was never sent (a stop, or a failure that ended the sending) was not saved.
      lost.push(...queue.flat(2));
      this.#publish();
    }
    return { lost, stopped: run.stopped, conflicted: run.conflicted };
  }

  /**
   * One changeset of sealed records, stored and held. When the backend refuses it whole: a record whose version moved (another device wrote
   * it) is left out and the rest sent again; a failure about the records themselves is halved until the record it is about stands alone, so
   * one bad record never costs its neighbours; any other, which every later changeset would share, ends the import. See `#putRefused`.
   */
  async #putBatch(keys: VaultKeys, batch: readonly ImportUnit[], run: ImportRun): Promise<BatchResult> {
    const records = batch.flat();
    if (records.length === 0) {
      return { stored: 0, lost: [], halted: false };
    }
    // A stop is looked at before any changeset is sent, the halves of a refused one included.
    if (run.signal?.aborted === true) {
      run.stopped = true;
      return { stored: 0, lost: records, halted: false };
    }
    const applied = await this.#sendChangeset(keys, records);
    if (applied.ok) {
      await this.#meetAll(records);
      await this.#holdStored(keys, records);
      for (const { kind, id, version } of records) {
        this.#audit(version === 1 ? "vault.add" : "vault.edit", kind === "login" ? "login" : "other", { item: id });
      }
      return { stored: records.length, lost: [], halted: false };
    }
    return this.#putRefused(keys, batch, applied, run);
  }

  /**
   * The changes sent, once, and once more under the same changeset id when the answer was lost or was a bare failure: the backend writes a
   * changeset id once and answers a retry of the same body as it did the first time (rule 39, step 1), so a changeset it applied is reported
   * stored and one it never saw is written, where a fresh id would have answered `version_conflict` for what the first send had written.
   */
  async #sendChangeset(keys: VaultKeys, records: readonly ImportedRecord[]): Promise<Applied> {
    const changes = records.map((record) => ({ op: "put" as const, kind: record.kind, id: record.id, version: record.version, envelope: record.envelope }));
    const id = newChangesetId();
    const prove = (request: ProvenRequest) => keys.requestProof(request);
    const first = await this.#input.records.change(changes, prove, id);
    return first.ok || !IMPORT_RETRY_CODES.has(first.code) ? first : this.#input.records.change(changes, prove, id);
  }

  /**
   * What a refused changeset costs, and what is tried next. Units whose records' versions moved are lost and the rest sent again (strictly
   * fewer, so it ends, and none at all when every one moved: a split would only conflict again); a refusal about the records halves the batch
   * down to units; any other refusal ends the sending.
   */
  async #putRefused(keys: VaultKeys, batch: readonly ImportUnit[], applied: Extract<Applied, { readonly ok: false }>, run: ImportRun): Promise<BatchResult> {
    this.#refused({ op: "import", step: "put", refusal: applied.code === "network" ? "offline" : "refused", code: applied.code }, keys);
    const everything = { stored: 0, lost: batch.flat() };
    if (applied.code === "version_conflict") {
      run.conflicted = true;
      const moved = conflictedUnits(batch, "conflicts" in applied ? applied.conflicts : []);
      if (moved.size === 0) {
        // A conflict that names no record of this batch can't be acted on, and sending it again would not change the answer.
        return { ...everything, halted: true };
      }
      const done = await this.#putBatch(
        keys,
        batch.filter((_, at) => !moved.has(at)),
        run,
      );
      return { ...done, lost: [...done.lost, ...batch.filter((_, at) => moved.has(at)).flat()] };
    }
    if (!IMPORT_HALVING_CODES.has(applied.code)) {
      return { ...everything, halted: true };
    }
    if (batch.length === 1) {
      return { ...everything, halted: false };
    }
    const middle = Math.ceil(batch.length / 2);
    const first = await this.#putBatch(keys, batch.slice(0, middle), run);
    const second = first.halted ? { stored: 0, lost: batch.slice(middle).flat(), halted: true } : await this.#putBatch(keys, batch.slice(middle), run);
    return { stored: first.stored + second.stored, lost: [...first.lost, ...second.lost], halted: first.halted || second.halted };
  }

  /** A login opened whole from its envelope, its password included, for `reveal` alone; undefined when it doesn't open. */
  #openLogin(id: string): OpenedLogin | undefined {
    const raw = this.#openLoginWhole(id);
    const item = raw === undefined ? undefined : itemOf(raw);
    return item?.kind === "login" ? item : undefined;
  }

  /** Login `id` opened whole, as the core gives it: with the members no screen shows (its allowance, a later version's own), for an edit to keep. */
  #openLoginWhole(id: string): Extract<VaultItem, { kind: "login" }> | undefined {
    const entry = this.#entries.get(id);
    const keys = this.#keys;
    if (entry === undefined || keys === undefined || entry.record.kind !== "login") {
      return undefined;
    }
    const opened = keys.openVault(entry.record, this.#seen?.get(id), entry.envelope);
    return opened.ok && opened.item.kind === "login" ? opened.item : undefined;
  }

  /**
   * Whether this device can confirm the person is there with its own keys: a biometric or passcode presence key that asks a person. A device
   * whose keys ask nobody (a dev device) cannot, and the web's platform authenticator is not asked here.
   */
  async canConfirm(): Promise<boolean> {
    const keys = await this.#input.keys().catch(() => undefined);
    return keys !== undefined && keys.presence() !== "none";
  }

  /**
   * Confirms the person is there before a change your Sylo asked for is written (client protocol, rule 821): the device's own presence key
   * signs a request proof nobody reads behind the system's check (Touch ID or the computer's password, Windows Hello), so the check is this
   * device's, in its hardware. Never the page's own check; a device whose keys ask nobody has none (`no_check`).
   *
   * The passcode key goes first where it asks a person: on a Mac it opens with Touch ID or the Mac's password in one sheet, as a phone's
   * confirm takes its passcode (rule 821), where the biometric key's sheet turns "Use Password…" into a cancel. Show keeps `checkPerson`. One sheet per
   * press: a sheet that was shown and failed ends it, and the biometric key asks only when the passcode key could give no sheet.
   */
  async confirm(prompt: string): Promise<PersonCheck> {
    const keys = await this.#input.keys().catch(() => undefined);
    if (keys === undefined) {
      return { ok: false, code: "no_check" };
    }
    const checked = (await keys.checkCredential?.(prompt)) ?? "unavailable";
    if (checked === "passed") {
      return { ok: true };
    }
    if (checked === "failed") {
      return { ok: false, code: "failed" };
    }
    return checked === "cancelled" ? { ok: false, code: "cancelled" } : checkPerson(keys, prompt, undefined);
  }

  /**
   * The password of login `id`, shown on this device after the person passed the biometric check, which shows `prompt` (rule 127): never on
   * a device that checks with a passcode, and never copied anywhere. The caller holds it on screen only.
   */
  async reveal(id: string, prompt: string): Promise<VaultOutcome<{ readonly password: string }>> {
    const keys = this.#keys;
    if (keys === undefined) {
      return { ok: false, code: "unavailable" };
    }
    if (!this.#entries.has(id)) {
      return { ok: false, code: "gone" };
    }
    // Nothing to show, so nothing to check the person for: the labels the screen already has say how it signs in.
    if (this.#logins.get(id)?.hasPassword === false) {
      return { ok: false, code: "no_password" };
    }
    const checked = await checkPerson(keys, prompt, this.#input.pageCheck);
    if (!checked.ok) {
      return { ok: false, code: checked.code };
    }
    const login = this.#openLogin(id);
    return login?.password === undefined ? { ok: false, code: "gone" } : { ok: true, password: login.password };
  }

  /**
   * The current code of seed `id` for the person's own screen (crypto objects spec, rule 229): worked out inside the core at this device's
   * clock, never at a time anything else gave it, and given back as digits with when its step ends. Neither the seed's secret nor any later
   * code leaves the core. The same check as a password's shows it (a phone's biometric key; the page's own check where the keys ask nobody),
   * and a device with only a passcode, or none, shows nothing. Once it passed, the next steps' codes for the same seed come without asking
   * again for `CODE_WINDOW_MS`, which is how a code on screen refreshes every step; `hideCode` ends that window early.
   */
  async showCode(id: string, prompt: string): Promise<VaultOutcome<ShownCode>> {
    const entry = this.#entries.get(id);
    const keys = this.#keys;
    if (keys === undefined) {
      return { ok: false, code: "unavailable" };
    }
    if (entry === undefined || entry.record.kind !== "otp") {
      return { ok: false, code: "gone" };
    }
    const now = this.#now();
    if ((this.#codeWindows.get(id) ?? 0) <= now) {
      this.#codeWindows.delete(id);
      const hides = this.#codeHides.get(id) ?? 0;
      const checked = await checkPerson(keys, prompt, this.#input.pageCheck);
      if (!checked.ok) {
        return { ok: false, code: checked.code };
      }
      if ((this.#codeHides.get(id) ?? 0) !== hides) {
        return { ok: false, code: "cancelled" };
      }
      if (this.#disposed) {
        return { ok: false, code: "unavailable" };
      }
      this.#codeWindows.set(id, this.#now() + CODE_WINDOW_MS);
    }
    const { id: recordId, version } = entry.record;
    const shown = keys.showSeedCode({ record: { id: recordId, version }, seen: this.#seen?.get(id), envelope: entry.envelope });
    if (!shown.ok) {
      this.#codeWindows.delete(id);
      return { ok: false, code: "unavailable" };
    }
    const { code, ends, digits, period } = shown;
    return { ok: true, code, ends, digits, period };
  }

  /**
   * The Codes tab's one check (rule 229): the same check as one code's showing, after which `tabCode` gives every seed's code until
   * `CODES_UNLOCK_MS` from now, or until `lockCodes`. It opens nothing else: `reveal`, `showCode` and the fills each ask their own check.
   */
  async unlockCodes(prompt: string): Promise<VaultOutcome<{ readonly until: number }>> {
    const keys = this.#keys;
    if (keys === undefined) {
      return { ok: false, code: "unavailable" };
    }
    this.#codesUntil = 0;
    const locks = this.#codesLocks;
    const checked = await checkPerson(keys, prompt, this.#input.pageCheck);
    if (!checked.ok) {
      return { ok: false, code: checked.code };
    }
    if (this.#codesLocks !== locks) {
      return { ok: false, code: "cancelled" };
    }
    if (this.#disposed) {
      return { ok: false, code: "unavailable" };
    }
    this.#codesUntil = this.#now() + CODES_UNLOCK_MS;
    return { ok: true, until: this.#codesUntil };
  }

  /** Seed `id`'s current code for the unlocked Codes tab, at this device's clock: `locked` with no check passed or past its end, never a prompt. */
  tabCode(id: string): VaultOutcome<ShownCode> {
    const keys = this.#keys;
    if (keys === undefined || this.#disposed) {
      return { ok: false, code: "unavailable" };
    }
    if (this.#now() >= this.#codesUntil) {
      this.#codesUntil = 0;
      return { ok: false, code: "locked" };
    }
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.record.kind !== "otp") {
      return { ok: false, code: "gone" };
    }
    const { id: recordId, version } = entry.record;
    const shown = keys.showSeedCode({ record: { id: recordId, version }, seen: this.#seen?.get(id), envelope: entry.envelope });
    if (!shown.ok) {
      return { ok: false, code: "unavailable" };
    }
    const { code, ends, digits, period } = shown;
    return { ok: true, code, ends, digits, period };
  }

  /** Ends the Codes tab's check: the tab was left, the app went to the background, or the person locked it. A check still open opens nothing. */
  lockCodes(): void {
    this.#codesLocks += 1;
    this.#codesUntil = 0;
  }

  /** Ends the window in which `showCode` gives seed `id`'s next codes without a new check: the person hid it, or left. */
  hideCode(id: string): void {
    this.#codeHides.set(id, (this.#codeHides.get(id) ?? 0) + 1);
    this.#codeWindows.delete(id);
  }

  /**
   * Keeps a login: one the person added by hand, or typed in a sign-in card's form and said yes to keeping (client protocol, rule 597). Refused
   * for a site no login is kept for, before anything is sealed. `fills` is who answers a sign-in with it (rule 122, `ext.fills`), written with it: the
   * caller has had the person's passkey confirm an `own` first; none leaves the login to follow the level.
   */
  async addLogin(where: LoginWhere, fields: Omit<LoginFields, "origins">, fills?: LoginFills): Promise<VaultOutcome<{ readonly login: LoginView }>> {
    const origin = "origin" in where ? where.origin : originFrom(where.site);
    if (origin === undefined || originFrom(origin) !== origin) {
      this.#audit("vault.add", "login", { code: "site" });
      return { ok: false, code: "site" };
    }
    if (this.neverFilled(origin)) {
      this.#audit("vault.add", "login", { code: "never_fill" });
      return { ok: false, code: "never_fill" };
    }
    const record: VaultRecord = { kind: "login", id: this.#newId(), version: 1 };
    const contents = loginContents({ ...fields, origins: [origin] });
    const written = await this.#write(record, fills === undefined || contents?.kind !== "login" ? contents : { ...contents, ext: { fills } });
    const login = written.ok ? this.#logins.get(record.id) : undefined;
    const code = refusalOf(written, login);
    this.#audit("vault.add", "login", { ...(code === undefined ? {} : { code }), item: record.id });
    return code === undefined && login !== undefined ? { ok: true, login } : { ok: false, code: code ?? "unavailable" };
  }

  /**
   * Writes login `id`'s next version with what the person changed, keeping every other member (origins, title, note) and whatever isn't
   * given. The old password is opened inside the core's seal and carried over, never shown. A blank username takes the username off, and
   * `null` takes the password, the method or the provider off. A login must keep a username or a password (rule 122). A `site` that names
   * another origin is checked as an add's is and becomes the login's one origin; the old site's allowance goes with it, so the login fills
   * nowhere the old site's grant reached.
   */
  async editLogin(
    id: string,
    changes: {
      readonly site?: string;
      readonly username?: string;
      readonly password?: string | null;
      readonly method?: SignInMethod | null;
      readonly provider?: string | null;
    },
  ): Promise<VaultOutcome<{ readonly login: LoginView }>> {
    const entry = this.#entries.get(id);
    const whole = this.#openLoginWhole(id);
    const held = whole === undefined ? undefined : itemOf(whole);
    if (entry === undefined || whole === undefined || held?.kind !== "login") {
      this.#audit("vault.edit", "login", { code: "gone", item: id });
      return { ok: false, code: "gone" };
    }
    const moving = this.#movedTo(held.origins, changes.site);
    if (moving.ok === false) {
      this.#audit("vault.edit", "login", { code: moving.code, item: id });
      return moving;
    }
    const origin = moving.origin;
    const moved = origin !== undefined;
    const typed = changes.username?.trim();
    const username = typed === undefined ? held.username : typed || undefined;
    const record: VaultRecord = { kind: "login", id, version: entry.record.version + 1 };
    const password = after(held.password, changes.password);
    const method = after(held.method, changes.method);
    // A provider belongs to the social method alone, so changing the method away drops it.
    const provider = after(method === "social" ? held.provider : undefined, changes.provider);
    const origins = origin === undefined ? held.origins : [origin];
    const changed = loginContents({ origins, ...present({ password, method, provider, username, title: held.title, note: held.note }) });
    const written = await this.#write(record, keptUnshown(changed, moved ? { ...whole, allow: null } : whole));
    const login = written.ok ? this.#logins.get(id) : undefined;
    const code = refusalOf(written, login);
    this.#audit("vault.edit", "login", { ...(code === undefined ? {} : { code }), item: id });
    return code === undefined && login !== undefined ? { ok: true, login } : { ok: false, code: code ?? "unavailable" };
  }

  /**
   * Writes login `id`'s next version with `fills` in its `ext` (rule 122): who answers a sign-in with it, `ask` the person first or `own` its Sylo on its
   * own. Every other member is kept as it was, an allowance and a later version's members too. This device's keys ask nobody here: the passkey confirmation
   * that makes the choice the person's own is the caller's (features/vault/fills.ts), and nothing else writes the member.
   */
  async setFills(id: string, fills: LoginFills): Promise<VaultOutcome<{ readonly login: LoginView }>> {
    const entry = this.#entries.get(id);
    const whole = this.#openLoginWhole(id);
    const held = whole === undefined ? undefined : itemOf(whole);
    if (entry === undefined || whole === undefined || held?.kind !== "login") {
      this.#audit("vault.edit", "login", { code: "gone", item: id });
      return { ok: false, code: "gone" };
    }
    const record: VaultRecord = { kind: "login", id, version: entry.record.version + 1 };
    const { origins, password, method, provider, username, title, note } = held;
    const kept = keptUnshown(loginContents({ origins, ...present({ password, method, provider, username, title, note }) }), whole);
    const written = await this.#write(record, kept?.kind === "login" ? { ...kept, ext: { ...kept.ext, fills } } : kept);
    const login = written.ok ? this.#logins.get(id) : undefined;
    const code = refusalOf(written, login);
    this.#audit("vault.edit", "login", { ...(code === undefined ? {} : { code }), item: id });
    return code === undefined && login !== undefined ? { ok: true, login } : { ok: false, code: code ?? "unavailable" };
  }

  /** The origin a login moves to from the site typed in its edit: none when it names the one held, refused as an add's would be. */
  #movedTo(
    origins: readonly string[],
    site: string | undefined,
  ): { readonly ok: true; readonly origin?: string } | { readonly ok: false; readonly code: "site" | "never_fill" } {
    if (site === undefined) {
      return { ok: true };
    }
    const origin = originFrom(site);
    if (origin === undefined || originFrom(origin) !== origin) {
      return { ok: false, code: "site" };
    }
    if (origins[0] === origin) {
      return { ok: true };
    }
    return this.neverFilled(origin) ? { ok: false, code: "never_fill" } : { ok: true, origin };
  }

  /** Adds a site the person never wants filled, from what they typed for it: the phone then offers and seals no login there (rule 127). */
  async addNeverFill(site: string): Promise<VaultOutcome<{ readonly site: NeverFillView }>> {
    const host = hostFrom(site);
    if (host === undefined) {
      this.#audit("vault.add", "site", { code: "site" });
      return { ok: false, code: "site" };
    }
    const kept = [...this.#sites.values()].find((listed) => listed.host === host);
    if (kept !== undefined) {
      return { ok: true, site: kept };
    }
    const record: VaultRecord = { kind: "never-fill", id: this.#newId(), version: 1 };
    const written = await this.#write(record, neverFillContents(host));
    const view = written.ok ? this.#sites.get(record.id) : undefined;
    const code = refusalOf(written, view);
    this.#audit("vault.add", "site", { ...(code === undefined ? {} : { code }), item: record.id });
    return code === undefined && view !== undefined ? { ok: true, site: view } : { ok: false, code: code ?? "unavailable" };
  }

  /** Deletes a login, a seed or a never-fill site from the vault, on every device. */
  async remove(id: string): Promise<VaultOutcome> {
    const login = this.#logins.get(id);
    const listed = this.#sites.get(id);
    const seed = this.#seeds.get(id);
    const outcome = await this.#delete(id);
    const kind = (login && "login") || (listed && "site") || (seed && "other");
    if (kind !== undefined) {
      this.#audit("vault.delete", kind, { ...(outcome.ok ? {} : { code: outcome.code }), item: id });
    }
    return outcome;
  }

  async #delete(id: string): Promise<VaultOutcome> {
    const ready = await this.#ready();
    const entry = this.#entries.get(id);
    if (!ready.ok) {
      return this.#refused({ op: "delete", step: "keys", refusal: ready.refusal, code: ready.code });
    }
    if (entry === undefined) {
      return { ok: false, code: "gone" };
    }
    const { keys } = ready;
    const version = entry.record.version + 1;
    const applied = await this.#input.records.change({ op: "delete", kind: entry.record.kind, id, version }, (request) => keys.requestProof(request));
    if (!applied.ok) {
      // Another device wrote it since this one read it: what it holds now is read again, and the person sees it before deleting it.
      if (applied.code === "version_conflict") {
        void this.refresh();
      }
      return this.#refused({ op: "delete", step: "put", refusal: applied.code === "network" ? "offline" : "refused", code: applied.code }, keys);
    }
    this.#touched.add(id);
    await this.#meet(id, version);
    this.#forget(id, "forgotten");
    this.#publish();
    return { ok: true };
  }

  /** One audit event for an action of the person's here: what was done and to which kind, the outcome as the vault knows it, and no content. */
  #audit(
    action: "vault.add" | "vault.edit" | "vault.delete",
    kind: "login" | "site" | "other",
    about: { readonly code?: VaultRefusal; readonly item?: string },
  ): void {
    const event: AuditEvent = {
      at: this.#now(),
      actor: "person",
      action,
      kind,
      outcome: auditOutcomeOf(about.code),
      ...(about.item === undefined ? {} : { item: about.item }),
    };
    if (this.#input.audit !== undefined) {
      emitSafely(this.#input.audit, event);
    }
  }

  /**
   * Seals `contents` as `record` and puts it, then holds it: refused before anything is sent when they break their rules (`text`, the one
   * refusal that means what was typed), and when the vault can't be written now or the core refuses the seal (`unavailable`).
   */
  async #write(record: VaultRecord, contents: VaultItemContents | undefined): Promise<VaultOutcome> {
    if (contents === undefined) {
      return this.#refused({ op: record.kind, step: "contents", refusal: "text" });
    }
    const ready = await this.#ready();
    if (!ready.ok) {
      return this.#refused({ op: record.kind, step: "keys", refusal: ready.refusal, code: ready.code });
    }
    const { keys } = ready;
    const sealed = keys.sealVault({ id: record.id, version: record.version, contents, now: this.#now() });
    if (!sealed.ok) {
      return this.#refused({ op: record.kind, step: "seal", refusal: "unavailable", code: sealed.code, detail: sealed.detail }, keys);
    }
    return this.#put(keys, record, sealed.envelope);
  }

  /** Puts a sealed version of `record` and holds it once stored, told to the screens unless `publish` is false (an import tells them once). */
  async #put(keys: VaultKeys, record: VaultRecord, envelope: Uint8Array, publish = true): Promise<VaultOutcome> {
    const applied = await this.#input.records.change({ op: "put", ...record, envelope }, (request) => keys.requestProof(request));
    if (!applied.ok) {
      // Another device wrote it since this one read it: what it holds now is read again.
      if (applied.code === "version_conflict" && record.version > 1) {
        void this.refresh();
      }
      return this.#refused({ op: record.kind, step: "put", refusal: applied.code === "network" ? "offline" : "refused", code: applied.code }, keys);
    }
    await this.#stored(keys, record, envelope, publish);
    return { ok: true };
  }

  /** What a version of `record` the backend took leaves here: met, held and, unless `publish` is false, told to the screens. */
  async #stored(keys: VaultKeys, record: VaultRecord, envelope: Uint8Array, publish = true): Promise<void> {
    this.#touched.add(record.id);
    await this.#meet(record.id, record.version);
    this.#hold(keys, { record, envelope });
    if (publish) {
      this.#publish();
    }
  }

  /**
   * The keys to write with: the session's device's as they are now, whose chain holds the vault at the security version this build knows
   * (rule 120). The vault is read first when it isn't read yet, or when the chain those keys see doesn't hold it so: a chain a device took
   * back, keys of a device that moved. Why not, when it can't be written now.
   */
  async #ready(): Promise<
    { readonly ok: true; readonly keys: VaultKeys } | { readonly ok: false; readonly refusal: VaultRefusal; readonly code: string | undefined }
  > {
    if (this.#status === "ready") {
      const keys = await this.#input.keys().catch(() => undefined);
      if (keys !== undefined && securityOf(keys).state === "ready") {
        this.#keys = keys;
        return { ok: true, keys };
      }
    }
    await this.refresh();
    const keys = this.#keys;
    if (keys === undefined || (this.#status !== "ready" && this.#status !== "offline")) {
      return { ok: false, refusal: this.#refusal(), code: this.#readCode };
    }
    // Offline before the head adding the vault was stored, the chain has no vault to seal to yet.
    const security = securityOf(keys);
    if (security.state !== "ready") {
      return { ok: false, refusal: security.state === "update" ? "update" : this.#refusal(), code: security.code };
    }
    return { ok: true, keys };
  }

  /** Tells the app's log a write it refused, content-free (the `@sylo/diagnostics` field rule), and answers it. */
  #refused(refused: Refused, keys: VaultKeys | undefined = this.#keys): { readonly ok: false; readonly code: VaultRefusal } {
    const { op, step, refusal, code, detail } = refused;
    appLog.record("vault.write", {
      outcome: "refused",
      op,
      step,
      refusal,
      code: code === undefined ? undefined : logCode(code),
      detail,
      ...keysFacts(keys),
      status: this.#status,
    });
    return { ok: false, code: refusal };
  }

  #refusal(): VaultRefusal {
    if (this.#status === "update" || this.#status === "offline") {
      return this.#status;
    }
    return "unavailable";
  }

  async #read(): Promise<void> {
    const keys = await this.#input.keys().catch(() => undefined);
    if (this.#disposed) {
      return;
    }
    if (keys === undefined) {
      this.#keys = undefined;
      this.#status = "unavailable";
      this.#told(undefined, { code: "no_keys" });
      this.#publish();
      return;
    }
    this.#keys = keys;
    this.#touched.clear();
    const tally: Tally = { unopened: 0, first: undefined };
    try {
      const security = await this.#ensureVault(keys);
      if (security.state !== "ready") {
        this.#status = security.state;
        this.#told(keys, { code: security.code });
        this.#publish();
        return;
      }
      const seen = await this.#loadSeen(keys);
      const copy = await this.#copyOf();
      if (!this.#warm) {
        this.#warm = true;
        await this.#holdCopy(keys, copy, seen, tally);
      }
      await this.#sync(keys, seen, tally);
      if (this.#disposed) {
        return;
      }
      await this.#saveSeen(keys);
      this.#status = "ready";
      this.#neverFillRead = this.#sitesUnopened.size === 0;
      this.#readCode = undefined;
      this.#failures = 0;
      this.#readyAt = this.#slice().clock();
      if (tally.unopened > 0) {
        this.#told(keys, { code: tally.first, unopened: tally.unopened });
      }
    } catch (error) {
      // what was read before the failure is held and shown, as it was when a read failed after one that succeeded
      this.#status = error instanceof BackendUnreachable ? "offline" : "unavailable";
      this.#failures += 1;
      const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.min(this.#failures - 1, 16));
      this.#retryAt = this.#slice().clock() + wait;
      this.#told(keys, { code: error instanceof BackendUnreachable ? error.code : thrown(error) });
    }
    this.#publish();
    this.#writeCopySoon();
  }

  #copyOf(): Promise<VaultCopy | undefined> {
    this.#copy ??= (this.#input.copy?.() ?? Promise.resolve(undefined))
      .catch(() => undefined)
      .then((copy) => {
        if (this.#disposed) {
          // asked for before the vault went away and given after: it is never used, and the shelf is not held for it
          void copy?.close();
          return undefined;
        }
        this.#copyHeld = copy;
        return copy;
      });
    return this.#copy;
  }

  /**
   * Holds what this device kept of the Vault, a slot at a time with the screen given its turn between them, so the Vault shows before the
   * backend is asked anything. A kept record that doesn't open is dropped, and the copy's cursor with it: the backend is then listed whole.
   */
  async #holdCopy(keys: VaultKeys, copy: VaultCopy | undefined, seen: Map<string, number>, tally: Tally): Promise<void> {
    if (copy === undefined) {
      return;
    }
    this.#cursor = copy.cursor();
    const pace = this.#pace();
    for (const slot of copy.slots()) {
      if (this.#disposed) {
        return;
      }
      // opening a slot (the core unseals it, and its records are parsed) is work on the thread too, counted with the labels opened
      const records = copy.readSlot(slot);
      await this.#keepPace(pace);
      if (records === undefined) {
        // a slot that would not open: what it held is unknown, so the Vault is listed whole
        this.#setCursor(undefined);
        continue;
      }
      await this.#holdRun(keys, records, seen, tally, { keep: false, pace });
      this.#publishSoon();
    }
    // opened and held, or dropped: only what could not be opened is out of step with the backend, which lists it again
    tally.unopened = 0;
    tally.first = undefined;
  }

  /**
   * Brings what is held up to the backend: the changes since the cursor when this device holds the Vault as of one, else every record. Either
   * way each page is held as it arrives, so a failure partway leaves everything read before it held and shown, and one kind failing leaves the
   * others read.
   */
  async #sync(keys: VaultKeys, seen: Map<string, number>, tally: Tally): Promise<void> {
    if (this.#cursor !== undefined) {
      try {
        if (await this.#syncChanges(keys, seen, tally, this.#cursor)) {
          return;
        }
      } catch (error) {
        // the backend can't be reached: listing it whole would fail the same way. Any other answer (a cursor it no longer has) is settled by listing.
        if (error instanceof BackendUnreachable && error.code === "unreachable") {
          throw error;
        }
      }
      this.#setCursor(undefined);
    }
    await this.#syncAll(keys, seen, tally);
  }

  /** Records the cursor the held records are as new as, and has the copy keep it. A vault that was disposed holds nothing, so says nothing. */
  #setCursor(cursor: number | undefined, whole: boolean = false): void {
    if (this.#disposed) {
      return;
    }
    this.#cursor = cursor;
    this.#copyHeld?.setCursor(cursor, whole);
  }

  /** The cursor a sync that held `tally` ends at: its own, unless a record would not open, which is a Vault not known to be whole. */
  #settled(cursor: number | undefined, tally: Tally): number | undefined {
    return tally.unopened === 0 ? cursor : undefined;
  }

  /**
   * The change feed after `cursor`, applied: a record deleted is forgotten, and one put or re-wrapped since is fetched and held. False when
   * that is more than listing the Vault would cost (a device away a long time), which lists it whole instead.
   */
  async #syncChanges(keys: VaultKeys, seen: Map<string, number>, tally: Tally, cursor: number): Promise<boolean> {
    const heard = await this.#hearChanges(cursor);
    if (heard === undefined) {
      return false;
    }
    const fetch: { readonly kind: VaultKind; readonly id: string }[] = [];
    for (const [id, change] of heard.final) {
      const held = this.#entries.get(id);
      if (change.deleted) {
        if (held === undefined || change.version >= held.record.version) {
          seen.set(id, Math.max(seen.get(id) ?? 0, change.version));
          this.#forget(id, "forgotten");
        }
      } else if (held === undefined || change.version > held.record.version || (change.version === held.record.version && change.again)) {
        fetch.push({ kind: change.kind as VaultKind, id });
      }
    }
    if (fetch.length > FEED_FETCH_MAX) {
      return false;
    }
    await this.#fetchAndHold(keys, fetch, seen, tally);
    if (this.#disposed) {
      return true;
    }
    this.#setCursor(this.#settled(heard.latest, tally));
    return true;
  }

  /**
   * What the feed says of each vault record since `cursor`: its last change, and whether a re-wrap came with it. Undefined when reading the feed
   * costs as much as listing the Vault would (more pages than the Vault has, or more changed records than are worth fetching one by one).
   */
  async #hearChanges(cursor: number): Promise<{ readonly final: Map<string, FeedChange & { readonly again: boolean }>; readonly latest: number } | undefined> {
    const final = new Map<string, FeedChange & { readonly again: boolean }>();
    const allowed = Math.max(10, Math.ceil(this.#entries.size / 100));
    let from = cursor;
    for (let pages = 1; ; pages += 1) {
      const page = await this.#input.records.changes(from);
      for (const change of page.changes) {
        const was = final.get(change.id);
        if ((READ_KINDS as readonly string[]).includes(change.kind)) {
          final.set(change.id, { ...change, again: change.rewrapped || (was?.again === true && change.version === was.version) });
        }
      }
      if (page.next === undefined) {
        return { final, latest: page.latest };
      }
      if (page.next <= from) {
        throw new BackendUnreachable("get_changes answered a next cursor that does not advance", { code: "changes:cursor" });
      }
      from = page.next;
      if (pages >= allowed || final.size > FEED_FETCH_MAX) {
        return undefined;
      }
    }
  }

  /** The records the feed named, fetched a few at a time and held; one that is gone is forgotten. A failure to fetch ends the sync with what was held. */
  async #fetchAndHold(
    keys: VaultKeys,
    wanted: readonly { readonly kind: VaultKind; readonly id: string }[],
    seen: Map<string, number>,
    tally: Tally,
  ): Promise<void> {
    const queue = [...wanted];
    const work = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        const got = await this.#input.records.get(next.kind, next.id);
        if (got === "gone") {
          if (!this.#touched.has(next.id)) {
            this.#forget(next.id, "forgotten");
          }
          continue;
        }
        await this.#holdRun(keys, [{ kind: next.kind, ...got }], seen, tally, { keep: true });
        this.#publishSoon();
      }
    };
    await Promise.all(Array.from({ length: Math.min(FEED_FETCH_AT_ONCE, queue.length) }, work));
  }

  /**
   * Every record of every kind, a page at a time, the three kinds together. A record held and not listed once its kind is read to the end was
   * deleted elsewhere and is forgotten, but never one this device wrote since the read began. The cursor is taken before the listing, so
   * whatever changes while it goes is in the feed after it.
   */
  async #syncAll(keys: VaultKeys, seen: Map<string, number>, tally: Tally): Promise<void> {
    const start = await this.#input.records.changes(0, 1).then(
      (page) => page.latest,
      () => undefined,
    );
    const failures: unknown[] = [];
    this.#listingAll = true;
    await Promise.all(
      READ_KINDS.map(async (kind) => {
        const listed = new Set<string>();
        try {
          await this.#input.records.read(kind, async (page) => {
            for (const item of page) {
              listed.add(item.id);
            }
            await this.#holdRun(
              keys,
              page.map((item) => ({ kind, ...item })),
              seen,
              tally,
              { keep: true },
            );
            this.#publishSoon();
          });
          for (const [id, entry] of [...this.#entries]) {
            if (entry.record.kind === kind && !listed.has(id) && !this.#touched.has(id)) {
              this.#forget(id, "forgotten");
            }
          }
        } catch (error) {
          failures.push(error);
        }
      }),
    );
    this.#listingAll = false;
    if (this.#disposed) {
      return;
    }
    this.#writeCopySoon();
    if (failures.length > 0) {
      throw failures.find((failure) => failure instanceof BackendUnreachable) ?? failures[0];
    }
    this.#setCursor(this.#settled(start, tally), true);
  }

  /**
   * Opens `records`' labels and holds them, opening at most a few milliseconds' worth before the thread is given back, so a Vault of any size
   * never holds a frame for long. A record older than the one held, or the same one, is left as it is; one that doesn't open is left out (and
   * the one it would have replaced with it: an older version of it is not what the backend holds).
   */
  async #holdRun(
    keys: VaultKeys,
    records: readonly Held[],
    seen: Map<string, number>,
    tally: Tally,
    how: { readonly keep: boolean; readonly pace?: Pace },
  ): Promise<void> {
    const pace = how.pace ?? this.#pace();
    for (const record of records) {
      if (this.#disposed) {
        return;
      }
      this.#holdOne(keys, record, seen, tally, how.keep);
      await this.#keepPace(pace);
    }
  }

  /** A new stretch of work on the thread, counted from now. */
  #pace(): Pace {
    return { started: this.#slice().clock() };
  }

  /** Gives the thread back when the stretch `pace` counts has held it for its budget, and starts the next. */
  async #keepPace(pace: Pace): Promise<void> {
    const { budgetMs, clock, pause } = this.#slice();
    if (clock() - pace.started >= budgetMs) {
      await pause();
      pace.started = clock();
    }
  }

  #holdOne(keys: VaultKeys, record: Held, seen: Map<string, number>, tally: Tally, keep: boolean): void {
    const held = this.#entries.get(record.id);
    const current =
      held !== undefined && (held.record.version > record.version || (held.record.version === record.version && sameBytes(held.envelope, record.envelope)));
    const met = Math.max(seen.get(record.id) ?? 0, record.version);
    if (current) {
      seen.set(record.id, met);
      return;
    }
    const opened = this.#hold(
      keys,
      { record: { kind: record.kind, id: record.id, version: record.version }, envelope: record.envelope },
      seen.get(record.id),
      keep,
    );
    if (opened.ok) {
      seen.set(record.id, met);
      return;
    }
    tally.unopened += 1;
    tally.first ??= opened.code;
    if (record.kind === "never-fill") {
      this.#sitesUnopened.add(record.id);
    }
    // a record left out is a Vault that is not whole as of any point: no cursor says it is, here or on the shelf, so the next read lists every record
    // again (a refusal that was only for now, such as an epoch not adopted yet, is then healed by it)
    this.#setCursor(undefined);
    this.#forget(record.id, "unopened");
  }

  /** Holds records a changeset stored, a few milliseconds' worth at a time; they are this device's own writes, never undone by a read made before them. */
  async #holdStored(keys: VaultKeys, records: readonly ImportedRecord[]): Promise<void> {
    for (const { id } of records) {
      this.#touched.add(id);
    }
    const pace = this.#pace();
    for (const { kind, id, version, envelope } of records) {
      this.#hold(keys, { record: { kind, id, version }, envelope });
      await this.#keepPace(pace);
    }
    this.#writeCopySoon();
  }

  /** Tells the screens what a read has held so far, at most every `PUBLISH_EVERY_MS` while it goes on, the first time at once. */
  #publishSoon(): void {
    if (this.#slice().clock() - this.#publishedAt >= PUBLISH_EVERY_MS) {
      this.#publish();
    }
  }

  /** Tells the app's log how a read ended when it didn't end ready, or left records it couldn't open: content-free, as `#refused` tells. */
  #told(keys: VaultKeys | undefined, read: { readonly code: string | undefined; readonly unopened?: number }): void {
    const code = read.code === undefined ? undefined : logCode(read.code);
    if (this.#status !== "ready") {
      this.#readCode = code;
    }
    appLog.record("vault.read", { outcome: this.#status, code, unopened: read.unopened, ...keysFacts(keys) });
  }

  /**
   * Makes sure the account's chain holds the vault (rules 119 and 120): a security version this build knows, adding the vault's epoch and
   * version in a head of this device's own when the chain has none. Another device's head landing first is taken, and looked at again.
   */
  async #ensureVault(keys: VaultKeys): Promise<{ readonly state: "ready" | "update" | "unavailable"; readonly code?: string | undefined }> {
    for (let attempt = 0; attempt < HEAD_ATTEMPTS; attempt += 1) {
      const known = securityOf(keys);
      if (known.state !== "none") {
        return { state: known.state, code: known.code };
      }
      const failed = await this.#addVault(keys);
      if (failed !== undefined) {
        return { state: "unavailable", code: failed };
      }
    }
    return { state: "unavailable", code: "head:attempts" };
  }

  /** Signs and stores the head adding the vault, or takes the chain whose head another device stored first; why not, when neither went. */
  async #addVault(keys: VaultKeys): Promise<string | undefined> {
    if (!(await keys.dropLapsedAt(this.#input.target))) {
      return "head:lapsed";
    }
    const next = keys.headAddingVault();
    if (next === undefined) {
      return "head:unsigned";
    }
    const posted = await postHead(this.#input.target, next.head);
    if (posted === "stored") {
      await next.keep();
      return undefined;
    }
    if (posted !== "conflict") {
      return `head:post:${posted.refused}`;
    }
    return (await keys.adoptChain(await fetchChain(this.#input.target))) ? undefined : "head:not_adopted";
  }

  /**
   * Opens `entry`'s labels alone (rules 142, 179 and 195) and holds them and its envelope, and has the copy keep the envelope unless it came
   * from the copy; the core's code, holding nothing, when it doesn't open.
   */
  #hold(keys: VaultKeys, entry: Entry, seen?: number, keep = true): { readonly ok: true } | { readonly ok: false; readonly code: string } {
    const { record } = entry;
    const opened: Answer<{ readonly labels: VaultLabels | SeedLabels }> =
      record.kind === "otp"
        ? keys.openSeedLabels({ id: record.id, version: record.version }, seen, entry.envelope)
        : keys.openLabels(record, seen, entry.envelope);
    if (!opened.ok) {
      return { ok: false, code: opened.code };
    }
    const { labels } = opened;
    this.#forget(record.id, "replaced");
    this.#entries.set(record.id, entry);
    if (labels.kind === "login") {
      this.#logins.set(labels.item, loginView(labels));
      this.#loginOrder.changed.add(labels.item);
    } else if (labels.kind === "otp") {
      this.#seeds.set(labels.item, seedView(labels));
      this.#seedOrder.changed.add(labels.item);
    } else {
      this.#sites.set(labels.item, { id: labels.item, host: labels.host, at: labels.at });
      this.#siteOrder.changed.add(labels.item);
    }
    this.#sitesUnopened.delete(record.id);
    if (keep && this.#copyHeld !== undefined) {
      this.#copyHeld.put({ kind: record.kind as CopiedKind, id: record.id, version: record.version, envelope: entry.envelope });
      this.#writeCopySoon();
    }
    return { ok: true };
  }

  /**
   * Lets go of what is held for `id`. `replaced` is a hold about to put the record again, so the copy keeps its place; `forgotten` is a record
   * the Vault no longer has; `unopened` one that wouldn't open, which stays on the list of never-fill sites not known.
   */
  #forget(id: string, why: "replaced" | "forgotten" | "unopened"): void {
    this.#entries.delete(id);
    if (this.#logins.delete(id)) {
      this.#loginOrder.changed.add(id);
    }
    if (this.#seeds.delete(id)) {
      this.#seedOrder.changed.add(id);
    }
    if (this.#sites.delete(id)) {
      this.#siteOrder.changed.add(id);
    }
    if (why !== "replaced" && this.#copyHeld !== undefined) {
      this.#copyHeld.remove(id);
      this.#writeCopySoon();
    }
    if (why === "forgotten") {
      this.#sitesUnopened.delete(id);
    }
  }

  /** Writes what the copy waits to keep, a moment after the last change. */
  #writeCopySoon(): void {
    if (this.#copyHeld === undefined || this.#disposed || this.#copyTimer !== undefined) {
      return;
    }
    this.#copyTimer = setTimeout(() => {
      this.#copyTimer = undefined;
      // while the Vault is being listed whole every page changes nearly every slot, and the cursor is none until the end: one write after it, not one a moment
      if (!this.#listingAll) {
        const { budgetMs, clock, pause } = this.#slice();
        void this.#copyHeld?.flush(pause, { budgetMs, clock });
      }
    }, COPY_WRITE_AFTER_MS);
  }

  /**
   * Writes what the copy waits to keep, taken over now: the app going to the background, when nothing may wait for a timer. It is written in one go, the thread
   * not given back: nothing is drawn while the app is hidden, and a write cut into stretches would stay open (and a system that ends the app meanwhile would
   * keep none of it) the longer. The stretches are for a copy let go of with the vault (`dispose`), which may be while the app is shown.
   */
  flushCopy(): void {
    clearTimeout(this.#copyTimer);
    this.#copyTimer = undefined;
    void this.#copyHeld?.flushNow();
  }

  #seenKey(keys: VaultKeys): string {
    return `${SEEN_KEY}.${encodeBase64url(keys.account())}`;
  }

  async #loadSeen(keys: VaultKeys): Promise<Map<string, number>> {
    if (this.#seen === undefined) {
      const text = await this.#input.store.get(this.#seenKey(keys)).catch(() => undefined);
      const parsed = parseJson(text);
      const seen = new Map<string, number>();
      if (typeof parsed === "object" && parsed !== null) {
        for (const [id, version] of Object.entries(parsed)) {
          if (typeof version === "number" && Number.isSafeInteger(version)) {
            seen.set(id, version);
          }
        }
      }
      this.#seen = seen;
    }
    return this.#seen;
  }

  /**
   * Saves the versions met, one write after another: each writes the map as it stands when its turn comes, so the last write holds every entry
   * however long the platform's store takes over any one, where two writes in flight could finish out of order and leave the older on disk.
   */
  #saveSeen(keys: VaultKeys): Promise<void> {
    const write = async (): Promise<void> => {
      const seen = this.#seen;
      if (seen !== undefined) {
        await this.#input.store.set(this.#seenKey(keys), JSON.stringify(Object.fromEntries(seen))).catch(() => undefined);
      }
    };
    this.#seenSaving = this.#seenSaving.then(write);
    return this.#seenSaving;
  }

  /** Keeps `version` as the highest met of record `id`, written or seen deleted (rule 123). */
  async #meet(id: string, version: number): Promise<void> {
    const keys = this.#keys;
    if (keys === undefined) {
      return;
    }
    const seen = await this.#loadSeen(keys);
    seen.set(id, Math.max(seen.get(id) ?? 0, version));
    await this.#saveSeen(keys);
  }

  /** Keeps each record's version as the highest met, the versions saved once for all of them. */
  async #meetAll(records: readonly { readonly id: string; readonly version: number }[]): Promise<void> {
    const keys = this.#keys;
    if (keys === undefined) {
      return;
    }
    const seen = await this.#loadSeen(keys);
    for (const { id, version } of records) {
      seen.set(id, Math.max(seen.get(id) ?? 0, version));
    }
    await this.#saveSeen(keys);
  }

  /** `order`'s list with what changed since made again: the ids that changed leave it, and those still held are sorted alone and merged in. */
  #ordered<T extends { readonly id: string }>(order: Ordered<T>, held: ReadonlyMap<string, T>, compare: (a: T, b: T) => number): readonly T[] {
    if (order.changed.size === 0) {
      return order.list;
    }
    const added: T[] = [];
    for (const id of order.changed) {
      const item = held.get(id);
      if (item !== undefined) {
        added.push(item);
      }
    }
    order.list = merged(
      order.list.filter((item) => !order.changed.has(item.id)),
      added.sort(compare),
      compare,
    );
    order.changed.clear();
    return order.list;
  }

  /**
   * Tells the screens how the vault stands. The lists are the ones the last publish gave unless something changed, and only what changed is
   * sorted again, so a read that found nothing new, or failed, gives the same lists and says only its status; nothing is told when nothing is new.
   */
  #publish(): void {
    if (this.#disposed) {
      return;
    }
    this.#publishedAt = this.#slice().clock();
    const logins = this.#ordered(this.#loginOrder, this.#logins, bySite);
    const seeds = this.#ordered(this.#seedOrder, this.#seeds, bySite);
    const neverFill = this.#ordered(this.#siteOrder, this.#sites, byHost);
    const presence = this.#keys?.presence() ?? "none";
    const before = this.#snapshot;
    if (
      before.status === this.#status &&
      before.logins === logins &&
      before.seeds === seeds &&
      before.neverFill === neverFill &&
      before.presence === presence
    ) {
      return;
    }
    this.#snapshot = { status: this.#status, logins, seeds, neverFill, presence };
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/** How an import ended, for the app's log. */
function importOutcome(stopped: boolean, lost: number): "stopped" | "done" | "partial" {
  if (stopped) {
    return "stopped";
  }
  return lost === 0 ? "done" : "partial";
}

/**
 * An import's sealed records as units: a login with the authenticator codes that go with it (a code's `login` is read from its own envelope's
 * labels, its secret staying in the core), and any other record alone. A unit is never split, so a code is never stored without its login.
 */
function importUnits(keys: VaultKeys, records: readonly ImportedRecord[]): ImportedRecord[][] {
  const units: ImportedRecord[][] = [];
  const ofLogin = new Map<string, ImportedRecord[]>();
  for (const record of records) {
    if (record.kind === "login") {
      const unit = [record];
      units.push(unit);
      if (record.version === 1) {
        ofLogin.set(record.id, unit);
      }
      continue;
    }
    const opened = keys.openSeedLabels({ id: record.id, version: record.version }, undefined, record.envelope);
    const unit = opened.ok && opened.labels.login !== null ? ofLogin.get(opened.labels.login) : undefined;
    if (unit === undefined) {
      units.push([record]);
    } else {
      unit.push(record);
    }
  }
  return units;
}

/**
 * Units in changesets of at most `IMPORT_BATCH_RECORDS` records and `IMPORT_BATCH_BYTES` of envelopes, in order. A unit over either alone is
 * a changeset of its own, which the backend refuses whole.
 */
function importBatches(units: readonly ImportUnit[]): ImportUnit[][] {
  const batches: ImportUnit[][] = [];
  let count = 0;
  let bytes = 0;
  for (const unit of units) {
    const size = unit.reduce((sum, record) => sum + record.envelope.length, 0);
    const last = batches[batches.length - 1];
    if (last === undefined || count + unit.length > IMPORT_BATCH_RECORDS || bytes + size > IMPORT_BATCH_BYTES) {
      batches.push([unit]);
      count = 0;
      bytes = 0;
    } else {
      last.push(unit);
    }
    count += unit.length;
    bytes += size;
  }
  return batches;
}

/** The units of `batch` that a `version_conflict`'s indexes name: an index outside the changeset names nothing, whatever the backend meant by it. */
function conflictedUnits(batch: readonly ImportUnit[], conflicts: readonly { readonly index: number }[]): Set<number> {
  const unitOf = batch.flatMap((unit, at) => unit.map(() => at));
  const moved = new Set<number>();
  for (const { index } of conflicts) {
    const at = Number.isInteger(index) ? unitOf[index] : undefined;
    if (at !== undefined) {
      moved.add(at);
    }
  }
  return moved;
}

/** Why the core refused an export, as the person is told it: too large, or not a file it reads (crypto objects spec, rule 190). */
const IMPORT_REFUSALS: Readonly<Record<string, VaultRefusal>> = { too_large: "too_large", invalid_object: "file" };

/** An edit's contents with what no form shows kept as it was: the login's allowance for its site, and any member a later version added. */
function keptUnshown(changed: VaultItemContents | undefined, whole: Extract<VaultItem, { kind: "login" }>): VaultItemContents | undefined {
  if (changed?.kind !== "login") {
    return changed;
  }
  return { ...changed, ...(whole.allow ? { allow: whole.allow } : {}), ...(whole.ext ? { ext: whole.ext } : {}) };
}

/** Whether a match takes an origin in: one of the item's own, or its allowance; a sibling is only where the person may be asked (rule 181). */
function takes(match: OriginMatch): boolean {
  return match === "exact" || match === "site";
}

/** Why a key URI or key was refused, as the person is told it: no key at all, or one of a kind no code is made for (rule 175). */
function keyRefusal(code: string): VaultRefusal {
  if (code === "invalid_otp") {
    return "key";
  }
  return code === "unsupported_otp" ? "unsupported_key" : "unavailable";
}

function loginView(labels: Extract<VaultLabels, { readonly kind: "login" }>): LoginView {
  const [first = ""] = labels.origins;
  const { username, title, allow, method, provider, hasPassword, fills } = labels;
  return {
    id: labels.item,
    origins: labels.origins,
    site: hostOf(first),
    ...(username === null ? {} : { username }),
    ...(title === null ? {} : { title }),
    ...(method === null ? {} : { method }),
    ...(provider === null ? {} : { provider }),
    hasPassword,
    ...(allow === null ? {} : { allow }),
    ...(fills === null ? {} : { fills }),
    at: labels.at,
  };
}

function seedView(labels: SeedLabels): SeedView {
  const [first = ""] = labels.origins;
  const { issuer, username, title, login, allow } = labels;
  return {
    id: labels.item,
    origins: labels.origins,
    site: hostOf(first),
    digits: labels.digits,
    period: labels.period,
    ...(issuer === null ? {} : { issuer }),
    ...(username === null ? {} : { username }),
    ...(title === null ? {} : { title }),
    ...(login === null ? {} : { login }),
    ...(allow === null ? {} : { allow }),
    at: labels.at,
  };
}

/** What the chain's security version says (rule 120): one this build reads, a newer one, none yet, or a chain the core refused. */
function securityOf(keys: VaultKeys): Security {
  let security: Answer<{ readonly security: number }>;
  try {
    security = keys.security();
  } catch (error) {
    return { state: "unavailable", code: thrown(error) };
  }
  if (!security.ok) {
    return { state: security.code === "vault_unsupported" ? "update" : "unavailable", code: `security:${security.code}` };
  }
  if (security.security === 0) {
    return { state: "none", code: "security:0" };
  }
  return security.security === SECURITY_VERSION ? { state: "ready" } : { state: "update", code: `security:${security.security}` };
}

/** What the app's log says of the keys a write or a read had: the security version their chain is at (or why none), and their family. */
function keysFacts(keys: VaultKeys | undefined): { readonly security?: number | string; readonly family?: string } {
  if (keys === undefined) {
    return {};
  }
  let security: number | string;
  try {
    const seen = keys.security();
    security = seen.ok ? seen.security : logCode(seen.code);
  } catch (error) {
    security = thrown(error);
  }
  return { security, family: keys.family() };
}

/** A throw as a code: its class's name. */
function thrown(error: unknown): string {
  return logCode(`threw:${error instanceof Error ? error.name : "NonError"}`);
}

/** `text` as a code the log keeps (`@sylo/diagnostics`): anything but letters, digits and `_ . : -` made `_`, at most 64 characters. */
function logCode(text: string): string {
  return text.replaceAll(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64) || "unknown";
}

function parseJson(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}
