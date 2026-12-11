// The person's records and blobs at their computer (client protocol, rule 956): on a home account the backend refuses a Sylo scope's records
// and blobs to a device (backend API rule 161), so a device asks its computer for the same routes inside the channel, with `record_request`,
// and the computer answers as the backend's route would, with `record_answer`. A body or an answer over 1 MB goes in parts of 1 MB. The
// vault stays at the backend, and so does every route rule 956 doesn't list. A write the computer refuses `disk_full` (507) is its own
// error: the computer's disk is nearly full, which no retry fixes until the person frees space there. While the cloud puts back what a move back
// took, this device's own changesets of the Sylo's scopes wait (`holdWrites`): one landing first would leave the computer's version let go.
import { matchRoute } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  DISK_FULL,
  DISK_FULL_STATUS,
  MAX_RECORD_PARTS,
  RECORD_PART_BYTES,
  type RecordAnswerFrame,
  type RecordMethod,
  type RecordRequestFrame,
  recordMethods,
} from "@sylo/protocol/client/home";
import type { FetchFn } from "../device/enroll.ts";
import type { BackendTarget } from "../recovery/backend.ts";

/** The routes rule 956 lists: the computer answers them for every scope but `vault`. */
const HOME_ROUTES: ReadonlySet<string> = new Set([
  "post_changeset",
  "get_record",
  "list_records",
  "get_changes",
  "get_epochs",
  "get_usage",
  "put_blob",
  "get_blob",
  "rewrap_blob",
  "delete_blob",
]);

/** A changeset held while the cloud puts back a move back (`holdWrites`): answered as a refusal with this code, which the writer keeps to send later. */
export const PUTTING_BACK = "putting_back";
/**
 * How long a hold lasts past the cloud's last word that it still imports or puts back: a cloud at work tells its steps again as its counts change,
 * and one that went quiet (an outage, a lost connection) never holds this device's writes for longer than this.
 */
export const WRITES_HELD_MS = 120_000;

/** How long one ask waits for its whole answer, and for a channel to open before it is sent: a blob's 64 MB over a slow connection. */
const ASK_TIMEOUT_MS = 120_000;

/** Whether `method` and `target` (the backend's, rule 2) name a route the computer answers: one of rule 956's, of a scope but `vault`. */
export function isHomeRoute(method: string, target: string): boolean {
  const found = matchRoute(method, target);
  if (!found.ok || !HOME_ROUTES.has(found.matched.route.name)) {
    return false;
  }
  // a record route names its scope first; the vault's records stay at the backend, devices' only
  const [, , scope] = found.matched.segments;
  return !(found.matched.segments[1] === "records" && scope === "vault");
}

/** What the computer answered: its status and body, or why there is none (`offline`: no channel opened in time or it closed; `timeout`). */
export type RecordAnswer =
  | { readonly ok: true; readonly status: number; readonly body: Uint8Array }
  | { readonly ok: false; readonly code: "offline" | "timeout" | "malformed" | "too_large" };

/** One request to the computer, as the backend's route takes it, with the request proof for a write. */
export interface RecordRequest {
  readonly method: RecordMethod;
  readonly target: string;
  readonly body?: Uint8Array;
  readonly proof?: Uint8Array;
}

/** What sends a request's frames: the open channel's inner connection, or none while no channel is open. */
export interface RecordLine {
  send(frame: RecordRequestFrame): void;
}

interface Ask {
  readonly done: (answer: RecordAnswer) => void;
  readonly parts: string[];
  status: number | undefined;
  expected: number | undefined;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * The asks this device made of its computer and their answers, across channels: an ask made while no channel is open waits for one, and
 * every ask in flight when its channel ends fails `offline`, so a caller asks again rather than wait on a channel that won't answer.
 */
export class HomeRecords {
  readonly #asks = new Map<string, Ask>();
  readonly #waiting: (() => void)[] = [];
  readonly #newId: () => string;
  readonly #timeoutMs: number;
  #line: RecordLine | undefined;
  readonly #isHome: () => boolean;
  #diskFull: boolean = false;
  /** Until when this device's own changesets wait (`holdWrites`), or undefined while none do. */
  #heldUntil: number | undefined;
  readonly #now: () => number;
  readonly #changed: () => void;

  constructor(options: {
    readonly newId: () => string;
    /** Whether this device's chain names a home now. */
    readonly isHome: () => boolean;
    readonly timeoutMs?: number;
    readonly changed?: () => void;
    readonly now?: () => number;
  }) {
    this.#newId = options.newId;
    this.#now = options.now ?? Date.now;
    this.#isHome = options.isHome;
    this.#timeoutMs = options.timeoutMs ?? ASK_TIMEOUT_MS;
    this.#changed = options.changed ?? (() => undefined);
  }

  /** Whether this device's chain names a home: then rule 956's routes go to the computer, never the backend. */
  get isHome(): boolean {
    return this.#isHome();
  }

  /** Whether the computer's last answer to a write was `disk_full`: until a write passes, the person is told to free space there. */
  get isDiskFull(): boolean {
    return this.#diskFull;
  }

  /**
   * Whether this device's own changesets of the Sylo's scopes wait: the cloud said less than `WRITES_HELD_MS` ago that it is importing or putting
   * back a move back (client protocol, rule 997).
   */
  get writesHeld(): boolean {
    return this.#heldUntil !== undefined && this.#now() < this.#heldUntil;
  }

  /**
   * The cloud's steps of a move back said whether it is taking the computer's records back now: until it is done, a write of this device's to a
   * record it puts back would land first, the backend would then hold it newer, and the computer's version would go. Each such word holds for
   * `WRITES_HELD_MS` from when it came.
   */
  holdWrites(held: boolean): void {
    this.#heldUntil = held ? this.#now() + WRITES_HELD_MS : undefined;
  }

  /** A channel opened (`line`), or the open one ended (undefined): asks waiting go out, asks in flight on the ended one fail. */
  attach(line: RecordLine | undefined): void {
    if (line === undefined && this.#line !== undefined) {
      for (const [requestId, ask] of this.#asks) {
        this.#asks.delete(requestId);
        clearTimeout(ask.timer);
        ask.done({ ok: false, code: "offline" });
      }
    }
    this.#line = line;
    if (line !== undefined) {
      for (const send of this.#waiting.splice(0)) {
        send();
      }
    }
  }

  /** Asks the computer, through the channel once one is open. */
  request(request: RecordRequest): Promise<RecordAnswer> {
    const body = request.body ?? new Uint8Array();
    const parts = Math.max(1, Math.ceil(body.length / RECORD_PART_BYTES));
    if (parts > MAX_RECORD_PARTS) {
      return Promise.resolve({ ok: false, code: "too_large" });
    }
    return new Promise((resolve) => {
      const requestId = this.#newId();
      const timer = setTimeout(() => {
        this.#asks.delete(requestId);
        resolve({ ok: false, code: this.#line === undefined ? "offline" : "timeout" });
      }, this.#timeoutMs);
      const ask: Ask = {
        done: (answer) => {
          if (request.method !== "GET" && answer.ok) {
            this.#noteWrite(answer);
          }
          resolve(answer);
        },
        parts: [],
        status: undefined,
        expected: undefined,
        timer,
      };
      const send = () => this.#send(requestId, request, body, parts);
      this.#asks.set(requestId, ask);
      if (this.#line === undefined) {
        this.#waiting.push(send);
      } else {
        send();
      }
    });
  }

  /** Sends an ask's frames through the open channel, its body in parts of 1 MB: none once it timed out or its channel is gone. */
  #send(requestId: string, request: RecordRequest, body: Uint8Array, parts: number): void {
    const line = this.#line;
    if (line === undefined || !this.#asks.has(requestId)) {
      return;
    }
    const proof = request.proof === undefined ? {} : { proof: encodeBase64url(request.proof) };
    for (let part = 0; part < parts; part += 1) {
      const slice = body.subarray(part * RECORD_PART_BYTES, (part + 1) * RECORD_PART_BYTES);
      line.send({
        type: "record_request",
        requestId,
        method: request.method,
        target: request.target,
        ...proof,
        ...(body.length === 0 ? {} : { body: encodeBase64url(slice) }),
        ...(parts > 1 ? { part, parts } : {}),
      });
    }
  }

  /** An answer, or a part of one, came through the channel. */
  answered(frame: RecordAnswerFrame): void {
    const ask = this.#asks.get(frame.requestId);
    if (ask === undefined) {
      return;
    }
    const expected = frame.parts ?? 1;
    const part = frame.part ?? 0;
    // parts come in order, each with the same status and count
    if (part !== ask.parts.length || (ask.expected !== undefined && ask.expected !== expected) || (ask.status !== undefined && ask.status !== frame.status)) {
      this.#finish(frame.requestId, ask, { ok: false, code: "malformed" });
      return;
    }
    ask.expected = expected;
    ask.status = frame.status;
    ask.parts.push(frame.body ?? "");
    if (ask.parts.length < expected) {
      return;
    }
    const pieces = ask.parts.map((text) => decodeBase64url(text));
    if (pieces.some((piece) => piece === undefined)) {
      this.#finish(frame.requestId, ask, { ok: false, code: "malformed" });
      return;
    }
    const body = new Uint8Array(pieces.reduce((sum, piece) => sum + (piece?.length ?? 0), 0));
    let offset = 0;
    for (const piece of pieces) {
      body.set(piece ?? new Uint8Array(), offset);
      offset += piece?.length ?? 0;
    }
    this.#finish(frame.requestId, ask, { ok: true, status: frame.status, body });
  }

  #finish(requestId: string, ask: Ask, answer: RecordAnswer): void {
    this.#asks.delete(requestId);
    clearTimeout(ask.timer);
    ask.done(answer);
  }

  #noteWrite(answer: { readonly status: number; readonly body: Uint8Array }): void {
    const diskFull = isDiskFull(answer);
    // a write that passes means space is free again; any other refusal says nothing about the disk
    const next = diskFull || (answer.status < 300 ? false : this.#diskFull);
    if (next !== this.#diskFull) {
      this.#diskFull = next;
      this.#changed();
    }
  }
}

/** Whether an answer is the computer's `disk_full` (status 507). */
export function isDiskFull(answer: { readonly status: number; readonly body: Uint8Array }): boolean {
  if (answer.status !== DISK_FULL_STATUS) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(answer.body));
    return typeof parsed === "object" && parsed !== null && Reflect.get(parsed, "error") === DISK_FULL;
  } catch {
    return false;
  }
}

/**
 * `target` with its record routes going to the computer while the account is a home account (`records.isHome`): a request of rule 956's
 * routes is answered through the channel, with its `sylo-proof` as the request's proof; every other request goes as before, to the backend.
 */
export function homeRecordTarget(target: BackendTarget, through: HomeRecords | (() => HomeRecords | undefined)): BackendTarget {
  const backend: FetchFn = target.fetch ?? ((url, init) => fetch(url, init));
  const routed: FetchFn = async (url, init) => {
    const records = typeof through === "function" ? through() : through;
    if (records?.writesHeld === true && isScopesChangeset(url, init)) {
      // Answered here, never sent: the writer keeps what it meant to write and writes it once the cloud is done (pending-records.ts).
      return new Response(JSON.stringify({ error: PUTTING_BACK }), { status: 409, headers: { "content-type": "application/json" } });
    }
    const asked = records === undefined ? undefined : await homeRequest(url, init, records);
    if (records === undefined || asked === undefined) {
      return backend(url, init);
    }
    const answer = await records.request(asked);
    if (!answer.ok) {
      // as a network failure is to the backend's callers: the computer couldn't be reached
      throw new TypeError(`the computer didn't answer: ${answer.code}`);
    }
    return new Response(answer.body.length === 0 ? null : answer.body.slice(), { status: answer.status });
  };
  return { ...target, fetch: routed };
}

/** Whether a request is a changeset with a change of a Sylo's scope, which a move back puts back: anything but the vault's. */
function isScopesChangeset(url: string, init: RequestInit): boolean {
  const parsed = URL.parse(url);
  if ((init.method ?? "GET").toUpperCase() !== "POST" || parsed?.pathname !== "/v1/changesets") {
    return false;
  }
  // A changeset's body is its JSON text (devices/backend.ts `postChangeset`). Any other body is held unread on purpose: reading it would spend a
  // stream the request still needs, and holding a vault changeset sent so for a moment loses nothing, as it is answered `putting_back` and kept.
  if (typeof init.body !== "string") {
    return true;
  }
  try {
    const body: unknown = JSON.parse(init.body);
    const changes: unknown = typeof body === "object" && body !== null ? Reflect.get(body, "changes") : undefined;
    return (
      Array.isArray(changes) && changes.some((change: unknown) => typeof change !== "object" || change === null || Reflect.get(change, "scope") !== "vault")
    );
  } catch {
    return true;
  }
}

/** The request to the computer a backend request is, or undefined for one that goes to the backend. */
async function homeRequest(url: string, init: RequestInit, records: HomeRecords): Promise<RecordRequest | undefined> {
  const method = (init.method ?? "GET").toUpperCase();
  const parsed = URL.parse(url);
  const path = parsed === null ? "" : `${parsed.pathname}${parsed.search}`;
  if (!records.isHome || parsed === null || !isMethod(method) || !isHomeRoute(method, path)) {
    return undefined;
  }
  const proofText = new Headers(init.headers).get("sylo-proof");
  const proof = proofText === null ? undefined : decodeBase64url(proofText);
  const body = await bodyBytes(init.body);
  return {
    method,
    target: path,
    ...(body === undefined || body.length === 0 ? {} : { body }),
    ...(proof === undefined ? {} : { proof }),
  };
}

/** The asks of the chat that is connected now: the session bridge sets it as the chat starts (`routeRecordsThrough`). */
let chatRecords: () => HomeRecords | undefined = () => undefined;

/** Sets whose channel carries this app's record asks: the chat's while it lives. */
export function routeRecordsThrough(records: () => HomeRecords | undefined): void {
  chatRecords = records;
}

/**
 * `target` with rule 956's routes going to the person's computer through the connected chat's channel while this device's chain names one:
 * what the readers of the person's records use, since the backend refuses them for a home account (backend API rule 161).
 */
export function homeRouted(target: BackendTarget): BackendTarget {
  return homeRecordTarget(target, () => chatRecords());
}

function isMethod(method: string): method is RecordMethod {
  return (recordMethods as readonly string[]).includes(method);
}

async function bodyBytes(body: RequestInit["body"]): Promise<Uint8Array | undefined> {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }
  if (body instanceof Uint8Array) {
    return body;
  }
  if (body instanceof ArrayBuffer) {
    return new Uint8Array(body);
  }
  return new Uint8Array(await new Response(body).arrayBuffer());
}
