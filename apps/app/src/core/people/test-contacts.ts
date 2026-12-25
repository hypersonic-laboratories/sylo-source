// Stand-ins for the tests of the contacts client, the pin keeper and the blocks told to the Sylo: the part of a person's Sylo that keeps the
// three lists (client protocol, rules 1112 and 1113), a full device whose pins are opaque bytes it reads back, and the `core` records.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ContactsFrame } from "@sylo/protocol/client/frames";
import type { Answered, Applied, RecordChange, StoredRecord } from "../devices/backend.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import type { ContactList, ContactsChange, ContactsChat, ContactsEvent } from "./contacts-client.ts";
import { FurthestPins, type PinPlace } from "./furthest-pins.ts";
import type { PinChecked, PinSigned, PinSource, PinsDevice, SignPinInput } from "./pin-keeper.ts";

/** An account id: b64u of 32 bytes, each `n`. */
export function accountOf(n: number): string {
  return encodeBase64url(new Uint8Array(32).fill(n));
}

/** Lets every answer the stand-ins give in a microtask come. */
export async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

/** The part of a Sylo that keeps the lists: what it holds, what it answers, and what it was sent. */
export class FakeSylo implements ContactsChat {
  takesContacts: boolean = true;
  contactsHeard: ContactsFrame | undefined;
  /** The contacts list: account → pin (b64u), and each one's state. */
  readonly contacts = new Map<string, string>();
  readonly states = new Map<string, "ok" | "moved" | "changed" | "ahead">();
  readonly blocked = new Set<string>();
  /** Every `contacts_set` sent, and when (`Date.now()`). */
  readonly sets: (ContactsChange & { readonly at: number })[] = [];
  readonly gets: { readonly list: ContactList; readonly after?: string }[] = [];
  /** The contacts that wait on a device (rule 1112), as the next `contacts` frame says them. */
  waiting: ContactsFrame["waiting"] = [];
  /** Refuses a pin with this, when set: what a server's check of a pin would answer. */
  refuse: ((account: string, pin: string) => string | undefined) | undefined;
  /** Answers nothing at all (the frames are lost). */
  silent: boolean = false;
  /** How many lock-outs of the contact's a pin knows of: a stand-in's own word for it, or what the core reads in a real one. */
  rotationsOf: (pin: string) => number = (pin) => readPin(pin).rotations ?? 0;
  readonly #listeners = new Set<(event: ContactsEvent) => void>();
  readonly #changed = new Set<() => void>();

  onContacts = (listener: (event: ContactsEvent) => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  subscribe = (listener: () => void) => {
    this.#changed.add(listener);
    return () => this.#changed.delete(listener);
  };

  /** Whether the connection is open, whatever it speaks. */
  isOpen: boolean = true;

  /** A new connection, with the sync's `contacts` frame. */
  connect(): void {
    this.takesContacts = true;
    this.isOpen = true;
    for (const listener of [...this.#changed]) {
      listener();
    }
    this.tell();
  }

  /** A new connection to a Sylo too old to speak `contacts`: open, with no lists on it. */
  connectOld(): void {
    this.takesContacts = false;
    this.isOpen = true;
    this.contactsHeard = undefined;
    for (const listener of [...this.#changed]) {
      listener();
    }
  }

  /** The connection goes. */
  disconnect(): void {
    this.takesContacts = false;
    this.isOpen = false;
    this.contactsHeard = undefined;
    for (const listener of [...this.#changed]) {
      listener();
    }
  }

  /** The `contacts` frame, sent again on each change (rule 1112). */
  tell(): void {
    const frame: ContactsFrame = {
      type: "contacts",
      blocked: this.blocked.size,
      muted: 0,
      contacts: this.contacts.size,
      waiting: this.waiting,
      openable: 0,
      notOpened: 0,
    };
    this.contactsHeard = frame;
    this.#emit({ kind: "contacts", contacts: frame });
  }

  #emit(event: ContactsEvent): void {
    for (const listener of [...this.#listeners]) {
      listener(event);
    }
  }

  contactsGet(list: ContactList, limit: number, after?: string): boolean {
    if (!this.takesContacts) {
      return false;
    }
    this.gets.push({ list, ...(after === undefined ? {} : { after }) });
    void Promise.resolve().then(() => {
      if (this.silent || !this.takesContacts) {
        return;
      }
      const order = (a: string, b: string): number => compare(decodeBase64url(a) ?? new Uint8Array(), decodeBase64url(b) ?? new Uint8Array());
      const ids = this.#ids(list).sort(order);
      const past = after === undefined ? ids : ids.filter((id) => order(id, after) > 0);
      const page = past.slice(0, limit);
      const entries =
        list === "contacts"
          ? page.map((account) => ({ account, state: this.states.get(account) ?? "ok", pin: this.contacts.get(account) ?? "" }))
          : page.map((account) => ({ account }));
      this.#emit({ kind: "contacts_page", page: { type: "contacts_page", list, entries, more: past.length > limit } });
    });
    return true;
  }

  contactsSet(change: ContactsChange): boolean {
    if (!this.takesContacts) {
      return false;
    }
    this.sets.push({ ...change, at: Date.now() });
    void Promise.resolve().then(() => {
      if (this.silent || !this.takesContacts) {
        return;
      }
      const refused = change.list === "contacts" && change.op === "add" ? this.refuse?.(change.account, change.pin ?? "") : undefined;
      if (refused !== undefined) {
        this.#emit({ kind: "contacts_result", result: { type: "contacts_result", requestId: change.requestId, code: "invalid_pin", detail: refused } });
        return;
      }
      this.#apply(change);
      this.#emit({ kind: "contacts_result", result: { type: "contacts_result", requestId: change.requestId, ok: true } });
      this.tell();
    });
    return true;
  }

  #ids(list: ContactList): string[] {
    if (list === "contacts") {
      return [...this.contacts.keys()];
    }
    return list === "blocked" ? [...this.blocked] : [];
  }

  /** Says of a contact that they rotated (rule 1112): their pin's line holds a handoff, or a card of theirs didn't verify under it. */
  move(account: string): void {
    this.states.set(account, "moved");
    this.waiting = [...this.waiting.filter((each) => each.account !== account), { account, state: "moved" }];
    this.tell();
  }

  #apply(change: ContactsChange): void {
    if (change.list === "blocked") {
      if (change.op === "add") {
        this.blocked.add(change.account);
      } else {
        this.blocked.delete(change.account);
      }
      return;
    }
    if (change.list !== "contacts") {
      return;
    }
    if (change.op === "remove") {
      this.contacts.delete(change.account);
      return;
    }
    const held = this.contacts.get(change.account);
    this.contacts.set(change.account, change.pin ?? "");
    // a pin of the same identity ends no move (people spec, rule 35.4)
    if (this.states.get(change.account) === "moved" && held !== undefined && this.rotationsOf(held) === this.rotationsOf(change.pin ?? "")) {
      return;
    }
    this.states.delete(change.account);
    this.waiting = this.waiting.filter((each) => each.account !== change.account);
  }

  /** The adds to `contacts` sent, by account. */
  adds(): string[] {
    return this.sets.filter((each) => each.list === "contacts" && each.op === "add").map((each) => each.account);
  }
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  return a.length - b.length;
}

/** What a stand-in pin says: for whom, at which statement of their line, signed under which count of the account's own rotations, by whom. */
export interface FakePin {
  readonly contact: string;
  readonly n: number;
  readonly own: number;
  readonly by: string;
  /** How many times the contact had locked a device out there: none when left out. */
  readonly rotations?: number;
  /** Which line of the contact's it is of, by its statement 0, and when it was signed: the first one, at no time, when left out. */
  readonly first?: number;
  readonly at?: number;
  /** The epoch of the newest card met there: 1 when left out. */
  readonly epoch?: number;
  /** Which statement stands at `n`, where it isn't the line's own: one another signer made in its place. */
  readonly beside?: number;
}

/** A served line that isn't the one a pin was made on: it began again, with another statement 0. */
export const ANOTHER_LINE = 0xff;

export function fakePin(pin: FakePin): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(pin));
}

export function readPin(bytes: Uint8Array | string): FakePin {
  const raw = typeof bytes === "string" ? (decodeBase64url(bytes) ?? new Uint8Array()) : bytes;
  return JSON.parse(new TextDecoder().decode(raw)) as FakePin;
}

const lineOf = ({ n, beside }: FakePin): Uint8Array => new Uint8Array(32).fill(beside ?? n);

/** A full device whose pins are opaque stand-ins: stale once the account rotated after they were signed, behind a held one at a lower `n`. */
export class FakePinsDevice implements PinsDevice {
  /** The account's own rotations now. */
  own: number = 0;
  readonly signs: SignPinInput[] = [];
  readonly name: string;
  constructor(name = "phone") {
    this.name = name;
  }

  account(): Uint8Array {
    return new Uint8Array(32).fill(99);
  }

  checkContactPin(pin: Uint8Array, held?: Uint8Array): PinChecked {
    let read: FakePin;
    try {
      read = readPin(pin);
    } catch {
      return { ok: false, code: "invalid_object" };
    }
    if (read.own !== this.own) {
      return { ok: false, code: "stale_pin" };
    }
    if (held !== undefined && readPin(held).n > read.n) {
      return { ok: false, code: "stale_pin" };
    }
    const contact = decodeBase64url(read.contact) ?? new Uint8Array();
    return { ok: true, contact, n: read.n, line: lineOf(read), epoch: 1, rotations: read.rotations ?? 0 };
  }

  pinPlace(contact: Uint8Array, pin: Uint8Array): PinPlace | undefined {
    let read: FakePin;
    try {
      read = readPin(pin);
    } catch {
      return undefined;
    }
    const { n, rotations = 0, first = 0, at = 0, epoch = 1 } = read;
    return read.contact === encodeBase64url(contact) ? { first: new Uint8Array(32).fill(first), n, line: lineOf(read), rotations, epoch, at } : undefined;
  }

  isPinStart(contact: Uint8Array, pin: Uint8Array): boolean {
    const read = this.pinPlace(contact, pin) === undefined ? undefined : readPin(pin);
    return read !== undefined && (read.own === this.own || read.by === this.name);
  }

  signContactPin(input: SignPinInput): PinSigned {
    this.signs.push(input);
    const from = input.from === undefined ? undefined : readPin(input.from);
    if (input.from !== undefined && !this.isPinStart(input.contact, input.from)) {
      return { ok: false, code: "no_start" };
    }
    if (input.line[0]?.[0] === ANOTHER_LINE) {
      return { ok: false, code: "contact_mismatch" };
    }
    if (input.at !== undefined && input.line.length <= input.at.n) {
      return { ok: false, code: "stale_line" };
    }
    const n = input.at?.n ?? input.line.length - 1;
    const rotations = (from?.rotations ?? 0) + input.line.slice((from?.n ?? 0) + 1, n + 1).filter((statement) => statement[1] === 1).length;
    if (input.card === undefined) {
      return { ok: false, code: "no_card" };
    }
    if (input.card[0] !== rotations) {
      return { ok: false, code: (input.card[0] ?? 0) < rotations ? "old_identity" : "bad_signature" };
    }
    return { ok: true, pin: fakePin({ contact: encodeBase64url(input.contact), n, own: this.own, by: this.name, rotations }) };
  }

  requestProof(): Uint8Array {
    return new Uint8Array(1);
  }

  sealRecord(_scope: string, _ctx: unknown, plaintext: Uint8Array): Uint8Array {
    return plaintext;
  }

  openRecord(_scope: string, _ctx: unknown, envelope: Uint8Array): Uint8Array {
    return envelope;
  }
}

/** The person's `core` records of kind `contact-pin`, and the backend's record of each contact: a line of `lines.get(account)` statements. */
export class FakePinSource implements PinSource {
  readonly records: Map<string, { version: number; envelope: Uint8Array }>;
  readonly lines = new Map<string, number>();
  /** The numbers of the statements of each contact's line that are a handoff, a device they locked out. */
  readonly handoffs = new Map<string, readonly number[]>();
  /** The rotations of the card served for a contact, where it isn't that of the line served; undefined for none at all. */
  readonly cards = new Map<string, number | undefined>();
  /** The contacts whose line began again. */
  readonly startedOver = new Set<string>();
  /** Whose record was read, and when. */
  readonly people: string[] = [];
  readonly readAt: number[] = [];
  /** What the device notes of the pins it met, in a store of its own. */
  readonly store: DeviceStore;
  readonly furthest: FurthestPins;
  /** The backend can't be reached for a contact's record. */
  down: boolean = false;
  device: () => Promise<PinsDevice | undefined>;

  /** `other` is the source of another device of the same person's: the same records, at the same backend. With its `store`, it is that one started again. */
  constructor(device: PinsDevice | undefined, other?: FakePinSource, store: DeviceStore = memoryStore()) {
    this.device = async () => device;
    this.store = store;
    this.furthest = new FurthestPins(store);
    this.records = other?.records ?? new Map<string, { version: number; envelope: Uint8Array }>();
    this.lines = other?.lines ?? this.lines;
    this.handoffs = other?.handoffs ?? this.handoffs;
  }

  /** A contact locks a device out: their line goes on with a handoff, and their card is of the new identity. */
  lockOut(account: string): void {
    const n = this.lines.get(account) ?? 1;
    this.lines.set(account, n + 1);
    this.handoffs.set(account, [...(this.handoffs.get(account) ?? []), n]);
  }

  /** Keeps `pin` as the record of its contact. */
  keep(pin: FakePin): void {
    const was = this.records.get(pin.contact)?.version ?? 0;
    this.records.set(pin.contact, { version: was + 1, envelope: fakePin(pin) });
  }

  pinOf(account: string): FakePin | undefined {
    const record = this.records.get(account);
    return record === undefined ? undefined : readPin(record.envelope);
  }

  readonly routes = {
    records: async (kind: string): Promise<Answered<readonly StoredRecord[]>> =>
      kind === "contact-pin"
        ? { ok: true, value: [...this.records].map(([id, record]) => ({ id, version: record.version, envelope: record.envelope })) }
        : { ok: true, value: [] },
    changeset: async (changes: readonly RecordChange[]): Promise<Applied> => {
      for (const change of changes) {
        const was = this.records.get(change.id)?.version ?? 0;
        if (change.version !== was + 1) {
          return { ok: false as const, code: "version_conflict" as const, conflicts: [{ index: 0, version: was }] };
        }
        if (change.op === "put") {
          this.records.set(change.id, { version: change.version, envelope: change.envelope });
        }
      }
      return { ok: true as const };
    },
  };

  /** The accounts the person blocked, as the backend lists them; `blocksFail` makes that list unreadable. */
  readonly blocks = new Set<string>();
  blocksFail: boolean = false;
  /** How many times a record was read again on its own, before an add. */
  rereads: number = 0;

  async record(account: string): Promise<Answered<StoredRecord | undefined>> {
    this.rereads += 1;
    const record = this.records.get(account);
    return { ok: true, value: record === undefined ? undefined : { id: account, version: record.version, envelope: record.envelope } };
  }

  async blocked(): Promise<Answered<ReadonlySet<string>>> {
    return this.blocksFail ? { ok: false, code: "network" } : { ok: true, value: new Set(this.blocks) };
  }

  async person(
    account: Uint8Array,
  ): Promise<
    { readonly ok: true; readonly line: readonly Uint8Array[]; readonly card: Uint8Array | undefined } | { readonly ok: false; readonly code: string }
  > {
    const id = encodeBase64url(account);
    this.people.push(id);
    this.readAt.push(Date.now());
    if (this.down) {
      return { ok: false, code: "network" };
    }
    const length = this.lines.get(id) ?? 1;
    const handoffs = this.handoffs.get(id) ?? [];
    const line = Array.from({ length }, (_, n) => Uint8Array.of(n, handoffs.includes(n) ? 1 : 0));
    const rotations = this.cards.has(id) ? this.cards.get(id) : handoffs.length;
    return {
      ok: true,
      line: this.startedOver.has(id) ? [Uint8Array.of(ANOTHER_LINE), ...line.slice(1)] : line,
      card: rotations === undefined ? undefined : Uint8Array.of(rotations),
    };
  }
}
