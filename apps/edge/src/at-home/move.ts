// A Sylo moving in from the cloud, at the person's computer (the home spec, rules 50 to 54; the client protocol, rules 958 to 960). Before the
// commit the agent has the runtime take the cloud's move package in (`import`), under keys its keeper releases for that alone (rule 51), and
// copy what the backend holds of the Sylo's scopes into the home's store (`sweep`), so the head that names the computer finds it ready. After
// the commit the relay hands over the tail, the cloud's whole storage when it pinned that head, which the runtime takes in place of the first
// package; then it copies again what devices wrote to the backend meanwhile, says it is ready, and deletes the backend's copies its store holds (rule 53).
// Until the tail is taken and copied after, the runtime holds still: it starts no turn, run or pass, takes no channel and answers no mailbox
// item, so nothing is written here that the tail would put aside.
//
// This module holds the parts that need no object: the move's record beside the storage, the keeper's keys for a move, the copy of the
// backend's records and blobs, and the deletion after. Reads before the commit go through the keeper of the take-in, which sends them under the
// move statement (rule 34); after it, as the home device's own host requests. Nothing here is logged but counts and codes.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Log } from "../log.ts";
import { HOME_LEAVE_KEY, HOME_MOVE_KEY } from "../package.ts";
import type { LocalBlobs } from "./blobs.ts";
import type { KeeperAnswer, KeeperClient } from "./keeper.ts";
import type { LocalRecords } from "./records.ts";

/** The move's record beside the storage (rule 50): never in a package, kept by an import (package.ts). */
export interface HomeMoveRecord {
  /** The statement's id and its bytes (b64u), and its `exp`. */
  readonly id: string;
  readonly statement: string;
  readonly exp: number;
  /** The activation key object the move's first package was signed by (b64u). */
  readonly activation: string;
  /** The first package taken (b64u) and its parts' count, which the deletion after needs. */
  readonly package: string;
  readonly parts: number;
  /** The tail's package once taken (rule 52). */
  readonly tail?: string;
  /** Set once the backend's records and blobs were copied after the tail, and once its copies were deleted (rule 53). */
  readonly swept?: true;
  readonly done?: true;
}

/** Where the move stands, as rule 50's `state` says it. */
export type MoveStage = "none" | "imported" | "taken" | "done";

export function moveRecord(kv: SyncKvStorage): HomeMoveRecord | undefined {
  return kv.get<HomeMoveRecord>(HOME_MOVE_KEY);
}

export function putMoveRecord(kv: SyncKvStorage, record: HomeMoveRecord): void {
  kv.put(HOME_MOVE_KEY, record);
}

export function moveStage(record: HomeMoveRecord | undefined): MoveStage {
  if (record === undefined) {
    return "none";
  }
  if (record.done === true) {
    return "done";
  }
  return record.tail === undefined ? "imported" : "taken";
}

/** Whether the runtime holds still for the move (rule 50): from the import until the tail is taken and the backend copied after it. */
export function moveHolds(record: HomeMoveRecord | undefined): boolean {
  return record !== undefined && record.swept !== true;
}

/** The move's keys from the keeper (rule 51): a session intent for `core` alone, for this activation, and the keys sealed to it. */
export async function keeperMoveKeys(
  keeper: Fetcher | undefined,
  activation: Uint8Array,
  purpose: "import" | "tail",
): Promise<KeeperAnswer<{ readonly intent: Uint8Array; readonly keys: Uint8Array }>> {
  if (keeper === undefined) {
    return { ok: false, code: "unavailable" };
  }
  try {
    const response = await keeper.fetch("http://keeper/move", {
      method: "POST",
      body: JSON.stringify({ activation: encodeBase64url(activation), for: purpose }),
      signal: AbortSignal.timeout(60_000),
    });
    const json: unknown = await response.json().catch(() => undefined);
    const members = typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Readonly<Record<string, unknown>>) : {};
    if (response.status !== 200) {
      return { ok: false, code: typeof members.error === "string" ? members.error : "unavailable" };
    }
    const intent = typeof members.intent === "string" ? decode(members.intent) : undefined;
    const keys = typeof members.keys === "string" ? decode(members.keys) : undefined;
    return intent === undefined || keys === undefined ? { ok: false, code: "unavailable" } : { ok: true, answer: { intent, keys } };
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

function decode(text: string): Uint8Array | undefined {
  return decodeBase64url(text);
}

/** One answer of the backend through the keeper: its status and JSON, or its bytes. */
async function asked(client: KeeperClient, method: string, target: string, body?: Uint8Array): Promise<{ readonly status: number; readonly json: unknown }> {
  const response = await client.send(method, target, body === undefined ? {} : { body });
  const json: unknown = await response.json().catch(() => undefined);
  return { status: response.status, json };
}

/** A package's blob through the keeper (`get_blob`): undefined for one the backend doesn't hold; throws when it can't be asked. */
export async function backendBlob(client: KeeperClient, id: string): Promise<Uint8Array | undefined> {
  const response = await client.send("GET", `/v1/blobs/${id}`);
  if (response.status === 404) {
    return undefined;
  }
  if (response.status !== 200) {
    throw new Error(`get_blob answered ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** What a copy of the backend's scopes took (rule 50's `sweep`). */
export interface Swept {
  readonly records: number;
  readonly blobs: number;
  readonly bytes: number;
}

/** A record the backend lists (rule 45). */
interface Listed {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly at: number;
  readonly envelope?: string;
}

/** The scopes and kinds the backend holds live records of, but the vault's (backend API rule 169). */
async function listKinds(client: KeeperClient): Promise<readonly { readonly scope: string; readonly kind: string }[]> {
  const answer = await asked(client, "GET", "/v1/kinds");
  const kinds = typeof answer.json === "object" && answer.json !== null ? (answer.json as { readonly kinds?: unknown }).kinds : undefined;
  if (answer.status !== 200 || !Array.isArray(kinds)) {
    throw new Error(`list_kinds answered ${answer.status}`);
  }
  return kinds.filter(
    (each): each is { scope: string; kind: string } => typeof each?.scope === "string" && typeof each?.kind === "string" && each.scope !== "vault",
  );
}

/** Every live record of a scope and kind, a page at a time (rule 45). */
async function* listRecords(client: KeeperClient, scope: string, kind: string): AsyncGenerator<Listed> {
  let after: string | undefined;
  for (let page = 0; page < 100_000; page += 1) {
    const answer = await asked(client, "GET", `/v1/records/${scope}/${kind}${after === undefined ? "" : `?after=${after}`}`);
    const body = answer.json as { readonly records?: unknown; readonly next?: unknown } | undefined;
    if (answer.status !== 200 || !Array.isArray(body?.records)) {
      throw new Error(`list_records answered ${answer.status}`);
    }
    for (const record of body.records as Listed[]) {
      yield record;
    }
    if (typeof body.next !== "string") {
      return;
    }
    after = body.next;
  }
}

/** How many kinds a sweep lists at once. Each holds at most one page ahead of the copy, so what waits in memory is a few pages, never a whole kind. */
export const SWEEP_LISTINGS = 4;

/**
 * Every live record of each kind, in the kinds' order, with the first pages of the next kinds asked for meanwhile: one round trip after another
 * made the copy after the tail take seconds. A kind's later pages are still asked one after another, as each page names the next.
 */
async function* listInTurn(
  client: KeeperClient,
  kinds: readonly { readonly scope: string; readonly kind: string }[],
): AsyncGenerator<{ readonly scope: string; readonly kind: string; readonly listed: Listed }> {
  const started = new Map<number, { readonly pages: AsyncGenerator<Listed>; readonly first: Promise<IteratorResult<Listed>> }>();
  const start = (at: number): void => {
    const each = kinds[at];
    if (each === undefined) {
      return;
    }
    const pages = listRecords(client, each.scope, each.kind);
    const first = pages.next();
    // Read in its turn, or never when an earlier kind ends the copy: a failure meanwhile is thrown then, not left unhandled.
    first.catch(() => {});
    started.set(at, { pages, first });
  };
  // On an early stop the first pages already asked for just finish, and nothing more is started.
  for (let at = 0; at < SWEEP_LISTINGS; at += 1) {
    start(at);
  }
  for (const [at, { scope, kind }] of kinds.entries()) {
    const listing = started.get(at);
    started.delete(at);
    if (listing === undefined) {
      continue;
    }
    for (let step = await listing.first; step.done !== true; step = await listing.pages.next()) {
      yield { scope, kind, listed: step.value };
    }
    start(at + SWEEP_LISTINGS);
  }
}

/** Every blob of the scopes the backend holds, but the vault's and the packages' (backend API rule 170). */
async function* listBlobs(client: KeeperClient): AsyncGenerator<{ readonly id: string; readonly scope: string; readonly size: number }> {
  let after: string | undefined;
  for (let page = 0; page < 100_000; page += 1) {
    const answer = await asked(client, "GET", `/v1/blobs${after === undefined ? "" : `?after=${after}`}`);
    const body = answer.json as { readonly stored?: unknown; readonly next?: unknown } | undefined;
    if (answer.status !== 200 || !Array.isArray(body?.stored)) {
      throw new Error(`list_blobs answered ${answer.status}`);
    }
    for (const blob of body.stored as { id: string; scope: string; size: number }[]) {
      if (blob.scope !== "vault") {
        yield blob;
      }
    }
    if (typeof body.next !== "string") {
      return;
    }
    after = body.next;
  }
}

/** A counter of what a copy took: records, blobs and their bytes. */
interface Tally {
  records: number;
  blobs: number;
  bytes: number;
}

/** One record the backend listed into the store, counted: `held` ones are already there. */
function takeRecord(records: LocalRecords, scope: string, kind: string, listed: Listed, tally: Tally): void {
  const envelope = listed.envelope === undefined ? undefined : decode(listed.envelope);
  if (listed.envelope === undefined) {
    return;
  }
  if (envelope === undefined) {
    throw new SweepRefused("unreadable");
  }
  const taken = records.take({ scope, kind, id: listed.id, version: listed.version, at: listed.at, envelope });
  if (taken !== "taken" && taken !== "held") {
    throw new SweepRefused(taken.code);
  }
  if (taken === "taken") {
    tally.records += 1;
    tally.bytes += envelope.length;
  }
}

/** One blob the backend listed into the store, unless it holds it already, counted. */
async function takeBlob(client: KeeperClient, blobs: LocalBlobs, id: string, tally: Tally): Promise<void> {
  if (blobs.holds(id)) {
    return;
  }
  const envelope = await backendBlob(client, id);
  if (envelope === undefined) {
    return;
  }
  const put = await blobs.put(id, envelope);
  if (!put.ok) {
    throw new SweepRefused(put.code);
  }
  tally.blobs += 1;
  tally.bytes += envelope.length;
}

/**
 * Copies into the home's store what the backend holds of the Sylo's scopes (rule 50's `sweep`): each record whose version the store doesn't
 * hold yet, with its version and envelope as the backend keeps them, and each blob the store doesn't hold. Throws a refusal's code when the
 * store refuses one (`disk_full`), and when the backend can't be read.
 */
export async function sweepBackend(input: {
  readonly client: KeeperClient;
  readonly records: LocalRecords;
  readonly blobs: LocalBlobs;
  readonly log: Log;
}): Promise<Swept> {
  const { client, records, blobs } = input;
  const tally: Tally = { records: 0, blobs: 0, bytes: 0 };
  for await (const { scope, kind, listed } of listInTurn(client, await listKinds(client))) {
    takeRecord(records, scope, kind, listed, tally);
  }
  for await (const blob of listBlobs(client)) {
    await takeBlob(client, blobs, blob.id, tally);
  }
  input.log("home.move", { step: "swept", records: tally.records, blobs: tally.blobs, bytes: tally.bytes });
  return { ...tally };
}

/** A copy the home's store refused, by its code. */
export class SweepRefused extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`the copy was refused: ${code}`);
    this.name = "SweepRefused";
    this.code = code;
  }
}

/**
 * Whether the home's store holds a record the backend lists, at its version or a newer one, once taken if it didn't: undefined when it does,
 * else the code it couldn't take it for.
 */
function storeLacksRecord(records: LocalRecords, scope: string, kind: string, listed: Listed): string | undefined {
  const envelope = listed.envelope === undefined ? undefined : decode(listed.envelope);
  if (envelope === undefined) {
    return "unreadable";
  }
  const taken = records.take({ scope, kind, id: listed.id, version: listed.version, at: listed.at, envelope });
  return taken === "taken" || taken === "held" ? undefined : taken.code;
}

/**
 * Deletes each record of a scope and kind the backend still holds that the home's store holds too, taken first where it didn't, in changesets
 * of deletes alone: how many went, how many stay at the backend as the store couldn't take them and the last code why, and whether all went.
 */
async function deleteRecords(
  client: KeeperClient,
  records: LocalRecords,
  scope: string,
  kind: string,
): Promise<{ readonly deleted: number; readonly kept: number; readonly code?: string; readonly whole: boolean }> {
  const deletes: { op: "delete"; scope: string; kind: string; id: string; version: number }[] = [];
  let kept = 0;
  let code: string | undefined;
  for await (const listed of listRecords(client, scope, kind)) {
    const lacks = storeLacksRecord(records, scope, kind, listed);
    if (lacks === undefined) {
      deletes.push({ op: "delete", scope, kind, id: listed.id, version: listed.version + 1 });
    } else {
      kept += 1;
      code = lacks;
    }
  }
  let deleted = 0;
  let whole = kept === 0;
  for (let at = 0; at < deletes.length; at += 100) {
    const changes = deletes.slice(at, at + 100);
    const id = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const answer = await asked(client, "POST", "/v1/changesets", new TextEncoder().encode(JSON.stringify({ id, changes })));
    deleted += answer.status === 200 ? changes.length : 0;
    whole &&= answer.status === 200;
  }
  return { deleted, kept, ...(code === undefined ? {} : { code }), whole };
}

/**
 * Whether the home's store holds a blob the backend lists, once taken if it didn't (`held`); `gone` for one the backend no longer holds, which
 * leaves nothing to keep; else the code of why it stays at the backend: the backend couldn't serve it now, or the store couldn't take it.
 */
async function storeHoldsBlob(client: KeeperClient, blobs: LocalBlobs, id: string): Promise<"held" | "gone" | { readonly code: string }> {
  if (blobs.holds(id)) {
    return "held";
  }
  const envelope = await backendBlob(client, id).catch(() => null);
  if (envelope === undefined) {
    return "gone";
  }
  if (envelope === null) {
    return { code: "unavailable" };
  }
  const put = await blobs.put(id, envelope);
  return put.ok ? "held" : { code: put.code };
}

/** Deletes each of `ids` at the backend (`delete_blob`, or `delete_deposit` for `deposits`): how many went, and whether all did. */
async function deleteEach(
  client: KeeperClient,
  ids: readonly string[],
  what: "blobs" | "deposits",
): Promise<{ readonly deleted: number; readonly whole: boolean }> {
  let deleted = 0;
  for (const id of ids) {
    const target = what === "blobs" ? `/v1/blobs/${id}?idem=${encodeBase64url(crypto.getRandomValues(new Uint8Array(16)))}` : `/v1/deposits/${id}`;
    const answer = await client.send("DELETE", target);
    deleted += answer.status === 200 || answer.status === 404 ? 1 : 0;
  }
  return { deleted, whole: deleted === ids.length };
}

/**
 * Deletes what the backend still holds of the Sylo once the tail is taken (rule 53; backend API rule 166): each record of the scopes but
 * `vault` and each blob of those scopes that the home's store holds, taken first where it didn't, with changesets of deletes alone and
 * `delete_blob`; the move's package's blobs; and the deposits of `intents`. A record or blob the store can't take stays at the backend, as the
 * only copy of it. Answers whether every deletion was made: what stays, or what the backend couldn't take now, is tried at the next start.
 */
export async function deleteBackendCopies(input: {
  readonly client: KeeperClient;
  readonly records: LocalRecords;
  readonly blobs: LocalBlobs;
  readonly packageIds: readonly string[];
  readonly intents: readonly string[];
  readonly log: Log;
}): Promise<boolean> {
  const { client } = input;
  let records = 0;
  let kept = 0;
  // The last code something stayed at the backend for, so one that stays for good shows why in the log.
  let code: string | undefined;
  let whole = true;
  for (const { scope, kind } of await listKinds(client)) {
    const done = await deleteRecords(client, input.records, scope, kind);
    records += done.deleted;
    kept += done.kept;
    code = done.code ?? code;
    whole &&= done.whole;
  }
  const blobIds: string[] = [];
  for await (const blob of listBlobs(client)) {
    const held = await storeHoldsBlob(client, input.blobs, blob.id);
    if (held === "held") {
      blobIds.push(blob.id);
    } else if (held !== "gone") {
      kept += 1;
      code = held.code;
      whole = false;
    }
  }
  const blobs = await deleteEach(client, [...blobIds, ...input.packageIds], "blobs");
  const deposits = await deleteEach(client, input.intents, "deposits");
  whole = whole && blobs.whole && deposits.whole;
  const why = code === undefined ? {} : { code };
  input.log("home.move", { step: "deleted", records, blobs: blobs.deleted, deposits: deposits.deleted, kept, ...why, whole: whole ? 1 : 0 });
  return whole;
}

/** Where a tail's parts and the box's saved home are written on the home's own disk while they arrive: the disk service's folder `mv`. */
const MOVE_DISK = "http://blobs/mv";
const DISK_NAME = /^[A-Za-z0-9_-]{1,96}$/;

/** The home's disk for a move's transfer (rules 52 and 54): files by name under one folder, read back and removed, never a blob's. */
export class MoveDisk {
  readonly #disk: Fetcher | undefined;

  constructor(disk: Fetcher | undefined) {
    this.#disk = disk;
  }

  async put(name: string, bytes: Uint8Array): Promise<boolean> {
    if (this.#disk === undefined || !DISK_NAME.test(name)) {
      return false;
    }
    const written = await this.#disk.fetch(`${MOVE_DISK}/${name}`, { method: "PUT", body: bytes }).catch(() => undefined);
    return written?.ok === true;
  }

  /** The file's bytes, or undefined for one not there; throws when the disk can't be read. */
  async get(name: string): Promise<Uint8Array | undefined> {
    if (this.#disk === undefined || !DISK_NAME.test(name)) {
      return undefined;
    }
    const read = await this.#disk.fetch(`${MOVE_DISK}/${name}`);
    if (read.status === 404) {
      return undefined;
    }
    if (!read.ok) {
      throw new Error("the move's file can't be read");
    }
    return new Uint8Array(await read.arrayBuffer());
  }

  async remove(names: readonly string[]): Promise<void> {
    for (const name of names.filter((each) => DISK_NAME.test(each))) {
      await this.#disk?.fetch(`${MOVE_DISK}/${name}`, { method: "DELETE" }).catch(() => undefined);
    }
  }
}

/** Where the box's saved home is kept at home (rule 54): its id, its size and how many files of at most 32 MiB hold it, opened by nothing here. */
export const HOME_BOX_KEY = "home.box";
export const BOX_FILE_BYTES = 33_554_432;

export interface HomeBox {
  readonly backup: string;
  readonly size: number;
  readonly files: number;
  readonly at: number;
  /** From 1.10, each file's SHA-256 (b64u), taken as it was written: the box pieces a package binds (the home spec, rule 69). */
  readonly hashes?: readonly string[];
}

/** The name of the box's saved home's file `index`. */
export function boxFileName(backup: string, index: number): string {
  return `box-${backup}-${index}`;
}

/**
 * The leave record beside the storage (the home spec, rule 65): the move statement to the cloud the computer's presence key signed, its id
 * and its `exp`. Never in a package, kept by an import, and while it stands and its statement holds, the runtime holds still for the move back.
 */

export interface HomeLeaveRecord {
  readonly id: string;
  readonly statement: string;
  readonly exp: number;
  /** The device the pinned chain named as the home when the leave began (b64u): this computer. Absent in a record of an earlier build. */
  readonly home?: string;
  /** Set once a head the object pinned names no home after it, or another device: the Sylo is the cloud's, and the runtime never stays. */
  readonly gone?: true;
  /** Set once the runtime read the chain from the relay past the statement's end: until then the hold lasts, so a head it missed still counts. */
  readonly looked?: true;
  /**
   * A drop's record (the home spec, rule 67): `id` the head without the home that another device signed, no statement and no `exp`, and `bundle`
   * the id of the last head that named this computer the home, which the drop's package names.
   */
  readonly dropped?: true;
  readonly bundle?: string;
  /** The leave's own package was stored (rule 66): a head that drops the home after it is this leave's, never another device's drop to send for. */
  readonly stored?: true;
}

export function leaveRecord(kv: SyncKvStorage): HomeLeaveRecord | undefined {
  return kv.get<HomeLeaveRecord>(HOME_LEAVE_KEY);
}

/**
 * Whether a move back holds the runtime at `now` (rule 65): its record stands, and its statement hasn't ended, or the runtime hasn't read the
 * chain since it did, or the Sylo is the cloud's already.
 */
export function leaveHolds(record: HomeLeaveRecord | undefined, now: number): boolean {
  return record !== undefined && (record.gone === true || now < record.exp || record.looked !== true);
}

/**
 * Whether the chain's home now, `home` (null for none), is no longer the computer the leave began on: the one its record names, or for a record
 * of an earlier build, which names none, this computer's own device as its ticket names it (`own`), where it has one.
 */
export function leftHome(record: HomeLeaveRecord, home: Uint8Array | null, own: Uint8Array | undefined): boolean {
  if (home === null) {
    return true;
  }
  const was = record.home ?? (own === undefined ? undefined : encodeBase64url(own));
  return was !== undefined && encodeBase64url(home) !== was;
}
