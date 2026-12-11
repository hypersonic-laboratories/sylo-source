// A Sylo brought back to the cloud from the person's computer (the client protocol, rules 961 and 995 to 997; backend API rules 171 to 173;
// the home spec, rules 65 to 69). When the person's Durable Object pins a head that drops the home, the relay becomes a cloud Sylo again with a
// **back record**, and holds: it answers `hello` and takes `session`, `ping` and `heads_get`, nothing else, and starts no turn, run or pass.
// Once a session brings `core` it lists the account's packages itself, reads each complete one's manifest, and imports the newest by `seq` that
// the core takes as the home's (a move's or a backup's, of any statement), its files put back as the scopes' blobs they are; with none that
// imports, it starts with nothing. The import restarts the object at once, and from then the computer's store is gone: what it held and isn't
// back yet is the move back's own. Under the next session it puts each scope back under an intent naming it, the session's for `core` and
// `conversation` and a device's sub-intent, asked for once, for the others; writes the box's pieces into the edge's store as the newest box
// backup, deletes every package blob but the files still waiting, has every routine wait on a device's deposit, and only then lets go of the
// hold and tells devices (`home_back`). A cloud whose copy stayed whole (the computer never took the tail) imports nothing, clears what the
// relay kept, and has every routine wait on a device's deposit, which the home head deleted. Nothing the backend refuses is dropped but what
// it already holds newer (`not_moved`, `blob_exists`): the rest is set aside and tried again, and the computer that left keeps its copy until
// nothing is left or aside (`notice`). Devices that ask are told its steps all along (`progress`): importing, putting back with what is left,
// set aside and asked for, done.
//
// Put-backs carry envelopes as the computer kept them. The one record opened is one the backend refuses as below a move's deletion it never saw
// (`version_conflict` naming that version): sealed again above it in the core, under a device's own intent naming its scope (`reseal`), and never
// kept or logged open. What is logged is counts, scopes and codes.
import { boxPieceId, packageFileId } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { frameMinor, type IntentRequestFrame } from "@sylo/protocol/client/frames";
import { type HomeBackFrame, type HomeBackProgressFrame, type HomeBackTaken, homeBackAskedScopes } from "@sylo/protocol/client/home";
import { HELD_IDS_KEY } from "../box/signin-keeper.ts";
import { COMPOSIO_USER_KEY } from "../connectors/composio/accounts.ts";
import type { Log } from "../log.ts";
import type { FileSink, ImportedPackage, KeptOnImport, PackageRefusal, PackageSource } from "../package.ts";
import type { SyloBackend } from "../sylo-backend.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import { ISSUED_KEY_PREFIX } from "./issued.ts";

/** The back record, kept until seven days after the Sylo is back (rule 997); the object's own, never a package's. */
export const BACK_KEY = "back.record";
/** How long devices are told the Sylo is back once nothing is left to put back or set aside (rule 997). */
export const BACK_TOLD_MS = 7 * 24 * 60 * 60_000;
/** How often what was set aside is tried again, on a later session's step: an answer the edge once misread is read right after a fix. */
export const ASIDE_AGAIN_MS = 60 * 60_000;
/** The backend's refusals of a record or blob put back that mean it holds the newer one (or the person deleted it): nothing of the computer's is lost. */
const HELD_NEWER: readonly string[] = Object.freeze(["not_moved", "blob_exists"]);
/** A manifest's read refused for good (backend API rule 60): passed over as one not found; any other refusal waits, as it may be the move's own. */
const MANIFEST_GONE: readonly string[] = Object.freeze(["blob_not_found", "not_in_intent", "epoch_not_granted"]);
/** The least time between two tellings of the cloud's steps that change only their counts, while it puts back (`home_back_progress`). */
export const PROGRESS_EVERY_MS = 1000;
/** How long the hold waits for a device's answer to its one ask for a scope, before it lets go and puts that scope back once an intent naming it comes. */
export const BACK_ASK_MS = 60_000;
/** How long the hold waits for the package of a computer a drop left online (change `home-drop-sends`), and how often it looks meanwhile. */
export const DROP_WAIT_MS = 30 * 60_000;
const DROP_LOOK_MS = 15_000;
/** How long after a drop a package the computer sends later is taken in, and how often a session's step looks for it in an instance. */
export const DROP_LATE_MS = 30 * 24 * 60 * 60_000;
export const DROP_LATE_EVERY_MS = 10 * 60_000;
/** The scopes a session intent names (crypto objects rule 68): what the put-back writes of them goes under the session. */
const SESSION_SCOPES: readonly string[] = Object.freeze(["core", "conversation"]);
/**
 * The scopes the put-back asks a device's sub-intent for (client protocol, rule 102). Nothing else is put back: a home takes no write to `vault`,
 * which stays at the backend (the home spec, rule 36), and a routine's scope is named only by its routine's own intents.
 */
export const BACK_ASKED_SCOPES = homeBackAskedScopes;
export type BackAskedScope = (typeof BACK_ASKED_SCOPES)[number];
const PUT_BACK_SCOPES: readonly string[] = Object.freeze([...SESSION_SCOPES, ...BACK_ASKED_SCOPES]);
/**
 * What is left to put back once the computer's store is gone, the move back's own (rule 996): each record as the store kept it, and each blob the
 * import couldn't write, with its scope and its package file's hash and size, that file staying at the backend until the blob is stored. Both are
 * the object's own (`OWN_TABLES` in package.ts): no package carries them and no import replaces them, and neither keeps an export from being made.
 */
const LEFT_RECORDS = "back_records";
const LEFT_BLOBS = "back_blobs";
/**
 * What a put-back set aside: a record or blob whose request alone the backend (or what stands in front of it) never takes, kept as it was so a
 * later build or a maintainer can put it back. The object's own (`OWN_TABLES` in package.ts), never dropped here, and not left to put back.
 */
export const SET_ASIDE_RECORDS = "back_records_aside";
export const SET_ASIDE_BLOBS = "back_blobs_aside";
/** The blobs an import couldn't write for want of an intent naming their scope or of an answer, by id: the object's own too, so the import keeps it. */
const IMPORT_WAITING = "back_files";
/**
 * Refusals of a put-back request itself, too large or not read as sent: a reply that isn't the API's JSON (a proxy's), the API's size or body
 * refusals. Another try of the same bytes gets the same answer, so a batch is split, and a lone record set aside.
 */
const REQUEST_CODES: readonly string[] = Object.freeze(["unreadable", "too_large", "invalid_request", "malformed"]);
/** Refusals of a put-back another try may get past: the backend's own failure or rate, an intent it wasn't told of yet, a head it hasn't stored yet. */
const RETRY_CODES: readonly string[] = Object.freeze(["rate_limited", "unknown_intent", "home_account"]);
/**
 * The relay's own tables and keys, which a Sylo back in the cloud has no use for (rule 995): the mailbox, a tail, and a call's endings the
 * computer never took, with their sealed words and the devices' stops (the home spec, rules 55 to 64). The calls desk's content-free rows of
 * calls the relay placed stay: they count toward the person's limits as a cloud Sylo's own rows do, open nothing, and an import replaces them
 * with the computer's own record of those calls.
 */
const RELAY_TABLES = ["relay_mailbox", "relay_tail", "relay_call_endings", "relay_call_envelopes", "relay_call_stops"] as const;
const RELAY_KEY_PREFIX = "relay.";
/** What a computer's store keeps (the home spec, rule 36), dropped once put back. */
export const HOME_STORE_TABLES = ["home_records", "home_changesets", "home_changes", "home_blobs", "home_blob_deletes"] as const;
/** The box's saved home a computer kept (the home spec, rules 54 and 69), carried in its package. */
const HOME_BOX_KEY = "home.box";
/**
 * The tables a Sylo back in the cloud keeps over an import, and the key prefixes: the relay's cancels, the ledger, the Sparks, and the HMACs of
 * the refresh tokens our clients issued the account (./issued.ts), which a later move home renews by.
 */
const KEPT_TABLES = ["cancel_records", "composio_deletions"] as const;
const KEPT_PREFIXES = ["account.", "sparks.", ISSUED_KEY_PREFIX] as const;
/** The codes of an import that the next older package may get past; any other is asked again later. */
const PASS_OVER: readonly string[] = Object.freeze([
  "truncated",
  "wrong_package",
  "wrong_account",
  "unknown_bundle_head",
  "not_home",
  "unknown_key",
  "wrong_key_role",
  "bad_signature",
]);
/**
 * The most records one put-back carries, and their envelopes' bytes together: rule 172 allows 4 MiB, but a request that size is about 5.6 MB of
 * base64url JSON, which a proxy in front of the API may refuse; 768 KiB of envelopes keeps each request near 1 MiB.
 */
const PUT_BACK_RECORDS = 100;
const PUT_BACK_BYTES = 786_432;

/** Where a Sylo back in the cloud stands. */
export interface BackRecord {
  /** The device the home statement left (b64u), when the relay knew it; the time the head was pinned. */
  readonly from?: string;
  readonly at: number;
  /** The cloud's copy stayed whole: nothing to import. */
  readonly whole: boolean;
  /**
   * When the copy the relay kept stood, from a move in that could make no tail (the home spec, rule 52): the Sylo unless a package made after
   * it is found. Taken, its time is `made`, with no `package`.
   */
  readonly kept?: number;
  readonly stage: "waiting" | "imported" | "done";
  /** The relay's leftovers are gone. */
  readonly cleared?: true;
  /** When the package it took was made, once imported, and that package's id (b64u of 16 bytes); both absent for a Sylo that starts with nothing. */
  readonly made?: number;
  readonly package?: string;
  /** The move's own package, by its id, as the relay was told of it (the home spec, rule 11); absent when it was told of none. */
  readonly move?: string;
  /** When the devices were asked for each scope's sub-intent in this hold, once each. */
  readonly asked?: Readonly<Partial<Record<BackAskedScope, number>>>;
  /** When a device declined each scope's ask (`intent_decline`): the hold waits for it no longer, and what is left of it goes back after. */
  readonly declined?: Readonly<Partial<Record<BackAskedScope, number>>>;
  /** When it let go of the hold and told devices. */
  readonly told?: number;
  /** When it first found nothing left to put back or set aside after that: devices are told for `BACK_TOLD_MS` from then. */
  readonly settled?: number;
  /** Its last step in the hold didn't reach the backend (or the backend refused it for now): it tries again by itself. */
  readonly retrying?: true;
  /**
   * A drop (change `home-drop-sends`): the id (b64u) of the head without the home that the computer's own leave didn't sign and that still lists it,
   * which the package the computer sends names as `move`; `awaits`, until when the hold waits for it, when the computer's tunnel was open at the head.
   */
  readonly drop?: string;
  readonly awaits?: number;
  /** The head before the drop's, which the drop's package must name as its `bundle`, when the relay could read it. */
  readonly dropBundle?: string;
  /** The drop's package was taken, in the hold or later. */
  readonly dropTaken?: true;
  /** It was taken after the hold, its records alone beside the Sylo that ran meanwhile (change `home_back_partial`): the word says so. */
  readonly partial?: true;
}

/** What a move back still holds after its hold: records and blobs left to put back, and those set aside. */
export interface BackCounts {
  readonly left: number;
  readonly aside: number;
}

/** What a put-back left, and the scopes of it a device can be asked for. */
interface Left {
  readonly count: number;
  readonly scopes: ReadonlySet<BackAskedScope>;
}

/**
 * A record left to put back, its envelope as the computer's store kept it; or, once sealed again above a move's deletion (`#resealed`), that
 * envelope, with the computer's own in `kept`, which is what is set aside if the backend refuses the new one too.
 */
type LeftRecord = { readonly scope: string; readonly kind: string; readonly id: string; readonly envelope: ArrayBuffer; readonly kept?: ArrayBuffer };

/**
 * One pass over the records left: what was taken, refused, set aside and sealed again, whether any batch was answered, a lone record refused
 * before that, and the addresses sealed again in it, each once.
 */
interface RecordsPass {
  taken: number;
  refused: number;
  aside: number;
  sent: number;
  answered: boolean;
  doubted?: { readonly row: LeftRecord; readonly code: string; readonly status: number } | undefined;
  readonly resealed: Set<string>;
}

/** A record the backend refused in an answered put-back: its code, and for a `version_conflict` the record's newest version (backend API rule 172). */
interface RecordRefusal {
  readonly code: string;
  readonly version?: number | undefined;
}

/** A blob left to put back: its id and scope, and its package file's hash and size. */
type LeftBlob = {
  readonly id: string;
  readonly scope: string;
  readonly size: number;
  readonly digest: ArrayBuffer;
};

/** What the move back needs of its object. */
export interface BackSides {
  readonly storage: DurableObjectStorage;
  readonly now: () => number;
  readonly log: Log;
  /** The live session, if any, and the backend it reaches. */
  readonly session: () => LiveIntent | undefined;
  readonly backend: () => SyloBackend | undefined;
  /** A live intent a device signed naming `scope`: for a scope a session doesn't name, a sub-intent. */
  readonly intentFor: (scope: BackAskedScope) => LiveIntent | undefined;
  /** Registers an intent with the backend before anything is asked under it (backend API rule 27): false when it wasn't. */
  readonly register: (intent: LiveIntent) => Promise<boolean>;
  /** Sends an `intent_request` to every client connection that may take it (client protocol, rule 102). */
  readonly broadcast: (frame: IntentRequestFrame) => void;
  /** Restarts the object once an import took its package, so nothing of the instance outlives the storage it replaced. */
  readonly restart: () => void;
  /** The home's manifest checked with no key (crypto objects rule 283's steps 1 to 6): its place among its signer's packages, and when it was made. */
  readonly checkManifest: (
    manifest: Uint8Array,
  ) =>
    | { readonly ok: true; readonly seq: number; readonly at: number; readonly move?: string; readonly bundle?: string }
    | { readonly ok: false; readonly code: string };
  /** Imports a package as the home's (`back`), with what the object keeps over it and where its files go. */
  readonly importPackage: (input: {
    readonly manifest: Uint8Array;
    readonly source: PackageSource;
    readonly keep: KeptOnImport;
    readonly files: FileSink;
  }) => Promise<ImportedPackage | PackageRefusal>;
  /** A package's file or box piece checked against its hash (crypto objects rule 286's `check_package_file`). */
  readonly checkPiece: (input: { readonly hash: Uint8Array; readonly size: number; readonly bytes: Uint8Array }) => boolean;
  /** The edge's store of box backups and this object's place in it, where the deployment has one. */
  readonly boxes?: { readonly bucket: R2Bucket; readonly prefix: string };
  /** Every routine waits on a device's deposit (client protocol, rule 116). */
  readonly needDeposits: () => void;
  /** Asks devices for a session, while none brings `core`. */
  readonly rekey: () => void;
  /** Closes every connection with 1001, so devices connect again to the Sylo as it now is. */
  readonly reconnect: () => void;
  /** Tells every connection that said `+home-back` the notice again, as what is left or set aside changed after the hold. */
  readonly retell?: () => void;
  /** Tells every connection that said `+home-back` and speaks `home_back_progress` the cloud's steps (`progress`), which changed in the hold. */
  readonly progressed?: () => void;
  /**
   * A record the computer kept sealed again at `version` in the core (`SyloKeys.resealRecord`): opened at its own address and version, only when it
   * opens authenticated, with keys a device's own intent naming its scope holds now, never a routine's or a task's release; its code otherwise.
   */
  readonly reseal?: (
    record: { readonly scope: string; readonly kind: string; readonly id: string; readonly envelope: Uint8Array },
    version: number,
  ) => { readonly ok: true; readonly envelope: Uint8Array } | { readonly ok: false; readonly code: string };
}

/** The box's saved home as a computer keeps it, from 1.10 with its pieces' hashes (the home spec, rule 69). */
interface HomeBox {
  readonly backup: string;
  readonly size: number;
  readonly files: number;
  readonly hashes?: readonly string[];
}

/** A package's blob id, read back: its package, and which of its blobs it is. */
const MANIFEST_ID = /^pkg-([A-Za-z0-9_-]{22})-m$/;

export class CloudBack {
  readonly #sides: BackSides;
  #running: boolean = false;
  /** When this instance last moved what was set aside back to be put back (`#asideAgain`). */
  #asideAt: number | undefined;
  /** This instance's open asks for a scope's sub-intent, by scope: closed once an intent naming the scope is held, or as the hold ends. */
  readonly #asks = new Map<BackAskedScope, string>();
  /** The cloud's steps as this instance last told them in the hold, and when (`#progressed`). */
  #told: { readonly frame: string; readonly steps: string; readonly at: number } | undefined;
  /** When this instance last listed the packages for a drop's: in the hold while it waits, and after it (`lookLate`). */
  #dropLookedAt: number | undefined;

  constructor(sides: BackSides) {
    this.#sides = sides;
  }

  /**
   * The relay pinned a head without the home (rule 961): the back record, written before the object starts again as a cloud Sylo. `whole`
   * when the computer never took the tail, so the cloud's copy is the Sylo; `move`, the move's own package the relay was told of; `kept`, when
   * the copy stood that a move in which made no tail left the relay holding.
   */
  static left(
    kv: SyncKvStorage,
    input: {
      readonly from?: string;
      readonly whole: boolean;
      readonly at: number;
      readonly move?: string;
      readonly kept?: number;
      readonly drop?: { readonly head: string; readonly online: boolean; readonly bundle?: string };
    },
  ): void {
    // A drop's package is the computer's only when no package of its own leave was told: the leave's then is the move's.
    const drop = input.drop === undefined || input.move !== undefined || input.whole ? undefined : input.drop;
    const told = {
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.move === undefined ? {} : { move: input.move }),
      ...(input.kept === undefined || input.whole ? {} : { kept: input.kept }),
      ...(drop === undefined
        ? {}
        : { drop: drop.head, ...(drop.online ? { awaits: input.at + DROP_WAIT_MS } : {}), ...(drop.bundle === undefined ? {} : { dropBundle: drop.bundle }) }),
    };
    kv.put(BACK_KEY, { ...told, at: input.at, whole: input.whole, stage: "waiting" } satisfies BackRecord);
  }

  record(): BackRecord | undefined {
    return this.#sides.storage.kv.get<BackRecord>(BACK_KEY);
  }

  /** Whether the object holds still for the move back (rule 995): from the head until the put-back is done. */
  holding(): boolean {
    const record = this.record();
    return record !== undefined && record.stage !== "done";
  }

  /** Whether something a move back took is still left or set aside, after the hold or with its record gone: a later session's step puts it back. */
  pending(): boolean {
    return [LEFT_RECORDS, LEFT_BLOBS, SET_ASIDE_RECORDS, SET_ASIDE_BLOBS].some((table) => hasTable(this.#sides.storage, table));
  }

  /** Whether a drop's package may still come after the hold (change `home-drop-sends`): for `DROP_LATE_MS` from the head, until it is taken. */
  expectsLate(): boolean {
    const record = this.record();
    return record?.stage === "done" && record.drop !== undefined && record.dropTaken !== true && this.#sides.now() - record.at < DROP_LATE_MS;
  }

  /** How many records and blobs are left to put back, and how many were set aside. */
  counts(): BackCounts {
    const { storage } = this.#sides;
    const rows = (tables: readonly string[]) =>
      tables
        .filter((table) => hasTable(storage, table))
        .reduce((sum, table) => sum + Number(storage.sql.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`).one().count), 0);
    return { left: rows([LEFT_RECORDS, LEFT_BLOBS]), aside: rows([SET_ASIDE_RECORDS, SET_ASIDE_BLOBS]) };
  }

  /** Whether a move to a computer must wait (rule 958's `putting_back`): while the hold lasts or anything is left or aside, which no package carries. */
  unsettled(): boolean {
    if (this.holding()) {
      return true;
    }
    const counts = this.counts();
    return counts.left > 0 || counts.aside > 0;
  }

  /**
   * At the object's start: once the import is taken, the computer's store goes and what is left of it to put back is the move back's own, so no
   * home store outlives the import's restart and none keeps a later export from being made (`exportPackage`), one an earlier version left
   * past the hold included. Only a move back's: nothing else in the cloud holds a home's store.
   */
  heal(): void {
    const stage = this.record()?.stage;
    if (stage === "imported" || stage === "done") {
      this.#takeOver();
    }
  }

  /** The open asks, for the sync of a connection of `minor` (rule 39), held to the minors they are sent at, as `workspace`'s is (rule 102). */
  syncFrames(minor: number): IntentRequestFrame[] {
    return [...this.#asks]
      .map(([scope, requestId]): IntentRequestFrame => ({ type: "intent_request", requestId, state: "open", scope, reason: "use" }))
      .filter((frame) => frameMinor(frame) <= minor);
  }

  /**
   * What devices that said `+home-back` are told in their sync (rule 997), while anything is left or aside and seven days after. A reader that
   * doesn't count (`uncounted`: an older desktop deletes its copy on any word) hears it only once the move's own package came back whole.
   */
  notice(reader: "counted" | "uncounted"): HomeBackFrame | undefined {
    const record = this.record();
    if (record?.stage !== "done" || record.told === undefined || record.whole) {
      return undefined;
    }
    const counts = this.counts();
    const settled = counts.left === 0 && counts.aside === 0;
    if (settled && this.#sides.now() - (record.settled ?? record.told) >= BACK_TOLD_MS) {
      // A drop whose package may still come keeps the record that names it, and tells nothing until it comes.
      if (!this.expectsLate()) {
        this.#sides.storage.kv.delete(BACK_KEY);
      }
      return undefined;
    }
    if (reader === "uncounted" && !wholeForAnOlderWindow(record, settled)) {
      return undefined;
    }
    return { type: "home_back", ...(record.made === undefined ? {} : { from: record.made }), at: record.told, ...namedPackage(record), ...counts };
  }

  /**
   * The cloud's steps of the move back for devices that said `+home-back` and speak `home_back_progress` (rule 997): importing, putting back with
   * what is left, set aside and asked for, and done, for as long as `notice` tells. None for a cloud whose copy stayed whole, which brings nothing back.
   * Stages and counts only: which package it took is said as the move's own, another, or none.
   */
  progress(): HomeBackProgressFrame | undefined {
    const record = this.record();
    if (record === undefined || record.whole) {
      return undefined;
    }
    const retrying = record.retrying === true ? { retrying: true as const } : {};
    if (record.stage === "waiting") {
      return { type: "home_back_progress", stage: "importing", at: record.at, ...retrying };
    }
    const counts = this.counts();
    const taken = takenOf(record);
    if (record.stage === "imported") {
      const asked = BACK_ASKED_SCOPES.filter((scope) => this.#asks.has(scope));
      return {
        type: "home_back_progress",
        stage: "putting_back",
        at: record.at,
        taken,
        left: counts.left,
        aside: counts.aside,
        ...(asked.length === 0 ? {} : { asked }),
        ...retrying,
      };
    }
    const settled = counts.left === 0 && counts.aside === 0;
    if (record.told === undefined || (settled && this.#sides.now() - (record.settled ?? record.told) >= BACK_TOLD_MS)) {
      return undefined;
    }
    return { type: "home_back_progress", stage: "done", at: record.at, taken, left: counts.left, aside: counts.aside };
  }

  /**
   * Tells devices the cloud's steps when they changed in the hold: at once for a new stage, ask or retry, at most once a `PROGRESS_EVERY_MS` for
   * counts alone, unless `now` (a pass's end).
   */
  #progressed(now = false): void {
    const frame = this.progress();
    if (frame === undefined || this.#sides.progressed === undefined) {
      return;
    }
    const text = JSON.stringify(frame);
    const { left: _left, aside: _aside, ...steps } = frame;
    const stepsText = JSON.stringify(steps);
    const at = this.#sides.now();
    const told = this.#told;
    if (told?.frame === text || (!now && told?.steps === stepsText && at - told.at < PROGRESS_EVERY_MS)) {
      return;
    }
    if (told?.steps !== stepsText) {
      this.#sides.log("home.back", {
        step: "steps",
        stage: frame.stage,
        ...(frame.taken === undefined ? {} : { taken: frame.taken }),
        asked: frame.asked?.length ?? 0,
        retrying: frame.retrying === true ? 1 : 0,
      });
    }
    this.#told = { frame: text, steps: stepsText, at };
    this.#sides.progressed();
  }

  /** Notes whether the hold's last step reached the backend, and tells devices when that changed. */
  #retrying(retrying: boolean): void {
    const record = this.record();
    if (record === undefined || (record.retrying === true) === retrying) {
      return;
    }
    const { retrying: _, ...rest } = record;
    this.#put(retrying ? { ...rest, retrying: true } : rest);
    this.#progressed(true);
  }

  /** One step of the move back, at the alarm or when a session came; one at a time. */
  async step(): Promise<void> {
    if (this.#running) {
      return;
    }
    this.#running = true;
    try {
      await this.#step();
    } finally {
      this.#running = false;
    }
  }

  async #step(): Promise<void> {
    const record = this.record();
    if (record === undefined || record.stage === "done") {
      // After the hold, or with its record gone after seven days: what is left goes back as intents naming its scopes come, and what was set
      // aside is tried again; devices hear what is still left or aside once it changed.
      const before = this.counts();
      await this.#putBack(false);
      const after = this.counts();
      this.#settle();
      if (after.left !== before.left || after.aside !== before.aside) {
        this.#sides.retell?.();
      }
      return;
    }
    if (record.cleared !== true) {
      this.#clearRelay();
      this.#put({ ...record, cleared: true });
      return this.#step();
    }
    const session = this.#sides.session();
    const backend = this.#sides.backend();
    if (session === undefined || backend === undefined || !session.scopes.some((pair) => pair.scope === "core")) {
      this.#sides.rekey();
      return;
    }
    // The backend answers nothing under an intent it wasn't told of (backend API rule 27); the session's own frame registers it beside this step.
    if (!(await this.#sides.register(session))) {
      this.#retrying(true);
      return;
    }
    if (record.whole) {
      // The head that named the home deleted every deposit with it (backend API rule 163), though nothing moved: each routine waits on a new one.
      this.#sides.needDeposits();
      this.#finish({ ...record, stage: "done" });
      return;
    }
    if (record.stage === "waiting") {
      await this.#import(record, session, backend);
      return;
    }
    await this.#resync(record, session, backend);
  }

  #put(record: BackRecord): void {
    this.#sides.storage.kv.put(BACK_KEY, record);
  }

  /** The relay's mailbox, tail and records go (rule 995): devices keep what they held for the computer and send it here. */
  #clearRelay(): void {
    const { storage } = this.#sides;
    for (const table of RELAY_TABLES) {
      storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
    }
    let keys = 0;
    for (const [key] of storage.kv.list({ prefix: RELAY_KEY_PREFIX })) {
      storage.kv.delete(key);
      keys += 1;
    }
    this.#sides.log("home.back", { step: "relay_cleared", tables: RELAY_TABLES.length, keys });
  }

  /** Every package blob the backend holds for the account, a page at a time (rule 171); undefined when it can't be read now. */
  async #packages(session: LiveIntent, backend: SyloBackend): Promise<string[] | undefined> {
    const ids: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10_000; page += 1) {
      const answer = await backend.listPackages(session, after);
      if (!answer.ok) {
        this.#sides.log("home.back", { step: "list_refused", code: answer.code });
        return undefined;
      }
      ids.push(...answer.body.stored.map((stored) => stored.id));
      if (answer.body.next === undefined) {
        return ids;
      }
      after = answer.body.next;
    }
    return ids;
  }

  /**
   * Rule 995: the complete packages' manifests the core takes as the home's, newest by `seq` first, each imported in turn until one is; a
   * refusal for good passes over to the next, one the backend can't answer now waits for the next step.
   */
  async #import(record: BackRecord, session: LiveIntent, backend: SyloBackend): Promise<void> {
    const awaiting = this.#awaiting(record);
    if (awaiting === "later") {
      return;
    }
    const ids = await this.#packages(session, backend);
    const manifests = ids === undefined ? undefined : await this.#manifests(ids, session, backend);
    if (manifests === undefined) {
      this.#retrying(true);
      return;
    }
    const dropped = record.drop === undefined ? undefined : manifests.find((manifest) => isDropPackage(record, manifest));
    if (awaiting === "now" && dropped === undefined) {
      this.#awaited(manifests.length);
      return;
    }
    const source = this.#source(session, backend);
    const sql = this.#sides.storage.sql;
    const files = this.#files(session, backend);
    const kept = record.kept;
    for (const [passed, manifest] of this.#ordered(manifests, kept, dropped).entries()) {
      sql.exec("CREATE TABLE IF NOT EXISTS back_files (id TEXT PRIMARY KEY)");
      sql.exec(`DELETE FROM ${IMPORT_WAITING}`);
      const imported = await this.#sides.importPackage({ manifest: manifest.bytes, source, keep: this.#kept(), files });
      if (imported.ok) {
        // `passed`: the newer packages refused for good before this one (0 when it took the newest), which the computer's own leave then won't match.
        this.#sides.log("home.back", { step: "imported", parts: imported.parts, files: imported.files, packages: manifests.length, passed });
        return this.#took(record, manifest.id, imported.at, manifest === dropped);
      }
      this.#sides.log("home.back", { step: "import_refused", code: imported.code });
      if (!PASS_OVER.includes(imported.code)) {
        this.#retrying(true);
        return;
      }
    }
    sql.exec(`DROP TABLE IF EXISTS ${IMPORT_WAITING}`);
    // Nothing newer to take: the copy the relay kept is the Sylo, as it was when it stood, or with none it starts with nothing; it says which (rule 997).
    this.#sides.log("home.back", { step: kept === undefined ? "nothing" : "kept", packages: manifests.length });
    const { retrying: _, ...rest } = record;
    this.#put({ ...rest, stage: "imported", ...(kept === undefined ? {} : { made: kept }) });
    this.#progressed(true);
    return this.#resync(this.record() ?? record, session, backend);
  }

  /**
   * The package of manifest blob `id` was imported, made at `made`; the drop's own is the move's own, as a leave's is (rule 997's `taken` `move`).
   * What the instance holds is of the storage the import replaced: the object starts again on what it took, and goes on from there.
   */
  #took(record: BackRecord, id: string, made: number, isDrop: boolean): void {
    const { retrying: _, ...rest } = record;
    // The package's id, as its manifest's blob id names it (`MANIFEST_ID`: `pkg-`, 22 characters, `-m`).
    const pkg = id.slice(4, 26);
    this.#put({ ...rest, stage: "imported", made, package: pkg, ...(isDrop ? { move: pkg, dropTaken: true as const } : {}) });
    this.#sides.restart();
  }

  /**
   * The packages to try, in turn: a copy the relay kept from a move in that made no tail is newer than any package made before it, which would
   * replace it with less; and the drop's own package first, the computer's whole copy, made after the head.
   */
  #ordered<Manifest extends { readonly at: number }>(manifests: readonly Manifest[], kept: number | undefined, dropped: Manifest | undefined): Manifest[] {
    const newer = kept === undefined ? [...manifests] : manifests.filter((manifest) => manifest.at > kept);
    if (newer.length < manifests.length) {
      this.#sides.log("home.back", { step: "older_than_kept", packages: manifests.length - newer.length });
    }
    return dropped === undefined ? newer : [dropped, ...newer.filter((manifest) => manifest !== dropped)];
  }

  /**
   * Whether the hold waits for a drop's package (change `home-drop-sends`): `now` to look for it, `later` while the last look was within
   * `DROP_LOOK_MS`, `no` with no drop of a computer that was online, or past the wait.
   */
  #awaiting(record: BackRecord): "now" | "later" | "no" {
    const now = this.#sides.now();
    if (record.drop === undefined || record.awaits === undefined || now >= record.awaits) {
      return "no";
    }
    return this.#dropLookedAt !== undefined && now - this.#dropLookedAt < DROP_LOOK_MS ? "later" : "now";
  }

  /** The computer the drop left was online: its package comes, and nothing else is taken over it until the wait ends. Said once an instance. */
  #awaited(packages: number): void {
    if (this.#dropLookedAt === undefined) {
      this.#sides.log("home.back", { step: "awaiting", packages });
    }
    this.#dropLookedAt = this.#sides.now();
  }

  /** Where an import of the home's package reads its blobs: the backend, under the session. */
  #source(session: LiveIntent, backend: SyloBackend): PackageSource {
    return {
      get: async (id) => {
        const got = await backend.getBlob(session, id);
        if (got.ok) {
          return got.body;
        }
        if (got.code === "blob_not_found") {
          return undefined;
        }
        throw new Error(`get_blob refused: ${got.code}`);
      },
    };
  }

  /** Where an import puts the package's files: back at the backend as the scopes' blobs they are (rule 996). */
  #files(session: LiveIntent, backend: SyloBackend): FileSink {
    const sql = this.#sides.storage.sql;
    return {
      put: async (id, bytes) => {
        const put = await backend.putBackBlob(session, id, bytes);
        if (put.ok) {
          return;
        }
        if (HELD_NEWER.includes(put.code)) {
          // The backend holds it already: nothing of the computer's is lost (rule 996).
          this.#sides.log("home.back", { step: "blob_refused", code: put.code });
          return;
        }
        // Not now, a scope the session doesn't name, or refused: it goes back from the package's file later, or aside, never dropped.
        sql.exec(`INSERT OR IGNORE INTO ${IMPORT_WAITING} (id) VALUES (?)`, id);
      },
      remove: () => Promise.resolve(),
    };
  }

  /**
   * After the hold, the package a computer a drop left sends later (change `home-drop-sends`): taken in without replacing this storage, its home
   * store alone made what is left to put back, so what this Sylo wrote since the head stays and the backend keeps the newer of each. At most once a
   * `DROP_LATE_EVERY_MS` in an instance, and never beside a step.
   */
  async lookLate(): Promise<void> {
    const now = this.#sides.now();
    if (this.#running || !this.expectsLate() || (this.#dropLookedAt !== undefined && now - this.#dropLookedAt < DROP_LATE_EVERY_MS)) {
      return;
    }
    this.#running = true;
    try {
      this.#dropLookedAt = now;
      await this.#late();
    } finally {
      this.#running = false;
    }
  }

  async #late(): Promise<void> {
    const record = this.record();
    const session = this.#sides.session();
    const backend = this.#sides.backend();
    if (record?.drop === undefined || session === undefined || backend === undefined || !session.scopes.some((pair) => pair.scope === "core")) {
      return;
    }
    if (!(await this.#sides.register(session))) {
      return;
    }
    const ids = await this.#packages(session, backend);
    const manifests = ids === undefined ? undefined : await this.#manifests(ids, session, backend);
    const dropped = manifests?.find((manifest) => isDropPackage(record, manifest));
    if (ids === undefined || dropped === undefined) {
      return;
    }
    const sql = this.#sides.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS back_files (id TEXT PRIMARY KEY)");
    sql.exec(`DELETE FROM ${IMPORT_WAITING}`);
    const imported = await this.#sides.importPackage({
      manifest: dropped.bytes,
      source: this.#source(session, backend),
      keep: { only: HOME_STORE_TABLES },
      files: this.#files(session, backend),
    });
    if (!imported.ok) {
      sql.exec(`DROP TABLE IF EXISTS ${IMPORT_WAITING}`);
      this.#sides.log("home.back", { step: "late_refused", code: imported.code });
      return;
    }
    const pkg = dropped.id.slice(4, 26);
    this.#takeOver();
    // Its parts, manifest and list go, and every file but those of blobs still waiting, as after a hold (rule 996).
    const waiting = this.#waitingFiles();
    let deleted = 0;
    for (const id of deletable(ids, waiting)) {
      const answer = await backend.deleteBlob(session, id, encodeBase64url(crypto.getRandomValues(new Uint8Array(16))));
      deleted += answer.ok ? 1 : 0;
    }
    const { settled: _, ...rest } = record;
    this.#put({ ...rest, made: imported.at, package: pkg, move: pkg, dropTaken: true, partial: true });
    this.#sides.log("home.back", { step: "late_taken", parts: imported.parts, files: imported.files, packages: deleted, left: this.counts().left });
    await this.#putBack(false);
    this.#settle();
    this.#sides.retell?.();
  }

  /**
   * The manifests among `ids` the core takes as the home's, newest by `seq` first; undefined while one can't be read now, which may be the move's own.
   * One refused for good (`MANIFEST_GONE`) is passed over: the computer then keeps its copy, as the package taken isn't its leave's.
   */
  async #manifests(ids: readonly string[], session: LiveIntent, backend: SyloBackend): Promise<ListedManifest[] | undefined> {
    const manifests: ListedManifest[] = [];
    for (const id of ids.filter((each) => MANIFEST_ID.test(each))) {
      const got = await backend.getBlob(session, id);
      if (!got.ok && !MANIFEST_GONE.includes(got.code)) {
        this.#sides.log("home.back", { step: "manifest_unread", code: got.code });
        return undefined;
      }
      if (!got.ok) {
        this.#sides.log("home.back", { step: "manifest_passed", code: got.code });
      }
      const checked = got.ok ? this.#sides.checkManifest(got.body) : undefined;
      if (got.ok && checked?.ok === true) {
        manifests.push(listed(id, got.body, checked));
      }
    }
    return manifests.sort((a, b) => b.seq - a.seq);
  }

  /**
   * What the object keeps over an import: the move back's record, the ids judged codes while held back, the relay's cancels, the ledger, the
   * Sparks and the Composio user.
   */
  #kept(): KeptOnImport {
    // The ids of code-shaped messages judged while held back stay (`HELD_IDS_KEY`): the package was made before, the window it brings cannot know them.
    const kv = [BACK_KEY, COMPOSIO_USER_KEY, HELD_IDS_KEY];
    for (const prefix of KEPT_PREFIXES) {
      for (const [key] of this.#sides.storage.kv.list({ prefix })) {
        kv.push(key);
      }
    }
    return { tables: [...KEPT_TABLES], kv };
  }

  /**
   * Rule 996, after the import's restart: what is left put back, each scope a session doesn't name asked for once, the box written to the edge's
   * store, the packages deleted, the routines waiting on deposits; then the hold ends.
   */
  async #resync(record: BackRecord, session: LiveIntent, backend: SyloBackend): Promise<void> {
    this.#takeOver();
    const left = await this.#putBack(true);
    this.#retrying(left === undefined);
    if (left === undefined || this.#waitsForAsks(left.scopes)) {
      this.#progressed(true);
      return;
    }
    await this.#box(session, backend);
    const ids = await this.#packages(session, backend);
    if (ids === undefined) {
      this.#retrying(true);
      return;
    }
    // A file whose blob still waits for an intent naming its scope stays, for the put-back after the hold.
    const waiting = this.#waitingFiles();
    let deleted = 0;
    for (const id of deletable(ids, waiting)) {
      const answer = await backend.deleteBlob(session, id, encodeBase64url(crypto.getRandomValues(new Uint8Array(16))));
      deleted += answer.ok ? 1 : 0;
    }
    this.#sides.needDeposits();
    if (left.count === 0) {
      this.#dropLeft();
    }
    this.#closeAsks();
    this.#sides.log("home.back", { step: "done", packages: deleted, left: left.count, aside: this.counts().aside });
    this.#finish({ ...(this.record() ?? record), stage: "done" });
  }

  #finish(record: BackRecord): void {
    const { retrying: _, ...rest } = record;
    this.#put({ ...rest, told: this.#sides.now() });
    this.#settle();
    this.#sides.reconnect();
  }

  /** Notes when nothing is left or set aside any more, once after the hold: the notice runs seven days from then. */
  #settle(): void {
    const record = this.record();
    if (record?.stage !== "done" || record.settled !== undefined) {
      return;
    }
    const counts = this.counts();
    if (counts.left === 0 && counts.aside === 0) {
      this.#put({ ...record, settled: this.#sides.now() });
    }
  }

  /** After the hold, what was set aside goes back to be put back, at most once an `ASIDE_AGAIN_MS` in an instance; refused again, it goes aside again. */
  #asideAgain(): void {
    const { storage } = this.#sides;
    const now = this.#sides.now();
    const tables = [SET_ASIDE_RECORDS, SET_ASIDE_BLOBS].filter((table) => hasTable(storage, table));
    if (tables.length === 0 || (this.#asideAt !== undefined && now - this.#asideAt < ASIDE_AGAIN_MS)) {
      return;
    }
    this.#asideAt = now;
    const { aside } = this.counts();
    storage.transactionSync(() => {
      makeLeftTables(storage);
      if (tables.includes(SET_ASIDE_RECORDS)) {
        storage.sql.exec(`INSERT OR IGNORE INTO ${LEFT_RECORDS} (scope, kind, id, envelope) SELECT scope, kind, id, envelope FROM ${SET_ASIDE_RECORDS}`);
      }
      if (tables.includes(SET_ASIDE_BLOBS)) {
        storage.sql.exec(`INSERT OR IGNORE INTO ${LEFT_BLOBS} (id, scope, size, digest) SELECT id, scope, size, digest FROM ${SET_ASIDE_BLOBS}`);
      }
      for (const table of tables) {
        storage.sql.exec(`DROP TABLE ${table}`);
      }
    });
    this.#sides.log("home.back", { step: "aside_again", rows: aside });
  }

  /**
   * The computer's store, once the import is taken: what it held and isn't back yet becomes the move back's own (`LEFT_RECORDS`, `LEFT_BLOBS`), each
   * record that is live in a scope put back, and each blob the import couldn't write; then the store goes, whatever is left of it. A store an
   * earlier version kept past the hold goes the same way: of its blobs, those the import tried are gone with their package files.
   */
  #takeOver(): void {
    const { storage } = this.#sides;
    const held = new Set(
      storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => row.name),
    );
    if (![...HOME_STORE_TABLES, IMPORT_WAITING].some((table) => held.has(table))) {
      return;
    }
    const scopes = PUT_BACK_SCOPES.map(() => "?").join(", ");
    storage.transactionSync(() => {
      makeLeftTables(storage);
      if (held.has("home_records")) {
        storage.sql.exec(
          `INSERT OR REPLACE INTO ${LEFT_RECORDS} (scope, kind, id, envelope) SELECT scope, kind, id, envelope FROM home_records WHERE envelope IS NOT NULL AND scope IN (${scopes})`,
          ...PUT_BACK_SCOPES,
        );
      }
      if (held.has("home_blobs") && held.has(IMPORT_WAITING)) {
        storage.sql.exec(
          `INSERT OR REPLACE INTO ${LEFT_BLOBS} (id, scope, size, digest) SELECT h.id, h.scope, h.size, h.digest FROM ${IMPORT_WAITING} w JOIN home_blobs h ON h.id = w.id WHERE h.deleted_idem IS NULL AND h.scope IN (${scopes})`,
          ...PUT_BACK_SCOPES,
        );
      }
      for (const table of [...HOME_STORE_TABLES, IMPORT_WAITING]) {
        storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
      }
    });
    const left = this.#left();
    this.#sides.log("home.back", { step: "store_taken", left: left.count });
    if (left.count === 0) {
      this.#dropLeft();
    }
  }

  /**
   * Puts back what is left (rule 996), each scope under an intent naming it: the session's for `core` and `conversation`, a device's sub-intent for
   * the others, registered first. Each record or blob taken or refused for good leaves. Answers what is left, or undefined when the backend can't
   * be asked now. `holding` false is a later session's try, after the hold let go: a blob then put back has its package file deleted at once, and
   * once nothing is left the move back's tables go.
   */
  async #putBack(holding: boolean): Promise<Left | undefined> {
    if (!holding) {
      this.#asideAgain();
    }
    if (!hasTable(this.#sides.storage, LEFT_RECORDS) && !hasTable(this.#sides.storage, LEFT_BLOBS)) {
      return { count: 0, scopes: new Set() };
    }
    const session = this.#sides.session();
    const backend = this.#sides.backend();
    if (session === undefined || backend === undefined || !(await this.#sides.register(session))) {
      return holding ? undefined : this.#left();
    }
    const intents = new Map<string, LiveIntent | undefined>();
    const intentFor = async (scope: string): Promise<LiveIntent | undefined> => {
      if (!intents.has(scope)) {
        intents.set(scope, await this.#intentFor(scope, session));
      }
      return intents.get(scope);
    };
    if (!(await this.#putBackRecords(backend, intentFor)) || !(await this.#putBackBlobs(session, backend, intentFor, holding))) {
      return undefined;
    }
    const left = this.#left();
    if (!holding && left.count === 0) {
      this.#dropLeft();
    }
    return left;
  }

  /** The intent `scope` goes back under, registered: the session for the scopes it names, else a device's sub-intent naming it, its ask then closed. */
  async #intentFor(scope: string, session: LiveIntent): Promise<LiveIntent | undefined> {
    if (SESSION_SCOPES.includes(scope)) {
      return session;
    }
    const asked = BACK_ASKED_SCOPES.find((each) => each === scope);
    const intent = asked === undefined ? undefined : this.#sides.intentFor(asked);
    if (asked === undefined || intent === undefined || !(await this.#sides.register(intent))) {
      return undefined;
    }
    this.#close(asked);
    return intent;
  }

  /**
   * The records left, in put-backs of each scope under its intent (backend API rule 172); false when the backend can't be asked now. A batch
   * refused for its request (`REQUEST_CODES`) is split in half at once, down to one record, which is then set aside; each row leaves only on an
   * answer. A lone record refused with a 5xx before anything was answered in this pass may be an outage: it waits, and a second such refusal
   * ends the pass; once a later batch is taken, it is set aside.
   */
  async #putBackRecords(backend: SyloBackend, intentFor: (scope: string) => Promise<LiveIntent | undefined>): Promise<boolean> {
    const rows = this.#sides.storage.sql.exec<LeftRecord>(`SELECT scope, kind, id, envelope FROM ${LEFT_RECORDS} ORDER BY scope, kind, id`).toArray();
    const pass: RecordsPass = { taken: 0, refused: 0, aside: 0, sent: 0, answered: false, resealed: new Set() };
    for (const [scope, ofScope] of byScope(rows)) {
      const intent = await intentFor(scope);
      if (intent !== undefined && !(await this.#putBackScope(backend, intent, scope, ofScope, pass))) {
        return false;
      }
    }
    if (pass.sent > 0 || pass.aside > 0) {
      const resealed = pass.resealed.size === 0 ? {} : { resealed: pass.resealed.size };
      this.#sides.log("home.back", { step: "records", taken: pass.taken, refused: pass.refused, aside: pass.aside, ...resealed });
    }
    // A lone record refused while nothing else was answered: no telling it from an outage, so it stays left for the next try.
    return pass.doubted === undefined;
  }

  /** One scope's records left, in batches split as they are refused for their request; false when the pass ends. */
  async #putBackScope(backend: SyloBackend, intent: LiveIntent, scope: string, ofScope: readonly LeftRecord[], pass: RecordsPass): Promise<boolean> {
    const queue = batches(ofScope);
    for (let batch = queue.shift(); batch !== undefined; batch = queue.shift()) {
      const records = batch.map((each) => ({ scope: each.scope, kind: each.kind, id: each.id, envelope: encodeBase64url(new Uint8Array(each.envelope)) }));
      const body = new TextEncoder().encode(JSON.stringify({ records }));
      const answer = await backend.putBackRecords(intent, body);
      if (!answer.ok) {
        this.#sides.log("home.back", { step: "records_refused", code: answer.code, status: answer.status, scope, records: batch.length, bytes: body.length });
        const split = this.#refusedBatch(batch, answer, pass);
        if (split === undefined) {
          return false;
        }
        queue.unshift(...split);
        continue;
      }
      queue.unshift(...batches(this.#answeredBatch(batch, answer.body, scope, pass)));
      if (pass.doubted !== undefined) {
        this.#setAsideRecord(pass.doubted.row, pass.doubted.code, pass.doubted.status, pass);
        pass.doubted = undefined;
      }
      this.#progressed();
    }
    return true;
  }

  /**
   * An answered put-back: each record taken leaves; one refused by the backend's own code is set aside with it, unless the backend holds the newer
   * one (`HELD_NEWER`), which leaves like a taken one, or it is the computer's newer content below a move's deletion, answered with the records
   * sealed again above it (`#resealed`), to send at once.
   */
  #answeredBatch(
    batch: readonly LeftRecord[],
    answer: { readonly taken: number; readonly refused: readonly ({ readonly index: number } & RecordRefusal)[] },
    scope: string,
    pass: RecordsPass,
  ): LeftRecord[] {
    const { storage } = this.#sides;
    pass.answered = true;
    pass.taken += answer.taken;
    pass.sent += batch.length;
    for (const [code, refusedCount] of countByCode(answer.refused)) {
      this.#sides.log("home.back", { step: "record_refused", code, scope, records: refusedCount });
    }
    const kept = new Map(answer.refused.filter((each) => !HELD_NEWER.includes(each.code)).map((each) => [each.index, each]));
    pass.refused += answer.refused.length - kept.size;
    const again: LeftRecord[] = [];
    for (const [index, row] of batch.entries()) {
      const refusal = kept.get(index);
      const resealed = refusal === undefined ? undefined : this.#resealed(row, refusal, pass);
      if (refusal === undefined) {
        storage.sql.exec(`DELETE FROM ${LEFT_RECORDS} WHERE scope = ? AND kind = ? AND id = ?`, row.scope, row.kind, row.id);
      } else if (resealed !== undefined) {
        again.push(resealed);
      } else {
        this.#setAsideRecord(row, refusal.code, 200, pass);
      }
    }
    return again;
  }

  /** What follows a refused batch: its halves to send at once, nothing more (a lone record set aside or doubted), or undefined to end the pass. */
  #refusedBatch(batch: readonly LeftRecord[], answer: { readonly status: number; readonly code: string }, pass: RecordsPass): LeftRecord[][] | undefined {
    const outage = answer.status === 0 || answer.status >= 500;
    if (!REQUEST_CODES.includes(answer.code) && !retryable(answer)) {
      // Refused for good by the backend's own code: another try gets the same, so each record is set aside, as one refused in an answered batch is.
      for (const row of batch) {
        this.#setAsideRecord(row, answer.code, answer.status, pass);
      }
      return [];
    }
    if (!REQUEST_CODES.includes(answer.code) || (outage && pass.doubted !== undefined && !pass.answered)) {
      return undefined;
    }
    const [lone] = batch;
    if (batch.length > 1 || lone === undefined) {
      const half = Math.ceil(batch.length / 2);
      return [batch.slice(0, half), batch.slice(half)];
    }
    if (outage && !pass.answered) {
      pass.doubted = { row: lone, code: answer.code, status: answer.status };
    } else {
      this.#setAsideRecord(lone, answer.code, answer.status, pass);
    }
    return [];
  }

  /**
   * A record refused `version_conflict` with the version of the move's deletion it is below (backend API rule 172), which no ordinary write leaves:
   * the computer's newest content under a version the backend had used, sealed again at the version after that deletion, to send at once. Once
   * an address in a pass; undefined for any other refusal, or when it can't be sealed again now, so it is set aside as it was.
   */
  #resealed(row: LeftRecord, refusal: RecordRefusal, pass: RecordsPass): LeftRecord | undefined {
    const address = `${row.scope}/${row.kind}/${row.id}`;
    const reseal = this.#sides.reseal;
    if (refusal.code !== "version_conflict" || refusal.version === undefined || reseal === undefined || pass.resealed.has(address)) {
      return undefined;
    }
    const kept = row.kept ?? row.envelope;
    const version = refusal.version + 1;
    const sealed = Number.isSafeInteger(version) ? sealedAgain(reseal, row, kept, version) : { ok: false as const, code: "wrong_context" };
    if (!sealed.ok) {
      this.#sides.log("home.back", { step: "reseal_refused", code: sealed.code, scope: row.scope });
      return undefined;
    }
    pass.resealed.add(address);
    this.#sides.log("home.back", { step: "record_resealed", scope: row.scope });
    return { scope: row.scope, kind: row.kind, id: row.id, envelope: sealed.envelope.slice().buffer, kept };
  }

  /** A record no put-back takes alone, moved out of what is left into its own table, kept as the computer kept it; counts and size only are logged. */
  #setAsideRecord(row: LeftRecord, code: string, status: number, pass: RecordsPass): void {
    const { storage } = this.#sides;
    const envelope = row.kept ?? row.envelope;
    storage.transactionSync(() => {
      storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS back_records_aside (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (scope, kind, id))",
      );
      storage.sql.exec(
        `INSERT OR REPLACE INTO ${SET_ASIDE_RECORDS} (scope, kind, id, envelope, code, at) VALUES (?, ?, ?, ?, ?, ?)`,
        row.scope,
        row.kind,
        row.id,
        envelope,
        code,
        this.#sides.now(),
      );
      storage.sql.exec(`DELETE FROM ${LEFT_RECORDS} WHERE scope = ? AND kind = ? AND id = ?`, row.scope, row.kind, row.id);
    });
    pass.aside += 1;
    pass.refused += 1;
    this.#sides.log("home.back", { step: "record_set_aside", code, status, scope: row.scope, bytes: envelope.byteLength });
  }

  /** The blobs left, each put back under its scope's intent (backend API rule 172); false when the backend can't be asked now. */
  async #putBackBlobs(
    session: LiveIntent,
    backend: SyloBackend,
    intentFor: (scope: string) => Promise<LiveIntent | undefined>,
    holding: boolean,
  ): Promise<boolean> {
    const rows = this.#sides.storage.sql.exec<LeftBlob>(`SELECT id, scope, size, digest FROM ${LEFT_BLOBS} ORDER BY id`).toArray();
    for (const row of rows) {
      const intent = await intentFor(row.scope);
      if (intent !== undefined && !(await this.#putBackBlob(row, intent, session, backend, holding))) {
        return false;
      }
      this.#progressed();
    }
    return true;
  }

  /**
   * One blob left, read from its package file, checked against its hash and put back under `intent`: taken (or held newer), it leaves and after the
   * hold its file goes; refused, or its file gone or not the blob's, it is set aside. False when the backend can't be asked now.
   */
  async #putBackBlob(row: LeftBlob, intent: LiveIntent, session: LiveIntent, backend: SyloBackend, holding: boolean): Promise<boolean> {
    const { storage } = this.#sides;
    const hash = new Uint8Array(row.digest);
    const file = packageFileId(hash);
    const got = await backend.getBlob(session, file);
    if (!got.ok && got.code !== "blob_not_found") {
      this.#sides.log("home.back", { step: "blob_refused", code: got.code });
      if (retryable(got)) {
        return false;
      }
      // Its file refused for good: set aside with the file kept, as a blob whose put is refused so is.
      this.#setAsideBlob(row, got.code, 0);
      return true;
    }
    if (!got.ok || !this.#sides.checkPiece({ hash, size: Number(row.size), bytes: got.body })) {
      // The computer still has it: kept aside, so its copy stays until a maintainer looks.
      this.#sides.log("home.back", { step: "blob_missing", scope: row.scope });
      this.#setAsideBlob(row, "blob_missing", 0);
      return true;
    }
    const put = await backend.putBackBlob(intent, row.id, got.body);
    this.#sides.log(
      "home.back",
      put.ok ? { step: "blob", scope: row.scope } : { step: "blob_refused", code: put.code, status: put.status, scope: row.scope, bytes: got.body.length },
    );
    if (!put.ok && REQUEST_CODES.includes(put.code)) {
      // One blob is one request, never split: the backend just answered its file, so it is set aside with its file kept, and the rest goes on.
      this.#setAsideBlob(row, put.code, got.body.length);
      return true;
    }
    if (!put.ok && retryable(put)) {
      return false;
    }
    if (!put.ok && !HELD_NEWER.includes(put.code)) {
      // Refused by its own code: set aside with its file kept, never dropped while the computer may hold the only copy.
      this.#setAsideBlob(row, put.code, got.body.length);
      return true;
    }
    storage.sql.exec(`DELETE FROM ${LEFT_BLOBS} WHERE id = ?`, row.id);
    if (!holding) {
      // Its package's other blobs went as the hold ended; this file stayed for it alone (rule 996).
      await backend.deleteBlob(session, file, encodeBase64url(crypto.getRandomValues(new Uint8Array(16))));
    }
    return true;
  }

  /** A blob no put-back takes, moved out of what is left into its own table, kept, so its package file stays too (`#waitingFiles`). */
  #setAsideBlob(row: LeftBlob, code: string, bytes: number): void {
    const { storage } = this.#sides;
    storage.transactionSync(() => {
      storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS back_blobs_aside (id TEXT PRIMARY KEY, scope TEXT NOT NULL, size INTEGER NOT NULL, digest BLOB NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL)",
      );
      storage.sql.exec(
        `INSERT OR REPLACE INTO ${SET_ASIDE_BLOBS} (id, scope, size, digest, code, at) VALUES (?, ?, ?, ?, ?, ?)`,
        row.id,
        row.scope,
        row.size,
        row.digest,
        code,
        this.#sides.now(),
      );
      storage.sql.exec(`DELETE FROM ${LEFT_BLOBS} WHERE id = ?`, row.id);
    });
    this.#sides.log("home.back", { step: "blob_set_aside", code, scope: row.scope, bytes });
  }

  /** How many records and blobs are left to put back, and the scopes of them a device can be asked for. */
  #left(): Left {
    const { storage } = this.#sides;
    let count = 0;
    const scopes = new Set<BackAskedScope>();
    for (const table of [LEFT_RECORDS, LEFT_BLOBS]) {
      if (!hasTable(storage, table)) {
        continue;
      }
      for (const row of storage.sql.exec<{ scope: string; count: number }>(`SELECT scope, COUNT(*) AS count FROM ${table} GROUP BY scope`).toArray()) {
        count += Number(row.count);
        const asked = BACK_ASKED_SCOPES.find((each) => each === row.scope);
        if (asked !== undefined) {
          scopes.add(asked);
        }
      }
    }
    return { count, scopes };
  }

  /** The package files of the blobs still waiting or set aside, which stay at the backend until their blobs are stored. */
  #waitingFiles(): ReadonlySet<string> {
    const { storage } = this.#sides;
    return new Set(
      [LEFT_BLOBS, SET_ASIDE_BLOBS]
        .filter((table) => hasTable(storage, table))
        .flatMap((table) => storage.sql.exec<{ digest: ArrayBuffer }>(`SELECT digest FROM ${table}`).toArray())
        .map((row) => packageFileId(new Uint8Array(row.digest))),
    );
  }

  /**
   * Asks the devices once in the hold for each scope something is left of (client protocol, rule 102), never with `rekey`, which brings only a
   * session; answers whether the hold still waits, while one was asked less than `BACK_ASK_MS` ago.
   */
  #waitsForAsks(scopes: ReadonlySet<BackAskedScope>): boolean {
    const record = this.record();
    if (record === undefined || scopes.size === 0) {
      return false;
    }
    const now = this.#sides.now();
    const asked: Partial<Record<BackAskedScope, number>> = { ...record.asked };
    const ask = [...scopes].filter((scope) => asked[scope] === undefined);
    for (const scope of ask) {
      asked[scope] = now;
      this.#ask(scope);
    }
    if (ask.length > 0) {
      this.#put({ ...record, asked });
    }
    return [...scopes].some((scope) => record.declined?.[scope] === undefined && now - (asked[scope] ?? now) < BACK_ASK_MS);
  }

  /**
   * A device declined an ask of this hold (`intent_decline`, client protocol rule 102): the ask closes for every device, and the hold waits for that
   * scope no longer. Whether `requestId` was one of its open asks, so the caller takes the next step at once.
   */
  declined(requestId: string): boolean {
    const scope = [...this.#asks].find(([, id]) => id === requestId)?.[0];
    const record = this.record();
    if (scope === undefined || record === undefined) {
      return false;
    }
    this.#put({ ...record, declined: { ...record.declined, [scope]: this.#sides.now() } });
    this.#close(scope);
    this.#sides.log("home.back", { step: "declined", scope });
    this.#progressed(true);
    return true;
  }

  #ask(scope: BackAskedScope): void {
    const requestId = crypto.randomUUID().replaceAll("-", "");
    this.#asks.set(scope, requestId);
    this.#sides.log("home.back", { step: "asked", scope });
    this.#sides.broadcast({ type: "intent_request", requestId, state: "open", scope, reason: "use" });
  }

  #close(scope: BackAskedScope): void {
    const requestId = this.#asks.get(scope);
    if (requestId !== undefined) {
      this.#asks.delete(scope);
      this.#sides.broadcast({ type: "intent_request", requestId, state: "closed", scope, reason: "use" });
    }
  }

  #closeAsks(): void {
    for (const scope of [...this.#asks.keys()]) {
      this.#close(scope);
    }
  }

  #dropLeft(): void {
    for (const table of [LEFT_RECORDS, LEFT_BLOBS]) {
      this.#sides.storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
    }
  }

  /**
   * The box's saved home the package named (the home spec, rule 69): every piece found whole and matching its hash, written in order as one
   * new object of the edge's store, which becomes the newest box backup; any piece missing and no box comes back.
   */
  async #box(session: LiveIntent, backend: SyloBackend): Promise<void> {
    const kv = this.#sides.storage.kv;
    const box = kv.get<HomeBox>(HOME_BOX_KEY);
    kv.delete(HOME_BOX_KEY);
    const boxes = this.#sides.boxes;
    const backup = box === undefined ? undefined : decodeBase64url(box.backup);
    if (box?.hashes === undefined || boxes === undefined || backup?.length !== 16) {
      return;
    }
    const object = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const key = `${boxes.prefix}/${object}`;
    const upload = await boxes.bucket.createMultipartUpload(key);
    const parts: R2UploadedPart[] = [];
    let header: number | undefined;
    let size = 0;
    for (const [index, hash] of box.hashes.entries()) {
      const got = await backend.getBlob(session, boxPieceId(backup, index));
      const want = decodeBase64url(hash);
      if (!got.ok || want === undefined || !this.#sides.checkPiece({ hash: want, size: got.body.length, bytes: got.body })) {
        await upload.abort();
        this.#sides.log("home.back", { step: "box_missing", pieces: box.hashes.length });
        return;
      }
      header ??= cborItemLength(got.body);
      size += got.body.length;
      parts.push(await upload.uploadPart(index + 1, got.body));
    }
    if (header === undefined || size !== box.size) {
      await upload.abort();
      return;
    }
    await upload.complete(parts);
    kv.put("box.home", { object, backup: box.backup, size, header, at: this.#sides.now() });
    this.#sides.log("home.back", { step: "box", pieces: parts.length });
  }
}

/** The side's reseal of a record, whatever it throws answered as a code: one record never stops a move back, it is set aside as it was. */
function sealedAgain(
  reseal: NonNullable<BackSides["reseal"]>,
  row: LeftRecord,
  kept: ArrayBuffer,
  version: number,
): { readonly ok: true; readonly envelope: Uint8Array } | { readonly ok: false; readonly code: string } {
  try {
    return reseal({ scope: row.scope, kind: row.kind, id: row.id, envelope: new Uint8Array(kept) }, version);
  } catch {
    return { ok: false, code: "reseal_failed" };
  }
}

/** Which package a move back took, as its steps say it: the move's own (the one the relay was told of), another (the copy the relay kept among them), or none. */
/** An older window takes any word it is sent as whole: it is sent one only for the move's own package whole, never after a partial take-in. */
function wholeForAnOlderWindow(record: BackRecord, settled: boolean): boolean {
  return record.partial !== true && settled && record.package !== undefined && record.package === record.move;
}

/** The package a word names, and whether the cloud took its records alone (change `home_back_partial`). */
function namedPackage(record: BackRecord): { readonly package?: string; readonly partial?: true } {
  if (record.package === undefined) {
    return {};
  }
  return { package: record.package, ...(record.partial === true ? { partial: true as const } : {}) };
}

/** A complete package's manifest as a move back lists it: its blob id and bytes, its place among its signer's, when it was made, and what it names. */
interface ListedManifest {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly seq: number;
  readonly at: number;
  readonly move?: string;
  readonly bundle?: string;
}

/** A manifest the core took, as listed: its blob id and bytes, and what it names. */
function listed(
  id: string,
  bytes: Uint8Array,
  checked: { readonly seq: number; readonly at: number; readonly move?: string; readonly bundle?: string },
): ListedManifest {
  const named = { ...(checked.move === undefined ? {} : { move: checked.move }), ...(checked.bundle === undefined ? {} : { bundle: checked.bundle }) };
  return { id, bytes, seq: checked.seq, at: checked.at, ...named };
}

/** Whether `manifest` is the drop's own package: its `move` the drop's head, and its `bundle` the head before it where the relay could read that. */
function isDropPackage(record: BackRecord, manifest: ListedManifest): boolean {
  return record.drop !== undefined && manifest.move === record.drop && (record.dropBundle === undefined || manifest.bundle === record.dropBundle);
}

/** A part, manifest or file list's package, by its id (rule 162's `pkg-`, 22 characters, `-`). */
const PACKAGE_BLOB = /^pkg-([A-Za-z0-9_-]{22})-/;

/**
 * What a move back deletes of the package blobs `ids` it listed (rule 996): every blob of a package whose manifest it listed, which it took or passed
 * over; and the files and box pieces only while no package is still uploading (its parts listed with no manifest yet), which may list them. Never a
 * file whose blob still waits to be put back.
 */
function deletable(ids: readonly string[], waiting: ReadonlySet<string>): string[] {
  const complete = new Set(ids.flatMap((id) => packageOf(id, MANIFEST_ID)));
  const uploading = ids.some((id) => packageOf(id, PACKAGE_BLOB).some((pkg) => !complete.has(pkg)));
  return ids.filter((id) => {
    const [pkg] = packageOf(id, PACKAGE_BLOB);
    return !waiting.has(id) && (pkg === undefined ? !uploading : complete.has(pkg));
  });
}

/** The package a blob id of `pattern` names (`pkg-`, its 22 characters, `-`), as a list of one, or none for an id of no package of that form. */
function packageOf(id: string, pattern: RegExp): string[] {
  return pattern.test(id) ? [id.slice(4, 26)] : [];
}

function takenOf(record: BackRecord): HomeBackTaken {
  if (record.package === undefined) {
    return record.made === undefined ? "none" : "other";
  }
  return record.package === record.move ? "move" : "other";
}

/** Records in put-backs of at most `PUT_BACK_RECORDS` and `PUT_BACK_BYTES` of envelopes. */
function batches<Row extends { readonly envelope: ArrayBuffer }>(rows: readonly Row[]): Row[][] {
  const out: Row[][] = [];
  let current: Row[] = [];
  let bytes = 0;
  for (const row of rows) {
    if (current.length === PUT_BACK_RECORDS || (current.length > 0 && bytes + row.envelope.byteLength > PUT_BACK_BYTES)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += row.envelope.byteLength;
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

/** Rows in their scopes, in the order they came. */
function byScope<Row extends { readonly scope: string }>(rows: readonly Row[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const row of rows) {
    out.set(row.scope, [...(out.get(row.scope) ?? []), row]);
  }
  return out;
}

/** How many records a put-back's answer refused with each code. */
function countByCode(refused: readonly { readonly code: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const { code } of refused) {
    out.set(code, (out.get(code) ?? 0) + 1);
  }
  return out;
}

/** A refusal another try may get past: no answer, the backend's own failure, or one of `RETRY_CODES`. */
function retryable(answer: { readonly status: number; readonly code: string }): boolean {
  return answer.status === 0 || answer.status >= 500 || RETRY_CODES.includes(answer.code);
}

/** The move back's own tables of what is left to put back: envelopes and content-free rows, as the computer's store kept them. */
function makeLeftTables(storage: DurableObjectStorage): void {
  storage.sql.exec(
    "CREATE TABLE IF NOT EXISTS back_records (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, PRIMARY KEY (scope, kind, id))",
  );
  storage.sql.exec("CREATE TABLE IF NOT EXISTS back_blobs (id TEXT PRIMARY KEY, scope TEXT NOT NULL, size INTEGER NOT NULL, digest BLOB NOT NULL)");
}

function hasTable(storage: DurableObjectStorage, name: string): boolean {
  return storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name).toArray().length > 0;
}

/**
 * The length of the CBOR item that starts `bytes`: a box backup's header (crypto objects rule 231), where its first segment starts, which a
 * restore names (the browser-box spec, rule 180). Only reads lengths; undefined for an item that doesn't end within the bytes.
 */
export function cborItemLength(bytes: Uint8Array, at = 0, depth = 0): number | undefined {
  const head = cborHead(bytes, at);
  if (head === undefined || depth > 16) {
    return undefined;
  }
  const { major, argument } = head;
  let next = head.next;
  if (major === 0 || major === 1 || major === 7) {
    return next - at;
  }
  if (major === 2 || major === 3) {
    return next + argument <= bytes.length ? next + argument - at : undefined;
  }
  const items = CONTAINED[major]?.(argument);
  if (items === undefined) {
    return undefined;
  }
  for (let item = 0; item < items; item += 1) {
    const length = cborItemLength(bytes, next, depth + 1);
    if (length === undefined) {
      return undefined;
    }
    next += length;
  }
  return next - at;
}

/** How many items a container of each major type holds, by its argument: an array's, a map's pairs, a tag's one. */
const CONTAINED: Readonly<Record<number, (argument: number) => number>> = Object.freeze({
  4: (argument: number) => argument,
  5: (argument: number) => argument * 2,
  6: () => 1,
});

/** A CBOR item's head at `at`: its major type, its argument and where its content starts; undefined for one out of the bytes or indefinite. */
function cborHead(bytes: Uint8Array, at: number): { readonly major: number; readonly argument: number; readonly next: number } | undefined {
  const first = bytes[at];
  if (first === undefined) {
    return undefined;
  }
  const info = first & 0x1f;
  if (info < 24) {
    return { major: first >> 5, argument: info, next: at + 1 };
  }
  if (info > 27) {
    return undefined;
  }
  const width = 1 << (info - 24);
  if (at + 1 + width > bytes.length) {
    return undefined;
  }
  let argument = 0;
  for (let index = 0; index < width; index += 1) {
    argument = argument * 256 + (bytes[at + 1 + index] ?? 0);
  }
  return { major: first >> 5, argument, next: at + 1 + width };
}
