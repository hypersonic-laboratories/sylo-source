// Stand-ins for the tests of the contacts client, the pin keeper and the blocks told to the Sylo: the part of a person's Sylo that keeps the
// three lists (client protocol, rules 1112 and 1113), a full device whose pins are opaque bytes it reads back, and the `core` records.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ContactsFrame } from "@sylo/protocol/client/frames";
import type { Answered, Applied, RecordChange, StoredRecord } from "../devices/backend.ts";
import type { ContactList, ContactsChange, ContactsChat, ContactsEvent } from "./contacts-client.ts";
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

  /** A new connection, with the sync's `contacts` frame. */
  connect(): void {
    this.takesContacts = true;
    for (const listener of [...this.#changed]) {
      listener();
    }
    this.tell();
  }

  /** The connection goes. */
  disconnect(): void {
    this.takesContacts = false;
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
    this.contacts.set(change.account, change.pin ?? "");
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
}

export function fakePin(pin: FakePin): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(pin));
}

export function readPin(bytes: Uint8Array | string): FakePin {
  const raw = typeof bytes === "string" ? (decodeBase64url(bytes) ?? new Uint8Array()) : bytes;
  return JSON.parse(new TextDecoder().decode(raw)) as FakePin;
}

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
    return { ok: true, contact: decodeBase64url(read.contact) ?? new Uint8Array(), n: read.n, line: new Uint8Array(32).fill(read.n), epoch: 1 };
  }

  signContactPin(input: SignPinInput): PinSigned {
    this.signs.push(input);
    if (input.at !== undefined && input.line.length <= input.at.n) {
      return { ok: false, code: "stale_line" };
    }
    const n = input.at?.n ?? input.line.length - 1;
    return { ok: true, pin: fakePin({ contact: encodeBase64url(input.contact), n, own: this.own, by: this.name }) };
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
  readonly records = new Map<string, { version: number; envelope: Uint8Array }>();
  readonly lines = new Map<string, number>();
  readonly people: string[] = [];
  device: () => Promise<PinsDevice | undefined>;

  constructor(device: PinsDevice | undefined) {
    this.device = async () => device;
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

  async person(account: Uint8Array): Promise<{ readonly ok: true; readonly line: readonly Uint8Array[]; readonly card: Uint8Array | undefined }> {
    const id = encodeBase64url(account);
    this.people.push(id);
    const length = this.lines.get(id) ?? 1;
    return { ok: true, line: Array.from({ length }, (_, n) => Uint8Array.of(n)), card: Uint8Array.of(1) };
  }
}
