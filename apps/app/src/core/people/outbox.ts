// What a removal, a block or "Not them" still owes the person's Sylo and the person's own records when they can't be reached now (the
// people spec, rule 58): a Sylo on the person's computer that is asleep gets its list changes when it next connects, and the `core`
// records it keeps wait for it too. The backend's part never waits here: it is done first, and only what follows it is kept. Each entry is
// kept on this device before it is tried, so an app closed meanwhile sends it on its next run; each is safe to send again (a remove of an
// entry not held, a delete of a record gone, are answered alike). Until it is sent, the relay still holds a removed contact's pin, which
// admits at most a `hello` that reaches no one (rule 44), and the People list leaves out a contact whose record waits to go.
//
// A record change names the record's id and the version it was seen at, and is let go, unmade, when the record changed since: a queued
// removal never takes away a link made again meanwhile, on this device or another. Each entry names the contact's account where it has
// one, so a link kept again here drops what waited for that account (`drop`). Only a stop of all sharing that couldn't list the records
// queues a clear of a whole kind; and while it waits, nothing is linked on this device (./stop-sharing.ts).
//
// A pin added is never kept here: the pin keeper hands every pin of the records to the Sylo at its next connection (./pin-keeper.ts).
import { appLog } from "../diagnostics/app-log.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { ContactList, ContactsClient } from "./contacts-client.ts";
import {
  type BLOCKED_NAME_KIND,
  type BlockedNameBody,
  CONTACT_KIND,
  changeRecords,
  type INVITE_KIND,
  type InviteBody,
  type LinkChange,
  parseContact,
  type RecordRoutes,
  type RecordsDevice,
  readKind,
} from "./link-records.ts";
import { PIN_KIND } from "./pin-keeper.ts";

export type OutboxEntry =
  | {
      readonly to: "sylo";
      readonly list: Exclude<ContactList, "muted">;
      readonly op: "add" | "remove";
      readonly account: string;
      /** With a remove from `contacts`: the records from and to the account go too (the people spec, rule 73). */
      readonly forget?: true;
    }
  /**
   * A record deleted only while it is still at `version`; a contact's (`link`, its invite id) while it still names the same link,
   * whatever else changed in it since (a label, a card).
   */
  | {
      readonly to: "records";
      readonly op: "delete";
      readonly kind: string;
      readonly id: string;
      readonly version: number;
      readonly account?: string;
      readonly link?: string;
    }
  /** Every record of the kind, whatever its id: what a stop of all sharing owes when the records can't even be listed now. */
  | { readonly to: "records"; readonly op: "clear"; readonly kind: string; readonly id: "*" }
  /** A record put only while it is still at `version` (0: while there is none). */
  | {
      readonly to: "records";
      readonly op: "put";
      readonly kind: typeof BLOCKED_NAME_KIND;
      readonly id: string;
      readonly version: number;
      readonly body: BlockedNameBody;
      readonly account?: string;
    }
  | { readonly to: "records"; readonly op: "put"; readonly kind: typeof INVITE_KIND; readonly id: string; readonly version: number; readonly body: InviteBody };

type SyloEntry = OutboxEntry & { readonly to: "sylo" };
type RecordEntry = OutboxEntry & { readonly to: "records" };

export interface OutboxInput {
  readonly store: DeviceStore;
  /** The store key, the account's own; undefined before this device is on it. */
  readonly key: () => Promise<string | undefined>;
  readonly client: () => Pick<ContactsClient, "set"> | undefined;
  readonly device: () => Promise<RecordsDevice | undefined>;
  readonly records: RecordRoutes;
  /**
   * Has the chat with an account stay in the person's list (core/chats/chats.ts), before a Sylo on their computer is told that the contact's row is gone with
   * nothing to say why (the client protocol, rule 1113). False while that isn't answered. None where this app has no chats.
   */
  readonly keepListed?: ((account: string) => Promise<boolean>) | undefined;
}

/** The answers that say the Sylo didn't hear a change: it is sent again. */
const UNANSWERED: ReadonlySet<string> = new Set(["not_spoken", "closed", "no_answer"]);

/**
 * The refusals of a records changeset that a later try may get past: a record another device moved first, no answer, a computer asleep
 * or busy putting back a move, a disk that is full until the person frees space, a session or device not there just now, the backend's
 * own failure (5xx). Any other
 * refusal is the store's last word, and what it refused is let go.
 */
const RETRIED: ReadonlySet<string> = new Set([
  "version_conflict",
  "network",
  "offline",
  "timeout",
  "putting_back",
  "disk_full",
  "signed_out",
  "no_device",
  "unexpected",
  "rate_limited",
  "internal",
  "unavailable",
  "proof",
]);

/** The most entries kept: a person's 5000 contacts, each with its two records and its list change, and room besides. */
const MOST = 20_000;

/** Whether the newer entry `b` replaces the older `a`: the same list entry, or the same record, or a clear of `a`'s kind. */
function replaces(a: OutboxEntry, b: OutboxEntry): boolean {
  if (a.to === "sylo" && b.to === "sylo") {
    return a.list === b.list && a.account === b.account;
  }
  return a.to === "records" && b.to === "records" && a.kind === b.kind && (b.op === "clear" || (a.op !== "clear" && a.id === b.id));
}

/** `entry`, still forgetting where an earlier removal of the same contact that waits does: a removal without it takes back no forgetting. */
function stillForgetting(entry: OutboxEntry, waiting: readonly OutboxEntry[]): OutboxEntry {
  const forgets = entry.to === "sylo" && entry.op === "remove" && waiting.some((each) => each.to === "sylo" && each.forget === true && replaces(each, entry));
  return forgets ? { ...entry, forget: true } : entry;
}

/** The contact's account an entry is for, where it names one. */
function accountOf(entry: OutboxEntry): string | undefined {
  if (entry.to === "sylo") {
    return entry.account;
  }
  return "account" in entry ? entry.account : undefined;
}

export class Outbox {
  readonly #input: OutboxInput;
  #run: Promise<unknown> = Promise.resolve();

  constructor(input: OutboxInput) {
    this.#input = input;
  }

  /** The ids of the `kind` records whose deletion waits; `all` when every one of them waits to go. */
  async going(kind: string): Promise<ReadonlySet<string> | "all"> {
    const pending = (await this.pending()).filter((entry): entry is RecordEntry => entry.to === "records" && entry.kind === kind && entry.op !== "put");
    return pending.some((entry) => entry.op === "clear") ? "all" : new Set(pending.map((entry) => entry.id));
  }

  /** What waits, oldest first. */
  async pending(): Promise<readonly OutboxEntry[]> {
    const key = await this.#input.key().catch(() => undefined);
    const text = key === undefined ? undefined : await this.#input.store.get(key).catch(() => undefined);
    try {
      const value: unknown = JSON.parse(text ?? "[]");
      return Array.isArray(value) ? (value as OutboxEntry[]) : [];
    } catch {
      return [];
    }
  }

  /** Keeps `entries` (a later one for the same list entry or record replaces an earlier), then sends what it can; gives how many are left. */
  send(entries: readonly OutboxEntry[]): Promise<number> {
    return this.#serial(async () => {
      const waiting = await this.pending();
      const kept = waiting.filter((each) => !entries.some((entry) => replaces(each, entry)));
      await this.#keep([...kept, ...entries.map((entry) => stillForgetting(entry, waiting))].slice(-MOST));
      return this.#flush();
    });
  }

  /** Lets go of what waits for `account`: a link kept again here is newer than any removal of it that waited. */
  drop(account: string): Promise<void> {
    return this.#serial(async () => {
      const pending = await this.pending();
      const kept = pending.filter((entry) => accountOf(entry) !== account);
      if (kept.length !== pending.length) {
        await this.#keep(kept);
      }
    });
  }

  /** Sends what waits; gives how many are left. */
  flush(): Promise<number> {
    return this.#serial(() => this.#flush());
  }

  /** Hands a pin to the Sylo once, without keeping it: the pin keeper hands it again at the next connection if this one doesn't land. */
  handPin(account: string, pin: string): void {
    const told = this.#input.client()?.set({ list: "contacts", op: "add", account, pin });
    void told?.then((result) => {
      if (!result.ok) {
        appLog.record("people.links", { outcome: "not_told", step: "pin", code: result.code });
      }
    });
  }

  #serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#run.then(run, run);
    this.#run = next.catch(() => undefined);
    return next;
  }

  async #keep(entries: readonly OutboxEntry[]): Promise<void> {
    const key = await this.#input.key().catch(() => undefined);
    if (key === undefined) {
      return;
    }
    if (entries.length === 0) {
      await this.#input.store.delete(key);
      return;
    }
    await this.#input.store.set(key, JSON.stringify(entries));
  }

  async #flush(): Promise<number> {
    const entries = await this.pending();
    if (entries.length === 0) {
      return 0;
    }
    const records = entries.filter((entry): entry is RecordEntry => entry.to === "records");
    const lists = await this.#lists(
      entries.filter((entry): entry is SyloEntry => entry.to === "sylo"),
      records,
    );
    const left: OutboxEntry[] = [...lists];
    // where the person has chats such a contact's records go last: until then another device finds them, and does the whole act (rule 1113)
    const waiting = new Set(this.#input.keepListed === undefined ? [] : lists.filter(({ forget }) => forget === true).map(({ account }) => account));
    const [later, now] = [true, false].map((isLater) => records.filter((entry) => waiting.has(accountOf(entry) ?? "") === isLater)) as [
      RecordEntry[],
      RecordEntry[],
    ];
    left.push(...later);
    if (now.length > 0 && !(await this.#records(now))) {
      left.push(...now);
    }
    await this.#keep(left);
    if (left.length > 0) {
      appLog.record("people.links", { outcome: "waiting", step: "outbox", count: left.length });
    }
    return left.length;
  }

  /** Tells the Sylo the list changes; gives those it didn't hear. */
  async #lists(entries: readonly SyloEntry[], records: readonly RecordEntry[]): Promise<SyloEntry[]> {
    const linked = entries.some((entry) => entry.forget === true) ? await this.#linkedAgain(records) : new Set<string>();
    const left: SyloEntry[] = [];
    for (const entry of entries) {
      if (entry.forget === true && linked?.has(entry.account) === true) {
        // the link made since is newer than the removal, and so are the words between the two
        continue;
      }
      const isHeld = entry.forget === true && linked === undefined;
      if (isHeld || !(await this.#tells(entry))) {
        left.push(entry);
      }
    }
    return left;
  }

  /** Tells the Sylo one change; false when it didn't hear it. A removal that takes the words along waits for the chat's place in the person's list. */
  async #tells({ list, op, account, forget }: SyloEntry): Promise<boolean> {
    if (forget === true && (await this.#input.keepListed?.(account)) === false) {
      return false;
    }
    const told = await this.#input.client()?.set({ list, op, account, ...(forget === true ? { forget } : {}) });
    // a refusal is the Sylo's last word on it (a full list, its own account): kept, it would be sent forever
    return told !== undefined && (told.ok || !UNANSWERED.has(told.code));
  }

  /** The accounts the records hold a contact for whose link isn't one waiting to go: linked again since. Undefined when they can't be read now. */
  async #linkedAgain(records: readonly RecordEntry[]): Promise<ReadonlySet<string> | undefined> {
    const device = await this.#input.device().catch(() => undefined);
    const contacts = device === undefined ? undefined : await readKind(device, this.#input.records, CONTACT_KIND, parseContact);
    if (contacts?.ok !== true) {
      return undefined;
    }
    const going = new Set(records.flatMap((entry) => (entry.op === "delete" && entry.link !== undefined ? [entry.link] : [])));
    return new Set(contacts.value.filter((contact) => !going.has(contact.body.invite)).map((contact) => contact.body.account));
  }

  /** The record changes, at the versions the records hold now, in one changeset; false when they couldn't be made now. */
  async #records(entries: readonly RecordEntry[]): Promise<boolean> {
    const device = await this.#input.device().catch(() => undefined);
    if (device === undefined) {
      return false;
    }
    const versions = new Map<string, Map<string, number>>();
    for (const kind of new Set(entries.map((entry) => entry.kind))) {
      const listed = await this.#input.records.records(kind);
      if (!listed.ok) {
        return false;
      }
      versions.set(kind, new Map(listed.value.map((record) => [record.id, record.version])));
    }
    const links = new Map<string, string>();
    if (entries.some((entry) => entry.op === "delete" && entry.link !== undefined)) {
      const contacts = await readKind(device, this.#input.records, CONTACT_KIND, parseContact);
      if (!contacts.ok) {
        return false;
      }
      for (const contact of contacts.value) {
        links.set(contact.id, contact.body.invite);
      }
    }
    const applied = await changeRecords(device, this.#input.records, changesOf(entries, versions, links));
    if (applied.ok) {
      return true;
    }
    if (!RETRIED.has(applied.code)) {
      // refused for good (a quota, a seal, a request the store won't take): let go, so nothing waits on it forever; a contact left
      // behind is cleaned up when its row is found gone (rule 60)
      appLog.record("people.links", { outcome: "dropped", step: "outbox", code: applied.code });
      return true;
    }
    // another device moved a record first, or no answer came: kept, and read again next time, when the checks above let go of what changed
    appLog.record("people.links", { outcome: "failed", step: "outbox", code: applied.code });
    return false;
  }
}

/**
 * The changes `entries` owe, for the records as they are now: a delete or a put of a record still at the version it was seen at (a contact's
 * record: still naming the same link); one changed since is let go, unmade. A pin goes only with its contact's record (a pin seen at no version, -1, goes with it whatever its
 * version): a contact linked again keeps its new pin. A record put and cleared in one go is cleared once.
 */
function changesOf(
  entries: readonly RecordEntry[],
  versions: ReadonlyMap<string, ReadonlyMap<string, number>>,
  links: ReadonlyMap<string, string>,
): LinkChange[] {
  const held = (kind: string): ReadonlyMap<string, number> => versions.get(kind) ?? new Map<string, number>();
  const current = (entry: RecordEntry & { readonly version: number }): boolean => {
    const now = held(entry.kind).get(entry.id) ?? 0;
    if (entry.op === "put") {
      return now === entry.version;
    }
    if ("link" in entry && entry.link !== undefined) {
      // a contact's record goes while it names the same link, whatever else changed: one linked again is newer than the removal
      return now !== 0 && links.get(entry.id) === entry.link;
    }
    return now !== 0 && (entry.version === -1 || now === entry.version);
  };
  const going = new Set(
    entries.flatMap((entry) => (entry.op === "delete" && entry.kind !== PIN_KIND && entry.account !== undefined && current(entry) ? [entry.account] : [])),
  );
  const changes: LinkChange[] = entries.flatMap((entry): LinkChange[] => {
    if (entry.op === "clear") {
      return [...held(entry.kind)].map(([id, at]) => ({ op: "delete", kind: entry.kind, id, version: at }));
    }
    const now = held(entry.kind).get(entry.id) ?? 0;
    if (!current(entry) || (entry.kind === PIN_KIND && !going.has(entry.account ?? ""))) {
      return [];
    }
    return entry.op === "delete"
      ? [{ op: "delete", kind: entry.kind, id: entry.id, version: now }]
      : [{ op: "put", kind: entry.kind, id: entry.id, version: now, body: entry.body }];
  });
  const seen = new Set<string>();
  return changes.filter((change) => {
    const key = `${change.kind}:${change.id}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
