// The backend's routes for linking two people (backend API spec, rules 186 to 188 and 229 to 233; the people spec, rules 16 to 19 and 50 to
// 57): the person's own invites, a look at someone else's, a redemption, "Not them", the person's own redemptions, their contact rows, and
// the sealed cards between contacts. Every byte that names or opens a link is the device's: the backend is sent an invite's id, its lookup
// (or, to redeem or look, its lookup key), the join proof and boxes it can't open, and never a secret, a MAC key or a contact key. Each
// write carries this device's request proof; a look takes none (rule 229). This module moves bytes and parses answers; nothing here checks
// a proof, opens a card or decides anything.
import { CONTACT_LIMITS, responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { BackendTarget } from "../recovery/backend.ts";
import { type Call, type Called, type PeopleAnswer, type PeopleFailure, type PeopleSigner, peopleCaller } from "./backend.ts";

/** An invite as `list_invites` answers it (rule 187): the redemption's proof and first id once used, `undone` after "Not them". */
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

/** A redemption of the person's own as `list_redemptions` answers it (rule 231). */
export interface ListedRedemption {
  readonly id: string;
  readonly inviter: string;
  readonly used: number;
  readonly undone?: number;
}

/** A person record as the backend served it: the line from statement 0, and the newest card. Nothing of it is trusted until the core checked it. */
export interface ServedPerson {
  readonly line: readonly Uint8Array[];
  readonly card: Uint8Array | undefined;
  /** The newest talk card, where the read gives one (`get_person`; backend API spec, rule 237). */
  readonly talk?: Uint8Array | undefined;
}

/** A look's answer (rule 229): the inviter, the invite card's box, when it runs out, `used` when this account used it, and the inviter's record. */
export interface Peeked {
  readonly inviter: string;
  readonly expires: number;
  readonly card: Uint8Array;
  readonly used?: number;
  readonly person: ServedPerson;
}

/** A card box written to the person (rule 233), with the reader's counter. */
export interface ListedCard {
  readonly from: string;
  readonly rev: number;
  readonly card: Uint8Array;
  readonly seq: number;
}

/** One entry of a card put: the reader, the box's `rev` and the box. */
export interface CardPut {
  readonly to: string;
  readonly rev: number;
  readonly card: Uint8Array;
}

/** What a card put answered for one entry, in the order sent: the `rev` kept, or `not_a_contact`. */
export type CardPutAnswer = { readonly to: string; readonly rev: number } | { readonly to: string; readonly code: string };

/** A photo box put to the person (rule 235), with the reader's counter, which cards take theirs from too. */
export interface ListedPhoto {
  readonly from: string;
  readonly rev: number;
  readonly photo: Uint8Array;
  readonly seq: number;
}

/** One entry of a photo put: the reader, the photo's `rev` and its box. */
export interface PhotoPut {
  readonly to: string;
  readonly rev: number;
  readonly photo: Uint8Array;
}

export interface LinkRoutes {
  postInvite(input: {
    readonly id: Uint8Array;
    readonly lookup: Uint8Array;
    readonly card: Uint8Array;
  }): Promise<PeopleAnswer<{ readonly made: number; readonly expires: number }>>;
  /** Cancels an invite of the person's; answers alike for any id (rule 187). */
  cancelInvite(id: string): Promise<PeopleAnswer<null>>;
  /** Every invite the backend keeps for the person, newest first, page by page. */
  listInvites(): Promise<PeopleAnswer<readonly ListedInvite[]>>;
  /** A look before joining (rule 229), paged through the inviter's line with `n` where it is long. */
  peek(invite: string, lookupKey: Uint8Array): Promise<PeopleAnswer<Peeked>>;
  redeem(
    invite: string,
    input: { readonly lookupKey: Uint8Array; readonly proof: Uint8Array; readonly first: Uint8Array; readonly card: Uint8Array },
  ): Promise<PeopleAnswer<{ readonly inviter: string; readonly used: number }>>;
  /** "Not them" (rule 230). */
  undo(invite: string): Promise<PeopleAnswer<{ readonly undone: number }>>;
  listRedemptions(): Promise<PeopleAnswer<readonly ListedRedemption[]>>;
  /** The person's own contact rows (rule 232), by account. */
  listContacts(): Promise<PeopleAnswer<readonly { readonly account: string; readonly made: number }[]>>;
  /** Deletes the person's own row naming `account`, and nothing else (rule 232). */
  deleteContact(account: string): Promise<PeopleAnswer<null>>;
  /** At most 100 boxes in one request (rule 233). */
  putCards(cards: readonly CardPut[]): Promise<PeopleAnswer<readonly CardPutAnswer[]>>;
  /** The boxes written to the person after the counter `after`, one page; `next` when more follow. */
  listCards(after: number): Promise<PeopleAnswer<{ readonly cards: readonly ListedCard[]; readonly next?: number }>>;
  /** At most 25 photo boxes in one request (rule 235). */
  putPhotos(photos: readonly PhotoPut[]): Promise<PeopleAnswer<readonly CardPutAnswer[]>>;
  /** The photo boxes put to the person after the counter `after`, one page; `next` when more follow. */
  listPhotos(after: number): Promise<PeopleAnswer<{ readonly photos: readonly ListedPhoto[]; readonly next?: number }>>;
}

/** No list the backend keeps for one account is longer than this many pages of 100: a backend that keeps answering `next` can't hold the app. */
const MAX_PAGES = 60;
/** A line is read in pages of at most 256 statements, and no line is longer than 1000 heads. */
const MAX_LINE_PAGES = 8;
const NETWORK: PeopleFailure = Object.freeze({ ok: false, reason: "network" });

/** `value` without its members that are undefined: what an answer's optional members become. */
function defined<T>(value: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined)) as T;
}

/** The statements of a line page as bytes; undefined when one isn't base64url. */
function statementsOf(texts: readonly string[] | undefined): Uint8Array[] | undefined {
  const statements = (texts ?? []).map((text) => decodeBase64url(text));
  return statements.every((each) => each !== undefined) ? (statements as Uint8Array[]) : undefined;
}

export function linkRoutes(open: () => Promise<PeopleSigner | undefined>, target: BackendTarget): LinkRoutes {
  return linkRoutesOver(peopleCaller(open, target));
}

type Schema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

/** The routes over any caller: the tests give one that answers as the backend's routes do. */
export function linkRoutesOver(call: (request: Call) => Promise<Called>): LinkRoutes {
  const json = (value: unknown): string => JSON.stringify(value);

  /** One call, its answer parsed by `schema`. */
  const read = async <T>(request: Call, schema: Schema<T>): Promise<PeopleAnswer<T>> => {
    const answer = await call(request);
    if (!answer.ok) {
      return answer;
    }
    const parsed = schema.safeParse(answer.json);
    return parsed.success ? { ok: true, value: parsed.data } : NETWORK;
  };

  /** Every item of a list, page by page from `after`, as `items` gives each page's. */
  const paged = async <T, P extends { readonly next?: string | undefined }>(
    path: string,
    schema: Schema<P>,
    items: (page: P) => readonly T[],
  ): Promise<PeopleAnswer<readonly T[]>> => {
    const all: T[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await read({ method: "GET", path: after === undefined ? path : `${path}?after=${after}` }, schema);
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
  };

  const peekPage = (invite: string, lookupKey: Uint8Array, n: number) =>
    read({ method: "POST", path: `/v1/invites/${invite}/peek`, body: json({ lookup_key: encodeBase64url(lookupKey), n }) }, responseSchemas.post_invite_peek);

  /** The inviter's whole line through a look, page by page with `n`. */
  const peekLine = async (
    invite: string,
    lookupKey: Uint8Array,
    first: { readonly line?: readonly string[] | undefined; readonly more?: true | undefined },
  ): Promise<PeopleAnswer<Uint8Array[]>> => {
    const line: Uint8Array[] = [];
    let page = first;
    for (let pages = 0; pages < MAX_LINE_PAGES; pages += 1) {
      const statements = statementsOf(page.line);
      if (statements === undefined || (page.more === true && statements.length === 0)) {
        return NETWORK;
      }
      line.push(...statements);
      if (page.more !== true) {
        return { ok: true, value: line };
      }
      const next = await peekPage(invite, lookupKey, line.length);
      if (!next.ok) {
        return next;
      }
      page = next.value.person;
    }
    return { ok: true, value: line };
  };

  return {
    postInvite: async ({ id, lookup, card }) => {
      const body = json({ id: encodeBase64url(id), kind: "person", lookup: encodeBase64url(lookup), card: encodeBase64url(card) });
      const answer = await read({ method: "POST", path: "/v1/invites", body, proof: true }, responseSchemas.post_invite);
      return answer.ok ? { ok: true, value: { made: answer.value.made, expires: answer.value.expires } } : answer;
    },
    cancelInvite: async (id) => {
      const answer = await call({ method: "DELETE", path: `/v1/invites/${id}`, proof: true });
      return answer.ok ? { ok: true, value: null } : answer;
    },
    listInvites: () =>
      paged("/v1/invites", responseSchemas.list_invites, (page) =>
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
      ),
    peek: async (invite, lookupKey) => {
      const first = await peekPage(invite, lookupKey, 0);
      if (!first.ok) {
        return first;
      }
      const line = await peekLine(invite, lookupKey, first.value.person);
      const card = decodeBase64url(first.value.card);
      const personCard = first.value.person.card === undefined ? undefined : decodeBase64url(first.value.person.card);
      if (!line.ok || card === undefined || (first.value.person.card !== undefined && personCard === undefined)) {
        return line.ok ? NETWORK : line;
      }
      const { inviter, expires, used } = first.value;
      return { ok: true, value: defined<Peeked>({ inviter, expires, card, used, person: { line: line.value, card: personCard } }) };
    },
    redeem: async (invite, { lookupKey, proof, first, card }) => {
      const body = json({ lookup_key: encodeBase64url(lookupKey), proof: encodeBase64url(proof), first: encodeBase64url(first), card: encodeBase64url(card) });
      const answer = await read({ method: "POST", path: `/v1/invites/${invite}/redemption`, body, proof: true }, responseSchemas.post_redemption);
      return answer.ok ? { ok: true, value: { inviter: answer.value.inviter, used: answer.value.used } } : answer;
    },
    undo: async (invite) => {
      const answer = await read({ method: "POST", path: `/v1/invites/${invite}/undo`, proof: true }, responseSchemas.post_invite_undo);
      return answer.ok ? { ok: true, value: { undone: answer.value.undone } } : answer;
    },
    listRedemptions: () =>
      paged("/v1/invites/redeemed", responseSchemas.list_redemptions, (page) =>
        page.redemptions.map((each) => defined<ListedRedemption>({ id: each.id, inviter: each.inviter, used: each.used, undone: each.undone })),
      ),
    listContacts: () => paged("/v1/contacts", responseSchemas.list_contacts, (page) => page.contacts.map((row) => ({ account: row.account, made: row.made }))),
    deleteContact: async (account) => {
      const answer = await call({ method: "DELETE", path: `/v1/contacts/${account}`, proof: true });
      return answer.ok ? { ok: true, value: null } : answer;
    },
    putCards: async (cards) => {
      if (cards.length === 0 || cards.length > CONTACT_LIMITS.cardsPerPut) {
        return { ok: false, reason: "refused", code: "invalid_request" };
      }
      const body = json({ cards: cards.map((each) => ({ to: each.to, rev: each.rev, card: encodeBase64url(each.card) })) });
      const answer = await read({ method: "PUT", path: "/v1/contact-cards", body, proof: true }, responseSchemas.put_contact_cards);
      if (!answer.ok) {
        return answer;
      }
      return {
        ok: true,
        value: answer.value.cards.map((each) => (each.rev === undefined ? { to: each.to, code: each.code ?? "unexpected" } : { to: each.to, rev: each.rev })),
      };
    },
    listCards: async (after) => {
      const answer = await read({ method: "GET", path: `/v1/contact-cards?after=${after}` }, responseSchemas.list_contact_cards);
      if (!answer.ok) {
        return answer;
      }
      const cards = answer.value.cards.map((each) => ({ from: each.from, rev: each.rev, card: decodeBase64url(each.card), seq: each.seq }));
      if (cards.some((each) => each.card === undefined)) {
        return NETWORK;
      }
      return { ok: true, value: defined<{ readonly cards: readonly ListedCard[]; readonly next?: number }>({ cards, next: answer.value.next }) };
    },
    putPhotos: async (photos) => {
      if (photos.length === 0 || photos.length > CONTACT_LIMITS.photosPerPut) {
        return { ok: false, reason: "refused", code: "invalid_request" };
      }
      const body = json({ photos: photos.map((each) => ({ to: each.to, rev: each.rev, photo: encodeBase64url(each.photo) })) });
      const answer = await read({ method: "PUT", path: "/v1/contact-photos", body, proof: true }, responseSchemas.put_contact_photos);
      if (!answer.ok) {
        return answer;
      }
      return {
        ok: true,
        value: answer.value.photos.map((each) => (each.rev === undefined ? { to: each.to, code: each.code ?? "unexpected" } : { to: each.to, rev: each.rev })),
      };
    },
    listPhotos: async (after) => {
      const answer = await read({ method: "GET", path: `/v1/contact-photos?after=${after}` }, responseSchemas.list_contact_photos);
      if (!answer.ok) {
        return answer;
      }
      const photos = answer.value.photos.map((each) => ({ from: each.from, rev: each.rev, photo: decodeBase64url(each.photo), seq: each.seq }));
      if (photos.some((each) => each.photo === undefined)) {
        return NETWORK;
      }
      return { ok: true, value: defined<{ readonly photos: readonly ListedPhoto[]; readonly next?: number }>({ photos, next: answer.value.next }) };
    },
  };
}
