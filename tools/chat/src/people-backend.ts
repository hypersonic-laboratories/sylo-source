// The backend's routes a scripted person uses to link with another (backend API spec, rules 22, 37, 113, 178, 185 to 188, 203, 204, 209, 229 to 233 and 235):
// its chain, its person record, invites, a look and a redemption, "Not them", contact rows, the sealed cards between contacts, blocks, person reports, the
// person's own records and their standing. This module moves bytes and parses answers with the protocol's own schemas; every proof and every check is the
// device's (./people-device.ts). Each write carries the device's request proof; nothing here prints or logs a token, a key or a body.
import { CONTACT_LIMITS, type personReasons, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

export type PersonReason = (typeof personReasons)[number];

const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z_]{1,40}$/;
/** No list the backend keeps for one account is read past this many pages: a backend that keeps answering `next` can't hold the script. */
const MAX_PAGES = 60;

/** What a route came to: its parsed answer, or the HTTP status and the backend's code (`network` when no answer came). */
export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: number; readonly code: string };

/** Signs a request proof for a write (rule 100): the method, the path as sent and the body's bytes. */
export type Prove = (request: { readonly method: string; readonly target: string; readonly body: Uint8Array }) => Uint8Array;

export interface BackendTarget {
  /** The backend's origin. */
  readonly api: string;
  readonly backendToken: () => Promise<string>;
  readonly fetch?: typeof fetch;
}

/** A person report from a card (rules 113 and 208): what it is about, why, and the signed items it carries. */
export interface PersonReport {
  readonly account: string;
  readonly target: "request" | "ask" | "person";
  readonly reason: PersonReason;
  readonly evidence: readonly string[];
}

/** One change of a changeset: a record's next version, or its deletion. */
export type RecordChange =
  | {
      readonly op: "put";
      readonly scope: string;
      readonly kind: string;
      readonly id: string;
      readonly version: number;
      readonly envelope: Uint8Array;
    }
  | { readonly op: "delete"; readonly scope: string; readonly kind: string; readonly id: string; readonly version: number };

interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

/** An invite as `list_invites` answers it (rule 187). */
export interface ListedInvite {
  readonly id: string;
  readonly made: number;
  readonly expires: number;
  readonly cancelled?: number;
  readonly used?: number;
  readonly usedBy?: string;
  readonly proof?: string;
  readonly first?: string;
  readonly undone?: number;
}

/** A person record as served: the line from statement 0, the newest card, and the newest talk card where there is one (rule 237), unchecked. */
export interface ServedPerson {
  readonly line: readonly Uint8Array[];
  readonly card: Uint8Array | undefined;
  readonly talk?: Uint8Array;
}

/** A record of the person's own as the backend keeps it, still sealed. */
export interface StoredRecord {
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** A look's answer (rule 229). */
export interface Peeked {
  readonly inviter: string;
  readonly expires: number;
  readonly card: Uint8Array;
  readonly used?: number;
  readonly person: ServedPerson;
}

/** A card box written to the person (rule 233). */
export interface ListedCard {
  readonly from: string;
  readonly rev: number;
  readonly card: Uint8Array;
  readonly seq: number;
}

/** A photo box written to the person (rule 235). */
export interface ListedPhoto {
  readonly from: string;
  readonly rev: number;
  readonly photo: Uint8Array;
  readonly seq: number;
}

/** The person's standing (rule 185): whether invites are open to it, and which terms version the deployment asks for. */
export interface Standing {
  readonly restricted: boolean;
  readonly terms?: string;
  readonly required?: string;
}

const NETWORK = { ok: false, status: 0, code: "network" } as const;
const UNEXPECTED = { ok: false, status: 200, code: "unexpected" } as const;

function defined<T>(value: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined)) as T;
}

/** A refusal's code, and the core's code where the backend gives one (`detail`): never anything else of the body. */
function refusalOf(json: unknown): string {
  const member = (name: string): string | undefined => {
    const value = typeof json === "object" && json !== null ? Reflect.get(json, name) : undefined;
    return typeof value === "string" && CODE.test(value) ? value : undefined;
  };
  const code = member("error") ?? "unexpected";
  const detail = member("detail");
  return detail === undefined ? code : `${code}: ${detail}`;
}

/** The bytes of a member that may be missing: null where its text isn't base64url. */
const bytesIf = (text: string | undefined): Uint8Array | undefined | null => (text === undefined ? undefined : (decodeBase64url(text) ?? null));

function bytesOf(texts: readonly string[] | undefined): Uint8Array[] | undefined {
  const all = (texts ?? []).map((text) => decodeBase64url(text));
  return all.every((each) => each !== undefined) ? (all as Uint8Array[]) : undefined;
}

export class PeopleBackend {
  readonly #target: BackendTarget;
  readonly #prove: Prove;

  constructor(target: BackendTarget, prove: Prove) {
    this.#target = target;
    this.#prove = prove;
  }

  /** One request; its JSON answer or the refusal's code. Only a write carries a proof. */
  async #call(method: string, path: string, options: { readonly body?: unknown; readonly proof?: boolean } = {}): Promise<Answer<unknown>> {
    const text = options.body === undefined ? undefined : JSON.stringify(options.body);
    const headers: Record<string, string> = { authorization: `Bearer ${await this.#target.backendToken()}` };
    if (text !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.proof === true) {
      headers["sylo-proof"] = encodeBase64url(this.#prove({ method, target: path, body: new TextEncoder().encode(text ?? "") }));
    }
    let response: Response;
    try {
      response = await (this.#target.fetch ?? fetch)(new URL(path, this.#target.api), {
        method,
        headers,
        ...(text === undefined ? {} : { body: text }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return NETWORK;
    }
    const json: unknown = await response.json().catch(() => undefined);
    return response.status === 200 ? { ok: true, value: json } : { ok: false, status: response.status, code: refusalOf(json) };
  }

  async #read<T>(method: string, path: string, schema: Schema<T>, options: { readonly body?: unknown; readonly proof?: boolean } = {}): Promise<Answer<T>> {
    const answer = await this.#call(method, path, options);
    if (!answer.ok) {
      return answer;
    }
    const parsed = schema.safeParse(answer.value);
    return parsed.success ? { ok: true, value: parsed.data } : UNEXPECTED;
  }

  async #paged<T, P extends { readonly next?: string | number | undefined }>(
    path: string,
    schema: Schema<P>,
    items: (page: P) => readonly T[],
  ): Promise<Answer<readonly T[]>> {
    const all: T[] = [];
    let after: string | number | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await this.#read("GET", after === undefined ? path : `${path}${path.includes("?") ? "&" : "?"}after=${after}`, schema);
      if (!answer.ok) {
        return answer;
      }
      all.push(...items(answer.value));
      after = answer.value.next;
      if (after === undefined) {
        break;
      }
    }
    return { ok: true, value: all };
  }

  /** The account's chain as stored (`get_bundle`), every head from the genesis. */
  async heads(): Promise<Answer<readonly Uint8Array[]>> {
    const heads: Uint8Array[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await this.#read("GET", `/v1/bundle?from=${heads.length}`, responseSchemas.get_bundle);
      if (!answer.ok) {
        return answer;
      }
      const read = bytesOf(answer.value.heads);
      if (read === undefined) {
        return UNEXPECTED;
      }
      heads.push(...read);
      if (answer.value.next === undefined || read.length === 0) {
        return { ok: true, value: heads };
      }
    }
    return { ok: true, value: heads };
  }

  /**
   * Stores the next head, and a card stored after it if it passes (rule 22); `card` in the answer is the card's refusal, if it had one. A lock-out's head comes with
   * its `handoff`, the line statement that is stored with it or not at all (rule 209).
   */
  async postHead(head: Uint8Array, card?: Uint8Array, handoff?: Uint8Array): Promise<Answer<{ readonly seq: number; readonly card?: string }>> {
    const body = {
      head: encodeBase64url(head),
      ...(card === undefined ? {} : { card: encodeBase64url(card) }),
      ...(handoff === undefined ? {} : { line: encodeBase64url(handoff) }),
    };
    const answer = await this.#read("POST", "/v1/bundle", responseSchemas.post_bundle_head, { body });
    return answer.ok ? { ok: true, value: defined({ seq: answer.value.seq, card: answer.value.card }) } : answer;
  }

  /** `put_device` (rule 24): the device a request proof comes from, registered under its own id. */
  async putDevice(device: Uint8Array, platform: string): Promise<Answer<null>> {
    const answer = await this.#read("PUT", `/v1/devices/${encodeBase64url(device)}`, responseSchemas.put_device, { body: { platform }, proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  /** `put_push_token` (rule 105): where the device hears of what comes, and that it shows a notification for a chat only when it says so (rule 238). */
  async putPushToken(device: Uint8Array, token: string): Promise<Answer<null>> {
    const body = { service: "fcm", token, chats: true };
    const answer = await this.#read("PUT", `/v1/devices/${encodeBase64url(device)}/push`, responseSchemas.put_push_token, { body, proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  async deletePushToken(device: Uint8Array): Promise<Answer<null>> {
    const answer = await this.#call("DELETE", `/v1/devices/${encodeBase64url(device)}/push`, { proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  /** `put_talk_card` (rule 236): the card a chat's words are sealed to. */
  async putTalkCard(card: Uint8Array): Promise<Answer<{ readonly n: number }>> {
    const answer = await this.#read("PUT", "/v1/people/talk-card", responseSchemas.put_talk_card, { body: { card: encodeBase64url(card) }, proof: true });
    return answer.ok ? { ok: true, value: { n: answer.value.n } } : answer;
  }

  /** The person's own records of one kind (rule 35), each at its newest version. */
  records(scope: string, kind: string): Promise<Answer<readonly StoredRecord[]>> {
    return this.#paged(`/v1/records/${scope}/${kind}`, responseSchemas.list_records, (page) =>
      page.records.flatMap(({ id, version, envelope }) => {
        const bytes = envelope === undefined ? undefined : decodeBase64url(envelope);
        return bytes === undefined ? [] : [{ id, version, envelope: bytes }];
      }),
    );
  }

  /** `put_card` (rule 203). */
  async putCard(card: Uint8Array): Promise<Answer<{ readonly epoch: number }>> {
    const answer = await this.#read("PUT", "/v1/people/card", responseSchemas.put_card, { body: { card: encodeBase64url(card) }, proof: true });
    return answer.ok ? { ok: true, value: { epoch: answer.value.epoch } } : answer;
  }

  /** `put_line` (rule 209): a first statement. */
  async putLine(statement: Uint8Array): Promise<Answer<{ readonly n: number }>> {
    const answer = await this.#read("PUT", "/v1/people/line", responseSchemas.put_line, { body: { statement: encodeBase64url(statement) }, proof: true });
    return answer.ok ? { ok: true, value: { n: answer.value.n } } : answer;
  }

  /** An account's record as served to this account (`get_person`, rule 204), the whole line page by page. */
  async person(account: string): Promise<Answer<ServedPerson>> {
    const line: Uint8Array[] = [];
    for (let page = 0; page < 8; page += 1) {
      const answer = await this.#read("GET", `/v1/people/${account}?n=${line.length}`, responseSchemas.get_person);
      if (!answer.ok) {
        return answer;
      }
      const read = bytesOf(answer.value.line);
      const [card, talk] = [bytesIf(answer.value.card), bytesIf(answer.value.talk)];
      if (read === undefined || card === null || talk === null) {
        return UNEXPECTED;
      }
      line.push(...read);
      if (answer.value.more !== true || read.length === 0) {
        return { ok: true, value: { line, card, ...(talk === undefined ? {} : { talk }) } };
      }
    }
    return UNEXPECTED;
  }

  async standing(): Promise<Answer<Standing>> {
    const answer = await this.#read("GET", "/v1/standing", responseSchemas.get_standing);
    return answer.ok
      ? { ok: true, value: defined<Standing>({ restricted: answer.value.restricted, terms: answer.value.terms?.version, required: answer.value.required }) }
      : answer;
  }

  /** `put_terms` (rule 185): the version of the Terms the person accepted. */
  async putTerms(version: string): Promise<Answer<{ readonly version: string }>> {
    const answer = await this.#read("PUT", "/v1/terms", responseSchemas.put_terms, { body: { version }, proof: true });
    return answer.ok ? { ok: true, value: { version: answer.value.version } } : answer;
  }

  async postInvite(input: {
    readonly id: Uint8Array;
    readonly lookup: Uint8Array;
    readonly card: Uint8Array;
  }): Promise<Answer<{ readonly made: number; readonly expires: number }>> {
    const body = { id: encodeBase64url(input.id), kind: "person", lookup: encodeBase64url(input.lookup), card: encodeBase64url(input.card) };
    const answer = await this.#read("POST", "/v1/invites", responseSchemas.post_invite, { body, proof: true });
    return answer.ok ? { ok: true, value: { made: answer.value.made, expires: answer.value.expires } } : answer;
  }

  async cancelInvite(id: string): Promise<Answer<null>> {
    const answer = await this.#call("DELETE", `/v1/invites/${id}`, { proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  listInvites(): Promise<Answer<readonly ListedInvite[]>> {
    return this.#paged("/v1/invites", responseSchemas.list_invites, (page) =>
      page.invites.map((each) =>
        defined<ListedInvite>({
          id: each.id,
          made: each.made,
          expires: each.expires,
          cancelled: each.cancelled,
          used: each.used,
          usedBy: each.used_by,
          proof: each.proof,
          first: each.first,
          undone: each.undone,
        }),
      ),
    );
  }

  /** A look (rule 229): the invite card, and the inviter's whole line, paged with `n`. */
  async peek(invite: string, lookupKey: Uint8Array): Promise<Answer<Peeked>> {
    const line: Uint8Array[] = [];
    let first:
      | {
          readonly inviter: string;
          readonly expires: number;
          readonly card: Uint8Array;
          readonly used: number | undefined;
          readonly personCard: Uint8Array | undefined;
        }
      | undefined;
    for (let page = 0; page < 8; page += 1) {
      const body = { lookup_key: encodeBase64url(lookupKey), n: line.length };
      const answer = await this.#read("POST", `/v1/invites/${invite}/peek`, responseSchemas.post_invite_peek, { body });
      if (!answer.ok) {
        return answer;
      }
      const read = bytesOf(answer.value.person.line);
      const card = decodeBase64url(answer.value.card);
      const personCard = answer.value.person.card === undefined ? undefined : decodeBase64url(answer.value.person.card);
      if (read === undefined || card === undefined || (answer.value.person.card !== undefined && personCard === undefined)) {
        return UNEXPECTED;
      }
      first ??= { inviter: answer.value.inviter, expires: answer.value.expires, card, used: answer.value.used, personCard };
      line.push(...read);
      if (answer.value.person.more !== true || read.length === 0) {
        const { inviter, expires, used } = first;
        return { ok: true, value: defined<Peeked>({ inviter, expires, card: first.card, used, person: { line, card: first.personCard } }) };
      }
    }
    return UNEXPECTED;
  }

  async redeem(
    invite: string,
    input: { readonly lookupKey: Uint8Array; readonly proof: Uint8Array; readonly first: Uint8Array; readonly card: Uint8Array },
  ): Promise<Answer<{ readonly inviter: string; readonly used: number }>> {
    const body = {
      lookup_key: encodeBase64url(input.lookupKey),
      proof: encodeBase64url(input.proof),
      first: encodeBase64url(input.first),
      card: encodeBase64url(input.card),
    };
    const answer = await this.#read("POST", `/v1/invites/${invite}/redemption`, responseSchemas.post_redemption, { body, proof: true });
    return answer.ok ? { ok: true, value: { inviter: answer.value.inviter, used: answer.value.used } } : answer;
  }

  /** "Not them" (rule 230). */
  async undo(invite: string): Promise<Answer<{ readonly undone: number }>> {
    const answer = await this.#read("POST", `/v1/invites/${invite}/undo`, responseSchemas.post_invite_undo, { proof: true });
    return answer.ok ? { ok: true, value: { undone: answer.value.undone } } : answer;
  }

  listRedemptions(): Promise<Answer<readonly { readonly id: string; readonly inviter: string; readonly used: number; readonly undone?: number }[]>> {
    return this.#paged("/v1/invites/redeemed", responseSchemas.list_redemptions, (page) =>
      page.redemptions.map((each) => defined({ id: each.id, inviter: each.inviter, used: each.used, undone: each.undone })),
    );
  }

  listContacts(): Promise<Answer<readonly { readonly account: string; readonly made: number }[]>> {
    return this.#paged("/v1/contacts", responseSchemas.list_contacts, (page) => page.contacts.map((row) => ({ account: row.account, made: row.made })));
  }

  /** Deletes the person's own row naming `account` (rule 232), and nothing of the other side's. */
  async deleteContact(account: string): Promise<Answer<null>> {
    const answer = await this.#call("DELETE", `/v1/contacts/${account}`, { proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  /** At most 100 boxes in one put (rule 233): for each, the `rev` kept or the refusal's code. */
  async putCards(
    cards: readonly { readonly to: string; readonly rev: number; readonly card: Uint8Array }[],
  ): Promise<Answer<readonly { readonly to: string; readonly rev?: number; readonly code?: string }[]>> {
    if (cards.length === 0 || cards.length > CONTACT_LIMITS.cardsPerPut) {
      return { ok: false, status: 0, code: "invalid_request" };
    }
    const body = { cards: cards.map((each) => ({ to: each.to, rev: each.rev, card: encodeBase64url(each.card) })) };
    const answer = await this.#read("PUT", "/v1/contact-cards", responseSchemas.put_contact_cards, { body, proof: true });
    return answer.ok ? { ok: true, value: answer.value.cards.map((each) => defined({ to: each.to, rev: each.rev, code: each.code })) } : answer;
  }

  /** Every box written to the person, from the first. */
  listCards(): Promise<Answer<readonly ListedCard[]>> {
    return this.#paged("/v1/contact-cards", responseSchemas.list_contact_cards, (page) =>
      page.cards.flatMap((each) => {
        const card = decodeBase64url(each.card);
        return card === undefined ? [] : [{ from: each.from, rev: each.rev, card, seq: each.seq }];
      }),
    );
  }

  /** At most 25 photo boxes in one put (rule 235): for each, the `rev` kept or the refusal's code. */
  async putPhotos(
    photos: readonly { readonly to: string; readonly rev: number; readonly photo: Uint8Array }[],
  ): Promise<Answer<readonly { readonly to: string; readonly rev?: number; readonly code?: string }[]>> {
    if (photos.length === 0 || photos.length > CONTACT_LIMITS.photosPerPut) {
      return { ok: false, status: 0, code: "invalid_request" };
    }
    const body = { photos: photos.map((each) => ({ to: each.to, rev: each.rev, photo: encodeBase64url(each.photo) })) };
    const answer = await this.#read("PUT", "/v1/contact-photos", responseSchemas.put_contact_photos, { body, proof: true });
    return answer.ok ? { ok: true, value: answer.value.photos.map((each) => defined({ to: each.to, rev: each.rev, code: each.code })) } : answer;
  }

  /** Every photo box written to the person, from the first; none at a backend from before photos (API 1.77), which has no such route. */
  async listPhotos(): Promise<Answer<readonly ListedPhoto[]>> {
    const listed = await this.#paged("/v1/contact-photos", responseSchemas.list_contact_photos, (page) =>
      page.photos.flatMap((each) => {
        const photo = decodeBase64url(each.photo);
        return photo === undefined ? [] : [{ from: each.from, rev: each.rev, photo, seq: each.seq }];
      }),
    );
    return !listed.ok && listed.status === 404 ? { ok: true, value: [] } : listed;
  }

  async block(account: string): Promise<Answer<null>> {
    const answer = await this.#call("PUT", `/v1/blocks/${account}`, { proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  async unblock(account: string): Promise<Answer<null>> {
    const answer = await this.#call("DELETE", `/v1/blocks/${account}`, { proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  listBlocks(): Promise<Answer<readonly string[]>> {
    return this.#paged("/v1/blocks", responseSchemas.list_blocks, (page) => page.blocks.map((each) => each.account));
  }

  /** A changeset (rules 37 to 40), all of it or nothing, under a new id. */
  async changeset(changes: readonly RecordChange[]): Promise<Answer<null>> {
    const body = {
      id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))),
      changes: changes.map((change) => (change.op === "put" ? { ...change, envelope: encodeBase64url(change.envelope) } : change)),
    };
    const answer = await this.#read("POST", "/v1/changesets", responseSchemas.post_changeset, { body, proof: true });
    return answer.ok ? { ok: true, value: null } : answer;
  }

  /** A person report (rules 113, 179 and 208) with the signed items it is about, which the reporter saw and said yes to: whether the backend kept them. */
  async report(input: PersonReport): Promise<Answer<{ readonly evidence: boolean }>> {
    const { evidence, ...about } = input;
    const body = { kind: "person", ...about, ...(evidence.length === 0 ? {} : { evidence, okay: true }) };
    const answer = await this.#read("POST", "/v1/feedback", responseSchemas.post_feedback, { body });
    return answer.ok ? { ok: true, value: { evidence: answer.value.evidence === "kept" } } : answer;
  }
}
