// The backend's `vault` records, with the person's backend token (backend API spec, rules 37 to 45): each kind's live records a page at a
// time, and a changeset writing or deleting one, proven by this device. Only a device reads or writes them: the backend refuses your Sylo
// there (its rule 62). Envelopes and ids never leave this module but to the route they are for, and nothing here logs.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type Applied, postChangeset, type RecordChange } from "../devices/backend.ts";
import { type BackendTarget, BackendUnreachable } from "../recovery/backend.ts";
import type { ProvenRequest, VaultKind } from "./keys.ts";

export const VAULT_SCOPE = "vault";

/**
 * A `vault` record's kind: a login, a never-fill site, a card from the card store, the Locked folder's lock, or the keys of the person's chats with
 * people (crypto objects spec, rules 121, 148, 303 and 373).
 */
export type RecordKind = VaultKind | "card" | "lock" | "talk";

/** A live record as `list_records` gives it: its address and version, and its envelope. */
export interface StoredItem {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** One change of the change feed (backend API spec, rule 46): never an envelope, only which record moved and to which version. */
export interface FeedChange {
  readonly cursor: number;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  /** The record was deleted at `version`. */
  readonly deleted: boolean;
  /** The record's envelope was re-wrapped to a newer key at `version`: the same item, a new envelope to fetch. */
  readonly rewrapped: boolean;
}

/** A page of the change feed: the vault's changes in cursor order, the newest cursor the backend holds, and where the next page starts. */
export interface FeedPage {
  readonly changes: readonly FeedChange[];
  readonly latest: number;
  /** The cursor of the last changeset this page read, present when more follows. */
  readonly next?: number;
}

/** The backend's vault records, as the vault reads and writes them. */
export interface VaultRecords {
  /** Every live record of `kind`, page by page; throws `BackendUnreachable` when they can't be read. */
  list(kind: RecordKind): Promise<readonly StoredItem[]>;
  /**
   * The live records of `kind` after `after` (every one when absent), each page handed to `onPage` as it arrives, so a listing that fails partway
   * has still delivered every page before the failure: it throws `BackendUnreachable` after them, and a caller keeps what it was given. A listing
   * ends when the backend names no next page; it is never cut off by a count, and one whose next cursor doesn't advance (the backend giving the
   * same page again) throws `list:cursor` rather than loop. A page that `onPage` rejects ends the listing with that error.
   */
  read(kind: RecordKind, onPage: (page: readonly StoredItem[]) => void | Promise<void>, after?: string): Promise<void>;
  /** The newest version of one record: its item, `gone` when it was deleted or never existed; throws `BackendUnreachable` when it can't be read. */
  get(kind: RecordKind, id: string): Promise<StoredItem | "gone">;
  /** One page of the change feed after `after` (0 for the beginning), limited to `limit` changes; `cursor_expired` and the like throw `BackendUnreachable`. */
  changes(after: number, limit?: number): Promise<FeedPage>;
  /**
   * One put or delete of a vault record, or up to `CHANGESET_MAX` of different records applied together or not at all, proven by this device
   * once (rules 37 to 40 and 85). A retry of the same changes gives `id`, the one it first sent: the backend then answers as it did the first
   * time and writes nothing twice (rule 39, step 1), so an answer lost after the write is settled by asking again.
   */
  change(change: VaultChange | readonly VaultChange[], prove: (request: ProvenRequest) => Uint8Array, id?: string): Promise<Applied>;
}

/** The most changes one changeset holds, and the most bytes of its envelopes (backend API spec, rule 37). */
export const CHANGESET_MAX = 100;
export const CHANGESET_BYTES = 4_194_304;

export type VaultChange =
  | { readonly op: "put"; readonly kind: RecordKind; readonly id: string; readonly version: number; readonly envelope: Uint8Array }
  | { readonly op: "delete"; readonly kind: RecordKind; readonly id: string; readonly version: number };

const REQUEST_TIMEOUT_MS = 15_000;
/** The most records the backend gives in a page (backend API spec, rule 45). */
const PAGE_LIMIT = 100;
/** The most changes the feed gives in a page (rule 46). */
const FEED_LIMIT = 1000;

async function get(target: BackendTarget, path: string): Promise<{ readonly status: number; readonly json: unknown }> {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let response: Response;
  try {
    response = await send(`${target.origin}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${await target.backendToken()}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new BackendUnreachable("the backend couldn't be reached", { cause: error });
  }
  return { status: response.status, json: await response.json().catch(() => undefined) };
}

/** One page of `kind`'s live records after `after`, and where the next starts. */
async function page(target: BackendTarget, kind: RecordKind, after: string | undefined): Promise<{ readonly items: StoredItem[]; readonly next?: string }> {
  const query = `?limit=${PAGE_LIMIT}${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`;
  const answer = await get(target, `/v1/records/${VAULT_SCOPE}/${encodeURIComponent(kind)}${query}`);
  const parsed = answer.status === 200 ? responseSchemas.list_records.safeParse(answer.json) : undefined;
  if (parsed?.success !== true) {
    throw new BackendUnreachable(`list_records answered ${answer.status}`, { code: `list:${answer.status}` });
  }
  const items = itemsOf(parsed.data.records);
  return { items, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
}

/** Decodes the records of an answer that carry an envelope; a deletion or a withheld record carries none and is left out. */
function itemsOf(records: readonly { readonly id: string; readonly version: number; readonly envelope?: string | undefined }[]): StoredItem[] {
  const items: StoredItem[] = [];
  for (const record of records) {
    const envelope = typeof record.envelope === "string" ? decodeBase64url(record.envelope) : undefined;
    if (envelope !== undefined) {
      items.push({ id: record.id, version: record.version, envelope });
    }
  }
  return items;
}

/**
 * Every page of `kind` after `after`, each given to `onPage` before the next is asked for. Ids come in increasing order, so a page's `next` is
 * always past the cursor it was asked from: one that isn't (the same page served again) is a listing that will not end, and stops here.
 */
async function readPages(
  target: BackendTarget,
  kind: RecordKind,
  onPage: (page: readonly StoredItem[]) => void | Promise<void>,
  start: string | undefined,
): Promise<void> {
  let after = start;
  for (;;) {
    const read = await page(target, kind, after);
    if (read.items.length > 0) {
      await onPage(read.items);
    }
    if (read.next === undefined) {
      return;
    }
    if (after !== undefined && read.next <= after) {
      throw new BackendUnreachable("list_records answered a next cursor that does not advance", { code: "list:cursor" });
    }
    after = read.next;
  }
}

export function vaultRecords(target: BackendTarget): VaultRecords {
  return {
    list: async (kind) => {
      const items: StoredItem[] = [];
      await readPages(target, kind, (read) => void items.push(...read), undefined);
      return items;
    },
    read: (kind, onPage, after) => readPages(target, kind, onPage, after),
    get: async (kind, id) => {
      const answer = await get(target, `/v1/records/${VAULT_SCOPE}/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`);
      if (answer.status === 404) {
        return "gone";
      }
      const parsed = answer.status === 200 ? responseSchemas.get_record.safeParse(answer.json) : undefined;
      if (parsed?.success !== true) {
        throw new BackendUnreachable(`get_record answered ${answer.status}`, { code: `get:${answer.status}` });
      }
      const [item] = itemsOf([parsed.data.record]);
      return item ?? "gone";
    },
    changes: async (after, limit = FEED_LIMIT) => {
      const answer = await get(target, `/v1/changes?after=${after}&limit=${limit}`);
      const parsed = answer.status === 200 ? responseSchemas.get_changes.safeParse(answer.json) : undefined;
      if (parsed?.success !== true) {
        throw new BackendUnreachable(`get_changes answered ${answer.status}`, { code: `changes:${answer.status}` });
      }
      const changes = parsed.data.changes
        .filter((change) => change.scope === VAULT_SCOPE)
        .map((change) => ({
          cursor: change.cursor,
          kind: change.kind,
          id: change.id,
          version: change.version,
          deleted: change.deleted === true,
          rewrapped: change.rewrapped === true,
        }));
      return { changes, latest: parsed.data.latest, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
    },
    change: (change, prove, id) => {
      const changes: RecordChange[] = (Array.isArray(change) ? (change as readonly VaultChange[]) : [change as VaultChange]).map((each) => ({
        ...each,
        scope: VAULT_SCOPE,
      }));
      return postChangeset(target, changes, prove, id);
    },
  };
}
