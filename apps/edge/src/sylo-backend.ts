// What your Sylo asks of the backend (docs/specs/backend-api/v1.md): its account's chain, registering each intent a device signed for it, the
// changesets its outbox sends, records and blobs read under an intent, which the backend writes to the person's Unlock Log before it serves
// them, the blobs it writes, the log's entries for the releases your Sylo takes, and a content-free notification for the person. Every request under an intent carries
// this activation's key and an activation request for it (rule 82), signed by the object's keys, and under a routine intent its release's receipt.
import { errorBodySchema, responseSchemas } from "@sylo/protocol/api/routes";
import { activationHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { BackendClient } from "./backend.ts";
import { AccountUnknown, type LiveIntent, type SyloKeys } from "./sylo-keys.ts";

/** A change of a changeset whose version doesn't follow (backend API spec, rule 40): its place in the changeset, and its record's newest version. */
export interface Conflict {
  readonly index: number;
  readonly version: number;
}

/**
 * An answer: the route's body when it took the request, else the status and the code the backend refused with (`unreachable` with none), and
 * for `version_conflict`, the changes that conflicted.
 */
export type BackendAnswer<T> =
  | { readonly ok: true; readonly body: T }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly detail?: string; readonly conflicts?: readonly Conflict[] };

/** What a schema of the routes parses to. */
export type Parsed<S> = S extends { safeParse(data: unknown): infer R } ? (Extract<R, { success: true }> extends { data: infer O } ? O : never) : never;

interface Schema<T> {
  safeParse(data: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

export type RecordsPage = Parsed<typeof responseSchemas.list_records>;
type HeadsPage = Parsed<typeof responseSchemas.get_bundle>;
export type RecordAnswer = RecordsPage["records"][number];

const MAX_HEAD_PAGES = 64;
/** What a route that answers a blob's bytes reads its answer as. */
const BYTES = "bytes";
const encoder = new TextEncoder();

export class SyloBackend {
  readonly #client: Pick<BackendClient, "send">;
  readonly #keys: SyloKeys;

  /** `client` is the edge's signed client, or at home the keeper's (./at-home/keeper.ts), which takes the same requests. */
  constructor(client: Pick<BackendClient, "send">, keys: SyloKeys) {
    this.#client = client;
    this.#keys = keys;
  }

  /**
   * The account's heads from `from` on, every page of them. Throws `AccountUnknown` when the backend holds no such account (rule 10), and
   * another error when it can't be asked or answers with something else.
   */
  async heads(from: number): Promise<Uint8Array[]> {
    const heads: Uint8Array[] = [];
    let next: number | undefined = from;
    for (let page = 0; next !== undefined && page < MAX_HEAD_PAGES; page++) {
      const answer: BackendAnswer<HeadsPage> = await this.#call("GET", `/v1/bundle?from=${next}`, responseSchemas.get_bundle);
      if (!answer.ok && answer.code === "unknown_account") {
        throw new AccountUnknown();
      }
      if (!answer.ok) {
        throw new Error(`get_bundle answered ${answer.code}`);
      }
      for (const text of answer.body.heads) {
        const head = decodeBase64url(text);
        if (head === undefined) {
          throw new Error("get_bundle answered a head that isn't base64url");
        }
        heads.push(head);
      }
      next = answer.body.next;
    }
    return heads;
  }

  /** Registers an intent before anything is read or written under it (rule 27): a session or sub-intent, or a routine's, by its bytes. */
  register(intent: Pick<LiveIntent, "bytes">): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_intent>>> {
    const body = encoder.encode(JSON.stringify({ intent: encodeBase64url(intent.bytes) }));
    return this.#call("POST", "/v1/intents", responseSchemas.post_intent, { body });
  }

  /** Passes on a cancel statement a device sent (rule 89): the backend records it for good and deletes the deposits it ends. */
  postCancel(cancel: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_cancel>>> {
    const body = encoder.encode(JSON.stringify({ cancel: encodeBase64url(cancel) }));
    return this.#call("POST", "/v1/cancels", responseSchemas.post_cancel, { body });
  }

  /**
   * Asks the backend to tell the person's devices that your Sylo has something for them, naming a kind and, when it sealed one, the notice: its id
   * and its envelope, which the backend carries unopened (rule 108).
   */
  notify(
    kind: "message" | "card" | "task" | "people",
    notice?: { readonly id: string; readonly envelope: string },
  ): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_notify>>> {
    return this.#call("POST", "/v1/notify", responseSchemas.post_notify, {
      body: encoder.encode(JSON.stringify({ kind, ...(notice === undefined ? {} : { notice }) })),
    });
  }

  /** Asks for the notification of a message in a chat (rule 238), with the alert its sender sealed for this person: this object can't open it, and no word goes beside it. */
  notifyChat(alert: string): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_notify>>> {
    return this.#call("POST", "/v1/notify", responseSchemas.post_notify, { body: encoder.encode(JSON.stringify({ kind: "chat", alert })) });
  }

  /** Sends a changeset under `intent`, its body exactly as the outbox kept it. */
  changeset(intent: LiveIntent, body: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_changeset>>> {
    return this.#call("POST", "/v1/changesets", responseSchemas.post_changeset, { body, intent });
  }

  /** A record's newest version, under `intent` (rule 44): `record_not_found` for one never written. */
  getRecord(intent: LiveIntent, scope: string, kind: string, id: string): Promise<BackendAnswer<RecordAnswer>> {
    return this.#call("GET", `/v1/records/${scope}/${kind}/${id}`, responseSchemas.get_record, { intent }).then((answer) =>
      answer.ok ? { ok: true, body: answer.body.record } : answer,
    );
  }

  /** One page of the records of a scope and kind, in increasing order of id, under `intent` (rule 45). */
  listRecords(intent: LiveIntent, scope: string, kind: string, after: string | undefined): Promise<BackendAnswer<RecordsPage>> {
    const query = after === undefined ? "" : `?after=${after}`;
    return this.#call("GET", `/v1/records/${scope}/${kind}${query}`, responseSchemas.list_records, { intent });
  }

  /** Stores a blob's envelope once, under `intent` (rule 49): the same bytes again are answered as the first time. */
  putBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.put_blob>>> {
    return this.#call("PUT", `/v1/blobs/${id}`, responseSchemas.put_blob, { body: envelope, intent });
  }

  /**
   * The bytes the person's records and blobs use, the plan's limit and the reserve kept for what only the Durable Object holds, under `intent`
   * (rule 145). It reads no sealed data, so it logs nothing and spends no read.
   */
  usage(intent: LiveIntent): Promise<BackendAnswer<Parsed<typeof responseSchemas.get_usage>>> {
    return this.#call("GET", "/v1/usage", responseSchemas.get_usage, { intent });
  }

  /**
   * Tells the backend how many bytes past the plan the person's balance carries (rule 176), a service request with no intent. The backend's one quota allows them and
   * refuses growth past it; it deletes nothing. `testLimit` is the staging knob: a number sets, `null` clears, and without it the backend's is left as it is. `docs` is the other (rule 176, off production
   * only): where the account's documents and pictures are held, which moves the reserve the quota keeps.
   */
  setRoom(extra: number, testLimit?: number | null, docs?: "blobs" | "object"): Promise<BackendAnswer<Parsed<typeof responseSchemas.put_storage_room>>> {
    const body = encoder.encode(
      JSON.stringify({ extra, ...(testLimit === undefined ? {} : { test_limit: testLimit }), ...(docs === undefined ? {} : { docs }) }),
    );
    return this.#call("PUT", "/v1/usage/room", responseSchemas.put_storage_room, { body });
  }

  /** The same read with no intent, as a host makes it: at a home the keeper signs it with the computer's key, and refuses a request that names an intent. */
  protected usageAsHost(): Promise<BackendAnswer<Parsed<typeof responseSchemas.get_usage>>> {
    return this.#call("GET", "/v1/usage", responseSchemas.get_usage);
  }

  /** The plan the account is on (rule 174). It takes no intent, so it can be read with nobody connected. */
  plan(): Promise<BackendAnswer<Parsed<typeof responseSchemas.get_plan>>> {
    return this.#call("GET", "/v1/plan", responseSchemas.get_plan);
  }

  /**
   * What this account's own Sylo needs to run the route between Sylos (rule 207): its blocks, its standing, its card and its test pairs. A service request with
   * no intent, which names no other account.
   */
  peopleSelf(): Promise<BackendAnswer<Parsed<typeof responseSchemas.get_people_self>>> {
    return this.#call("GET", "/v1/people/self", responseSchemas.get_people_self);
  }

  /**
   * A related account's line and newest card (rule 204), from the line statement `n` the asker pinned. Nothing of it is taken on the backend's word: the caller
   * checks it against its pin.
   */
  person(account: Uint8Array, n: number): Promise<BackendAnswer<Parsed<typeof responseSchemas.get_person>>> {
    return this.#call("GET", `/v1/people/${encodeBase64url(account)}?n=${n}`, responseSchemas.get_person);
  }

  /** A blob's envelope, under `intent` (rule 50): `blob_not_found` for one not stored. */
  getBlob(intent: LiveIntent, id: string): Promise<BackendAnswer<Uint8Array>> {
    return this.#call("GET", `/v1/blobs/${id}`, BYTES, { intent });
  }

  /** One page of the account's package blobs, under an intent naming `core` (backend API rule 171): a Sylo back in the cloud finds its package. */
  listPackages(intent: LiveIntent, after: string | undefined): Promise<BackendAnswer<Parsed<typeof responseSchemas.list_packages>>> {
    const query = after === undefined ? "" : `?after=${after}`;
    return this.#call("GET", `/v1/packages${query}`, responseSchemas.list_packages, { intent });
  }

  /** Puts records back at their own versions, under `intent` (rule 172): how many were taken, and each refused one's place and code. */
  putBackRecords(intent: LiveIntent, body: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_back_records>>> {
    return this.#call("POST", "/v1/back/records", responseSchemas.post_back_records, { body, intent });
  }

  /** Puts a blob back under its own id, under `intent` (rule 172). */
  putBackBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.put_back_blob>>> {
    return this.#call("PUT", `/v1/back/blobs/${id}`, responseSchemas.put_back_blob, { body: envelope, intent });
  }

  /** Deletes a blob under `intent`, once per `idem` (rule 52); one not stored is answered as deleted. */
  deleteBlob(intent: LiveIntent, id: string, idem: string): Promise<BackendAnswer<Parsed<typeof responseSchemas.delete_blob>>> {
    return this.#call("DELETE", `/v1/blobs/${id}?idem=${idem}`, responseSchemas.delete_blob, { intent });
  }

  /**
   * Appends an entry to the person's Unlock Log under `intent` (rule 68): `body` holds its idempotency key and envelope, exactly as first
   * sent, so a retry is answered as the first try was.
   */
  appendLog(intent: LiveIntent, body: Uint8Array): Promise<BackendAnswer<Parsed<typeof responseSchemas.post_unlock_log>>> {
    return this.#call("POST", "/v1/unlock-log", responseSchemas.post_unlock_log, { body, intent });
  }

  async #call<T>(
    method: string,
    target: string,
    schema: Schema<T> | typeof BYTES,
    init: { readonly body?: Uint8Array; readonly intent?: LiveIntent } = {},
  ): Promise<BackendAnswer<T>> {
    const { intent } = init;
    let response: Response;
    try {
      response = await this.#client.send(method, target, {
        ...(init.body === undefined ? {} : { body: init.body }),
        ...(intent === undefined
          ? {}
          : {
              intent: intent.idText,
              // Under a routine intent, the receipt of the release this activation holds its keys under binds it here (rule 84).
              activation: (fields) => ({
                [activationHeaders.activation]: this.#keys.activationKey,
                [activationHeaders.activationRequest]: encodeBase64url(this.#keys.signRequest({ intent, ...fields })),
                ...(intent.receipt === undefined ? {} : { [activationHeaders.receipt]: encodeBase64url(intent.receipt) }),
              }),
            }),
      });
    } catch {
      return { ok: false, status: 0, code: "unreachable" };
    }
    if (response.status === 200 && schema === BYTES) {
      const bytes = await response.arrayBuffer().catch(() => undefined);
      // A blob route answers its bytes, which `T` is for it.
      return bytes === undefined ? { ok: false, status: 0, code: "unreachable" } : { ok: true, body: new Uint8Array(bytes) as T };
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (response.status === 200 && schema !== BYTES) {
      const parsed = schema.safeParse(json);
      return parsed.success ? { ok: true, body: parsed.data } : { ok: false, status: response.status, code: "unreadable" };
    }
    const refused = errorBodySchema.safeParse(json);
    if (!refused.success) {
      return { ok: false, status: response.status, code: "unreadable" };
    }
    const { detail, conflicts } = refused.data;
    return {
      ok: false,
      status: response.status,
      code: refused.data.error,
      ...(detail === undefined ? {} : { detail }),
      ...(conflicts === undefined ? {} : { conflicts: conflicts.map(({ index, version }) => ({ index, version })) }),
    };
  }
}
