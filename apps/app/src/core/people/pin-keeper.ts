// The pin keeper: a full device hands each of its contact pins to the person's Sylo, and signs them again where they fell behind (the
// people spec, rules 35 and 45; client protocol, rules 1112 and 1113; home spec, rule 78). The pins live in the person's own records (rule
// 35.2: scope `core`, kind `contact-pin`, id the contact's account id, the sealed body the pin's bytes), so every full device of theirs has
// them; the Sylo's contacts list is a working copy that a move home, a move back to the cloud, a fresh cloud object or a rotation of the
// account's own leaves empty or behind (rule 45: no package carries the lists, and a rotation empties them). So on each connection to the
// Sylo that speaks `contacts`, and on each `contacts` frame that changed, this device compares the Sylo's list with its records, and:
// - hands over each pin the Sylo lacks or holds behind, once the core checked it against this device's own chain (`verify_contact_pin`);
// - for a pin a rotation of the account's own made stale (rule 35.6), checks the contact again from the backend's record and signs anew;
// - for a contact the Sylo walked `ahead` of its pin over `set` statements (rule 1112), walks the line from its own pin and signs there.
// At most 10 adds a second. It keeps no state of its own that matters: each pass starts from the records and the list as they are, so one
// cut off by a lost connection is taken up by the next, and a pin the Sylo holds already is never sent again. Never on a web device or a
// companion, which sign no pin (crypto objects spec, rules 344 and 349): their `PinSource` gives no device. Behind `RELEASE.peers`.
//
// What this device signs and checks is the crypto core's (core/device/app-device.ts, `pinsDevice`); this module decides when to ask.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type Answered, type DevicesRoutes, devicesRoutes, readCoreRecord, type StoredRecord } from "../devices/backend.ts";
import type { ProvenRequest, RecordContext } from "../devices/device.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { ContactsChat, ContactsClient, ListEntry } from "./contacts-client.ts";
import { type RecordRefused, type RecordTarget, readOwnRecord } from "./own-line.ts";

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
/** How often one contact's record is read from the backend at most (as the Sylo's own reads, people spec rule 35.7). */
export const PERSON_EVERY_MS = 600_000;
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

export type PinSigned = { readonly ok: true; readonly pin: Uint8Array } | { readonly ok: false; readonly code: string };

/** This device's part in the pins: a full device's only (`AppDevice.pinsDevice`). */
export interface PinsDevice {
  account(): Uint8Array;
  /** The core's `verify_contact_pin` against this device's own chain, and against `held` when given. */
  checkContactPin(pin: Uint8Array, held?: Uint8Array): PinChecked;
  /** Checks the contact (`verify_person`) and signs a pin of what the check gives, with the background key; nothing is sent. */
  signContactPin(input: SignPinInput): PinSigned;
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
): PinSource {
  return {
    device,
    routes: devicesRoutes({ ...target, edgeOrigin: "" }),
    person: (account) => readOwnRecord(target, account),
    record: (account) => readCoreRecord(target, PIN_KIND, account),
    blocked,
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

/** Every pin this device's records keep, each opened at its own address and version; one that doesn't open, or isn't a pin's size, is left out. */
export async function readPins(device: PinsDevice, routes: Pick<DevicesRoutes, "records">): Promise<Answered<readonly KeptPin[]>> {
  const listed = await routes.records(PIN_KIND);
  if (!listed.ok) {
    return listed;
  }
  const kept: KeptPin[] = [];
  for (const record of listed.value) {
    const pin = device.openRecord(PIN_SCOPE, pinContext(record.id, record.version), record.envelope);
    const account = decodeBase64url(record.id);
    if (pin !== undefined && pin.length > 0 && pin.length <= MAX_PIN_BYTES && account?.length === 32) {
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
  /** The tests' clock. */
  readonly now?: () => number;
  readonly later?: Later;
}

/** Where the Sylo walked a contact to past its pin (rule 1112): the statement's number and id (b64u). */
interface Ahead {
  readonly n: number;
  readonly line: string;
}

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
  readonly #now: () => number;
  readonly #later: Later;
  readonly #stops: (() => void)[] = [];
  /** When the adds of the last second went. */
  #sent: number[] = [];
  /** The pins the Sylo refused on this connection (`account:pin`): not sent again until the next one. */
  readonly #refused = new Set<string>();
  /** When each contact's record was last read from the backend, by account. */
  readonly #personAt = new Map<string, number>();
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
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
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
    if (this.#disposed || !this.#chat.takesContacts) {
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
          await this.#once().catch(() => appLog.record("people.pins", { outcome: "failed", step: "pass" }));
        } while (this.#again && !this.#gone());
      } finally {
        this.#running = false;
      }
    })();
  }

  /** Waits until `PASS_GAP_MS` passed since the last pass started. */
  async #gap(): Promise<void> {
    const since = this.#passAt === undefined ? undefined : this.#now() - this.#passAt;
    if (since !== undefined && since >= 0 && since < PASS_GAP_MS) {
      await new Promise<void>((resolve) => this.#later(PASS_GAP_MS - since, resolve));
    }
  }

  #gone(): boolean {
    return this.#disposed || !this.#chat.takesContacts;
  }

  async #once(): Promise<void> {
    const device = await this.#source.device();
    if (device === undefined || this.#gone()) {
      return;
    }
    const kept = await readPins(device, this.#source.routes);
    if (!kept.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "records", code: kept.code });
      return;
    }
    if (kept.value.length === 0 || this.#gone()) {
      return;
    }
    const blocked = await this.#source.blocked();
    if (!blocked.ok) {
      // nothing goes on a guess about whom the person blocked
      appLog.record("people.pins", { outcome: "failed", step: "blocks", code: blocked.code });
      return;
    }
    const served = await this.#client.list("contacts");
    if (!served.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "list", code: served.code });
      return;
    }
    const tally: Tally = { handed: 0, signed: 0, refused: 0, skipped: 0 };
    await this.#handAll(device, kept.value, served.entries, blocked.value, tally);
    if (tally.handed + tally.signed + tally.refused + tally.skipped > 0) {
      appLog.record("people.pins", { outcome: "pass", handed: tally.handed, signed: tally.signed, refused: tally.refused, skipped: tally.skipped });
    }
  }

  /** Each kept pin the Sylo lacks or holds behind, signed anew where it must be, read again and handed over; none of a blocked account. */
  async #handAll(device: PinsDevice, kept: readonly KeptPin[], served: readonly ListEntry[], blocked: ReadonlySet<string>, tally: Tally): Promise<void> {
    const held = new Map(served.map((entry) => [entry.account, entry]));
    const ahead = this.#aheadOf();
    for (const record of kept) {
      if (blocked.has(record.account)) {
        tally.skipped += 1;
        continue;
      }
      const pin = this.#gone() ? undefined : await this.#pinFor(device, record, held.get(record.account), ahead.get(record.account), tally);
      const still = pin !== undefined && (await this.#stillKept(device, record.account, pin, tally));
      if (this.#gone() || (still && pin !== undefined && (await this.#hand(record.account, pin, tally)) === "stop")) {
        break;
      }
    }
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
    const pin = await this.#current(device, record, ahead, tally);
    if (pin === undefined) {
      return undefined;
    }
    const text = encodeBase64url(pin);
    if (served?.pin === text || this.#refused.has(`${record.account}:${text}`)) {
      return undefined;
    }
    if (served?.pin !== undefined && pin === record.pin) {
      // the Sylo holds another pin: one at or past this one (another of the person's devices signed it) is left as it is
      const theirs = decodeBase64url(served.pin);
      const checked = theirs === undefined ? undefined : device.checkContactPin(theirs, pin);
      if (checked?.ok === true && encodeBase64url(checked.contact) === record.account) {
        return undefined;
      }
    }
    return pin;
  }

  /** The pin this device keeps for `record`, or one signed anew where a rotation of the account's own or the Sylo's walk asks for it. */
  async #current(device: PinsDevice, record: KeptPin, ahead: Ahead | undefined, tally: Tally): Promise<Uint8Array | undefined> {
    const contact = decodeBase64url(record.account);
    const checked = device.checkContactPin(record.pin);
    if (contact === undefined || (checked.ok && encodeBase64url(checked.contact) !== record.account)) {
      // a pin of another account under this one's id: nobody's to hand over
      tally.skipped += 1;
      return undefined;
    }
    if (checked.ok) {
      const line = ahead === undefined || checked.n >= ahead.n ? undefined : decodeBase64url(ahead.line);
      const signed = ahead === undefined || line === undefined ? undefined : await this.#signAgain(device, record, contact, { n: ahead.n, line }, tally);
      // a line not served that far yet (`stale_line`), or another statement there (`contact_mismatch`): the pin held is handed over as it is
      return signed ?? record.pin;
    }
    if (checked.code === "stale_pin") {
      // a rotation of the account's own made it stale (rule 35.6): the contact is checked again, and the pin signed anew
      return this.#signAgain(device, record, contact, undefined, tally);
    }
    // a pin no device of this account's now signed, or one that doesn't read: never a starting point (rule 349)
    tally.skipped += 1;
    appLog.record("people.pins", { outcome: "skipped", step: "check", code: checked.code });
    return undefined;
  }

  /** Checks the contact against the backend's record and signs a pin, kept in the records before it goes anywhere; undefined when none was had. */
  async #signAgain(
    device: PinsDevice,
    record: KeptPin,
    contact: Uint8Array,
    at: { readonly n: number; readonly line: Uint8Array } | undefined,
    tally: Tally,
  ): Promise<Uint8Array | undefined> {
    const last = this.#personAt.get(record.account);
    const now = this.#now();
    if (last !== undefined && now >= last && now - last < PERSON_EVERY_MS) {
      // read lately: a Sylo that keeps asking makes no more reads than its own rule allows it (people spec, rule 35.7)
      appLog.record("people.pins", { outcome: "skipped", step: "person", code: "too_soon" });
      return undefined;
    }
    if (this.#reads >= PERSON_READS_PER_PASS) {
      // the rest in the next pass, `PASS_GAP_MS` on
      this.#again = true;
      return undefined;
    }
    this.#reads += 1;
    this.#personAt.set(record.account, now);
    const read = await this.#source.person(contact);
    if (!read.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "person", code: read.code });
      return undefined;
    }
    const signed = device.signContactPin({ contact, line: read.line, card: read.card, from: record.pin, ...(at === undefined ? {} : { at }) });
    if (!signed.ok) {
      tally.skipped += 1;
      appLog.record("people.pins", { outcome: "skipped", step: at === undefined ? "sign" : "ahead", code: signed.code });
      return undefined;
    }
    // kept first: a pin the Sylo holds and the records don't would be signed again at every pass
    const written = await writePin(device, this.#source.routes, record.account, record.version, signed.pin);
    if (!written.ok) {
      appLog.record("people.pins", { outcome: "failed", step: "write", code: written.code });
      if (written.code === "version_conflict" && this.#conflicts < MOST_CONFLICTS) {
        // another device moved the record: the next pass reads what it wrote, and may sign again
        this.#conflicts += 1;
        this.#personAt.delete(record.account);
        this.#again = true;
      }
      return undefined;
    }
    tally.signed += 1;
    return signed.pin;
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

/**
 * Starts the keeper where the build keeps contacts (`keeps`, the app's `RELEASE.peers`) and there is a chat, its client and a full device's
 * source; gives what stops it, or undefined where nothing was started.
 */
export function startPinKeeper(input: {
  readonly keeps: boolean;
  readonly chat: PinKeeperInput["chat"] | undefined;
  readonly client: PinKeeperInput["client"] | undefined;
  readonly source: PinSource | undefined;
}): (() => void) | undefined {
  if (!input.keeps || input.chat === undefined || input.client === undefined || input.source === undefined) {
    return undefined;
  }
  const keeper = new PinKeeper({ chat: input.chat, client: input.client, source: input.source });
  return () => keeper.dispose();
}
