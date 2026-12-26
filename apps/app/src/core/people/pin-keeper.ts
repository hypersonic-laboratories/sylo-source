// The pin keeper: a full device hands each of its contact pins to the person's Sylo, and signs them again where they fell behind (the
// people spec, rules 35 and 45; client protocol, rules 1112 and 1113; home spec, rule 78). The pins live in the person's own records (rule
// 35.2: scope `core`, kind `contact-pin`, id the contact's account id, the sealed body the pin's bytes), so every full device of theirs has
// them; the Sylo's contacts list is a working copy that a move home, a move back to the cloud, a fresh cloud object or a rotation of the
// account's own leaves empty or behind (rule 45: no package carries the lists, and a rotation empties them). So on each connection to the
// Sylo that speaks `contacts`, and on each `contacts` frame that changed, this device compares the Sylo's list with its records, and:
// - hands over each pin the Sylo lacks or holds behind, once the core checked it against this device's own chain (`verify_contact_pin`);
// - for a pin a rotation of the account's own made stale (rule 35.6), checks the contact again from the backend's record and signs anew;
// - for a contact the Sylo walked `ahead` of its pin over `set` statements (rule 1112), walks the line from its own pin and signs there;
// - for a contact who locked a device out, whom the Sylo holds as `moved` or a chat's log shows past the pin (`follow`), walks the line from its
//   own pin over the handoff and signs a pin of the new identity, with nothing asked of the person (rule 35.4). That pin ends the wait at the Sylo.
// What a contact's record doesn't bring yet is looked for again by itself, at growing gaps (./pin-looks.ts).
// Every walk goes on from the furthest pin this device knows, of the records, the Sylo and its own note (./furthest-pins.ts): the backend can serve a record
// from before, and records that are behind are mended before anything is handed over from them. So nothing is signed in a pass that couldn't read the
// Sylo's list, and a device that has noted nothing yet signs from no record alone.
// At most 10 adds a second. Beside that note it keeps no state of its own that matters: each pass starts from the records and the list as they are, so
// one cut off by a lost connection is taken up by the next, and a pin the Sylo holds already is never sent again. Never on a web device or a
// companion, which sign no pin (crypto objects spec, rules 344 and 349): their `PinSource` gives no device. Behind `RELEASE.peers`.
//
// What this device signs and checks is the crypto core's (core/device/app-device.ts, `pinsDevice`); this module decides when to ask.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type Answered, type DevicesRoutes, devicesRoutes, readCoreRecord, type StoredRecord } from "../devices/backend.ts";
import type { ProvenRequest, RecordContext } from "../devices/device.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { ContactNotes } from "./contact-talk.ts";
import type { ContactsChat, ContactsClient, ListEntry } from "./contacts-client.ts";
import type { FurthestPins, PinPlace } from "./furthest-pins.ts";
import type { Mismatched } from "./mismatched.ts";
import { type RecordRefused, type RecordTarget, readOwnRecord } from "./own-line.ts";
import type { PinFollows } from "./pin-follows.ts";
import { type LookFor, PERSON_EVERY_MS, PinLooks } from "./pin-looks.ts";

/** The scope and kind of a pin's record (the people spec, rule 35.2). */
export const PIN_SCOPE = "core";
export const PIN_KIND = "contact-pin";
/** The longest pin, in bytes (crypto objects spec, rule 349). */
const MAX_PIN_BYTES = 2048;
/** The most adds this device sends its Sylo in any second. */
export const ADDS_PER_SECOND = 10;
const SECOND_MS = 1000;
/** The least time between the starts of two passes: however often a Sylo speaks, a device reads no more than this. */
export const PASS_GAP_MS = 5000;
/** The first gap before a pass that failed while a contact waits on it is made again, and the longest. */
const RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 3_600_000;
/** The most contacts' records one pass reads; the rest wait for the next pass. */
export const PERSON_READS_PER_PASS = 20;
/** The most passes run again in a row for a record another device moved first. */
const MOST_CONFLICTS = 3;

/** A pin that passed the core's check against this device's own chain (rule 349): whose it is and where it stands on their line. */
export type PinChecked =
  | {
      readonly ok: true;
      readonly contact: Uint8Array;
      readonly n: number;
      readonly line: Uint8Array;
      readonly epoch: number;
      /** The contact's identity key the pin holds: what its safety code is made of (the people spec, rule 33). */
      readonly identity?: Uint8Array;
      /** The first id of the line it stands on: with the count of the contact's lock-outs there, what their chats go by (the chats spec, rule 21). */
      readonly first?: Uint8Array;
      /** How many times the contact had locked a device out where the pin stands: each time gives them a new identity (rule 35.4). */
      readonly rotations?: number;
    }
  | { readonly ok: false; readonly code: string };

/** What a pin is signed from (rule 350): the contact's record as the backend served it, and where this device stands. */
export interface SignPinInput {
  readonly contact: Uint8Array;
  /** The contact's line as served, from statement 0. */
  readonly line: readonly Uint8Array[];
  readonly card: Uint8Array | undefined;
  /**
   * The pin this device keeps for the contact, to walk from: one that passes its check, or one this device signed itself before a rotation
   * of the account's own (rule 349). Any other is no starting point, and the contact is checked as at first sight.
   */
  readonly from: Uint8Array | undefined;
  /** The statement to sign at, for a contact the Sylo walked `ahead` to (rule 1112): its number and id. Left out, the end of the walk. */
  readonly at?: { readonly n: number; readonly line: Uint8Array };
  /**
   * With no `from`: the id of the contact's line statement 0 as this device took it from an invite link or a join proof (the people spec,
   * rules 32 and 35.1), which the served line must begin with (`contact_mismatch`). A device that holds neither a pin nor such an id
   * pins nothing on the backend's word but for a test pair.
   */
  readonly firstId?: Uint8Array;
}

/** A pin signed, and the number of the statement the walk to it began at: the held pin's, 0 at first sight. */
export type PinSigned = { readonly ok: true; readonly pin: Uint8Array; readonly from?: number } | { readonly ok: false; readonly code: string };

/** This device's part in the pins: a full device's only (`AppDevice.pinsDevice`). */
export interface PinsDevice {
  account(): Uint8Array;
  /** The core's `verify_contact_pin` against this device's own chain, and against `held` when given. */
  checkContactPin(pin: Uint8Array, held?: Uint8Array): PinChecked;
  /** Checks the contact (`verify_person`) and signs a pin of what the check gives, with the background key; nothing is sent. */
  signContactPin(input: SignPinInput): PinSigned;
  /** Where a pin of `contact`'s says it stands, with nothing checked (./furthest-pins.ts). */
  pinPlace(contact: Uint8Array, pin: Uint8Array): PinPlace | undefined;
  /** Whether a walk of `contact`'s line may start from `pin`: what `signContactPin` refuses as `no_start` otherwise. */
  isPinStart(contact: Uint8Array, pin: Uint8Array): boolean;
  /**
   * The core's `verify_talk_card` (crypto objects spec, rule 376) of the talk card a contact was served with, on their line as served, from `pin`,
   * which passes its check here, and against the card this device holds of them. A phone's or a computer's core of version 5 or above alone.
   */
  checkTalkCard?(input: {
    readonly contact: Uint8Array;
    readonly line: readonly Uint8Array[];
    readonly pin: Uint8Array;
    readonly card: Uint8Array;
    readonly held: Uint8Array | undefined;
  }): { readonly ok: true; readonly rotations: number; readonly n: number } | { readonly ok: false; readonly code: string };
  requestProof(request: ProvenRequest): Uint8Array;
  sealRecord(scope: string, ctx: RecordContext, plaintext: Uint8Array): Uint8Array | undefined;
  openRecord(scope: string, ctx: RecordContext, envelope: Uint8Array): Uint8Array | undefined;
}

/** Where the keeper finds what it works with. */
export interface PinSource {
  /** This device, while it is the session's account's full device; undefined otherwise (a web device, another account, none yet). */
  device(): Promise<PinsDevice | undefined>;
  /** The `core` records, the computer's on a home account (core/home/records.ts). */
  readonly routes: Pick<DevicesRoutes, "records" | "changeset">;
  /** A contact's record as the backend serves it to this account (`get_person`, backend API spec, rule 204), unchecked. */
  person(
    account: Uint8Array,
  ): Promise<({ readonly ok: true } & { readonly line: readonly Uint8Array[]; readonly card: Uint8Array | undefined }) | RecordRefused>;
  /** The newest version of the pin record of `account` (b64u), undefined where there is none now: read again right before each add. */
  record(account: string): Promise<Answered<StoredRecord | undefined>>;
  /** The accounts the person blocked, as the backend lists them (`list_blocks`): no pin of theirs is handed over. */
  blocked(): Promise<Answered<ReadonlySet<string>>>;
  /** The furthest pin this device met of each contact, the one note of it on this device: every walk goes on from there. */
  readonly furthest: Pick<FurthestPins, "from" | "signed">;
  /** What is noted of a contact for their chats (./contact-talk.ts); left out where the build keeps no talk keys up. */
  readonly notes?: Pick<ContactNotes, "pinned"> | undefined;
}

/**
 * The keeper's source at the backend `target` names, with `device` giving this device while it is the session's account's full device:
 * the `core` records (the computer's on a home account, core/home/records.ts; the edge is asked for nothing here) and `get_person`, which
 * reads any account's record the backend serves this one, a contact's as the account's own.
 */
export function pinSource(
  target: RecordTarget,
  device: () => Promise<PinsDevice | undefined>,
  blocked: () => Promise<Answered<ReadonlySet<string>>>,
  furthest: PinSource["furthest"],
  notes?: PinSource["notes"],
): PinSource {
  return {
    device,
    furthest,
    routes: devicesRoutes({ ...target, edgeOrigin: "" }),
    person: (account) => readOwnRecord(target, account),
    record: (account) => readCoreRecord(target, PIN_KIND, account),
    blocked,
    notes,
  };
}

/** A pin as this device keeps it: the contact's account id (b64u), the record's version, and the pin's bytes. */
export interface KeptPin {
  readonly account: string;
  readonly version: number;
  readonly pin: Uint8Array;
}

function pinContext(id: string, version: number): RecordContext {
  return { use: "record", scope: PIN_SCOPE, kind: PIN_KIND, id, version };
}

/** The pin in `record`, opened at its own address and version; undefined where it doesn't open or isn't a pin's size. */
export function openPin(device: Pick<PinsDevice, "openRecord">, record: StoredRecord): Uint8Array | undefined {
  const pin = device.openRecord(PIN_SCOPE, pinContext(record.id, record.version), record.envelope);
  return pin !== undefined && pin.length > 0 && pin.length <= MAX_PIN_BYTES ? pin : undefined;
}

/** Every pin this device's records keep, each opened at its own address and version; one that doesn't open, or isn't a pin's size, is left out. */
export async function readPins(device: PinsDevice, routes: Pick<DevicesRoutes, "records">): Promise<Answered<readonly KeptPin[]>> {
  const listed = await routes.records(PIN_KIND);
  if (!listed.ok) {
    return listed;
  }
  const kept: KeptPin[] = [];
  for (const record of listed.value) {
    const pin = openPin(device, record);
    if (pin !== undefined && decodeBase64url(record.id)?.length === 32) {
      kept.push({ account: record.id, version: record.version, pin });
    }
  }
  return { ok: true, value: kept };
}

/** Writes `pin` as the record of `account`, after `version` (0 for one never written), sealed to `core`'s current epoch, in a changeset this device proves. */
export async function writePin(
  device: PinsDevice,
  routes: Pick<DevicesRoutes, "changeset">,
  account: string,
  version: number,
  pin: Uint8Array,
): Promise<{ readonly ok: true; readonly version: number } | { readonly ok: false; readonly code: string }> {
  const next = version + 1;
  const envelope = device.sealRecord(PIN_SCOPE, pinContext(account, next), pin);
  if (envelope === undefined) {
    return { ok: false, code: "seal" };
  }
  const applied = await routes.changeset([{ op: "put", scope: PIN_SCOPE, kind: PIN_KIND, id: account, version: next, envelope }], (request) =>
    device.requestProof(request),
  );
  return applied.ok ? { ok: true, version: next } : { ok: false, code: applied.code };
}

type Later = (ms: number, run: () => void) => () => void;

const defaultLater: Later = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export interface PinKeeperInput {
  readonly chat: Pick<ContactsChat, "takesContacts" | "contactsHeard" | "onContacts" | "subscribe">;
  readonly client: Pick<ContactsClient, "list" | "set">;
  readonly source: PinSource;
  /** Where the contacts whose keys don't match are said, for their page. */
  readonly mismatched?: Pick<Mismatched, "set"> | undefined;
  /** The tests' clock. */
  readonly now?: () => number;
  readonly later?: Later;
}

/** Where the Sylo walked a contact to past its pin (rule 1112): the statement's number and id (b64u). */
interface Ahead {
  readonly n: number;
  readonly line: string;
}

/** Why a contact's line is walked from the pin kept, and what the walk must reach to be worth a pin. */
type Walk =
  /** A rotation of the account's own made the pin stale (rule 35.6). */
  | { readonly to: "end" }
  /** The Sylo walked to this statement. */
  | { readonly to: "statement"; readonly n: number; readonly line: Uint8Array }
  /** The contact locked a device out: only a pin past `rotations` of their lock-outs ends it. */
  | { readonly to: "identity"; readonly rotations: number }
  /** A chat's log is past the pin, which stands `from` here: any pin further than that is on the way. */
  | { readonly to: "further"; readonly from: LineReach };

/** How far along a contact's line something stands: how many devices they had locked out there, and the statement's number. */
export interface LineReach {
  readonly rotations: number;
  readonly n: number;
}

/**
 * What a chat that waits for a contact's pin hears: `kept`, the pin is there, and nothing more comes; or how it stands until then. `unpinned`: the person's
 * records keep no pin of them; `blocked`: the person blocked them; `mismatch`: their keys aren't the ones known (rule 35.5), and `no_start`: no pin that this
 * device may walk from, which both end when the two link again; `waiting`: none of these any more, their line is looked at again in its time.
 */
export type FollowAnswer = "kept" | "waiting" | "unpinned" | "blocked" | "mismatch" | "no_start";

/** A chat that waits for a contact's pin to stand at `reach` or past it. */
interface Follow {
  readonly account: string;
  readonly reach: LineReach;
  readonly says: (answer: FollowAnswer) => void;
  /** What it heard last: it waits from the start, without a word. */
  heard: FollowAnswer;
}

type Checked = Extract<PinChecked, { readonly ok: true }>;

/** What one pass did, for the log: content-free counts. */
interface Tally {
  handed: number;
  signed: number;
  refused: number;
  skipped: number;
}

export class PinKeeper {
  readonly #chat: PinKeeperInput["chat"];
  readonly #client: PinKeeperInput["client"];
  readonly #source: PinSource;
  readonly #mismatched: PinKeeperInput["mismatched"];
  readonly #now: () => number;
  readonly #later: Later;
  readonly #stops: (() => void)[] = [];
  /** When the adds of the last second went. */
  #sent: number[] = [];
  /** The pins the Sylo refused on this connection (`account:pin`): not sent again until the next one. */
  readonly #refused = new Set<string>();
  /** When each contact's record is read. */
  readonly #looks: PinLooks;
  readonly #follows = new Set<Follow>();
  /** What wakes the next pass by itself. */
  #wake: (() => void) | undefined;
  /** The passes in a row that failed on the way. */
  #failures: number = 0;
  /** Whether this pass had the Sylo's list. */
  #isListed: boolean = false;
  /** Whether the last pass over the contacts left something undone that nothing else brings back: a pin not written, or a contact whose note couldn't be read. */
  #owes: boolean = false;
  /** The contacts' records this pass read. */
  #reads: number = 0;
  /** The passes run again in a row for a record another device moved first. */
  #conflicts: number = 0;
  /** When the last pass started. */
  #passAt: number | undefined;
  /** What the last `contacts` frame said of the contacts list and what waits: a frame that changes neither starts no pass. */
  #heard: string | undefined;
  #speaks: boolean = false;
  #running: boolean = false;
  #again: boolean = false;
  #disposed: boolean = false;
  /** The pass now running, for the tests. */
  #pass: Promise<void> = Promise.resolve();

  constructor(input: PinKeeperInput) {
    this.#chat = input.chat;
    this.#client = input.client;
    this.#source = input.source;
    this.#now = input.now ?? (() => Date.now());
    this.#later = input.later ?? defaultLater;
    this.#mismatched = input.mismatched;
    this.#looks = new PinLooks(this.#now);
    this.#stops.push(
      // a new connection that speaks `contacts` starts a pass, whatever it heard before: a Sylo moved home or back is a new list
      this.#chat.subscribe(() => this.#connection()),
      this.#chat.onContacts((event) => {
        if (event.kind === "contacts") {
          this.#frame(event.contacts);
        }
      }),
    );
    this.#connection();
  }

  dispose(): void {
    this.#disposed = true;
    this.#sleep();
    this.#follows.clear();
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
  }

  /**
   * For a chat whose log holds a card of `account`'s (b64u) that stands further along their line than the pin kept, after another device was added or
   * locked out there: the line is walked at once and then at growing gaps, while the Sylo's list can be read, until a pin at `reach` or past it is kept,
   * by this device or another of the person's. `says` hears that, once and last, and before it what else becomes of the contact, each time that changes;
   * the ask stays, and the records are read again every `PERSON_EVERY_MS` for as long, with or without a connection to the Sylo. Gives what takes the ask back.
   */
  follow(account: string, reach: LineReach, says: (answer: FollowAnswer) => void): () => void {
    const follow: Follow = { account, reach, says, heard: "waiting" };
    this.#follows.add(follow);
    this.#poke();
    return () => {
      this.#follows.delete(follow);
    };
  }

  /** Settles once no pass runs or waits to run: for the tests. */
  async settled(): Promise<void> {
    while (this.#running) {
      await this.#pass;
    }
  }

  #connection(): void {
    const speaks = this.#chat.takesContacts;
    const opened = speaks && !this.#speaks;
    this.#speaks = speaks;
    if (opened) {
      this.#refused.clear();
      this.#heard = undefined;
      this.#poke();
    }
  }

  #frame(frame: NonNullable<ContactsChat["contactsHeard"]>): void {
    const heard = JSON.stringify([frame.contacts, frame.waiting]);
    if (heard === this.#heard) {
      return;
    }
    this.#heard = heard;
    this.#poke();
  }

  #poke(): void {
    if (this.#gone()) {
      return;
    }
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    this.#pass = (async () => {
      try {
        this.#conflicts = 0;
        do {
          this.#again = false;
          await this.#gap();
          if (this.#gone()) {
            break;
          }
          this.#passAt = this.#now();
          this.#reads = 0;
          this.#sleep();
          this.#looks.begin();
          const isThrough = await this.#once().catch(() => {
            appLog.record("people.pins", { outcome: "failed", step: "pass" });
            return false;
          });
          this.#plan(isThrough && !this.#owes);
        } while (this.#again && !this.#gone());
      } finally {
        this.#running = false;
      }
    })();
  }

  #sleep(): void {
    this.#wake?.();
    this.#wake = undefined;
  }

  /** Sets when the next pass comes by itself: as the contacts looked at in vain are due, or, where the pass failed on the way while one waits or is owed, soon. */
  #plan(isThrough: boolean): void {
    this.#failures = isThrough ? 0 : this.#failures + 1;
    const waits = this.#follows.size > 0 || (this.#chat.contactsHeard?.waiting ?? []).some((each) => each.state !== "changed");
    const retry = isThrough || !(waits || this.#owes) ? undefined : Math.min(LONGEST_RETRY_MS, RETRY_MS * 2 ** (this.#failures - 1));
    // a chat that waits hears of what another device wrote, or of a block that ended, whether or not the contact's line is due
    const anew = this.#follows.size > 0 ? PERSON_EVERY_MS : undefined;
    const due = [this.#looks.waitMs, retry, anew].filter((ms) => ms !== undefined);
    if (due.length > 0 && !this.#gone()) {
      this.#wake = this.#later(Math.min(...due), () => {
        this.#wake = undefined;
        this.#poke();
      });
    }
  }

  /** Waits until `PASS_GAP_MS` passed since the last pass started. */
  async #gap(): Promise<void> {
    const since = this.#passAt === undefined ? undefined : this.#now() - this.#passAt;
    if (since !== undefined && since >= 0 && since < PASS_GAP_MS) {
      await new Promise<void>((resolve) => this.#later(PASS_GAP_MS - since, resolve));
    }
  }

  /** Whether there is nothing to do a pass for: the keeper ended, or it has neither a Sylo to hand pins to nor a chat that waits for one. */
  #gone(): boolean {
    return this.#disposed || (!this.#chat.takesContacts && this.#follows.size === 0);
  }

  /** One pass; false when it failed on the way. */
  async #once(): Promise<boolean> {
    const device = await this.#source.device();
    if (device === undefined || this.#gone()) {
      return true;
    }
    const kept = await readPins(device, this.#source.routes);
    if (!kept.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "records", code: kept.code });
      return false;
    }
    if (kept.value.length === 0 || this.#gone()) {
      this.#tellMismatched(kept.value);
      this.#tellUnpinned(kept.value);
      return true;
    }
    const blocked = await this.#source.blocked();
    if (!blocked.ok) {
      // nothing goes on a guess about whom the person blocked
      appLog.record("people.pins", { outcome: "failed", step: "blocks", code: blocked.code });
      return false;
    }
    const served = await this.#client.list("contacts");
    this.#isListed = served.ok;
    if (!served.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "list", code: served.code });
      if (this.#follows.size === 0) {
        return false;
      }
    }
    const tally: Tally = { handed: 0, signed: 0, refused: 0, skipped: 0 };
    this.#owes = false;
    const isThrough = await this.#handAll(device, kept.value, served.ok ? served.entries : undefined, blocked.value, tally);
    this.#tellMismatched(kept.value);
    this.#tellUnpinned(kept.value);
    if (tally.handed + tally.signed + tally.refused + tally.skipped > 0) {
      appLog.record("people.pins", { outcome: "pass", handed: tally.handed, signed: tally.signed, refused: tally.refused, skipped: tally.skipped });
    }
    return isThrough && (served.ok || !this.#chat.takesContacts);
  }

  #tellMismatched(kept: readonly KeptPin[]): void {
    this.#mismatched?.set(new Set(kept.filter(({ account, version }) => this.#looks.overOf(account, version) === "mismatch").map(({ account }) => account)));
  }

  /** The chats that wait for a contact the records keep no pin of hear so. */
  #tellUnpinned(kept: readonly KeptPin[]): void {
    const pinned = new Set(kept.map(({ account }) => account));
    for (const { account } of [...this.#follows]) {
      if (!pinned.has(account)) {
        this.#say(account, "unpinned");
      }
    }
  }

  /** Says how `account` stands to each chat that waits for it, where that is news to it. */
  #say(account: string, answer: Exclude<FollowAnswer, "kept">): void {
    for (const follow of [...this.#follows]) {
      if (follow.account === account && follow.heard !== answer) {
        follow.heard = answer;
        follow.says(answer);
      }
    }
  }

  /**
   * Each kept pin the Sylo lacks or holds behind, signed anew where it must be, read again and handed over; none of a blocked account. With no list of
   * the Sylo's (`served`), only the contacts a chat waits on are looked at, and nothing is signed or handed over. False when the Sylo stopped answering.
   */
  async #handAll(
    device: PinsDevice,
    kept: readonly KeptPin[],
    served: readonly ListEntry[] | undefined,
    blocked: ReadonlySet<string>,
    tally: Tally,
  ): Promise<boolean> {
    const held = new Map((served ?? []).map((entry) => [entry.account, entry]));
    const ahead = this.#aheadOf();
    let isAnswering = served !== undefined;
    for (const record of kept) {
      if (blocked.has(record.account)) {
        tally.skipped += 1;
        this.#say(record.account, "blocked");
        continue;
      }
      if (this.#gone()) {
        break;
      }
      isAnswering &&= this.#chat.takesContacts;
      if (!(isAnswering || this.#isFollowed(record.account))) {
        continue;
      }
      const pin = await this.#pinFor(device, record, held.get(record.account), ahead.get(record.account), tally).catch(() => {
        // the note of this one couldn't be read: nothing is done for them on a guess, and the others don't wait on it
        this.#owes = true;
        appLog.record("people.pins", { outcome: "failed", step: "note" });
        return undefined;
      });
      this.#say(record.account, this.#looks.overOf(record.account, record.version) ?? "waiting");
      if (isAnswering && pin !== undefined && (await this.#stillKept(device, record.account, pin, tally))) {
        isAnswering = (await this.#hand(record.account, pin, tally)) !== "stop";
      }
    }
    return isAnswering || served === undefined;
  }

  /** The contacts the Sylo walked ahead of their pin over `set` statements, as its last `contacts` frame says them (rule 1112). */
  #aheadOf(): Map<string, Ahead> {
    const ahead = new Map<string, Ahead>();
    for (const waiting of this.#chat.contactsHeard?.waiting ?? []) {
      if (waiting.state === "ahead") {
        ahead.set(waiting.account, { n: waiting.n, line: waiting.line });
      }
    }
    return ahead;
  }

  /** The pin to hand over for `record`, signed anew where it must be; undefined where the Sylo holds it or one past it, or none can be had now. */
  async #pinFor(device: PinsDevice, record: KeptPin, served: ListEntry | undefined, ahead: Ahead | undefined, tally: Tally): Promise<Uint8Array | undefined> {
    const pin = await this.#current(device, record, served, ahead, tally);
    if (pin === undefined) {
      return undefined;
    }
    const text = encodeBase64url(pin);
    if (served?.pin === text || this.#refused.has(`${record.account}:${text}`)) {
      return undefined;
    }
    // the Sylo holds another pin: one at or past this one (another of the person's devices signed it) is left as it is
    const theirs = pinOf(served);
    const checked = theirs === undefined ? undefined : device.checkContactPin(theirs, pin);
    if (checked?.ok === true && encodeBase64url(checked.contact) === record.account) {
      return undefined;
    }
    // one signed meanwhile that couldn't be written, or that a link brought, is further than this: that one goes, in the next pass
    const furthest = await this.#source.furthest.from(device, decodeBase64url(record.account) ?? new Uint8Array(), { kept: pin });
    return furthest === pin ? pin : undefined;
  }

  /**
   * The furthest pin this device knows of the contact, kept in the records, or one signed anew from it where a rotation of the account's own or of the
   * contact's, or the Sylo's walk, asks for it. Records that keep one behind it are never gone on from: they are mended first.
   */
  async #current(device: PinsDevice, record: KeptPin, served: ListEntry | undefined, ahead: Ahead | undefined, tally: Tally): Promise<Uint8Array | undefined> {
    const contact = decodeBase64url(record.account);
    const pin = contact === undefined ? undefined : await this.#source.furthest.from(device, contact, { kept: record.pin, sylo: pinOf(served) });
    if (contact === undefined || pin === undefined) {
      // a pin of another account under this one's id, or of a line that ended: nobody's to hand over
      tally.skipped += 1;
      return undefined;
    }
    const checked = device.checkContactPin(pin);
    if (checked.ok) {
      // where another device wrote this very pin meanwhile, the next pass finds it
      const held = pin === record.pin ? record : await this.#keep(device, record, pin);
      if (held === undefined) {
        return undefined;
      }
      // whichever device signed it: where it stands is noted before it moves
      await this.#source.notes?.pinned(device, record.account, checked);
      this.#reached(record.account, checked);
      const walk = this.#walkFor(device, record.account, checked, served, ahead);
      const signed = walk === undefined ? undefined : await this.#signAgain(device, held, contact, walk, tally);
      // a line not served that far yet (`stale_line`), or another statement there (`contact_mismatch`): the pin held is handed over as it is
      return signed ?? pin;
    }
    if (checked.code === "stale_pin") {
      // a rotation of the account's own made it stale (rule 35.6): the contact is checked again, and the pin signed anew
      return this.#signAgain(device, { ...record, pin }, contact, { to: "end" }, tally);
    }
    // a pin no device of this account's now signed, or one that doesn't read: never a starting point (rule 349)
    tally.skipped += 1;
    appLog.record("people.pins", { outcome: "skipped", step: "check", code: checked.code });
    return undefined;
  }

  /** What the pin kept, which passes its check, is to be walked on for; undefined where it stands as far as anybody knows. */
  #walkFor(device: PinsDevice, account: string, checked: Checked, served: ListEntry | undefined, ahead: Ahead | undefined): Walk | undefined {
    if (this.#isFollowed(account)) {
      return { to: "further", from: reachOf(checked) };
    }
    if (this.#isMoved(device, checked, served)) {
      return { to: "identity", rotations: checked.rotations ?? 0 };
    }
    const line = ahead === undefined || checked.n >= ahead.n ? undefined : decodeBase64url(ahead.line);
    return ahead === undefined || line === undefined ? undefined : { to: "statement", n: ahead.n, line };
  }

  /**
   * Whether the Sylo waits for this contact's new identity (rule 35.4) and the pin kept is of the one it holds. Where the pin kept is of a newer one, by
   * this device before a stop or by another of the person's, the Sylo only has to be handed it.
   */
  #isMoved(device: PinsDevice, checked: Checked, served: ListEntry | undefined): boolean {
    if (served?.state !== "moved") {
      return false;
    }
    const theirs = pinOf(served);
    const held = theirs === undefined ? undefined : device.checkContactPin(theirs);
    return held?.ok !== true || (held.rotations ?? 0) >= (checked.rotations ?? 0);
  }

  #isFollowed(account: string): boolean {
    return [...this.#follows].some((follow) => follow.account === account);
  }

  /** The chats that waited for a pin of `account`'s as far as `checked` hear of it, and no more after that. */
  #reached(account: string, checked: PinChecked): void {
    for (const follow of [...this.#follows]) {
      if (follow.account === account && checked.ok && !isFurther(follow.reach, reachOf(checked))) {
        this.#follows.delete(follow);
        follow.says("kept");
      }
    }
  }

  /** A pin signed for what `walk` asks, kept in the records before it goes anywhere; undefined when none was had, and then looked for again in its time. */
  async #signAgain(device: PinsDevice, record: KeptPin, contact: Uint8Array, walk: Walk, tally: Tally): Promise<Uint8Array | undefined> {
    if (!this.#isListed) {
      // no pin is signed that wasn't held against the Sylo's first: the next connection brings its list, and a pass
      return undefined;
    }
    const why: LookFor = walk.to === "identity" || walk.to === "further" ? "awaited" : "other";
    const pin = this.#looks.isDue(record.account, record.version, why) ? await this.#look(device, record, contact, walk, tally) : undefined;
    if (pin === undefined) {
      this.#looks.wait(record.account, record.version, why);
      return undefined;
    }
    this.#reached(record.account, device.checkContactPin(pin));
    if (this.#isFollowed(record.account)) {
      // a chat's log is further still: the next look goes on from the pin just kept
      this.#looks.wait(record.account, record.version + 1, "awaited");
    }
    return pin;
  }

  /** Checks the contact against the backend's record, signs a pin and keeps it. */
  async #look(device: PinsDevice, record: KeptPin, contact: Uint8Array, walk: Walk, tally: Tally): Promise<Uint8Array | undefined> {
    if (this.#reads >= PERSON_READS_PER_PASS) {
      // the rest in the next pass, `PASS_GAP_MS` on
      this.#again = true;
      return undefined;
    }
    this.#reads += 1;
    this.#looks.began(record.account, record.version);
    const read = await this.#source.person(contact);
    if (!read.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "person", code: read.code });
      return undefined;
    }
    const at = walk.to === "statement" ? { at: { n: walk.n, line: walk.line } } : {};
    const signed = device.signContactPin({ contact, line: read.line, card: read.card, from: record.pin, ...at });
    if (signed.ok && isWorthKeeping(device, signed.pin, walk) && (await this.#source.furthest.signed(device, contact, signed.pin))) {
      const kept = await this.#keep(device, record, signed.pin);
      if (kept !== undefined) {
        tally.signed += 1;
        await this.#source.notes?.pinned(device, record.account, device.checkContactPin(signed.pin), { from: signed.from ?? 0, line: read.line });
      }
      return kept?.pin;
    }
    const code = signed.ok ? "not_served" : signed.code;
    const over = ENDS.get(code);
    if (over !== undefined) {
      this.#looks.end(record.account, record.version, over);
    }
    tally.skipped += 1;
    appLog.record("people.pins", { outcome: "skipped", step: WALK_STEPS[walk.to], code });
    return undefined;
  }

  /** Writes `pin` over the one the records keep, before it goes anywhere: one the Sylo holds and the records don't would be signed again at every pass. */
  async #keep(device: PinsDevice, record: KeptPin, pin: Uint8Array): Promise<KeptPin | undefined> {
    const written = await writePin(device, this.#source.routes, record.account, record.version, pin);
    if (written.ok) {
      return { account: record.account, version: written.version, pin };
    }
    appLog.record("people.pins", { outcome: "failed", step: "write", code: written.code });
    if (written.code === "version_conflict" && this.#conflicts < MOST_CONFLICTS) {
      // another device moved the record: the next pass reads what it wrote, and has this pin noted
      this.#conflicts += 1;
      this.#again = true;
    } else {
      this.#owes = true;
    }
    return undefined;
  }

  /**
   * Whether the record of `account` still holds `pin`, read again right before it goes: one another device removed or replaced meanwhile is
   * not handed over, so a removal there is never undone here.
   */
  async #stillKept(device: PinsDevice, account: string, pin: Uint8Array, tally: Tally): Promise<boolean> {
    const read = await this.#source.record(account);
    const record = read.ok ? read.value : undefined;
    const body = record === undefined ? undefined : device.openRecord(PIN_SCOPE, pinContext(account, record.version), record.envelope);
    if (body !== undefined && body.length === pin.length && body.every((byte, at) => byte === pin[at])) {
      return true;
    }
    tally.skipped += 1;
    // one that couldn't be read is asked for again; one that changed goes with what it is now, in the next pass
    this.#owes ||= !read.ok;
    appLog.record("people.pins", { outcome: "skipped", step: "reread", code: read.ok ? "changed" : read.code });
    return false;
  }

  /** Sends one add, no more than `ADDS_PER_SECOND` in any second; `stop` when the connection can't take more now. */
  async #hand(account: string, pin: Uint8Array, tally: Tally): Promise<"stop" | undefined> {
    await this.#room();
    if (this.#gone()) {
      return "stop";
    }
    const text = encodeBase64url(pin);
    const result = await this.#client.set({ list: "contacts", op: "add", account, pin: text });
    if (result.ok) {
      tally.handed += 1;
      return undefined;
    }
    if (result.code === "not_spoken" || result.code === "closed" || result.code === "no_answer") {
      // taken up again on the next connection, or the next frame
      return "stop";
    }
    tally.refused += 1;
    this.#refused.add(`${account}:${text}`);
    appLog.record("people.pins", {
      outcome: "refused",
      step: "add",
      code: result.code,
      ...("detail" in result && result.detail !== undefined ? { reason: result.detail } : {}),
    });
    return undefined;
  }

  /** Waits until an add would be at most the tenth in the last second. */
  async #room(): Promise<void> {
    for (;;) {
      const now = this.#now();
      this.#sent = this.#sent.filter((at) => at <= now && now - at < SECOND_MS);
      const first = this.#sent[0];
      if (this.#sent.length < ADDS_PER_SECOND || first === undefined) {
        this.#sent.push(now);
        return;
      }
      await new Promise<void>((resolve) => this.#later(SECOND_MS - (now - first), resolve));
    }
  }
}

/** What each walk is called in the log. */
const WALK_STEPS = { end: "sign", statement: "ahead", identity: "moved", further: "chat" } as const;

/** The pin the Sylo holds of a contact, if it does. */
const pinOf = (served: ListEntry | undefined): Uint8Array | undefined => (served?.pin === undefined ? undefined : decodeBase64url(served.pin));
const reachOf = ({ rotations, n }: Checked): LineReach => ({ rotations: rotations ?? 0, n });
const isFurther = (one: LineReach, than: LineReach): boolean => one.rotations > than.rotations || (one.rotations === than.rotations && one.n > than.n);

/** The codes after which no look from the same pin brings anything: another line than the one pinned (rule 35.5), and a pin nothing starts from (rule 349). */
const ENDS: ReadonlyMap<string, "mismatch" | "no_start"> = new Map([
  ["contact_mismatch", "mismatch"],
  ["no_start", "no_start"],
]);

/** Whether a pin just signed is what the walk was for: where the contact moved, one of the identity held ends nothing (rule 35.4). */
function isWorthKeeping(device: PinsDevice, pin: Uint8Array, walk: Walk): boolean {
  if (walk.to === "end" || walk.to === "statement") {
    return true;
  }
  const checked = device.checkContactPin(pin);
  return checked.ok && (walk.to === "identity" ? (checked.rotations ?? 0) > walk.rotations : isFurther(reachOf(checked), walk.from));
}

/**
 * Starts the keeper where the build keeps contacts (`keeps`, the app's `RELEASE.peers`) and there is a chat, its client and a full device's
 * source; gives what stops it, or undefined where nothing was started.
 */
export function startPinKeeper(input: {
  readonly keeps: boolean;
  readonly chat: PinKeeperInput["chat"] | undefined;
  readonly client: PinKeeperInput["client"] | undefined;
  readonly source: PinSource | undefined;
  readonly mismatched?: PinKeeperInput["mismatched"];
  /** What the chats ask of whichever keeper runs (./pin-follows.ts). */
  readonly follows?: Pick<PinFollows, "over"> | undefined;
}): (() => void) | undefined {
  if (!input.keeps || input.chat === undefined || input.client === undefined || input.source === undefined) {
    return undefined;
  }
  const keeper = new PinKeeper({ chat: input.chat, client: input.client, source: input.source, mismatched: input.mismatched });
  const end = input.follows?.over(keeper);
  return () => {
    end?.();
    keeper.dispose();
  };
}
