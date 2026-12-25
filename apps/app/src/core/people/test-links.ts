// Stand-ins for the tests of linking two people: a backend that keeps invites, contact rows and card boxes as the routes of backend API
// 1.76 do (rules 186 to 188 and 229 to 233), shared by every account of a test; each account's `core` records; and a phone whose invite keys,
// join proof and safety code are the real crypto core's (WebAssembly), while its card seal, its line check and its pins are stand-ins: the
// card operations are a phone's native core's alone, and a person record needs a whole chain. The stand-in box binds its key, invite,
// writer, reader and `rev` as the real one does, so a box opened for anything else fails as it would.
import type { ContactCard, ContactPhoto, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import type { Answered, Applied, RecordChange, StoredRecord } from "../devices/backend.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import type { PeopleFailure } from "./backend.ts";
import { ContactsClient, heldPins } from "./contacts-client.ts";
import { FurthestPins, type PinPlace } from "./furthest-pins.ts";
import { JoinedLinks } from "./joined-links.ts";
import type { Done, InviteParts, LinksContext, LinksDevice, PeoplePlace } from "./link-context.ts";
import type { CardPutAnswer, LinkRoutes, ListedCard, ListedInvite, ListedPhoto, ServedPerson } from "./links-backend.ts";
import { Outbox } from "./outbox.ts";
import type { PhotoPlace, PhotoShelf } from "./photo-boxes.ts";
import { SealedPhotoShelf } from "./photo-shelf.ts";
import type { PinChecked, PinSigned, SignPinInput } from "./pin-keeper.ts";
import { FakeSylo } from "./test-contacts.ts";

export const DAY_MS = 86_400_000;
export const LINK_HOST = STAGING_LINK_HOST;
const INVALID: PeopleFailure = { ok: false, reason: "refused", code: "invite_invalid" };

export function b64(bytes: Uint8Array): string {
  return encodeBase64url(bytes);
}

function bytesOf(text: string): Uint8Array {
  return decodeBase64url(text) ?? new Uint8Array();
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

/** An account's id: 32 bytes of `n`. Its line statement 0's id: 32 bytes of `n + 100`; its identity key: 32 bytes of `n + 50`. */
export const accountBytes = (n: number): Uint8Array => new Uint8Array(32).fill(n);
export const firstIdOf = (account: Uint8Array): Uint8Array => new Uint8Array(32).fill(((account[0] ?? 0) + 100) % 256);
export const identityOf = (account: Uint8Array): Uint8Array => new Uint8Array(32).fill(((account[0] ?? 0) + 50) % 256);

interface Invite {
  readonly id: string;
  readonly inviter: string;
  readonly lookup: string;
  readonly card: Uint8Array;
  readonly made: number;
  readonly expires: number;
  cancelled?: number;
  used?: number;
  usedBy?: string;
  proof?: string;
  first?: string;
  undone?: number;
}

/** The backend of a test: every account's invites, rows, boxes and blocks, and each account's served line. */
export class LinkWorld {
  now: number = Date.UTC(2026, 11, 16, 12, 0, 0);
  readonly invites = new Map<string, Invite>();
  /** `owner>contact`. */
  readonly rows = new Set<string>();
  /** `writer>reader` → the box kept. */
  readonly cards = new Map<string, { rev: number; card: Uint8Array; seq: number }>();
  /** `writer>reader` → the photo box kept, numbered from the reader's one counter as cards are. */
  readonly photos = new Map<string, { rev: number; photo: Uint8Array; seq: number }>();
  readonly seqs = new Map<string, number>();
  /** `blocker>blocked`. */
  readonly blocks = new Set<string>();
  /** What the backend serves of each account's line: its statements, from 0. */
  readonly lines = new Map<string, Uint8Array[]>();
  /** The lookup each lookup key hashes to, as the core derived them: the backend's `H(T("sylo/v1/invite-lookup-hash", key))`. */
  readonly hashes = new Map<string, string>();
  /** Every route called, by account: `name account`. */
  readonly calls: string[] = [];
  /** Routes that fail with no answer the next `n` times, by name. */
  readonly failing = new Map<string, number>();
  /** Routes the backend refuses with a code the next `times` times, by name (`terms_required`, `restricted`…). */
  readonly refusing = new Map<string, { readonly code: string; times: number }>();
  /** A backend that names another first id for a redemption than the redeemer sent, by invite. */
  readonly servedFirst = new Map<string, string>();
  /** A backend that serves another join proof for a redemption than the redeemer sent, by invite. */
  readonly servedProof = new Map<string, string>();
  /** A backend that serves another line for an account in a look, by account. */
  readonly peekLines = new Map<string, Uint8Array[]>();

  /** An account the backend holds, with its line. */
  add(account: Uint8Array): void {
    this.lines.set(b64(account), [firstIdOf(account), Uint8Array.of(9)]);
  }

  /** The line of `side`'s account starts over, and that side's phone knows it: its new first id. */
  startOver(side: Side): Uint8Array {
    const first = firstIdOf(side.device.me).map((byte) => byte ^ 0xff);
    this.lines.set(side.account, [first, Uint8Array.of(9)]);
    Object.assign(side.ctx, { firstId: async () => first });
    return first;
  }

  #failed(name: string): boolean {
    const left = this.failing.get(name) ?? 0;
    if (left > 0) {
      this.failing.set(name, left - 1);
      return true;
    }
    return false;
  }

  #row(owner: string, contact: string): boolean {
    return this.rows.has(`${owner}>${contact}`);
  }

  #blocked(a: string, b: string): boolean {
    return this.blocks.has(`${a}>${b}`) || this.blocks.has(`${b}>${a}`);
  }

  #next(reader: string): number {
    const seq = (this.seqs.get(reader) ?? 0) + 1;
    this.seqs.set(reader, seq);
    return seq;
  }

  #store(writer: string, reader: string, rev: number, card: Uint8Array): void {
    const seq = this.#next(reader);
    this.cards.set(`${writer}>${reader}`, { rev, card, seq });
  }

  /** Rule 188's step 7 and 229's: whether the invite is no longer valid for `me`. */
  #invalid(invite: Invite, me: string): boolean {
    return (
      this.now > invite.expires ||
      invite.cancelled !== undefined ||
      (invite.usedBy !== undefined && invite.usedBy !== me) ||
      invite.undone !== undefined ||
      this.#blocked(invite.inviter, me)
    );
  }

  /** Whether `me` used the invite already, it isn't undone, and it was at most 30 days ago: a retry is answered as the first time. */
  #retry(invite: Invite, me: string): boolean {
    return invite.usedBy === me && invite.undone === undefined && invite.used !== undefined && this.now - invite.used <= 30 * DAY_MS;
  }

  /** The inviter's record as a look serves it: another line where a test says so. */
  #peekPerson(inviter: string): ServedPerson {
    const line = this.peekLines.get(inviter);
    return line === undefined ? this.served(inviter) : { line, card: Uint8Array.of(1) };
  }

  /** Accounts whose card the backend doesn't hold yet. */
  readonly noCard = new Set<string>();

  /** The record served of `account`. */
  served(account: string): ServedPerson {
    return { line: this.lines.get(account) ?? [], card: this.noCard.has(account) ? undefined : Uint8Array.of(1) };
  }

  /** The person record of `account` as `me` may read it (rule 204): itself, or an account a row relates either way. */
  person(me: string, account: string): ({ readonly ok: true } & ServedPerson) | { readonly ok: false; readonly code: string } {
    this.calls.push(`get_person ${me}`);
    if (this.#failed("get_person")) {
      return { ok: false, code: "network" };
    }
    if (me !== account && !this.#row(me, account) && !this.#row(account, me)) {
      return { ok: false, code: "person_unknown" };
    }
    return { ok: true, ...this.served(account) };
  }

  blocksFor(me: string): LinksContext["blocks"] {
    return {
      listBlocks: async () => ({
        ok: true,
        value: [...this.blocks].filter((each) => each.startsWith(`${me}>`)).map((each) => ({ account: each.split(">")[1] ?? "" })),
      }),
      block: async (account) => {
        this.calls.push(`put_block ${me}`);
        this.blocks.add(`${me}>${account}`);
        // the blocker's own row goes, and nothing else (rule 58)
        this.rows.delete(`${me}>${account}`);
        return { ok: true, value: { account, at: this.now } };
      },
    };
  }

  routesFor(me: string): LinkRoutes {
    const call = (name: string): PeopleFailure | undefined => {
      this.calls.push(`${name} ${me}`);
      const refusal = this.refusing.get(name);
      if (refusal !== undefined && refusal.times > 0) {
        refusal.times -= 1;
        return { ok: false, reason: "refused", code: refusal.code };
      }
      return this.#failed(name) ? { ok: false, reason: "network" } : undefined;
    };
    const mine = (): Invite[] => [...this.invites.values()].filter((each) => each.inviter === me).sort((a, b) => b.made - a.made);
    return {
      postInvite: async ({ id, lookup, card }) => {
        const failed = call("post_invite");
        if (failed !== undefined) {
          return failed;
        }
        const text = b64(id);
        this.invites.set(text, { id: text, inviter: me, lookup: b64(lookup), card, made: this.now, expires: this.now + 7 * DAY_MS });
        return { ok: true, value: { made: this.now, expires: this.now + 7 * DAY_MS } };
      },
      cancelInvite: async (id) => {
        const failed = call("delete_invite");
        if (failed !== undefined) {
          return failed;
        }
        const invite = this.invites.get(id);
        if (invite !== undefined && invite.inviter === me && invite.used === undefined && invite.cancelled === undefined) {
          invite.cancelled = this.now;
        }
        return { ok: true, value: null };
      },
      listInvites: async () => {
        const failed = call("list_invites");
        if (failed !== undefined) {
          return failed;
        }
        const value: ListedInvite[] = mine().map((each) => ({
          id: each.id,
          made: each.made,
          expires: each.expires,
          ...(each.cancelled === undefined ? {} : { cancelled: each.cancelled }),
          ...(each.used === undefined
            ? {}
            : {
                used: each.used,
                usedBy: each.usedBy ?? "",
                proof: this.servedProof.get(each.id) ?? each.proof ?? "",
                first: this.servedFirst.get(each.id) ?? each.first ?? "",
              }),
          ...(each.undone === undefined ? {} : { undone: each.undone }),
        }));
        return { ok: true, value };
      },
      peek: async (id, lookupKey) => {
        const failed = call("post_invite_peek");
        if (failed !== undefined) {
          return failed;
        }
        const invite = this.invites.get(id);
        if (invite === undefined || this.hashes.get(b64(lookupKey)) !== invite.lookup) {
          return INVALID;
        }
        if (invite.inviter === me) {
          return { ok: false, reason: "refused", code: "own_account" };
        }
        const retry = this.#retry(invite, me);
        if (!retry && this.#invalid(invite, me)) {
          return INVALID;
        }
        return {
          ok: true,
          value: {
            inviter: invite.inviter,
            expires: invite.expires,
            card: invite.card,
            ...(retry ? { used: invite.used ?? 0 } : {}),
            person: this.#peekPerson(invite.inviter),
          },
        };
      },
      redeem: async (id, { lookupKey, proof, first, card }) => {
        const failed = call("post_redemption");
        if (failed !== undefined) {
          return failed;
        }
        const invite = this.invites.get(id);
        if (invite === undefined || this.hashes.get(b64(lookupKey)) !== invite.lookup) {
          return INVALID;
        }
        if (invite.inviter === me) {
          return { ok: false, reason: "refused", code: "own_account" };
        }
        if (this.#retry(invite, me)) {
          return { ok: true, value: { inviter: invite.inviter, used: invite.used ?? 0 } };
        }
        if (this.#invalid(invite, me)) {
          return INVALID;
        }
        invite.used = this.now;
        invite.usedBy = me;
        invite.proof = b64(proof);
        invite.first = b64(first);
        for (const kept of [this.cards, this.photos]) {
          kept.delete(`${me}>${invite.inviter}`);
          kept.delete(`${invite.inviter}>${me}`);
        }
        this.#store(me, invite.inviter, 1, card);
        this.rows.add(`${me}>${invite.inviter}`);
        this.rows.add(`${invite.inviter}>${me}`);
        return { ok: true, value: { inviter: invite.inviter, used: invite.used } };
      },
      undo: async (id) => {
        const failed = call("post_invite_undo");
        if (failed !== undefined) {
          return failed;
        }
        const invite = this.invites.get(id);
        if (invite?.inviter === me && invite.undone !== undefined) {
          return { ok: true, value: { undone: invite.undone } };
        }
        if (invite === undefined || invite.inviter !== me || invite.used === undefined || this.now > invite.used + 30 * DAY_MS) {
          return INVALID;
        }
        const other = invite.usedBy ?? "";
        invite.undone = this.now;
        this.rows.delete(`${me}>${other}`);
        this.rows.delete(`${other}>${me}`);
        for (const kept of [this.cards, this.photos]) {
          kept.delete(`${me}>${other}`);
          kept.delete(`${other}>${me}`);
        }
        return { ok: true, value: { undone: this.now } };
      },
      listRedemptions: async () => {
        const failed = call("list_redemptions");
        if (failed !== undefined) {
          return failed;
        }
        const value = [...this.invites.values()]
          .filter((each) => each.usedBy === me)
          .map((each) => ({ id: each.id, inviter: each.inviter, used: each.used ?? 0, ...(each.undone === undefined ? {} : { undone: each.undone }) }));
        return { ok: true, value };
      },
      listContacts: async () => {
        const failed = call("list_contacts");
        if (failed !== undefined) {
          return failed;
        }
        const value = [...this.rows].filter((each) => each.startsWith(`${me}>`)).map((each) => ({ account: each.split(">")[1] ?? "", made: this.now }));
        return { ok: true, value };
      },
      deleteContact: async (account) => {
        const failed = call("delete_contact");
        if (failed !== undefined) {
          return failed;
        }
        this.rows.delete(`${me}>${account}`);
        return { ok: true, value: null };
      },
      putCards: async (cards) => {
        const failed = call("put_contact_cards");
        if (failed !== undefined) {
          return failed;
        }
        const value: CardPutAnswer[] = cards.map((each) => {
          if (!this.#row(me, each.to)) {
            return { to: each.to, code: "not_a_contact" };
          }
          const kept = this.cards.get(`${me}>${each.to}`);
          if (kept !== undefined && kept.rev >= each.rev) {
            return { to: each.to, rev: kept.rev };
          }
          this.#store(me, each.to, each.rev, each.card);
          return { to: each.to, rev: each.rev };
        });
        return { ok: true, value };
      },
      listCards: async (after) => {
        const failed = call("list_contact_cards");
        if (failed !== undefined) {
          return failed;
        }
        const all: ListedCard[] = [...this.cards]
          .filter(([pair, box]) => pair.endsWith(`>${me}`) && box.seq > after && this.#row(me, pair.split(">")[0] ?? ""))
          .map(([pair, box]) => ({ from: pair.split(">")[0] ?? "", rev: box.rev, card: box.card, seq: box.seq }))
          .sort((a, b) => a.seq - b.seq);
        const page = all.slice(0, 100);
        return { ok: true, value: { cards: page, ...(all.length > 100 ? { next: page.at(-1)?.seq ?? after } : {}) } };
      },
      putPhotos: async (photos) => {
        const failed = call("put_contact_photos");
        if (failed !== undefined) {
          return failed;
        }
        const value: CardPutAnswer[] = photos.map((each) => {
          if (!this.#row(me, each.to)) {
            return { to: each.to, code: "not_a_contact" };
          }
          const kept = this.photos.get(`${me}>${each.to}`);
          // one of the same `rev` replaces the one kept, under a new number (rule 235)
          if (kept !== undefined && kept.rev > each.rev) {
            return { to: each.to, rev: kept.rev };
          }
          this.photos.set(`${me}>${each.to}`, { rev: each.rev, photo: each.photo, seq: this.#next(each.to) });
          return { to: each.to, rev: each.rev };
        });
        return { ok: true, value };
      },
      listPhotos: async (after) => {
        const failed = call("list_contact_photos");
        if (failed !== undefined) {
          return failed;
        }
        const all: ListedPhoto[] = [...this.photos]
          .filter(([pair, box]) => pair.endsWith(`>${me}`) && box.seq > after && this.#row(me, pair.split(">")[0] ?? ""))
          .map(([pair, box]) => ({ from: pair.split(">")[0] ?? "", rev: box.rev, photo: box.photo, seq: box.seq }))
          .sort((a, b) => a.seq - b.seq);
        const page = all.slice(0, 25);
        return { ok: true, value: { photos: page, ...(all.length > 25 ? { next: page.at(-1)?.seq ?? after } : {}) } };
      },
    };
  }
}

/** One account's `core` records, shared by its devices: `asleep` is a computer that hosts them and doesn't answer. */
export class FakeRecords {
  readonly kinds = new Map<string, Map<string, { version: number; envelope: Uint8Array }>>();
  asleep: boolean = false;

  of(kind: string): Map<string, { version: number; envelope: Uint8Array }> {
    let kept = this.kinds.get(kind);
    if (kept === undefined) {
      kept = new Map();
      this.kinds.set(kind, kept);
    }
    return kept;
  }

  /** The bodies of `kind`, read as JSON. */
  bodies(kind: string): unknown[] {
    return [...this.of(kind).values()].map((record) => JSON.parse(new TextDecoder().decode(record.envelope)) as unknown);
  }

  records = async (kind: string): Promise<Answered<readonly StoredRecord[]>> => {
    if (this.asleep) {
      return { ok: false, code: "offline" };
    }
    return { ok: true, value: [...this.of(kind)].map(([id, record]) => ({ id, version: record.version, envelope: record.envelope })) };
  };

  changeset = async (changes: readonly RecordChange[]): Promise<Applied> => {
    if (this.asleep) {
      return { ok: false, code: "offline" };
    }
    if (changes.length > 100) {
      return { ok: false, code: "invalid_request" };
    }
    for (const [index, change] of changes.entries()) {
      const was = this.of(change.kind).get(change.id)?.version ?? 0;
      if (change.version !== was + 1) {
        return { ok: false, code: "version_conflict", conflicts: [{ index, version: was }] };
      }
    }
    for (const change of changes) {
      if (change.op === "put") {
        this.of(change.kind).set(change.id, { version: change.version, envelope: change.envelope });
      } else {
        this.of(change.kind).delete(change.id);
      }
    }
    return { ok: true };
  };
}

/** A stand-in box: the card with everything it is bound to, which opens only for the same key, invite, writer, reader and `rev`. */
function boxOf(key: Uint8Array, invite: Uint8Array, card: ContactCard): Uint8Array {
  const value = {
    key: b64(key),
    invite: b64(invite),
    from: b64(card.from),
    to: b64(card.to),
    rev: card.rev,
    name: card.name,
    creature: card.creature,
    birthday: card.birthday,
    at: card.at,
  };
  return new TextEncoder().encode(JSON.stringify(value));
}

/** A phone: the real core's invite keys, proof and safety code; stand-in cards, line checks and pins. */
export class FakeLinksDevice implements LinksDevice {
  readonly me: Uint8Array;
  readonly signs: SignPinInput[] = [];
  /** What the core's check of a served line refuses with, by contact account: `moved`, `no_card`, `contact_mismatch`, … */
  readonly personRefusals = new Map<string, string>();
  /** What signing a pin refuses with, by contact account. */
  readonly pinRefusals = new Map<string, string>();
  /** Whether this phone's core knows photos. */
  photosKnown: boolean = true;
  readonly #crypto: SyloCrypto;
  readonly #world: LinkWorld;

  constructor(me: Uint8Array, crypto: SyloCrypto, world: LinkWorld) {
    this.me = me;
    this.#crypto = crypto;
    this.#world = world;
  }

  account(): Uint8Array {
    return this.me;
  }

  checkContactPin(pin: Uint8Array): PinChecked {
    try {
      const read = JSON.parse(new TextDecoder().decode(pin)) as { contact: string; identity?: string };
      const contact = bytesOf(read.contact);
      const identity = read.identity === undefined ? identityOf(contact) : bytesOf(read.identity);
      return { ok: true, contact, n: 1, line: new Uint8Array(32), epoch: 1, identity };
    } catch {
      return { ok: false, code: "invalid_object" };
    }
  }

  pinPlace(contact: Uint8Array, pin: Uint8Array): PinPlace | undefined {
    const read = JSON.parse(new TextDecoder().decode(pin)) as { contact: string; first?: string; at?: number };
    const first = read.first === undefined ? new Uint8Array(32) : bytesOf(read.first);
    return read.contact === b64(contact) ? { first, n: 1, line: new Uint8Array(32), rotations: 0, epoch: 1, at: read.at ?? 0 } : undefined;
  }

  isPinStart(contact: Uint8Array, pin: Uint8Array): boolean {
    return this.pinPlace(contact, pin) !== undefined;
  }

  signContactPin(input: SignPinInput): PinSigned {
    const refusal = this.pinRefusals.get(b64(input.contact)) ?? this.personRefusals.get(b64(input.contact));
    if (refusal !== undefined) {
      return { ok: false, code: refusal };
    }
    this.signs.push(input);
    const first = input.line[0];
    if (first === undefined || (input.firstId !== undefined && !same(first, input.firstId))) {
      return { ok: false, code: "contact_mismatch" };
    }
    const pin = { contact: b64(input.contact), first: b64(first), by: b64(this.me), at: this.#world.now };
    return { ok: true, pin: new TextEncoder().encode(JSON.stringify(pin)) };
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

  inviteKeys(parts: InviteParts) {
    const keys = this.#crypto.inviteKeys(parts);
    if (keys.ok) {
      this.#world.hashes.set(b64(keys.lookupKey), b64(keys.lookup));
    }
    return keys;
  }

  contactKey(parts: InviteParts) {
    return this.#crypto.contactKey(parts);
  }

  acceptProof(parts: InviteParts & { readonly redeemer: Uint8Array; readonly first: Uint8Array }) {
    return this.#crypto.acceptProof(parts);
  }

  checkAcceptProof(parts: InviteParts & { readonly redeemer: Uint8Array; readonly first: Uint8Array; readonly proof: Uint8Array }) {
    return this.#crypto.checkAcceptProof(parts);
  }

  sealCard(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly card: ContactCard }): Done<{ readonly box: Uint8Array }> {
    if (input.card.name.length === 0) {
      return { ok: false, code: "malformed_card" };
    }
    return { ok: true, box: boxOf(input.key, input.invite, input.card) };
  }

  openCard(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Done<{
    readonly card: ContactCard;
  }> {
    let value: { key: string; invite: string; from: string; to: string; rev: number; name: string; creature: string; birthday?: string; at: number };
    try {
      value = JSON.parse(new TextDecoder().decode(input.box)) as typeof value;
    } catch {
      return { ok: false, code: "malformed_card" };
    }
    if (
      value.key !== b64(input.key) ||
      value.invite !== b64(input.invite) ||
      value.from !== b64(input.from) ||
      value.to !== b64(input.to) ||
      value.rev !== input.rev
    ) {
      return { ok: false, code: "bad_contact_card" };
    }
    const card: ContactCard = {
      from: input.from,
      to: input.to,
      rev: value.rev,
      name: value.name,
      creature: value.creature,
      ...(value.birthday === undefined ? {} : { birthday: value.birthday }),
      at: value.at,
    };
    return { ok: true, card };
  }

  takesPhotos(): boolean {
    return this.photosKnown;
  }

  /** A picture is its own clean JPEG here, but for an empty one. */
  cleanPhoto(input: { readonly picture: Uint8Array }): Done<{ readonly jpeg: Uint8Array }> {
    return input.picture.length === 0 ? { ok: false, code: "malformed_photo" } : { ok: true, jpeg: input.picture };
  }

  sealPhoto(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly photo: ContactPhoto }): Done<{ readonly box: Uint8Array }> {
    const { from, to, rev, jpeg, at } = input.photo;
    const value = { key: b64(input.key), invite: b64(input.invite), from: b64(from), to: b64(to), rev, at, ...(jpeg === undefined ? {} : { jpeg: b64(jpeg) }) };
    return { ok: true, box: new TextEncoder().encode(JSON.stringify(value)) };
  }

  openPhoto(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Done<{ readonly photo: ContactPhoto }> {
    const value = JSON.parse(new TextDecoder().decode(input.box)) as Record<"key" | "invite" | "from" | "to", string> & {
      rev: number;
      at: number;
      jpeg?: string;
    };
    const wrong = (["key", "invite", "from", "to"] as const).filter((name) => value[name] !== b64(input[name]));
    if (wrong.length > 0 || value.rev !== input.rev) {
      return { ok: false, code: "bad_contact_photo" };
    }
    const jpeg = value.jpeg === undefined ? {} : { jpeg: bytesOf(value.jpeg) };
    return { ok: true, photo: { from: input.from, to: input.to, rev: value.rev, at: value.at, ...jpeg } };
  }

  checkPerson(input: {
    readonly contact: Uint8Array;
    readonly line: readonly Uint8Array[];
    readonly card: Uint8Array | undefined;
    readonly firstId: Uint8Array;
  }): Done<{
    readonly identity: Uint8Array;
  }> {
    const refusal = this.personRefusals.get(b64(input.contact));
    if (refusal !== undefined) {
      return { ok: false, code: refusal };
    }
    const first = input.line[0];
    return first !== undefined && same(first, input.firstId) ? { ok: true, identity: identityOf(input.contact) } : { ok: false, code: "contact_mismatch" };
  }

  safetyCode(input: { readonly account: Uint8Array; readonly identity: Uint8Array }) {
    return this.#crypto.safetyCode(input);
  }

  ownIdentity(): Uint8Array {
    return identityOf(this.me);
  }
}

/** A phone's photo shelf over a disk in memory: the real one, with no cache open (`isOpen`), a full disk (`full`), or some of it gone. */
export class FakePlace implements PhotoPlace {
  readonly disk = new Map<string, Uint8Array | string>();
  isOpen: boolean = true;
  full: boolean = false;
  shelf: SealedPhotoShelf;

  constructor() {
    this.shelf = this.#made();
  }

  #made(): SealedPhotoShelf {
    const { disk } = this;
    const put = (key: string, value: Uint8Array | string): void => {
      if (this.full) {
        throw new Error("disk full");
      }
      disk.set(key, value);
    };
    return new SealedPhotoShelf(
      {
        getBytes: (key) => disk.get(key) as Uint8Array | undefined,
        setBytes: put,
        getText: (key) => disk.get(key) as string | undefined,
        setText: put,
        remove: (key) => void disk.delete(key),
        clear: () => disk.clear(),
      },
      { owner: "me", seal: (_slot, plaintext) => plaintext.slice(), open: (_slot, envelope) => envelope.slice() },
    );
  }

  /** The app started again: the same disk, nothing in memory. */
  restart(): void {
    this.shelf = this.#made();
  }

  /** The cache was wiped, and opened again. */
  wipe(): void {
    this.shelf.close();
    this.disk.clear();
    this.restart();
  }

  open(_account: Uint8Array): PhotoShelf | undefined {
    return this.isOpen ? this.shelf : undefined;
  }
}

/** One person on one device: what each step takes, and the stand-ins behind it. */
export interface Side {
  readonly account: string;
  readonly device: FakeLinksDevice;
  readonly records: FakeRecords;
  readonly sylo: FakeSylo;
  readonly client: ContactsClient;
  readonly store: DeviceStore;
  readonly place: FakePlace;
  readonly ctx: LinksContext;
}

export function sideOf(
  world: LinkWorld,
  crypto: SyloCrypto,
  n: number,
  options: { readonly place?: PeoplePlace; readonly records?: FakeRecords; readonly firstId?: Uint8Array | undefined } = {},
): Side {
  const me = accountBytes(n);
  const account = b64(me);
  if (!world.lines.has(account)) {
    world.add(me);
  }
  const device = new FakeLinksDevice(me, crypto, world);
  const records = options.records ?? new FakeRecords();
  const sylo = new FakeSylo();
  const client = new ContactsClient(sylo);
  const store = memoryStore();
  const kept = new FakePlace();
  const place = options.place ?? "phone";
  const routes = world.routesFor(account);
  const outbox = new Outbox({ store, key: async () => `sylo.people.outbox.${account}`, client: () => client, device: async () => device, records });
  const first = "firstId" in options ? options.firstId : firstIdOf(me);
  const ctx: LinksContext = {
    device: async () => (place === "web" ? undefined : device),
    reader: async () => device,
    place,
    routes,
    blocks: world.blocksFor(account),
    records,
    person: async (other) => world.person(account, b64(other)),
    outbox,
    store,
    furthest: new FurthestPins(store, () => world.now),
    joined: new JoinedLinks(store),
    heldPins: () => heldPins(client),
    photos: kept,
    linkHost: LINK_HOST,
    firstId: async () => first,
    now: () => world.now,
    random: (bytes) => globalThis.crypto.getRandomValues(new Uint8Array(bytes)),
  };
  return { account, device, records, sylo, client, store, place: kept, ctx };
}
