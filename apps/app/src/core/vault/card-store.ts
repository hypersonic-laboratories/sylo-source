// The card store on this device (crypto objects spec, rules 148 to 153): the person's own cards, kept as `vault` records of the kind `card` that
// only their full devices open, synced through the backend, which can't open them, and never read or written by your Sylo, which knows
// nothing of them. It holds each record's envelope and the labels the core opens alone (rule 150): a card's number and address stay in the
// core, and reach this code only when the person asks to see the card. No card's code is ever kept here, sealed or not (rule 149).
// The vault on this device (vault-core.ts) adds the vault to the account's chain first; the cards go under the same `vault` scope. Nothing
// is kept on the device but the highest version met of each card (ids and numbers); what a write stopped at goes to the app's log as codes.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { type AuditSink, emitSafely } from "@sylo/protocol/client/audit-sink";
import { appLog } from "../diagnostics/app-log.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { randomBytes } from "../platform/random.ts";
import { BackendUnreachable } from "../recovery/backend.ts";
import { type CardFieldProblem, type CardFields, cardContents } from "./card-items.ts";
import type { CardAddress, CardBrand, CardContents, CardKeys, CardLabels, CardPaid, CardRecord, CardSend, PaymentRequest } from "./card-keys.ts";
import type { Answer, PageCheck, PresenceClass } from "./keys.ts";
import { checkPerson } from "./person-check.ts";
import type { StoredItem, VaultRecords } from "./records.ts";
import type { VaultCore, VaultStatus } from "./vault-core.ts";

/** What an Edit hands over: the number and the name may be left out, which keeps the ones the card holds; one given is checked as an Add checks it. */
export type CardEdit = Omit<CardFields, "number" | "name"> & { readonly number?: string; readonly name?: string };

/** A card as a screen shows it: its brand, last four, expiry, the name on it and what the person calls it, never its number or address. */
export interface CardView {
  readonly id: string;
  readonly brand: CardBrand;
  readonly last4: string;
  readonly month: number;
  readonly year: number;
  readonly name: string;
  readonly title?: string;
  /** When its version was written. */
  readonly at: number;
}

export interface CardSnapshot {
  readonly status: VaultStatus;
  readonly cards: readonly CardView[];
  /** The presence key that checks the person here: a card is shown or paid with only on a device with a biometric one. */
  readonly presence: PresenceClass;
  /** Whether this device's core can send a card to a processor: a phone's, once its keys are in its hardware. */
  readonly sends: boolean;
}

/**
 * Why the card store didn't do what was asked: a part of what was typed breaks its rule (`number`, `expiry`, `name`, `address`, `title`); the
 * card isn't held any more (`gone`); the person dismissed the check (`cancelled`); this device checks with a passcode, which waits the vault's
 * delay (`passcode`); no biometric check is set up (`no_check`); or the store can't be written now (`unavailable`, `offline`, `update`,
 * `refused` with the backend's answer).
 */
export type CardRefusal = CardFieldProblem | "gone" | "cancelled" | "failed" | "passcode" | "no_check" | "unavailable" | "offline" | "update" | "refused";

export type CardOutcome<T = Readonly<Record<never, never>>> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: CardRefusal };

/** A card opened whole for the person to see it on this device, after the person check (the biometric one, or a page check on a software-key device): held on screen alone; the screen alone decides what is done with it next. */
export interface ShownCard {
  readonly number: string;
  readonly month: number;
  readonly year: number;
  readonly name: string;
  readonly address: CardAddress | null;
}

export interface CardStoreInput {
  /** This device's card keys while it is the session's account's, or undefined where it can't hold cards. */
  readonly keys: () => Promise<CardKeys | undefined>;
  /** The vault on this device: it adds the vault to the account's chain, which the cards are sealed under. */
  readonly vault: VaultCore;
  readonly records: VaultRecords;
  readonly store: DeviceStore;
  readonly now?: () => number;
  readonly newId?: () => string;
  /** Where the vault's audit events go (client protocol, rule 654): a card added or removed, its id and the outcome, nothing of it. */
  readonly audit?: AuditSink;
  /** The page's own check of the person, for a device whose keys ask nobody (the web and desktop builds); see `VaultCoreInput.pageCheck`. */
  readonly pageCheck?: (prompt: string) => Promise<PageCheck>;
}

interface Entry {
  readonly record: CardRecord;
  readonly envelope: Uint8Array;
}

/** Stand-ins for a number and a name an edit leaves out, so the early check looks at the parts that were typed alone (a valid test number and a plain name). */
const EARLY_NUMBER = "4242424242424242";
const EARLY_NAME = "Name";
const SEEN_KEY = "sylo.vault.cards.seen";
const NO_CARDS: readonly CardView[] = Object.freeze([]);
const KIND = "card" as const;

function newRecordId(): string {
  return encodeBase64url(randomBytes(16));
}

/** How the trail tells an outcome: done; refused for what was typed; failed for anything else (rule 654). */
function auditOutcomeOf(code: CardRefusal | undefined): "done" | "refused" | "failed" {
  if (code === undefined) {
    return "done";
  }
  return code === "number" || code === "expiry" || code === "name" || code === "address" || code === "title" ? "refused" : "failed";
}

export class CardStore {
  readonly #input: CardStoreInput;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  readonly #entries = new Map<string, Entry>();
  readonly #cards = new Map<string, CardView>();
  readonly #unsubscribe: () => void;
  #seen: Map<string, number> | undefined;
  #keys: CardKeys | undefined;
  #status: VaultStatus = "loading";
  #snapshot: CardSnapshot;
  #reading: Promise<void> | undefined;
  #vaultStatus: VaultStatus;
  #disposed: boolean = false;

  constructor(input: CardStoreInput) {
    this.#input = input;
    this.#now = input.now ?? Date.now;
    this.#newId = input.newId ?? newRecordId;
    this.#snapshot = { status: "loading", cards: NO_CARDS, presence: "none", sends: false };
    this.#vaultStatus = input.vault.getSnapshot().status;
    // The vault read ready: the cards are read with it, the chain then holding the vault they are sealed under.
    this.#unsubscribe = input.vault.subscribe(() => {
      const status = input.vault.getSnapshot().status;
      const wasReady = this.#vaultStatus === "ready";
      this.#vaultStatus = status;
      if (status === "ready" && !wasReady) {
        void this.refresh();
      } else if (status !== "ready" && status !== "offline" && status !== "loading") {
        this.#status = status;
        this.#publish();
      }
    });
  }

  getSnapshot = (): CardSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The keys the store was last read with: undefined until a read found them. */
  get keys(): CardKeys | undefined {
    return this.#keys;
  }

  card(id: string): CardView | undefined {
    return this.#cards.get(id);
  }

  /** Reads the cards again from the backend, the vault read first where it isn't ready; a read already on its way is the one waited for. */
  refresh(): Promise<void> {
    this.#reading ??= this.#read().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  /** Drops everything held: the labels, the envelopes and the keys' handle. */
  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe();
    this.#entries.clear();
    this.#cards.clear();
    this.#keys = undefined;
    this.#listeners.clear();
  }

  /**
   * Keeps a card the person typed on the Add a card form (rule 148): its number, expiry, name and billing address, never its code. Each part
   * is checked first, so the form says which is wrong; once sealed, nothing here holds the number.
   */
  async addCard(fields: CardFields): Promise<CardOutcome<{ readonly card: CardView }>> {
    const made = cardContents(fields);
    if (!made.ok) {
      this.#audit("vault.add", { code: made.field });
      return { ok: false, code: made.field };
    }
    const record: CardRecord = { id: this.#newId(), version: 1 };
    const keys = await this.#ready();
    if (!keys.ok) {
      this.#audit("vault.add", { code: keys.code, item: record.id });
      return keys;
    }
    const sealed = keys.keys.sealCard({ id: record.id, version: record.version, contents: made.contents, now: this.#now() });
    if (!sealed.ok) {
      appLog.record("vault.card", { outcome: "refused", step: "seal", code: logCode(sealed.code) });
      this.#audit("vault.add", { code: sealed.code === "invalid_object" ? "number" : "unavailable", item: record.id });
      return { ok: false, code: sealed.code === "invalid_object" ? "number" : "unavailable" };
    }
    const put = await this.#put(keys.keys, { op: "put", record, envelope: sealed.envelope });
    const card = put.ok ? this.#cards.get(record.id) : undefined;
    let code: CardRefusal | undefined = put.ok ? undefined : put.code;
    if (code === undefined && card === undefined) {
      code = "unavailable";
    }
    this.#audit("vault.add", { ...(code === undefined ? {} : { code }), item: record.id });
    return code === undefined && card !== undefined ? { ok: true, card } : { ok: false, code: code ?? "unavailable" };
  }

  /**
   * Seals card `id`'s next version with the details the person typed. What the form doesn't show is kept as it was: the number and the name
   * when `fields` leaves them out, the billing address unless `fields` carries one, and any member a later version added. The old card is
   * opened on this device for that alone; nothing of it leaves the device. No person check is made here (the form the person starts asks none, as
   * Add and Delete don't; an edit your Sylo asked for is checked by the form first). Refused for a card this store doesn't hold.
   */
  async editCard(id: string, fields: CardEdit): Promise<CardOutcome<{ readonly card: CardView }>> {
    const outcome = await this.#edit(id, fields);
    this.#audit("vault.edit", { ...(outcome.ok ? {} : { code: outcome.code }), item: id });
    return outcome;
  }

  async #edit(id: string, fields: CardEdit): Promise<CardOutcome<{ readonly card: CardView }>> {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return { ok: false, code: "gone" };
    }
    // what was typed is checked before the old card is opened: a part that breaks its rule refuses without touching the keys
    const early = cardContents({ ...fields, number: fields.number ?? EARLY_NUMBER, name: fields.name ?? EARLY_NAME });
    if (!early.ok) {
      return { ok: false, code: early.field };
    }
    const record: CardRecord = { id, version: entry.record.version + 1 };
    const keys = await this.#ready();
    if (!keys.ok) {
      return keys;
    }
    const contents = this.#editedContents(keys.keys, entry, fields);
    if (typeof contents === "string") {
      return { ok: false, code: contents };
    }
    const sealed = keys.keys.sealCard({ id, version: record.version, contents, now: this.#now() });
    if (!sealed.ok) {
      appLog.record("vault.card", { outcome: "refused", step: "seal", code: logCode(sealed.code) });
      // the number is blamed only when one was typed: a kept one that fails to seal is the card's, not the form's
      return { ok: false, code: sealed.code === "invalid_object" && fields.number !== undefined ? "number" : "unavailable" };
    }
    const put = await this.#put(keys.keys, { op: "put", record, envelope: sealed.envelope });
    if (!put.ok) {
      return put;
    }
    const card = this.#cards.get(id);
    return card === undefined ? { ok: false, code: "unavailable" } : { ok: true, card };
  }

  /**
   * An edit's contents: what was typed, with the number and the name the card holds where they were left empty, and what the form doesn't
   * show kept as it was. The old card is opened on this device for that alone. A refusal's code when it can't be opened or a part breaks its rule.
   */
  #editedContents(keys: CardKeys, entry: Entry, fields: CardEdit): CardContents | CardRefusal {
    const old = keys.openCard(entry.record, this.#seen?.get(entry.record.id), entry.envelope);
    if (!old.ok) {
      appLog.record("vault.card", { outcome: "refused", step: "open", code: logCode(old.code) });
      return "unavailable";
    }
    // absent keeps the sealed one; anything present, blank included, is a replacement and is checked as an Add checks it
    const number = fields.number ?? old.item.number;
    const name = fields.name ?? old.item.name;
    const made = cardContents({ ...fields, number, name });
    if (!made.ok) {
      return made.field;
    }
    const { address, ext } = old.item;
    return { ...made.contents, ...(fields.address !== undefined || address === null ? {} : { address }), ...(ext === null ? {} : { ext }) };
  }

  /** Deletes a card from the store, on every device. */
  async remove(id: string): Promise<CardOutcome> {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return { ok: false, code: "gone" };
    }
    const keys = await this.#ready();
    const outcome = keys.ok ? await this.#put(keys.keys, { op: "delete", record: { id, version: entry.record.version + 1 } }) : keys;
    this.#audit("vault.delete", { ...(outcome.ok ? {} : { code: outcome.code }), item: id });
    return outcome;
  }

  /**
   * Card `id` opened whole, for the person to see it on this device after the person check, which shows `prompt` (rule 150; a software-key device
   * may use a page check, which gates the screen and binds nothing): never on a device that checks with a passcode only. The caller holds it on screen alone.
   */
  async reveal(id: string, prompt: string): Promise<CardOutcome<{ readonly card: ShownCard }>> {
    const keys = this.#keys;
    const entry = this.#entries.get(id);
    if (keys === undefined) {
      return { ok: false, code: "unavailable" };
    }
    if (entry === undefined) {
      return { ok: false, code: "gone" };
    }
    const checked = await checkPerson(keys, prompt, this.#input.pageCheck);
    if (!checked.ok) {
      return { ok: false, code: checked.code };
    }
    const opened = keys.openCard(entry.record, this.#seen?.get(id), entry.envelope);
    if (!opened.ok) {
      return { ok: false, code: "gone" };
    }
    const { number, month, year, name, address } = opened.item;
    return { ok: true, card: { number, month, year, name, address: address === null ? null : { ...address } } };
  }

  /** The purchase's action object for card `id` and a payment request (rule 154): the card only as its record's id, which the core blinds. */
  action(id: string, request: PaymentRequest, exp: number): Answer<{ readonly action: Uint8Array; readonly id: Uint8Array }> | undefined {
    const keys = this.#keys;
    if (keys === undefined || !this.#entries.has(id)) {
      return undefined;
    }
    return keys.cardAction({ request, card: id, exp });
  }

  /** Card `id` sent for an approved purchase, from its record inside the core (rule 161), off the JavaScript thread: its number never
   * reaches this code. Undefined, with nothing sent, for a card this store doesn't hold. */
  pay(id: string, send: CardSend): Promise<Answer<CardPaid>> | undefined {
    const keys = this.#keys;
    const entry = this.#entries.get(id);
    if (keys === undefined || entry === undefined) {
      return undefined;
    }
    return keys.payWithCard({ ...send, record: entry.record, seen: this.#seen?.get(id), envelope: entry.envelope });
  }

  /** One audit event for an action of the person's here: what was done to a card, its id, the outcome, and nothing of the card. */
  #audit(action: "vault.add" | "vault.edit" | "vault.delete", about: { readonly code?: CardRefusal; readonly item?: string }): void {
    const event: AuditEvent = {
      at: this.#now(),
      actor: "person",
      action,
      kind: KIND,
      outcome: auditOutcomeOf(about.code),
      ...(about.item === undefined ? {} : { item: about.item }),
    };
    if (this.#input.audit !== undefined) {
      emitSafely(this.#input.audit, event);
    }
  }

  /** The keys to write with: the vault on this device read ready (its chain holding the vault), and this device's card keys for it. */
  async #ready(): Promise<{ readonly ok: true; readonly keys: CardKeys } | { readonly ok: false; readonly code: CardRefusal }> {
    if (this.#input.vault.getSnapshot().status !== "ready") {
      await this.#input.vault.refresh();
    }
    const status = this.#input.vault.getSnapshot().status;
    const keys = status === "ready" ? await this.#input.keys().catch(() => undefined) : undefined;
    if (keys === undefined) {
      const code: CardRefusal = status === "offline" || status === "update" ? status : "unavailable";
      appLog.record("vault.card", { outcome: "refused", step: "keys", status });
      return { ok: false, code };
    }
    this.#keys = keys;
    return { ok: true, keys };
  }

  /** One put or delete of a card's record, proven by this device, then held or forgotten here. */
  async #put(
    keys: CardKeys,
    change: { readonly op: "put"; readonly record: CardRecord; readonly envelope: Uint8Array } | { readonly op: "delete"; readonly record: CardRecord },
  ): Promise<CardOutcome> {
    const { id, version } = change.record;
    const sent =
      change.op === "put" ? { op: "put" as const, kind: KIND, id, version, envelope: change.envelope } : { op: "delete" as const, kind: KIND, id, version };
    const applied = await this.#input.records.change(sent, (request) => keys.requestProof(request));
    if (!applied.ok) {
      appLog.record("vault.card", { outcome: "refused", step: "put", op: change.op, code: logCode(applied.code) });
      // Another device wrote it since this one read it: what it holds now is read again.
      if (applied.code === "version_conflict") {
        void this.refresh();
      }
      return { ok: false, code: applied.code === "network" ? "offline" : "refused" };
    }
    await this.#meet(keys, id, version);
    if (change.op === "put") {
      this.#hold(keys, { record: change.record, envelope: change.envelope });
    } else {
      this.#entries.delete(id);
      this.#cards.delete(id);
    }
    this.#publish();
    return { ok: true };
  }

  async #read(): Promise<void> {
    const vault = this.#input.vault;
    if (vault.getSnapshot().status !== "ready" && vault.getSnapshot().status !== "offline") {
      await vault.refresh();
    }
    const status = vault.getSnapshot().status;
    if (this.#disposed) {
      return;
    }
    // Offline, what was read before is still shown; anything else holds no card.
    if (status !== "ready") {
      this.#status = status;
      this.#publish();
      return;
    }
    const keys = await this.#input.keys().catch(() => undefined);
    if (keys === undefined || this.#disposed) {
      this.#keys = undefined;
      this.#status = "unavailable";
      this.#publish();
      return;
    }
    this.#keys = keys;
    try {
      const seen = await this.#loadSeen(keys);
      const listed = await this.#input.records.list(KIND);
      if (this.#disposed) {
        return;
      }
      this.#holdAll(keys, listed, seen);
      await this.#saveSeen(keys);
      this.#status = "ready";
    } catch (error) {
      this.#status = error instanceof BackendUnreachable ? "offline" : "unavailable";
      appLog.record("vault.card", { outcome: this.#status, code: logCode(`threw:${error instanceof Error ? error.name : "NonError"}`) });
    }
    this.#publish();
  }

  /** Holds what a read listed in place of what was held, each card's highest version met kept; tells the log how many didn't open. */
  #holdAll(keys: CardKeys, listed: readonly StoredItem[], seen: Map<string, number>): void {
    this.#entries.clear();
    this.#cards.clear();
    let unopened = 0;
    let first: string | undefined;
    for (const item of listed) {
      const held = this.#hold(keys, { record: { id: item.id, version: item.version }, envelope: item.envelope }, seen.get(item.id));
      if (held.ok) {
        seen.set(item.id, Math.max(seen.get(item.id) ?? 0, item.version));
      } else {
        unopened += 1;
        first ??= held.code;
      }
    }
    if (unopened > 0) {
      appLog.record("vault.card", { outcome: "read", unopened, code: first === undefined ? undefined : logCode(first) });
    }
  }

  /** Opens `entry`'s labels alone (rule 150) and holds them and its envelope; the core's code, holding nothing, when it doesn't open. */
  #hold(keys: CardKeys, entry: Entry, seen?: number): { readonly ok: true } | { readonly ok: false; readonly code: string } {
    const opened = keys.openCardLabels(entry.record, seen, entry.envelope);
    if (!opened.ok) {
      return { ok: false, code: opened.code };
    }
    const labels: CardLabels = opened.labels;
    this.#entries.set(entry.record.id, entry);
    this.#cards.set(labels.item, {
      id: labels.item,
      brand: labels.brand,
      last4: labels.last4,
      month: labels.month,
      year: labels.year,
      name: labels.name,
      ...(labels.title === null ? {} : { title: labels.title }),
      at: labels.at,
    });
    return { ok: true };
  }

  #seenKey(keys: CardKeys): string {
    return `${SEEN_KEY}.${encodeBase64url(keys.account())}`;
  }

  async #loadSeen(keys: CardKeys): Promise<Map<string, number>> {
    if (this.#seen === undefined) {
      const text = await this.#input.store.get(this.#seenKey(keys)).catch(() => undefined);
      this.#seen = parseSeen(text);
    }
    return this.#seen;
  }

  async #saveSeen(keys: CardKeys): Promise<void> {
    const seen = this.#seen;
    if (seen !== undefined) {
      await this.#input.store.set(this.#seenKey(keys), JSON.stringify(Object.fromEntries(seen))).catch(() => undefined);
    }
  }

  /** Keeps `version` as the highest met of card `id`, written or seen deleted (rule 123). */
  async #meet(keys: CardKeys, id: string, version: number): Promise<void> {
    const seen = await this.#loadSeen(keys);
    seen.set(id, Math.max(seen.get(id) ?? 0, version));
    await this.#saveSeen(keys);
  }

  #publish(): void {
    if (this.#disposed) {
      return;
    }
    const cards = [...this.#cards.values()].sort((a, b) => b.at - a.at || a.last4.localeCompare(b.last4));
    const keys = this.#keys;
    this.#snapshot = { status: this.#status, cards, presence: keys?.presence() ?? "none", sends: keys?.sendsCards() ?? false };
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/** The versions met as the device kept them: a record that doesn't read is a device that met none. */
function parseSeen(text: string | undefined): Map<string, number> {
  const seen = new Map<string, number>();
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    return seen;
  }
  if (typeof parsed === "object" && parsed !== null) {
    for (const [id, version] of Object.entries(parsed)) {
      if (typeof version === "number" && Number.isSafeInteger(version)) {
        seen.set(id, version);
      }
    }
  }
  return seen;
}

/** `text` as a code the log keeps (`@sylo/diagnostics`): anything but letters, digits and `_ . : -` made `_`, at most 64 characters. */
function logCode(text: string): string {
  return text.replaceAll(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64) || "unknown";
}
