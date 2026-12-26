// A scripted person for the People flows (the people spec, rules 16 to 35 and 50 to 63): one dev user who makes an invite, looks at and joins
// someone else's, completes a link, labels a contact, updates their card, removes, blocks, answers "Not them", stops all sharing, and lists
// what it sees, against a deployment's real backend. Two of them, two dev users, run the phase-1 flows against each other with no phone
// (docs/ops/people-harness.md). The steps follow the app's own (apps/app/src/core/people) in what they send and check; what the app keeps in
// sealed `core` records a script keeps in its own file beside the dev device's, `~/.sylo/people-<env>.json`, its owner's alone.
//
// What goes through the person's Sylo, the hand-over of each pin among it, is ./people-requests.ts; the screens, and the moves home and back that hand
// the pins again, are a phone's. Nothing here prints or logs a key, a token, a secret or an invite link: a link goes to a file of its own.
import { INVITE_LIMITS } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type InviteLink, readInviteLink, writeInviteLink } from "@sylo/protocol/invite-link";
import type { Answer, ListedInvite, PeopleBackend, PersonReport } from "./people-backend.ts";
import type { CardFace, Done, LineMaker, PeopleDevice } from "./people-device.ts";
import { type Files, readObjectFile } from "./sign-in.ts";

export const LABELS = ["friends", "family", "trusted"] as const;
export type Label = (typeof LABELS)[number];
/** The creatures a card of 1.6 is written with (rule 55). */
export const CREATURES = ["hedgehog", "fox", "bunny", "bear", "penguin", "owl"] as const;
/** How long after `used` the inviter may answer "Not them" (rule 52). */
const NOT_THEM_MS = 2_592_000_000;
/** A card put's most boxes (rule 233). */
const PUT_BATCH = 100;
/** A photo put's most boxes (rule 235). */
const PHOTO_BATCH = 25;
/** The invite card's reader: nobody yet (rule 55). */
const NOBODY = new Uint8Array(32);
/**
 * The core's refusals of a check that say the other side isn't who the link names (the people spec, rules 29, 32 and 56): only these answer
 * "Not them". Any other (a record or a card not served yet, no answer) is a wait, as the app has it.
 */
const DEFINITIVE: ReadonlySet<string> = new Set([
  "contact_mismatch",
  "line_mismatch",
  "line_broken",
  "bad_signature",
  "unknown_key",
  "invalid_object",
  "wrong_account",
  "invalid_key",
  "bad_join_proof",
  "bad_contact_card",
  "malformed_card",
  "malformed_invite",
]);

/** A contact as this script keeps it: what the app's `contact` and `contact-pin` records hold (rule 59). */
export interface Contact {
  readonly invite: string;
  /** The pair's contact key (rule 54), base64url: never printed. */
  readonly key: string;
  readonly made: number;
  readonly side: "inviter" | "redeemer";
  readonly label: Label;
  readonly card?: CardFace;
  /** The highest `rev` read under this key. */
  readonly rev: number;
  /** The `rev` of the person's own card the contact holds. */
  readonly shown: number;
  readonly pin: string;
  /** Whether this person said OK to someone who joined their invite: a photo waits for it (rule 63). */
  readonly accepted?: true;
  /** The `rev` of the person's own photo the contact was put last. */
  readonly photoPut?: number;
  /** The contact's photo as last opened under this key: its size alone, or none where they took it away. */
  readonly photo?: { readonly rev: number; readonly size?: number };
}

/** A `contact` record as last written to the person's own records (rule 59). */
interface KeptRecord {
  readonly id: string;
  readonly version: number;
  readonly body: string;
}

/** What the script keeps for one dev user. Secrets in it (invite secrets, contact keys) never leave the file. */
export interface PersonState {
  /** The dev user's account: a contact who is none of this computer's dev users is somebody else, whom no request, question, mute or report goes to. */
  readonly account?: string;
  /** The id of the account's line statement 0, base64url. */
  readonly first?: string;
  readonly card?: CardFace & { readonly rev: number };
  /** The person's own photo, base64url; none in it once it was taken away. */
  readonly photo?: { readonly rev: number; readonly jpeg?: string };
  readonly invites: Readonly<Record<string, { readonly secret: string; readonly made: number; readonly expires: number; readonly done?: string }>>;
  readonly contacts: Readonly<Record<string, Contact>>;
  readonly blocked: Readonly<Record<string, { readonly name?: string; readonly at: number }>>;
  /** What `show --save` kept of the backend's side, by name. */
  readonly snapshots: Readonly<Record<string, readonly string[]>>;
  /** The contact records at the backend, by the contact's account: where the person's Sylo finds a contact's name. */
  readonly records?: Readonly<Record<string, KeptRecord>>;
  /** The test texts the scripts wrote as this person: the only words of a card a step prints. */
  readonly texts?: readonly string[];
}

/** How many of its test texts the script remembers for one person. */
const MAX_TEXTS = 200;

/** The kind of the person's own record of a contact (rule 59). */
const CONTACT_KIND = "contact";

/** What the app writes of a contact in its record (rule 59): never more than this script knows. */
function recordBody(account: string, contact: Contact): string {
  const { invite, key, made, side, label, card, rev, shown } = contact;
  const accepted = side === "redeemer" || contact.accepted === true;
  return JSON.stringify({ account, invite, key, made, side, label, card, rev, shown, asked: { accepted, family: false, page: false } });
}

const EMPTY: PersonState = { invites: {}, contacts: {}, blocked: {}, snapshots: {} };

/** A step that can't go on, said in a sentence with codes and names only. */
export class PeopleError extends Error {
  override readonly name = "PeopleError";
}

/** The state file's place for one environment: one JSON object, by dev user. */
export class PeopleStore {
  readonly #files: Files;
  readonly #path: string;

  constructor(files: Files, path: string) {
    this.#files = files;
    this.#path = path;
  }

  read(user: string): PersonState {
    const entry = readObjectFile(this.#files, this.#path)[user];
    if (entry === undefined) {
      return EMPTY;
    }
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof Reflect.get(entry, "invites") !== "object" ||
      typeof Reflect.get(entry, "contacts") !== "object"
    ) {
      throw new PeopleError(`${this.#path} holds an entry for ${user} that isn't a scripted person's; nothing was changed`);
    }
    return { ...EMPTY, ...(entry as PersonState) };
  }

  /** The dev users this computer scripted: only their accounts, and the test texts they were given. */
  scripted(): { readonly accounts: ReadonlySet<string>; readonly texts: ReadonlySet<string> } {
    const all = Object.keys(readObjectFile(this.#files, this.#path)).map((user) => this.read(user));
    return {
      accounts: new Set(all.flatMap(({ account }) => (account === undefined ? [] : [account]))),
      texts: new Set(all.flatMap(({ texts }) => texts ?? [])),
    };
  }

  write(user: string, state: PersonState): void {
    const all = readObjectFile(this.#files, this.#path);
    this.#files.writeText(this.#path, `${JSON.stringify({ ...all, [user]: state }, null, 2)}\n`);
  }
}

export interface PersonInput {
  readonly user: string;
  readonly device: PeopleDevice;
  readonly backend: PeopleBackend;
  readonly store: PeopleStore;
  /** The deployment's link host, which both sides read links of. */
  readonly linkHost: string;
  readonly lineMaker: LineMaker;
  readonly now?: () => number;
}

/** An account id or a record's as a step prints it: its start, which a step takes back as its name. */
export function short(id: string): string {
  return `${id.slice(0, 8)}…`;
}

export function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

function bytes(text: string, what: string): Uint8Array {
  const value = decodeBase64url(text);
  if (value === undefined) {
    throw new PeopleError(`the kept ${what} isn't base64url`);
  }
  return value;
}

/** A backend refusal as a sentence's end: the status and the code, never a body. */
function said(answer: { readonly status: number; readonly code: string }): string {
  return answer.status === 0 ? answer.code : `HTTP ${answer.status} (${answer.code})`;
}

export class ScriptedPerson {
  readonly user: string;
  readonly #device: PeopleDevice;
  readonly #backend: PeopleBackend;
  readonly #store: PeopleStore;
  readonly #linkHost: string;
  readonly #lineMaker: LineMaker;
  readonly #now: () => number;
  #state: PersonState;

  constructor(input: PersonInput) {
    this.user = input.user;
    this.#device = input.device;
    this.#backend = input.backend;
    this.#store = input.store;
    this.#linkHost = input.linkHost;
    this.#lineMaker = input.lineMaker;
    this.#now = input.now ?? Date.now;
    this.#state = input.store.read(input.user);
  }

  get state(): PersonState {
    return this.#state;
  }

  get account(): string {
    return this.#device.accountId();
  }

  #save(next: PersonState): void {
    this.#state = { ...next, account: this.account };
    this.#store.write(this.user, this.#state);
  }

  /** Keeps whose account this is, so the other dev user's steps know it for a test account of this computer's. */
  remembered(): void {
    if (this.#state.account !== this.account) {
      this.#save(this.#state);
    }
  }

  /** After a lock-out no pin of before counts, so the phone that is left checks each contact again and signs each again (rule 35, step 6). */
  async pinsAgain(): Promise<void> {
    for (const [account, contact] of Object.entries(this.#state.contacts)) {
      const pinned = this.#device.pinned(decodeBase64url(contact.pin) ?? new Uint8Array());
      if (!pinned.ok) {
        throw new PeopleError(`${this.user}'s pin of a contact can't be read: ${pinned.code}`);
      }
      if (!pinned.counts) {
        const served = await this.#backend.person(account);
        if (!served.ok) {
          throw new PeopleError(`couldn't read a contact's record: ${said(served)}`);
        }
        const again = this.#device.signPin(decodeBase64url(account) ?? new Uint8Array(), served.value, pinned.first, this.#now());
        if (!again.ok) {
          throw new PeopleError(`a contact can't be pinned again: ${again.code}`);
        }
        this.#withContact(account, { ...contact, pin: encodeBase64url(again.pin) });
      }
    }
  }

  /** A contact by name or the start of their account id, who must be a dev user of this computer's. */
  testContact(who: string): { readonly account: string; readonly name: string } {
    const [account, contact] = this.#find(who);
    this.mustBeTest(account);
    return { account, name: contact.card?.name ?? short(account) };
  }

  isTest(account: string): boolean {
    return this.#store.scripted().accounts.has(account);
  }

  /** The id of the record a contact is kept in, which their Sylo's cards name a message to them by (commands spec, rule 280). */
  recordOf(account: string): string | undefined {
    return this.#state.records?.[account]?.id;
  }

  /** What this person chose about a contact: the label, and whether they said yes to them. */
  standsWith(account: string): { readonly label: Label; readonly saidYes: boolean } {
    const [, contact] = this.#find(account);
    return { label: contact.label, saidYes: this.#saidYes(contact) };
  }

  /** Refuses an account no dev user of this computer signed in as. */
  mustBeTest(account: string): void {
    if (!this.isTest(account)) {
      throw new PeopleError(
        `${this.nameOf(account)} isn't a test account this computer scripts, and this step acts toward no one else (a dev user is known here once \`show\` ran as them)`,
      );
    }
  }

  /** The name on a contact's card, or on the card of someone this person blocked; else the start of their account id. */
  nameOf(account: string): string {
    return this.#state.contacts[account]?.card?.name ?? this.#state.blocked[account]?.name ?? short(account);
  }

  /** Remembers a test text a step is about to have said as this person. */
  writes(text: string): void {
    this.#save({ ...this.#state, texts: [...(this.#state.texts ?? []).filter((each) => each !== text), text].slice(-MAX_TEXTS) });
  }

  /** A card's words as a step may print them: a test text in quotes, and of any other only how long it is. */
  shown(text: string): string {
    return this.#store.scripted().texts.has(text) ? JSON.stringify(text) : `${[...text].length} characters, none of this script's own test texts`;
  }

  #withRecord(account: string, record: KeptRecord | undefined): void {
    const { [account]: _gone, ...others } = this.#state.records ?? {};
    this.#save({ ...this.#state, records: record === undefined ? others : { ...others, [account]: record } });
  }

  /**
   * Brings the person's own `contact` records (rule 59) to the contacts kept here, as the app writes them: their Sylo finds a contact's name there, and one with no
   * record is nobody it can send to. A record's id is kept before it is sent, so a write whose answer was lost is followed by the next and never made twice.
   */
  async keepRecords(): Promise<string[]> {
    const gone = Object.entries(this.#state.records ?? {}).filter(([account]) => this.#state.contacts[account] === undefined);
    for (const [account, record] of gone) {
      const deleted = await this.#changeRecord(record, () => ({ op: "delete" }));
      if (deleted.code !== undefined && deleted.code !== "version_conflict") {
        throw new PeopleError(`a contact's record wasn't deleted: ${deleted.code}`);
      }
      this.#withRecord(account, undefined);
    }
    let written = 0;
    for (const [account, contact] of Object.entries(this.#state.contacts)) {
      const body = recordBody(account, contact);
      const held = this.#state.records?.[account] ?? { id: encodeBase64url(this.#device.random(16)), version: 0, body: "" };
      if (held.body === body) {
        continue;
      }
      this.#withRecord(account, held);
      const put = await this.#changeRecord(held, (version) => {
        const sealed = this.#device.sealRecord({ kind: CONTACT_KIND, id: held.id, version }, body, this.#now());
        return sealed.ok ? { op: "put", envelope: sealed.envelope } : sealed.code;
      });
      if (put.code !== undefined) {
        throw new PeopleError(`a contact's record wasn't written: ${put.code}`);
      }
      this.#withRecord(account, { id: held.id, version: put.version, body });
      written += 1;
    }
    const counts = [written > 0 ? `${written} written` : undefined, gone.length > 0 ? `${gone.length} deleted` : undefined].filter(
      (each) => each !== undefined,
    );
    return counts.length === 0 ? [] : [`contact records: ${counts.join(", ")}`];
  }

  /** The record's next version, and the one after it where a change was made whose answer never came. */
  async #changeRecord(
    record: KeptRecord,
    change: (version: number) => { readonly op: "delete" } | { readonly op: "put"; readonly envelope: Uint8Array } | string,
  ): Promise<{ readonly version: number; readonly code?: string }> {
    let code = "";
    for (const version of [record.version + 1, record.version + 2]) {
      const made = change(version);
      if (typeof made === "string") {
        return { version, code: made };
      }
      const answer = await this.#backend.changeset([{ ...made, scope: "core", kind: CONTACT_KIND, id: record.id, version }]);
      if (answer.ok) {
        return { version };
      }
      code = answer.code;
      if (code !== "version_conflict") {
        return { version, code: said(answer) };
      }
    }
    return { version: record.version, code };
  }

  #withContact(account: string, contact: Contact | undefined): void {
    const { [account]: _gone, ...others } = this.#state.contacts;
    this.#save({ ...this.#state, contacts: contact === undefined ? others : { ...others, [account]: contact } });
  }

  /** A contact by account id (or its start), or by the name on its card. */
  #find(who: string): [string, Contact] {
    const all = Object.entries(this.#state.contacts);
    const found = all.filter(([account, contact]) => account.startsWith(who) || contact.card?.name.toLowerCase() === who.toLowerCase());
    if (found.length !== 1 || found[0] === undefined) {
      throw new PeopleError(found.length === 0 ? `${this.user} has no contact ${who}` : `${who} names more than one of ${this.user}'s contacts`);
    }
    return found[0];
  }

  /**
   * What the phone does at start for its own record (crypto objects spec, rules 346 to 358): a `peers` epoch on the chain, its card at the
   * backend, the first line statement, and the person's own card (rule 55). What is there already is left as it is.
   */
  async setup(face: CardFace): Promise<string[]> {
    const lines = [await this.#standing(), await this.#peersHead()];
    const own = await this.#backend.person(this.account);
    if (!own.ok) {
      throw new PeopleError(`couldn't read ${this.user}'s own record: ${said(own)}`);
    }
    // The line first: the backend refuses a card while the account has none (backend API spec, rule 203, step 2).
    lines.push(...(await this.#ownLine(own.value.line)));
    if (own.value.card === undefined) {
      lines.push(await this.#putPeerCard());
    }
    const mine = this.#state.card ?? { ...face, rev: 1 };
    this.#save({ ...this.#state, card: mine });
    lines.push(`my card: ${mine.name} (${mine.creature}), rev ${mine.rev}`);
    return lines;
  }

  /** Why this account may not write to a contact now, as far as the backend says (rules 2 and 4): restricted, or no yes to the Terms it asks for. */
  async heldBack(): Promise<string | undefined> {
    const standing = await this.#backend.standing();
    if (!standing.ok) {
      return `the backend didn't say ${this.user}'s standing: ${said(standing)}`;
    }
    const { restricted, terms, required } = standing.value;
    if (restricted) {
      return `${this.user} is restricted`;
    }
    return required !== undefined && (terms === undefined || terms < required) ? `${this.user} hasn't accepted the Terms: people terms ${required}` : undefined;
  }

  async #standing(): Promise<string> {
    const standing = await this.#backend.standing();
    if (!standing.ok) {
      return `standing: couldn't read it, ${said(standing)}`;
    }
    const { restricted, terms, required } = standing.value;
    return `standing: ${restricted ? "restricted" : "not restricted"}, terms accepted ${terms ?? "none"}, deployment asks ${required ?? "none"}`;
  }

  /** The head that adds epoch 1 of `peers`, with its card, where the chain lists none yet. */
  async #peersHead(): Promise<string> {
    const now = this.#now();
    if (this.#device.peersEpoch(now) !== undefined) {
      return "chain: lists a peers epoch already";
    }
    const made = this.#device.peersHead(now, now - 60_000);
    if (!made.ok) {
      throw new PeopleError(`the core didn't make the head that adds a peers epoch: ${made.code}`);
    }
    // No card with it: the account has no line yet, and the backend refuses a card until it has one (rule 203, step 2). `setup` puts the
    // card once the line is stored.
    const posted = await this.#backend.postHead(made.head);
    if (!posted.ok) {
      throw new PeopleError(`the backend didn't store the peers head: ${said(posted)}`);
    }
    return `chain: head ${posted.value.seq} adds peers epoch 1`;
  }

  /** The card of the current `peers` epoch, put where the backend serves none. */
  async #putPeerCard(): Promise<string> {
    const card = this.#device.peerCard(this.#device.peersEpoch(this.#now()) ?? 1, this.#now());
    if (!card.ok) {
      throw new PeopleError(`the core didn't make the peer card: ${card.code}`);
    }
    const put = await this.#backend.putCard(card.card);
    if (!put.ok) {
      throw new PeopleError(`the peer card wasn't stored: ${said(put)}`);
    }
    return `card: epoch ${put.value.epoch} stored`;
  }

  async #ownLine(served: readonly Uint8Array[]): Promise<string[]> {
    const [first] = served;
    if (first === undefined) {
      const made = await this.#lineMaker(this.#device, this.#now());
      if (!made.ok) {
        throw new PeopleError(
          made.code === "line_unavailable_here"
            ? `${this.user} has no line, and this terminal can't sign its first statement: the crypto core's test build here has no line statement calls (run pnpm build:wasm)`
            : `the first line statement wasn't made: ${made.code}`,
        );
      }
      const id = this.#device.statementId(made.statement);
      if (!id.ok) {
        throw new PeopleError(`the first line statement doesn't decode: ${id.code}`);
      }
      const put = await this.#backend.putLine(made.statement);
      if (!put.ok) {
        throw new PeopleError(`the first line statement wasn't stored: ${said(put)}`);
      }
      this.#save({ ...this.#state, first: encodeBase64url(id.id) });
      return ["line: statement 0 stored"];
    }
    const id = this.#device.statementId(first);
    if (id.ok && this.#state.first === encodeBase64url(id.id)) {
      return ["line: statement 0 as kept"];
    }
    const checked = this.#device.checkOwnLine(served);
    if (!checked.ok) {
      throw new PeopleError(`${this.user}'s served line doesn't pass its check against the chain: ${checked.code}`);
    }
    this.#save({ ...this.#state, first: encodeBase64url(checked.first) });
    return [`line: ${served.length} statement${served.length === 1 ? "" : "s"} served, checked`];
  }

  /** Records the Terms version the person accepted (backend API spec, rule 185): the operator's own act, for a dev user. */
  async acceptTerms(version: string): Promise<string[]> {
    const put = await this.#backend.putTerms(version);
    if (!put.ok) {
      throw new PeopleError(`the terms weren't recorded: ${said(put)}`);
    }
    return [`terms: ${put.value.version} recorded`];
  }

  #ready(): { readonly first: Uint8Array; readonly card: CardFace & { readonly rev: number } } {
    const { first, card } = this.#state;
    if (first === undefined || card === undefined) {
      throw new PeopleError(`${this.user} isn't set up: run the setup step first`);
    }
    return { first: bytes(first, "first id"), card };
  }

  /**
   * Makes an invite (rules 16, 17, 22, 25 and 56): a fresh id and secret, the invite card sealed under the contact key, the secret kept before
   * the backend holds the invite, then posted. Gives the link, which the caller writes to a file of its own, never to the output.
   */
  async invite(): Promise<{ readonly id: string; readonly link: string; readonly expires: number }> {
    const { first, card } = this.#ready();
    const me = this.#device.account();
    const invite = this.#device.random(16);
    const secret = this.#device.random(32);
    const parts = { secret, inviter: me, invite };
    const keys = this.#device.inviteKeys(parts);
    const contact = this.#device.contactKey(parts);
    const sealed = contact.ok ? this.#device.sealCard({ key: contact.key, invite, card: { ...card, from: me, to: NOBODY, rev: 0, at: this.#now() } }) : contact;
    const link = writeInviteLink(this.#linkHost, invite, secret, me, first);
    if (!keys.ok || !sealed.ok || !link.ok) {
      throw new PeopleError(`the invite wasn't made: ${[keys, sealed, link].find((each) => !each.ok)?.code ?? "unknown"}`);
    }
    const id = encodeBase64url(invite);
    const made = this.#now();
    this.#save({ ...this.#state, invites: { ...this.#state.invites, [id]: { secret: encodeBase64url(secret), made, expires: made + INVITE_LIMITS.lifeMs } } });
    const posted = await this.#backend.postInvite({ id: invite, lookup: keys.lookup, card: sealed.box });
    if (!posted.ok) {
      await this.#backend.cancelInvite(id);
      const { [id]: _gone, ...others } = this.#state.invites;
      this.#save({ ...this.#state, invites: others });
      throw new PeopleError(`the backend didn't take the invite: ${said(posted)}`);
    }
    this.#save({
      ...this.#state,
      invites: { ...this.#state.invites, [id]: { secret: encodeBase64url(secret), made: posted.value.made, expires: posted.value.expires } },
    });
    return { id, link: link.url, expires: posted.value.expires };
  }

  /** Reads a link and looks at its invite (rules 23, 32 and 50): the inviter's card opened and their line checked against the link's first id. */
  async #look(url: string): Promise<{
    readonly link: InviteLink;
    readonly lookupKey: Uint8Array;
    readonly key: Uint8Array;
    readonly face: CardFace;
    readonly used?: number;
    readonly expires: number;
  }> {
    const link = readInviteLink(url.trim(), this.#linkHost);
    if (!link.ok) {
      throw new PeopleError(`that isn't an invite link this script reads: ${link.code}`);
    }
    if (encodeBase64url(link.inviter) === this.account) {
      throw new PeopleError("that's one of this person's own invites");
    }
    const parts = { secret: link.secret, inviter: link.inviter, invite: link.invite };
    const keys = this.#device.inviteKeys(parts);
    const contact = this.#device.contactKey(parts);
    if (!keys.ok) {
      throw new PeopleError(`the link's keys didn't derive: ${keys.code}`);
    }
    if (!contact.ok) {
      throw new PeopleError(`the link's contact key didn't derive: ${contact.code}`);
    }
    const peeked = await this.#backend.peek(encodeBase64url(link.invite), keys.lookupKey);
    if (!peeked.ok) {
      throw new PeopleError(`no longer valid: the look was refused, ${said(peeked)}`);
    }
    if (peeked.value.inviter !== encodeBase64url(link.inviter)) {
      throw new PeopleError("unchecked: the look names another inviter than the link");
    }
    const opened = this.#device.openCard({ key: contact.key, box: peeked.value.card, from: link.inviter, to: NOBODY, invite: link.invite, rev: 0 });
    if (!opened.ok) {
      throw new PeopleError(`unchecked: the invite card didn't open (${opened.code})`);
    }
    const person = this.#device.checkPerson(link.inviter, peeked.value.person, link.first);
    if (!person.ok) {
      throw new PeopleError(`unchecked: the inviter's line didn't pass its check against the link (${person.code})`);
    }
    return {
      link,
      lookupKey: keys.lookupKey,
      key: contact.key,
      face: opened.card,
      expires: peeked.value.expires,
      ...(peeked.value.used === undefined ? {} : { used: peeked.value.used }),
    };
  }

  /** "Sam invited you" (rule 50): what a look shows, changing nothing. */
  async peek(url: string): Promise<string[]> {
    const look = await this.#look(url);
    const already = this.#state.contacts[encodeBase64url(look.link.inviter)] !== undefined;
    return [
      `${look.face.name} (${look.face.creature}) invited you: runs out ${day(look.expires)}${look.used === undefined ? "" : `, used by you ${day(look.used)}`}${already ? ", linked already" : ""}`,
    ];
  }

  /**
   * Join (rule 51.1): the join proof bound to this account's first id, this person's card sealed to the inviter at `rev` 1, the redemption,
   * then the inviter's record read again and pinned (rule 35). A record that then fails its check is removed on this side, silently.
   */
  async join(url: string): Promise<string[]> {
    const { first, card } = this.#ready();
    const look = await this.#look(url);
    const me = this.#device.account();
    const { link } = look;
    const proof = this.#device.acceptProof({ secret: link.secret, inviter: link.inviter, invite: link.invite, redeemer: me, first });
    const sealed = this.#device.sealCard({ key: look.key, invite: link.invite, card: { ...card, from: me, to: link.inviter, rev: 1, at: this.#now() } });
    if (!proof.ok) {
      throw new PeopleError(`the join proof wasn't made: ${proof.code}`);
    }
    if (!sealed.ok) {
      throw new PeopleError(`the card to the inviter wasn't sealed: ${sealed.code}`);
    }
    const invite = encodeBase64url(link.invite);
    const redeemed = await this.#backend.redeem(invite, { lookupKey: look.lookupKey, proof: proof.proof, first, card: sealed.box });
    if (!redeemed.ok) {
      throw new PeopleError(`no longer valid: the redemption was refused, ${said(redeemed)}`);
    }
    const inviter = encodeBase64url(link.inviter);
    const served = await this.#backend.person(inviter);
    if (!served.ok) {
      throw new PeopleError(`joined, but the inviter's record wasn't read (${said(served)}): run join again to finish, which the backend answers as the first`);
    }
    const pin = this.#device.signPin(link.inviter, served.value, link.first, this.#now());
    if (!pin.ok && DEFINITIVE.has(pin.code)) {
      const deleted = await this.#backend.deleteContact(inviter);
      if (!deleted.ok) {
        throw new PeopleError(
          `unchecked: joined, then the inviter's record didn't pass its check (${pin.code}), and removing the link was refused: ${said(deleted)}`,
        );
      }
      throw new PeopleError(`unchecked: joined, then the inviter's record didn't pass its check, so the link was removed on this side (${pin.code})`);
    }
    if (!pin.ok) {
      throw new PeopleError(`joined, but the inviter's record can't be pinned yet (${pin.code}): run join again to finish`);
    }
    this.#withContact(inviter, {
      invite,
      key: encodeBase64url(look.key),
      made: redeemed.value.used,
      side: "redeemer",
      label: this.#state.contacts[inviter]?.label ?? "friends",
      card: look.face,
      rev: 0,
      shown: 1,
      pin: encodeBase64url(pin.pin),
    });
    return [`joined: you and ${look.face.name} are connected (${short(inviter)})`];
  }

  /**
   * What the app does when it opens, and every 30 s while People is open (rules 51.2, 52 and 57): completes each new redemption of this
   * person's invites, reads the cards and photos written to them, puts their own photo to those owed it, and removes a contact whose inviter
   * answered "Not them".
   */
  async sync(): Promise<string[]> {
    return [
      ...(await this.#complete()),
      ...(await this.#readCards()),
      ...(await this.#readRedemptions()),
      ...(await this.#readPhotos()),
      ...(await this.#publishPhoto()),
    ];
  }

  async #complete(): Promise<string[]> {
    const listed = await this.#backend.listInvites();
    if (!listed.ok) {
      throw new PeopleError(`couldn't read ${this.user}'s invites: ${said(listed)}`);
    }
    const lines: string[] = [];
    const todo = listed.value.filter((each) => each.used !== undefined && each.usedBy !== undefined && this.#state.invites[each.id]?.done === undefined);
    const blocks = todo.length === 0 ? { ok: true as const, value: [] } : await this.#backend.listBlocks();
    if (!blocks.ok) {
      throw new PeopleError(`couldn't read ${this.user}'s blocks: ${said(blocks)}`);
    }
    for (const invite of todo.sort((a, b) => (a.used ?? 0) - (b.used ?? 0))) {
      lines.push(await this.#completeOne(invite, new Set(blocks.value)));
    }
    return lines;
  }

  #done(id: string, done: string): void {
    const kept = this.#state.invites[id];
    if (kept !== undefined) {
      this.#save({ ...this.#state, invites: { ...this.#state.invites, [id]: { ...kept, done } } });
    }
  }

  /** "Not them" within its window, as the app answers a redemption that fails its checks; the person is told, with no name. */
  async #cancelUnchecked(invite: ListedInvite, code: string): Promise<string> {
    const unchecked = `invite ${short(invite.id)}: someone used it, but it couldn't be checked (${code})`;
    if (this.#now() <= (invite.used ?? 0) + NOT_THEM_MS) {
      const undone = await this.#backend.undo(invite.id);
      if (!undone.ok) {
        return `${unchecked}; cancelling it was refused (${said(undone)}), the next sync tries again`;
      }
    }
    this.#done(invite.id, "undone");
    return `${unchecked}; it's been cancelled`;
  }

  async #completeOne(invite: ListedInvite, blocked: ReadonlySet<string>): Promise<string> {
    const redeemer = invite.usedBy ?? "";
    if (invite.undone !== undefined) {
      this.#done(invite.id, "undone");
      return `invite ${short(invite.id)}: undone already`;
    }
    if (blocked.has(redeemer)) {
      const deleted = await this.#backend.deleteContact(redeemer);
      if (!deleted.ok) {
        return `invite ${short(invite.id)}: used by someone this person blocked; removing them was refused (${said(deleted)}), the next sync tries again`;
      }
      this.#done(invite.id, "removed");
      return `invite ${short(invite.id)}: used by someone this person blocked; removed silently`;
    }
    const checked = await this.#checkRedemption(invite);
    if (!checked.ok && !DEFINITIVE.has(checked.code)) {
      return `invite ${short(invite.id)}: used, waiting (${checked.code}); the next sync tries again`;
    }
    if (!checked.ok) {
      return await this.#cancelUnchecked(invite, checked.code);
    }
    this.#withContact(redeemer, {
      invite: invite.id,
      key: encodeBase64url(checked.key),
      made: invite.used ?? 0,
      side: "inviter",
      label: this.#state.contacts[redeemer]?.label ?? "friends",
      card: checked.card.face,
      rev: checked.card.rev,
      shown: 0,
      pin: encodeBase64url(checked.pin),
    });
    this.#done(invite.id, "linked");
    const published = await this.#publish(new Set([redeemer]));
    return `${checked.card.face.name} accepted (${short(redeemer)}): linked, "Not them" open until ${day((invite.used ?? 0) + NOT_THEM_MS)}${published}`;
  }

  /**
   * The inviter's checks of a redemption (rules 29, 32 and 56), in order: the join proof against the kept secret, the redeemer's served line
   * against the proof's first id, signed into a pin, and the redeemer's card under the contact key. A refusal of `DEFINITIVE` fails the
   * redemption; any other (a record or a card not there yet, no answer) is a wait.
   */
  async #checkRedemption(
    invite: ListedInvite,
  ): Promise<Done<{ readonly key: Uint8Array; readonly pin: Uint8Array; readonly card: { readonly face: CardFace; readonly rev: number } }>> {
    const secret = decodeBase64url(this.#state.invites[invite.id]?.secret ?? "");
    const account = decodeBase64url(invite.usedBy ?? "");
    const first = decodeBase64url(invite.first ?? "");
    const proof = decodeBase64url(invite.proof ?? "");
    if (secret === undefined || account?.length !== 32 || first?.length !== 32 || proof === undefined) {
      return { ok: false, code: "malformed_invite" };
    }
    const parts = { secret, inviter: this.#device.account(), invite: bytes(invite.id, "invite id") };
    const proven = this.#device.checkAcceptProof({ ...parts, redeemer: account, first, proof });
    if (!proven.ok) {
      return proven;
    }
    const served = await this.#backend.person(invite.usedBy ?? "");
    if (!served.ok) {
      return { ok: false, code: served.code };
    }
    const pin = this.#device.signPin(account, served.value, first, this.#now());
    const key = this.#device.contactKey(parts);
    if (!pin.ok) {
      return pin;
    }
    if (!key.ok) {
      return key;
    }
    const card = await this.#redeemerCard(invite.usedBy ?? "", account, key.key, parts.invite);
    return card.ok ? { ok: true, key: key.key, pin: pin.pin, card: card.card } : card;
  }

  /** The redeemer's card as its redemption stored it for this person (rule 57), opened under the new contact key. */
  async #redeemerCard(
    redeemer: string,
    from: Uint8Array,
    key: Uint8Array,
    invite: Uint8Array,
  ): Promise<Done<{ readonly card: { readonly face: CardFace; readonly rev: number } }>> {
    const cards = await this.#backend.listCards();
    if (!cards.ok) {
      return { ok: false, code: cards.code };
    }
    const box = cards.value.filter((each) => each.from === redeemer).at(-1);
    if (box === undefined) {
      return { ok: false, code: "no_card" };
    }
    const opened = this.#device.openCard({ key, box: box.card, from, to: this.#device.account(), invite, rev: box.rev });
    return opened.ok ? { ok: true, card: { face: opened.card, rev: box.rev } } : opened;
  }

  /** Puts this person's card to each contact that holds an older one (rule 57): `rev` 1 as the first under a key, else the card's own `rev`. */
  async #publish(only?: ReadonlySet<string>): Promise<string> {
    const card = this.#state.card;
    if (card === undefined) {
      return "";
    }
    const me = this.#device.account();
    const behind = Object.entries(this.#state.contacts).filter(([account, contact]) => contact.shown < card.rev && (only?.has(account) ?? true));
    let put = 0;
    for (let start = 0; start < behind.length; start += PUT_BATCH) {
      const batch = behind.slice(start, start + PUT_BATCH).flatMap(([account, contact]) => {
        const rev = contact.shown === 0 ? 1 : card.rev;
        const sealed = this.#device.sealCard({
          key: bytes(contact.key, "contact key"),
          invite: bytes(contact.invite, "invite id"),
          card: { ...card, from: me, to: bytes(account, "account"), rev, at: this.#now() },
        });
        return sealed.ok ? [{ to: account, rev, card: sealed.box }] : [];
      });
      const answer = batch.length === 0 ? undefined : await this.#backend.putCards(batch);
      for (const each of answer?.ok === true ? answer.value : []) {
        const contact = this.#state.contacts[each.to];
        if (each.rev !== undefined && contact !== undefined) {
          this.#withContact(each.to, { ...contact, shown: card.rev });
          put += 1;
        }
      }
    }
    return behind.length === 0 ? "" : `; card rev ${card.rev} put to ${put} of ${behind.length}`;
  }

  /** Reads every box written to this person and keeps each newer card under its contact's key (rules 56 and 57). */
  async #readCards(): Promise<string[]> {
    const cards = await this.#backend.listCards();
    if (!cards.ok) {
      throw new PeopleError(`couldn't read the cards written to ${this.user}: ${said(cards)}`);
    }
    const lines: string[] = [];
    const me = this.#device.account();
    for (const box of cards.value) {
      const contact = this.#state.contacts[box.from];
      if (contact === undefined || box.rev <= contact.rev) {
        continue;
      }
      const opened = this.#device.openCard({
        key: bytes(contact.key, "contact key"),
        box: box.card,
        from: bytes(box.from, "account"),
        to: me,
        invite: bytes(contact.invite, "invite id"),
        rev: box.rev,
      });
      if (opened.ok) {
        this.#withContact(box.from, { ...contact, card: opened.card, rev: box.rev });
        lines.push(`card: ${opened.card.name} (${opened.card.creature}) at rev ${box.rev} from ${short(box.from)}`);
      } else {
        lines.push(`card: a box from ${short(box.from)} at rev ${box.rev} didn't open (${opened.code})`);
      }
    }
    return lines;
  }

  /** A redeemer's side of "Not them" (rule 52): a redemption of its own marked undone removes that contact, with the words of a link run out. */
  async #readRedemptions(): Promise<string[]> {
    const redemptions = await this.#backend.listRedemptions();
    if (!redemptions.ok) {
      throw new PeopleError(`couldn't read ${this.user}'s redemptions: ${said(redemptions)}`);
    }
    const lines: string[] = [];
    for (const each of redemptions.value.filter((redemption) => redemption.undone !== undefined)) {
      const contact = this.#state.contacts[each.inviter];
      if (contact?.invite === each.id) {
        this.#withContact(each.inviter, undefined);
        lines.push(`${contact.card?.name ?? short(each.inviter)}'s invite is no longer valid: removed`);
      }
    }
    return lines;
  }

  /** A private label (rule 59): kept by the person alone, never sent. */
  label(who: string, label: string): string[] {
    if (!(LABELS as readonly string[]).includes(label)) {
      throw new PeopleError(`a label is one of ${LABELS.join(", ")}`);
    }
    const [account, contact] = this.#find(who);
    this.#withContact(account, { ...contact, label: label as Label });
    return [`label: ${contact.card?.name ?? short(account)} is ${label}`];
  }

  /** A new card at a `rev` above the one before (rule 55), put to every contact (rule 57). */
  async updateCard(face: CardFace): Promise<string[]> {
    const rev = (this.#state.card?.rev ?? 0) + 1;
    this.#save({ ...this.#state, card: { ...face, rev } });
    const published = await this.#publish();
    return [`my card: ${face.name} (${face.creature}), rev ${rev}${published}`];
  }

  /** The OK to someone who joined this person's invite: the photos of both wait for it (rule 63), which nobody else is told. */
  async accept(who: string): Promise<string[]> {
    const [account, contact] = this.#find(who);
    this.#withContact(account, { ...contact, accepted: true });
    return [`accepted ${contact.card?.name ?? short(account)}`, ...(await this.#readPhotos()), ...(await this.#publishPhoto())];
  }

  /** A new photo from a picture, or none, at a `rev` above the one before (rule 61), put to every contact owed it (rule 63). */
  async updatePhoto(picture: Uint8Array | undefined): Promise<string[]> {
    if (picture === undefined && this.#state.photo?.jpeg === undefined) {
      return ["my photo: none"];
    }
    const cleaned = picture === undefined ? undefined : this.#device.cleanPhoto(picture);
    if (cleaned?.ok === false) {
      throw new PeopleError(`the core didn't take the picture: ${cleaned.code}`);
    }
    const rev = (this.#state.photo?.rev ?? 0) + 1;
    this.#save({ ...this.#state, photo: { rev, ...(cleaned === undefined ? {} : { jpeg: encodeBase64url(cleaned.jpeg) }) } });
    return [`my photo: ${cleaned === undefined ? "none" : `${cleaned.jpeg.length} bytes`}, rev ${rev}`, ...(await this.#publishPhoto())];
  }

  /** Whether the person said yes to a contact: they joined that one's invite, said OK, or let the 30 days of "Not them" pass. */
  #saidYes(contact: Contact): boolean {
    return contact.side === "redeemer" || contact.accepted === true || this.#now() > contact.made + NOT_THEM_MS;
  }

  async #publishPhoto(): Promise<string[]> {
    const { photo } = this.#state;
    const behind = photo === undefined ? [] : Object.entries(this.#state.contacts).filter(([, contact]) => (contact.photoPut ?? 0) < photo.rev);
    if (photo === undefined || behind.length === 0) {
      return [];
    }
    const due = behind.filter(([, contact]) => this.#saidYes(contact));
    let put = 0;
    for (let start = 0; start < due.length; start += PHOTO_BATCH) {
      const answer = await this.#backend.putPhotos(due.slice(start, start + PHOTO_BATCH).map(([account, contact]) => this.#photoFor(account, contact, photo)));
      if (!answer.ok) {
        return [`photo: rev ${photo.rev} not put: ${said(answer)}`];
      }
      for (const each of answer.value) {
        const contact = this.#state.contacts[each.to];
        if (each.rev !== undefined && contact !== undefined) {
          this.#withContact(each.to, { ...contact, photoPut: photo.rev });
          put += 1;
        }
      }
    }
    const waiting = behind.length - due.length;
    return [`photo: rev ${photo.rev} put to ${put} of ${due.length}${waiting === 0 ? "" : `; ${waiting} waits for this person's OK`}`];
  }

  #photoFor(
    account: string,
    contact: Contact,
    photo: NonNullable<PersonState["photo"]>,
  ): { readonly to: string; readonly rev: number; readonly photo: Uint8Array } {
    const sealed = this.#device.sealPhoto({
      key: bytes(contact.key, "contact key"),
      invite: bytes(contact.invite, "invite id"),
      photo: {
        from: this.#device.account(),
        to: bytes(account, "account"),
        rev: photo.rev,
        at: this.#now(),
        ...(photo.jpeg === undefined ? {} : { jpeg: bytes(photo.jpeg, "photo") }),
      },
    });
    if (!sealed.ok) {
      throw new PeopleError(`the core didn't seal the photo: ${sealed.code}`);
    }
    return { to: account, rev: photo.rev, photo: sealed.box };
  }

  /** Reads every photo box written to this person: opened first, its `rev` judged only then (rule 63). */
  async #readPhotos(): Promise<string[]> {
    const listed = await this.#backend.listPhotos();
    if (!listed.ok) {
      throw new PeopleError(`couldn't read the photos written to ${this.user}: ${said(listed)}`);
    }
    return listed.value.flatMap((box) => {
      const contact = this.#state.contacts[box.from];
      if (contact === undefined || !this.#saidYes(contact)) {
        return [];
      }
      const name = contact.card?.name ?? short(box.from);
      const opened = this.#device.openPhoto({
        key: bytes(contact.key, "contact key"),
        box: box.photo,
        from: bytes(box.from, "account"),
        to: this.#device.account(),
        invite: bytes(contact.invite, "invite id"),
        rev: box.rev,
      });
      if (!opened.ok) {
        return [`photo: a box from ${name} at rev ${box.rev} didn't open (${opened.code})`];
      }
      if (box.rev <= (contact.photo?.rev ?? 0)) {
        return [];
      }
      this.#withContact(box.from, { ...contact, photo: { rev: box.rev, ...(opened.jpeg === undefined ? {} : { size: opened.jpeg.length }) } });
      return [`photo: ${name}'s, ${opened.jpeg === undefined ? "taken away" : `${opened.jpeg.length} bytes`}, at rev ${box.rev}`];
    });
  }

  /** This side of a removal (rule 58): the person's own row goes at the backend, and the contact here. The other side is told nothing. */
  async #removeHere(account: string): Promise<void> {
    const deleted = await this.#backend.deleteContact(account);
    if (!deleted.ok) {
      throw new PeopleError(`the backend didn't delete the row: ${said(deleted)}`);
    }
    this.#withContact(account, undefined);
  }

  async remove(who: string): Promise<string[]> {
    const [account, contact] = this.#find(who);
    await this.#removeHere(account);
    return [`removed ${contact.card?.name ?? short(account)} silently`];
  }

  /** A block (rule 58): the block, which deletes the blocker's own row in the same step, then the removal here; the name kept for the list. */
  async block(who: string): Promise<string[]> {
    const [account, contact] = this.#find(who);
    const blocked = await this.#backend.block(account);
    if (!blocked.ok) {
      throw new PeopleError(`the block wasn't stored: ${said(blocked)}`);
    }
    this.#withContact(account, undefined);
    this.#save({
      ...this.#state,
      blocked: { ...this.#state.blocked, [account]: { ...(contact.card === undefined ? {} : { name: contact.card.name }), at: this.#now() } },
    });
    return [`blocked ${contact.card?.name ?? short(account)}`];
  }

  /** Takes a block back, by the name kept with it or the start of the account id. It links nobody again: that takes a new invite. */
  async unblock(who: string): Promise<{ readonly account: string; readonly lines: string[] }> {
    const named = Object.keys(this.#state.blocked).filter((each) => each.startsWith(who) || this.nameOf(each).toLowerCase() === who.toLowerCase());
    const [account] = named;
    if (named.length !== 1 || account === undefined) {
      throw new PeopleError(named.length === 0 ? `${this.user} blocked nobody called ${who}` : `${who} names more than one of those ${this.user} blocked`);
    }
    const name = this.nameOf(account);
    const undone = await this.#backend.unblock(account);
    if (!undone.ok) {
      throw new PeopleError(`the block wasn't taken back: ${said(undone)}`);
    }
    const { [account]: _gone, ...others } = this.#state.blocked;
    this.#save({ ...this.#state, blocked: others });
    return { account, lines: [`unblocked ${name}: linked again only through a new invite`] };
  }

  /** Reports `account` with the signed items a card gave (rules 5 and 49): what a person reviewing it reads, so the script sends only what test accounts wrote. */
  async report(account: string, about: Pick<PersonReport, "target" | "reason" | "evidence">): Promise<string[]> {
    this.mustBeTest(account);
    const sent = await this.#backend.report({ account, ...about });
    if (!sent.ok) {
      throw new PeopleError(`the report wasn't taken: ${said(sent)}`);
    }
    const { length } = about.evidence;
    return [
      `reported ${this.nameOf(account)} (${about.target}, ${about.reason}): ${length} signed item${length === 1 ? "" : "s"} sent, ${sent.value.evidence ? "kept" : "not kept"} by the backend`,
    ];
  }

  /** "Not them" (rule 52): the inviter undoes the redemption within 30 days of it; both rows and both cards go at the backend. */
  async notThem(who: string): Promise<string[]> {
    const [account, contact] = this.#find(who);
    if (contact.side !== "inviter") {
      throw new PeopleError(`only the person who made the invite answers "Not them"; ${this.user} joined ${contact.card?.name ?? short(account)}'s`);
    }
    const undone = await this.#backend.undo(contact.invite);
    if (!undone.ok) {
      throw new PeopleError(`"Not them" was refused: ${said(undone)}`);
    }
    this.#withContact(account, undefined);
    return [`not them: ${contact.card?.name ?? short(account)}'s join undone`];
  }

  /** Takes back an invite nobody used, and leaves one that is settled. Of one that was used the backend changes nothing and says nothing, so its list is read after. */
  async cancelInvite(id: string): Promise<void> {
    if (this.#state.invites[id]?.done !== undefined) {
      return;
    }
    await this.#cancel(id);
    const listed = await this.#backend.listInvites();
    if (!listed.ok) {
      throw new PeopleError(`couldn't read ${this.user}'s invites: ${said(listed)}`);
    }
    if (listed.value.find((each) => each.id === id)?.used !== undefined) {
      throw new PeopleError(`it was used, and ${this.user}'s next sync links the two`);
    }
    this.#done(id, "cancelled");
  }

  async #cancel(id: string): Promise<void> {
    const cancelled = await this.#backend.cancelInvite(id);
    if (!cancelled.ok) {
      throw new PeopleError(`an invite wasn't cancelled: ${said(cancelled)}`);
    }
  }

  /** Stop all sharing (rule 58): every open invite cancelled, every contact removed silently; blocks and the person's own card stay. */
  async stopSharing(): Promise<string[]> {
    const listed = await this.#backend.listInvites();
    if (!listed.ok) {
      throw new PeopleError(`couldn't read ${this.user}'s invites: ${said(listed)}`);
    }
    const now = this.#now();
    const open = listed.value.filter((each) => each.used === undefined && each.cancelled === undefined && now <= each.expires);
    for (const invite of open) {
      await this.#cancel(invite.id);
      this.#done(invite.id, "cancelled");
    }
    const contacts = Object.keys(this.#state.contacts);
    for (const account of contacts) {
      await this.#removeHere(account);
    }
    return [
      `stopped sharing: ${contacts.length} contact${contacts.length === 1 ? "" : "s"} removed, ${open.length} invite${open.length === 1 ? "" : "s"} cancelled`,
    ];
  }

  /**
   * What the backend shows this account, line by line and in a fixed order: its rows, the cards and photos written to it, its invites, its
   * redemptions and its blocks. The other side of a silent removal compares this before and after (`snapshot`, `unchanged`).
   */
  async seen(): Promise<string[]> {
    const must = <T>(answer: Answer<T>): T => {
      if (!answer.ok) {
        throw new PeopleError(`couldn't read what the backend shows ${this.user}: ${said(answer)}`);
      }
      return answer.value;
    };
    const rows = must(await this.#backend.listContacts());
    const cards = must(await this.#backend.listCards());
    const photos = must(await this.#backend.listPhotos());
    const invites = must(await this.#backend.listInvites());
    const redemptions = must(await this.#backend.listRedemptions());
    const blocks = must(await this.#backend.listBlocks());
    const now = this.#now();
    const stateOf = (each: ListedInvite): string => {
      if (each.undone !== undefined) {
        return "undone";
      }
      if (each.used !== undefined) {
        return `used by ${short(each.usedBy ?? "")}`;
      }
      if (each.cancelled !== undefined) {
        return "cancelled";
      }
      return now > each.expires ? "ran out" : "open";
    };
    return [
      ...rows.map((row) => `row: ${short(row.account)}`),
      ...cards.map((card) => `card from ${short(card.from)}: rev ${card.rev}`),
      ...photos.map((photo) => `photo from ${short(photo.from)}: rev ${photo.rev}`),
      ...invites.map((each) => `invite ${short(each.id)}: ${stateOf(each)}`),
      ...redemptions.map((each) => `redeemed ${short(each.id)} of ${short(each.inviter)}${each.undone === undefined ? "" : ", undone"}`),
      ...blocks.map((account) => `block: ${short(account)}`),
    ];
  }

  /** The person's contacts as the People list shows them, then what the backend shows the account. */
  async show(): Promise<string[]> {
    const contacts = Object.entries(this.#state.contacts).map(
      ([account, contact]) =>
        `contact: ${contact.card?.name ?? "(no card yet)"} (${contact.card?.creature ?? "?"}), ${contact.label}, ${contact.side === "inviter" ? "joined your invite" : "you joined theirs"}, ${short(account)}`,
    );
    const blocked = Object.entries(this.#state.blocked).map(([account, each]) => `blocked: ${each.name ?? short(account)}`);
    const card =
      this.#state.card === undefined ? "my card: none" : `my card: ${this.#state.card.name} (${this.#state.card.creature}), rev ${this.#state.card.rev}`;
    return [`${this.user}: ${short(this.account)}`, card, ...contacts, ...blocked, ...(await this.seen())];
  }

  /** Keeps what the backend shows now under `name`. */
  async snapshot(name: string): Promise<string[]> {
    const seen = await this.seen();
    this.#save({ ...this.#state, snapshots: { ...this.#state.snapshots, [name]: seen } });
    return [`kept ${seen.length} line${seen.length === 1 ? "" : "s"} as ${name}`];
  }

  /** Whether what the backend shows now is what `snapshot` kept under `name`: the lines that differ, if any. */
  async unchanged(name: string): Promise<{ readonly same: boolean; readonly lines: string[] }> {
    const kept = this.#state.snapshots[name];
    if (kept === undefined) {
      throw new PeopleError(`${this.user} kept nothing as ${name}`);
    }
    const now = await this.seen();
    const gone = kept.filter((line) => !now.includes(line)).map((line) => `- ${line}`);
    const added = now.filter((line) => !kept.includes(line)).map((line) => `+ ${line}`);
    const same = gone.length === 0 && added.length === 0;
    return { same, lines: same ? [`unchanged since ${name}`] : [`changed since ${name}:`, ...gone, ...added] };
  }
}
