// The vault's records as the key page holds them while unlocked (crypto objects spec, rules 121 to 123 and 142): the labels of the person's logins,
// authenticator seeds and never-fill sites, opened inside the core (a login's password is wiped there and never reaches this code), and the envelopes, which
// are all that is needed to seal a fill later. Labels and envelopes are in memory only, read again at each unlock, and dropped at the lock.
//
// Reads take no request proof (backend API spec, rule 85): the backend token alone reads. The rollback check (rule 123) is the core's: each open is given
// the highest version of the record this device has met, and what it met is kept back, sealed, by the unlocked vault.

import type { BundleChain, Result, SeedLabels, SeedOpenInput, VaultLabels, VaultOpenInput } from "@sylo/crypto";
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ByItselfLook } from "@sylo/protocol/client/signin-by-itself";
import { type LookAtInput, type LookRow, lookAt } from "@sylo/protocol/client/vault-look";
import { sameBytes } from "./bytes.ts";
import type { HeldLock } from "./lock-custody.ts";

/** What the records need of the web device's handle (crypto objects spec, the web device ops). */
export interface LabelOpener {
  /** A `lock` record (rule 303), whole: `invalid_object` for any other kind, before anything is opened (so no login, card or seed comes back through it). */
  openLockItem(input: VaultOpenInput): Result<{ readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array }>;
  openLoginLabels(input: VaultOpenInput): Result<{ readonly labels: VaultLabels }>;
  openOtpLabels(input: SeedOpenInput): Result<{ readonly labels: SeedLabels }>;
}

/** What the records need of the unlocked vault. */
export interface RecordsVault {
  readonly webDevice: LabelOpener;
  chain(): BundleChain;
  /** Reads the chain and the scope wraps again (rule 66): the answer to a record sealed to an epoch this device didn't hold. */
  refresh(): Promise<void>;
  seen(): Promise<Map<string, number>>;
  saveSeen(seen: Map<string, number>): Promise<void>;
  tokens(): Promise<{ readonly backendToken: string }>;
}

export type FetchLike = (
  url: string,
  init: { readonly headers: Record<string, string>; readonly credentials: "omit"; readonly signal: AbortSignal },
) => Promise<Response>;

export interface RecordsDeps {
  /** The backend's origin. */
  readonly api: string;
  readonly fetch: FetchLike;
  readonly now: () => number;
  /** A failure by its code alone; never a record, an id or a word of one. */
  readonly log?: (code: string) => void;
}

type Kind = "login" | "never-fill" | "otp";
/** What `#list` reads: the kinds the labels come from, and `lock`, whose records are read apart (`findLock`) and never held. */
type ListKind = Kind | "lock";
const KINDS: readonly Kind[] = ["never-fill", "login", "otp"];
const PAGE_LIMIT = 100;
const REQUEST_MS = 15_000;
/** A signin request over this long after the last read reads the records again (DESIGN-3 3.2). */
export const REFETCH_AFTER_MS = 60_000;

interface Stored {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** A record the key page holds: enough to seal a fill from it, and the version the rollback check is given. */
export interface HeldRecord {
  readonly kind: Kind;
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

interface Opened {
  readonly login?: LookRow;
  readonly seed?: LookRow;
  readonly host?: string;
  /** What the person's own card shows of the record (its username, title or issuer): the key page's memory alone, never a frame, a message or a log. */
  readonly shown?: Shown;
}

/** What a card says of a login or seed, from the labels the core opened: the person's own words for it, each at most what the vault kept. */
export interface Shown {
  readonly kind: "login" | "seed";
  readonly username: string | null;
  readonly title: string | null;
}

export class VaultRecords {
  readonly #vault: RecordsVault;
  readonly #deps: RecordsDeps;
  #dropped: boolean = false;
  #whole: boolean = false;
  #readAt: number | undefined;
  #loading: Promise<boolean> | undefined;
  #logins: LookRow[] = [];
  #seeds: LookRow[] = [];
  #neverFill: string[] = [];
  #held = new Map<string, HeldRecord>();
  #shown = new Map<string, Shown>();
  #seen = new Map<string, number>();

  constructor(vault: RecordsVault, deps: RecordsDeps) {
    this.#vault = vault;
    this.#deps = deps;
  }

  /** Whether every record was read and opened at least once: until then (and after any record that would not open) nothing is answered by itself. */
  get whole(): boolean {
    return this.#whole && !this.#dropped;
  }

  /** Whether the last read is over `REFETCH_AFTER_MS` old, or there was none. */
  stale(): boolean {
    return this.#readAt === undefined || this.#deps.now() - this.#readAt > REFETCH_AFTER_MS;
  }

  /** Reads every record again: one read at a time, the second caller waits for the first. True when every record was read and opened. */
  load(): Promise<boolean> {
    if (this.#dropped) {
      return Promise.resolve(false);
    }
    this.#loading ??= this.#read().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  /** Lets go of everything held: the lock. A read still under way finds itself dropped and keeps nothing. */
  drop(): void {
    this.#dropped = true;
    this.#whole = false;
    this.#logins = [];
    this.#seeds = [];
    this.#neverFill = [];
    this.#held.clear();
    this.#shown.clear();
    this.#seen.clear();
  }

  /** What a card shows of record `id`, or none. It never leaves the key page: the sheet's DOM is its only reader. */
  shownOf(id: string): Shown | undefined {
    return this.#shown.get(id);
  }

  /** The record `id` as held, or none. */
  envelopeOf(id: string): HeldRecord | undefined {
    return this.#held.get(id);
  }

  /** The highest version of record `id` this device has met, for the core's rollback check. */
  seenOf(id: string): number | null {
    return this.#seen.get(id) ?? null;
  }

  /** The look rule 593 asks for, or `wait` until every record is read and opened. */
  look(
    request: { readonly field: "password" | "code"; readonly origin: string; readonly top: string },
    using: Pick<LookAtInput, "match" | "domainOf" | "hints">,
  ): "wait" | ByItselfLook {
    if (!this.whole) {
      return "wait";
    }
    return lookAt({ ...using, ...request, logins: this.#logins, seeds: this.#seeds, neverFill: this.#neverFill });
  }

  /**
   * The lock's vault item (rule 303) for `want`, opened by the core, which refuses every kind but `lock` before it opens (so a login's password is never in this code).
   * The caller wipes `ls`. Items for another lock or key id, and any that will not open, are passed over; undefined where none matches, the read failed, or the lock came.
   * What is kept apart: no lock record joins the labels, the held envelopes or the look.
   */
  async findLock(want: { readonly lock: Uint8Array; readonly kid: Uint8Array }): Promise<HeldLock | undefined> {
    if (this.#dropped) {
      return undefined;
    }
    const stored = await this.#list("lock");
    if (stored === undefined || this.#dropped) {
      return undefined;
    }
    const seen = await this.#vault.seen();
    const { found, met } = this.#scanLocks(stored, seen, want);
    if (met) {
      await this.#vault.saveSeen(seen).catch(() => this.#deps.log?.("seen_not_saved"));
    }
    if (this.#dropped) {
      found?.ls.fill(0);
      return undefined;
    }
    return found;
  }

  /** The first lock record that opens and names `want`, and whether any opened (what the rollback check met is added to `seen`). The others' secrets are wiped. */
  #scanLocks(stored: readonly Stored[], seen: Map<string, number>, want: { readonly lock: Uint8Array; readonly kid: Uint8Array }) {
    let found: HeldLock | undefined;
    let met = false;
    for (const record of stored) {
      const opened = found === undefined && !this.#dropped ? this.#openLock(record, seen.get(record.id) ?? null) : undefined;
      if (opened === undefined) {
        continue;
      }
      seen.set(record.id, Math.max(seen.get(record.id) ?? 0, record.version));
      met = true;
      if (sameBytes(opened.lock, want.lock) && sameBytes(opened.kid, want.kid)) {
        found = opened;
      } else {
        opened.ls.fill(0);
      }
    }
    return { found, met };
  }

  #openLock(record: Stored, seen: number | null): HeldLock | undefined {
    try {
      const opened = this.#vault.webDevice.openLockItem({
        chain: this.#vault.chain(),
        kind: "lock",
        id: record.id,
        version: record.version,
        seen,
        envelope: record.envelope,
      });
      return opened.ok ? { lock: opened.lock, kid: opened.kid, ls: opened.ls } : undefined;
    } catch {
      return undefined;
    }
  }

  async #read(): Promise<boolean> {
    const fetched = new Map<Kind, Stored[]>();
    for (const kind of KINDS) {
      const records = await this.#list(kind);
      if (this.#dropped) {
        return false;
      }
      if (records === undefined) {
        // what was held before stays as it was: a read that failed is no news
        this.#deps.log?.("records_unreachable");
        return false;
      }
      fetched.set(kind, records);
    }
    const seen = await this.#vault.seen();
    if (this.#dropped) {
      return false;
    }
    let opened = this.#openAll(fetched, seen);
    if (opened.wrongRecipient) {
      // a record sealed to an epoch this device didn't hold yet: the chain and the wraps are read again once (rule 66), and the records are opened again
      await this.#vault.refresh().catch(() => this.#deps.log?.("refresh_failed"));
      if (this.#dropped) {
        return false;
      }
      opened = this.#openAll(fetched, seen);
    }
    this.#logins = opened.logins;
    this.#seeds = opened.seeds;
    this.#neverFill = opened.neverFill;
    this.#held = opened.held;
    this.#shown = opened.shown;
    this.#seen = seen;
    this.#whole = opened.unopened === 0;
    this.#readAt = this.#deps.now();
    if (opened.unopened > 0) {
      this.#deps.log?.(`records_unopened:${opened.first ?? "unknown"}`);
    }
    await this.#vault.saveSeen(seen).catch(() => this.#deps.log?.("seen_not_saved"));
    return this.#whole && !this.#dropped;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over every record read, a case for each way one can open or not.
  #openAll(fetched: ReadonlyMap<Kind, readonly Stored[]>, seen: Map<string, number>) {
    const logins: LookRow[] = [];
    const seeds: LookRow[] = [];
    const neverFill: string[] = [];
    const held = new Map<string, HeldRecord>();
    const shown = new Map<string, Shown>();
    let unopened = 0;
    let first: string | undefined;
    let wrongRecipient = false;
    for (const [kind, records] of fetched) {
      for (const record of records) {
        const result = this.#open(kind, record, seen.get(record.id) ?? null);
        if (!result.ok) {
          unopened += 1;
          first ??= result.code;
          wrongRecipient ||= result.code === "wrong_recipient";
          continue;
        }
        seen.set(record.id, Math.max(seen.get(record.id) ?? 0, record.version));
        held.set(record.id, { kind, ...record });
        if (result.opened.login !== undefined) {
          logins.push(result.opened.login);
        }
        if (result.opened.seed !== undefined) {
          seeds.push(result.opened.seed);
        }
        if (result.opened.host !== undefined) {
          neverFill.push(result.opened.host);
        }
        if (result.opened.shown !== undefined) {
          shown.set(record.id, result.opened.shown);
        }
      }
    }
    return { logins, seeds, neverFill, held, shown, unopened, first, wrongRecipient };
  }

  #open(kind: Kind, record: Stored, seen: number | null): { readonly ok: true; readonly opened: Opened } | { readonly ok: false; readonly code: string } {
    try {
      const chain = this.#vault.chain();
      if (kind === "otp") {
        const opened = this.#vault.webDevice.openOtpLabels({ chain, id: record.id, version: record.version, seen, envelope: record.envelope });
        if (!opened.ok) {
          return { ok: false, code: opened.code };
        }
        const { labels } = opened;
        return {
          ok: true,
          opened: {
            seed: { id: record.id, origins: labels.origins, allow: labels.allow, at: labels.at },
            shown: { kind: "seed", username: labels.username, title: labels.title ?? labels.issuer },
          },
        };
      }
      const opened = this.#vault.webDevice.openLoginLabels({ chain, kind, id: record.id, version: record.version, seen, envelope: record.envelope });
      if (!opened.ok) {
        return { ok: false, code: opened.code };
      }
      const { labels } = opened;
      if (labels.kind === "never-fill") {
        return { ok: true, opened: { host: labels.host } };
      }
      return {
        ok: true,
        opened: {
          login: { id: record.id, origins: labels.origins, allow: labels.allow, hasPassword: labels.hasPassword, fills: labels.fills, at: labels.at },
          shown: { kind: "login", username: labels.username, title: labels.title },
        },
      };
    } catch {
      return { ok: false, code: "threw" };
    }
  }

  /** Every live record of `kind`, page by page; none where any page failed. */
  async #list(kind: ListKind): Promise<Stored[] | undefined> {
    const stored: Stored[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await this.#page(kind, after);
      if (page === undefined) {
        return undefined;
      }
      stored.push(...page.records);
      if (page.next === undefined) {
        return stored;
      }
      // ids come in increasing order: a next cursor that doesn't advance is a listing that will not end
      if (after !== undefined && page.next <= after) {
        return undefined;
      }
      after = page.next;
    }
  }

  async #page(kind: ListKind, after: string | undefined): Promise<{ readonly records: Stored[]; readonly next?: string } | undefined> {
    try {
      const { backendToken } = await this.#vault.tokens();
      const query = `?limit=${PAGE_LIMIT}${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`;
      const response = await this.#deps.fetch(`${this.#deps.api}/v1/records/vault/${kind}${query}`, {
        headers: { authorization: `Bearer ${backendToken}` },
        credentials: "omit",
        signal: AbortSignal.timeout(REQUEST_MS),
      });
      const parsed = response.status === 200 ? responseSchemas.list_records.safeParse(await response.json().catch(() => undefined)) : undefined;
      if (parsed?.success !== true) {
        return undefined;
      }
      const records: Stored[] = [];
      for (const record of parsed.data.records) {
        const envelope = typeof record.envelope === "string" ? decodeBase64url(record.envelope) : undefined;
        if (envelope !== undefined) {
          records.push({ id: record.id, version: record.version, envelope });
        }
      }
      return { records, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
    } catch {
      return undefined;
    }
  }
}
