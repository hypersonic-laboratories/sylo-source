// The routes the device list and a removal use (backend API spec, rules 22 to 25, 37 to 45, 91 to 94 and 138): the account's chain and a head
// stored, the registrations and web logins, the sealed `device` and `login` records and a changeset writing them, with the person's backend
// token; and the edge's cancel route, which takes a head to both objects, and its heads route, which take no credential at all. Writes carry
// a request proof this device signs for exactly the bytes sent. Nothing here logs: ids, records and heads never leave this module but to the
// route they are for. On a home account the records and their changesets are the person's computer's, asked through the chat's channel
// (client protocol, rule 956), as the backend refuses them there (backend API rule 161); the chain and the registrations stay at the backend.
import { edgeResponseSchemas, errorBodySchema, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { FetchFn } from "../device/enroll.ts";
import { homeRouted } from "../home/records.ts";
import { CHAIN_BOUND, type Page, PagingRefused, type ReadPagesOptions, readPages } from "../paging.ts";
import { randomBytes } from "../platform/random.ts";
import type { ProvenRequest } from "./device.ts";

/** What a route answered: its value, or the backend's error code, `network` when it couldn't be reached, `unexpected` for another answer. */
export type Answered<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };

/** A device's registration as `get_devices` answers it (rules 25 and 138): its platform, and its last use and how it joined where known. */
export interface Registration {
  readonly device: Uint8Array;
  readonly platform: string;
  readonly at: number;
  readonly listed: boolean;
  readonly seen?: number;
  readonly added?: number;
  readonly by?: Uint8Array;
  /** The crypto core's version the device last registered with (rule 24); absent when it said none. */
  readonly core?: number;
}

/** A web login's content-free record (rule 138): the grant, the device that approved it, when, until when, its last renewal, how it ended. */
export interface LoginRow {
  readonly grant: Uint8Array;
  readonly by: Uint8Array;
  readonly at: number;
  readonly exp: number;
  readonly seen?: number;
  readonly ended?: number;
  readonly end?: string;
  /** `hands` for the Chrome extension's link; a web login says nothing. */
  readonly kind?: "hands";
}

/** A live record as `list_records` answers it: its id and version, and its envelope. */
export interface StoredRecord {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** A change in a changeset (rule 37): a put with its envelope, or a delete. */
export type RecordChange =
  | { readonly op: "put"; readonly scope: string; readonly kind: string; readonly id: string; readonly version: number; readonly envelope: Uint8Array }
  | { readonly op: "delete"; readonly scope: string; readonly kind: string; readonly id: string; readonly version: number };

/** What a changeset came to: applied, a record's version not following (each one's newest, in the order of the changes), or refused. */
export type Applied =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "version_conflict"; readonly conflicts: readonly { readonly index: number; readonly version: number }[] }
  | { readonly ok: false; readonly code: string };

/** What storing a head came to (rule 22): stored, another device's head at its place first (`conflict`), refused with a code, or no answer. */
export type HeadStored = "stored" | "conflict" | "network" | { readonly refused: string; readonly detail?: string };

/** An object's pin, as the edge's cancel route answers it (rule 93). */
export interface Pin {
  readonly seq: number;
  readonly id: Uint8Array;
}

/** What both objects answered a head sent on the edge's cancel route (rule 93), or the pins the edge checked a refused one against. */
export interface PushAnswer {
  readonly sylo?: Pin;
  readonly keyrelease?: Pin;
  /** Each object's word on the head: `taken`, or the code it refused it with; absent when the edge refused it first. */
  readonly syloHead?: string;
  readonly keyreleaseHead?: string;
  /** The edge's own refusal (`cancel_refused`), with the code it gave. */
  readonly refused?: string;
}

export interface DevicesRoutes {
  /** Every head of the account the backend stores, from its genesis (rule 23). */
  chain(): Promise<Answered<readonly Uint8Array[]>>;
  /**
   * Stores a head (rule 22). `line`, on an account that has a line, is the statement that states a head that changes the trusted set: the
   * backend stores the two together or neither (rule 209). Left out, the request is the one it always was.
   */
  postHead(head: Uint8Array, line?: Uint8Array): Promise<HeadStored>;
  /** The registrations and the web logins (rules 25 and 138). */
  devices(): Promise<Answered<{ readonly devices: readonly Registration[]; readonly logins: readonly LoginRow[] }>>;
  /** Every live record of `core` of `kind`, page by page (rule 45). */
  records(kind: string): Promise<Answered<readonly StoredRecord[]>>;
  /** A changeset of `changes`, proven by this device (rules 37 to 40 and 85), under `id` when a retry gives the one it first sent. */
  changeset(changes: readonly RecordChange[], prove: (request: ProvenRequest) => Uint8Array, id?: string): Promise<Applied>;
  /**
   * A scope wrap stored for the web entry `device` (`put_scope_wrap`, backend API spec, rule 149; crypto objects rule 256), proven by this device
   * for exactly the bytes sent. The backend can't open it and a wrap it forged opens nothing a web device accepts.
   */
  putScopeWrap(
    wrap: { readonly device: Uint8Array; readonly scope: string; readonly epoch: number; readonly envelope: Uint8Array },
    prove: (request: ProvenRequest) => Uint8Array,
  ): Promise<Answered<Record<string, never>>>;
  /** A head sent to both objects of `account` on the edge's cancel route (rules 22 and 91 to 93), with no credential. */
  pushHead(account: Uint8Array, head: Uint8Array): Promise<Answered<PushAnswer>>;
  /** The heads the per-person object of `account` keeps from `from` on (rule 94), with no credential: how a device whose sessions ended reads its chain. */
  edgeHeads(account: Uint8Array, from: number): Promise<Answered<readonly Uint8Array[]>>;
}

/** The backend, with the person's backend token. */
export interface BackendSide {
  readonly origin: string;
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
}

export interface DevicesTarget extends BackendSide {
  /** The edge's https origin, whose cancel and heads routes take no credential (rule 90). */
  readonly edgeOrigin: string;
}

/** The scope the device list's sealed records are in, and their kinds (rule 138). */
export const RECORD_SCOPE = "core";
export const DEVICE_KIND = "device";
export const LOGIN_KIND = "login";

const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z_]{1,40}$/;

interface Received {
  readonly status: number;
  readonly json: unknown;
}

interface Sent {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly url: string;
  readonly body?: string;
  readonly bearer?: string;
  readonly proof?: Uint8Array;
}

async function send(fetchFn: FetchFn, sent: Sent): Promise<Received | undefined> {
  const headers: Record<string, string> = {};
  if (sent.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (sent.bearer !== undefined) {
    headers.authorization = `Bearer ${sent.bearer}`;
  }
  if (sent.proof !== undefined) {
    headers["sylo-proof"] = encodeBase64url(sent.proof);
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const response = await until(fetchFn(sent.url, { method: sent.method, headers, ...(sent.body === undefined ? {} : { body: sent.body }), signal }), signal);
    return { status: response.status, json: await response.json().catch(() => undefined) };
  } catch {
    return undefined;
  }
}

/** `pending`, or a rejection once `signal` aborts: an ask of the person's computer waits for a channel and takes no signal, and still ends then. */
function until<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason);
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}

function errorOf(received: Received): string {
  const error = typeof received.json === "object" && received.json !== null ? Reflect.get(received.json, "error") : undefined;
  return typeof error === "string" && CODE.test(error) ? error : "unexpected";
}

/** The answer as `schema` reads it, or the backend's code for a refusal. */
function answered<T, U>(
  received: Received | undefined,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  read: (data: T) => U | undefined,
): Answered<U> {
  if (received === undefined) {
    return { ok: false, code: "network" };
  }
  if (received.status !== 200) {
    return { ok: false, code: errorOf(received) };
  }
  const parsed = schema.safeParse(received.json);
  const value = parsed.success ? read(parsed.data) : undefined;
  return value === undefined ? { ok: false, code: "unexpected" } : { ok: true, value };
}

function headsOf(texts: readonly string[]): Uint8Array[] | undefined {
  const heads: Uint8Array[] = [];
  for (const text of texts) {
    const head = decodeBase64url(text);
    if (head === undefined) {
      return undefined;
    }
    heads.push(head);
  }
  return heads;
}

function pinOf(pin: { readonly seq: number; readonly id: string } | undefined): Pin | undefined {
  const id = pin === undefined ? undefined : decodeBase64url(pin.id);
  return pin === undefined || id === undefined ? undefined : { seq: pin.seq, id };
}

/** `{ name: value }`, or nothing when `value` is undefined: for a member an answer may leave out. */
function member<K extends string, V>(name: K, value: V | undefined): { readonly [P in K]?: V } {
  return (value === undefined ? {} : { [name]: value }) as { readonly [P in K]?: V };
}

type DevicesData = ReturnType<(typeof responseSchemas)["get_devices"]["parse"]>;

function registrationOf(row: DevicesData["devices"][number]): Registration | undefined {
  const device = decodeBase64url(row.device);
  const by = row.by === undefined ? undefined : decodeBase64url(row.by);
  if (device === undefined) {
    return undefined;
  }
  return {
    device,
    platform: row.platform,
    at: row.at,
    listed: row.listed,
    ...member("seen", row.seen),
    ...member("added", row.added),
    ...member("by", by),
    ...member("core", row.core),
  };
}

function loginOf(row: NonNullable<DevicesData["logins"]>[number]): LoginRow | undefined {
  const grant = decodeBase64url(row.grant);
  const by = decodeBase64url(row.by);
  if (grant === undefined || by === undefined) {
    return undefined;
  }
  const ended = row.ended === undefined || row.end === undefined ? {} : { ended: row.ended, end: row.end };
  return { grant, by, at: row.at, exp: row.exp, ...member("seen", row.seen), ...ended, ...(row.kind === "hands" ? { kind: "hands" as const } : {}) };
}

/** `get_devices`' answer read: every registration and login, or undefined when one holds an id that isn't base64url. */
function listedOf(data: DevicesData): { readonly devices: readonly Registration[]; readonly logins: readonly LoginRow[] } | undefined {
  const devices = data.devices.map(registrationOf);
  const logins = (data.logins ?? []).map(loginOf);
  if (devices.some((each) => each === undefined) || logins.some((each) => each === undefined)) {
    return undefined;
  }
  return { devices: devices as Registration[], logins: logins as LoginRow[] };
}

/** A `list_records` page: its live records with their envelopes, and where the next page starts. */
function recordsOf(data: ReturnType<(typeof responseSchemas)["list_records"]["parse"]>): { readonly items: readonly StoredRecord[]; readonly next?: string } {
  const items: StoredRecord[] = [];
  for (const record of data.records) {
    const envelope = "envelope" in record && typeof record.envelope === "string" ? decodeBase64url(record.envelope) : undefined;
    if (envelope !== undefined) {
      items.push({ id: record.id, version: record.version, envelope });
    }
  }
  return { items, ...member("next", data.next) };
}

/** What `post_changeset` answered (rules 39 and 40). */
function appliedOf(received: Received | undefined): Applied {
  if (received === undefined) {
    return { ok: false, code: "network" };
  }
  if (received.status === 200) {
    return { ok: true };
  }
  const refused = errorBodySchema.safeParse(received.json);
  const conflicts = refused.success && refused.data.error === "version_conflict" && "conflicts" in refused.data ? refused.data.conflicts : undefined;
  return Array.isArray(conflicts) ? { ok: false, code: "version_conflict", conflicts } : { ok: false, code: errorOf(received) };
}

/** What both objects answered a head (rule 93). */
function pushedOf(data: ReturnType<(typeof edgeResponseSchemas)["edge_cancel"]["parse"]>): PushAnswer {
  return {
    ...member("sylo", pinOf(data.sylo.pin)),
    ...member("keyrelease", pinOf(data.keyrelease.pin)),
    ...member("syloHead", data.sylo.head),
    ...member("keyreleaseHead", data.keyrelease.head),
  };
}

/** The edge's refusal of a head: with the pins it checked it against, which say what each object lacks (rule 93); another code otherwise. */
function refusedPush(received: Received): Answered<PushAnswer> {
  const refused = errorBodySchema.safeParse(received.json);
  if (!refused.success || refused.data.error !== "cancel_refused") {
    return { ok: false, code: errorOf(received) };
  }
  const pins = "pins" in refused.data ? refused.data.pins : undefined;
  const detail = "detail" in refused.data && typeof refused.data.detail === "string" ? refused.data.detail : "cancel_refused";
  return { ok: true, value: { refused: detail, ...member("sylo", pinOf(pins?.sylo)), ...member("keyrelease", pinOf(pins?.keyrelease)) } };
}

/** A page that could not be had, carried out of `readPages` with the answer to give for it. */
class Unanswered extends Error {
  readonly answer: { readonly ok: false; readonly code: string };

  constructor(answer: { readonly ok: false; readonly code: string }) {
    super(answer.code);
    this.answer = answer;
  }
}

/** Each page of a paged route: `page(from)` gives its items and where the next starts, until none is left (never cut at a count of pages). */
async function paged<T, C extends number | string>(
  page: (from: C | undefined) => Promise<Answered<Page<T, C>>>,
  options: ReadPagesOptions<T, C>,
): Promise<Answered<T[]>> {
  try {
    return {
      ok: true,
      value: await readPages(async (from) => {
        const read = await page(from);
        if (!read.ok) {
          throw new Unanswered(read);
        }
        return read.value;
      }, options),
    };
  } catch (error) {
    if (error instanceof Unanswered) {
      return error.answer;
    }
    if (error instanceof PagingRefused) {
      return { ok: false, code: "unexpected" };
    }
    throw error;
  }
}

/** A request to the backend with the person's backend token; a token that can't be had is answered as the backend would. */
async function asPerson(target: BackendSide, method: Sent["method"], path: string, body?: string, proof?: Uint8Array): Promise<Received | undefined> {
  let bearer: string;
  try {
    bearer = await target.backendToken();
  } catch {
    return { status: 401, json: { error: "unauthenticated" } };
  }
  return send(target.fetch ?? ((url, init) => fetch(url, init)), {
    method,
    url: `${target.origin}${path}`,
    bearer,
    ...(body === undefined ? {} : { body }),
    ...(proof === undefined ? {} : { proof }),
  });
}

/** A new changeset id (rule 39): 16 random bytes, which a retry of the same changes sends again to have the first answer rather than a second write. */
export function newChangesetId(): string {
  return encodeBase64url(randomBytes(16));
}

/**
 * A changeset of `changes`, proven by this device for exactly the bytes sent (rules 37 to 40 and 85). `id` is the changeset's own; a retry of
 * the same changes gives the id it first sent, and the backend answers as it did then and writes nothing twice (rule 39, step 1).
 */
export async function postChangeset(
  target: BackendSide,
  changes: readonly RecordChange[],
  prove: (request: ProvenRequest) => Uint8Array,
  id: string = newChangesetId(),
): Promise<Applied> {
  const body = JSON.stringify({
    id,
    changes: changes.map((change) => (change.op === "put" ? { ...change, envelope: encodeBase64url(change.envelope) } : change)),
  });
  const path = "/v1/changesets";
  let proof: Uint8Array;
  try {
    proof = prove({ method: "POST", target: path, body: new TextEncoder().encode(body) });
  } catch {
    return { ok: false, code: "proof" };
  }
  return appliedOf(await asPerson(target, "POST", path, body, proof));
}

/**
 * The newest version of one `core` record of `kind` (`get_record`, rule 44), the computer's on a home account: its id, version and envelope, or
 * undefined for one never written or deleted.
 */
export async function readCoreRecord(target: BackendSide, kind: string, id: string): Promise<Answered<StoredRecord | undefined>> {
  const path = `/v1/records/${RECORD_SCOPE}/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`;
  const received = await asPerson(homeRouted(target), "GET", path);
  if (received?.status === 404 && errorOf(received) === "record_not_found") {
    return { ok: true, value: undefined };
  }
  const read = answered(received, responseSchemas.get_record, (data) => {
    const record = data.record;
    if ("deleted" in record && record.deleted === true) {
      return { kept: undefined };
    }
    const envelope = "envelope" in record && typeof record.envelope === "string" ? decodeBase64url(record.envelope) : undefined;
    // a version withheld from this device (`epoch_not_granted`) is no answer to act on
    return envelope === undefined ? undefined : { kept: { id: record.id, version: record.version, envelope } };
  });
  return read.ok ? { ok: true, value: read.value.kept } : read;
}

/** A talk wrap's place (backend API spec, rule 244): the web device it is for, and the number of the talk record whose secret it holds. */
export interface TalkWrapPlace {
  readonly device: Uint8Array;
  readonly rotations: number;
  readonly n: number;
}

/** A request proven by this device for exactly the bytes sent, or `proof` when the device couldn't sign one. */
async function proven(target: BackendSide, method: "PUT" | "DELETE", path: string, body: string | undefined, prove: (request: ProvenRequest) => Uint8Array) {
  let proof: Uint8Array;
  try {
    proof = prove({ method, target: path, body: new TextEncoder().encode(body ?? "") });
  } catch {
    return { ok: false as const, code: "proof" };
  }
  const received = await asPerson(target, method, path, body, proof);
  if (received === undefined) {
    return { ok: false as const, code: "network" };
  }
  return received.status === 200 ? { ok: true as const, value: {} } : { ok: false as const, code: errorOf(received) };
}

/**
 * A talk wrap stored for the web entry `wrap.device` (`put_talk_wrap`, backend API spec, rule 244; crypto objects rule 389), proven by this full device for
 * exactly the bytes sent; it replaces one held for the same device and number. Never the person's computer's: the talk-wrap routes are the backend's alone.
 */
export function putTalkWrap(
  target: BackendSide,
  wrap: TalkWrapPlace & { readonly envelope: Uint8Array },
  prove: (request: ProvenRequest) => Uint8Array,
): Promise<Answered<Record<string, never>>> {
  const path = `/v1/talk-wraps/${encodeBase64url(wrap.device)}/${wrap.rotations}/${wrap.n}`;
  return proven(target, "PUT", path, JSON.stringify({ envelope: encodeBase64url(wrap.envelope) }), prove);
}

/** Every talk wrap of the web entry `device` deleted (`delete_talk_wraps`, rule 244), proven by this full device: what taking a browser's chats back sends. */
export function deleteTalkWraps(
  target: BackendSide,
  device: Uint8Array,
  prove: (request: ProvenRequest) => Uint8Array,
): Promise<Answered<Record<string, never>>> {
  return proven(target, "DELETE", `/v1/talk-wraps/${encodeBase64url(device)}`, undefined, prove);
}

/** The routes at the backend and the edge `target` names, with the person's backend token. */
export function devicesRoutes(target: DevicesTarget): DevicesRoutes {
  const fetchFn: FetchFn = target.fetch ?? ((url, init) => fetch(url, init));
  const backend = (method: Sent["method"], path: string, body?: string): Promise<Received | undefined> => asPerson(target, method, path, body);
  // `core`'s records, which the computer keeps on a home account; every other route here is the backend's or the edge's wherever the Sylo lives
  const records = homeRouted(target);
  return {
    chain: () =>
      paged<Uint8Array, number>(
        async (from) =>
          answered(await backend("GET", `/v1/bundle?from=${from ?? 0}`), responseSchemas.get_bundle, (data) => {
            const heads = headsOf(data.heads);
            return heads === undefined ? undefined : { items: heads, ...(data.next === undefined ? {} : { next: data.next }) };
          }),
        { start: 0, order: "rising", bound: CHAIN_BOUND },
      ),
    postHead: async (head, line) => {
      const body = JSON.stringify({ head: encodeBase64url(head), ...(line === undefined ? {} : { line: encodeBase64url(line) }) });
      const received = await backend("POST", "/v1/bundle", body);
      if (received === undefined) {
        return "network";
      }
      if (received.status === 200) {
        return "stored";
      }
      const code = errorOf(received);
      const detail = typeof received.json === "object" && received.json !== null ? Reflect.get(received.json, "detail") : undefined;
      return code === "head_conflict" ? "conflict" : { refused: code, ...(typeof detail === "string" && CODE.test(detail) ? { detail } : {}) };
    },
    devices: async () => answered(await backend("GET", "/v1/devices"), responseSchemas.get_devices, listedOf),
    records: (kind) =>
      paged<StoredRecord, string>(
        async (after) => {
          const query = after === undefined ? "" : `?after=${encodeURIComponent(after)}`;
          const path = `/v1/records/${RECORD_SCOPE}/${encodeURIComponent(kind)}${query}`;
          return answered(await asPerson(records, "GET", path), responseSchemas.list_records, recordsOf);
        },
        { order: "rising" },
      ),
    changeset: (changes, prove, id) => postChangeset(records, changes, prove, id),
    putScopeWrap: async (wrap, prove) => {
      const path = `/v1/scope-wraps/${encodeBase64url(wrap.device)}/${encodeURIComponent(wrap.scope)}/${wrap.epoch}`;
      const body = JSON.stringify({ envelope: encodeBase64url(wrap.envelope) });
      let proof: Uint8Array;
      try {
        proof = prove({ method: "PUT", target: path, body: new TextEncoder().encode(body) });
      } catch {
        return { ok: false, code: "proof" };
      }
      const received = await asPerson(target, "PUT", path, body, proof);
      if (received === undefined) {
        return { ok: false, code: "network" };
      }
      return received.status === 200 ? { ok: true, value: {} } : { ok: false, code: errorOf(received) };
    },
    pushHead: async (account, head) => {
      const received = await send(fetchFn, {
        method: "POST",
        url: `${target.edgeOrigin}/v1/cancel/${encodeBase64url(account)}`,
        body: JSON.stringify({ head: encodeBase64url(head) }),
      });
      return received !== undefined && received.status !== 200 ? refusedPush(received) : answered(received, edgeResponseSchemas.edge_cancel, pushedOf);
    },
    edgeHeads: (account, from) =>
      paged<Uint8Array, number>(
        async (next) => {
          const url = `${target.edgeOrigin}/v1/heads/${encodeBase64url(account)}?from=${next ?? from}`;
          return answered(await send(fetchFn, { method: "GET", url }), edgeResponseSchemas.edge_heads, (data) => {
            const heads = headsOf(data.heads);
            return heads === undefined ? undefined : { items: heads, ...(data.next === undefined ? {} : { next: data.next }) };
          });
        },
        { start: from, order: "rising", bound: CHAIN_BOUND },
      ),
  };
}
