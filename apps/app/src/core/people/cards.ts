// The card each person shows their contacts (the people spec, rules 55 to 57): the person's own, kept in their `my-card` record with the
// `rev` it last put, and the ones their contacts wrote to them, read from the backend by the reader's counter and kept in each `contact`
// record. Every card is sealed under the pair's contact key (rule 54), which the backend never holds, so it stores boxes it can't open.
// A reader keeps, for each writer and contact key, the highest `rev` it opened; a box at or below it changes nothing, and a new key (a
// link made again) starts again from nothing. Sealing and opening are a phone's native core's: a desktop app or a web device reads the
// cards the phone kept in the records and seals none.
import type { ContactCard } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { readContacts } from "./contact-store.ts";
import { type LinksContext, type LinksDevice, phoneDevice, type Refusal, refused } from "./link-context.ts";
import {
  type CardFace,
  CONTACT_KIND,
  type ContactBody,
  changeEach,
  changeRecords,
  type Kept,
  type LinkChange,
  MY_CARD_ID,
  MY_CARD_KIND,
  type MyCardBody,
  parseMyCard,
  readKind,
} from "./link-records.ts";
import type { CardPut, ListedCard } from "./links-backend.ts";

/** The longest name a card takes, in code points (rule 55). */
export const CARD_NAME_MAX = 64;
/** The most boxes one put takes (rule 57). */
const PUT_BATCH = 100;
/** The most pages of new cards read in one go; the rest the next time. */
const READ_PAGES = 50;
/**
 * The code points no card name holds: control characters; direction marks, embeddings, overrides and isolates; zero-width and invisible
 * joiners; line and paragraph separators (rule 55).
 */
const UNSHOWN: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x61c, 0x61c],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2060],
  [0x2066, 0x2069],
  [0x2028, 0x2029],
  [0xfeff, 0xfeff],
];

function isUnshown(text: string): boolean {
  return [...text].some((char) => {
    const point = char.codePointAt(0) ?? 0;
    return UNSHOWN.some(([low, high]) => point >= low && point <= high);
  });
}
const EDGE_SPACE = /^\s|\s$/u;
const BIRTHDAY = /^(?:\d{4}-)?\d{2}-\d{2}$/;

/** Why a name can't be a card's (rule 55), or undefined when it can. */
export function cardNameProblem(name: string): "empty" | "too_long" | "not_shown" | "edge_space" | undefined {
  const points = [...name.normalize("NFC")].length;
  if (points === 0) {
    return "empty";
  }
  if (points > CARD_NAME_MAX) {
    return "too_long";
  }
  if (isUnshown(name)) {
    return "not_shown";
  }
  return EDGE_SPACE.test(name) ? "edge_space" : undefined;
}

/** Whether `birthday` is a card's: `MM-DD` (read as in a leap year, so `02-29` is one) or `YYYY-MM-DD` with a year from 0001 to 9999 (rule 55). */
export function isCardBirthday(birthday: string): boolean {
  if (!BIRTHDAY.test(birthday)) {
    return false;
  }
  const pieces = birthday.split("-").map(Number);
  const [year = 0, month = 0, day = 0] = pieces.length === 3 ? pieces : [2000, ...pieces];
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day <= days;
}

const ZERO = new Uint8Array(32);

/** The card `from` writes to `to` at `rev`, with the words of `face`: an invite card has `to` 32 zero bytes and `rev` 0 (rule 55). */
export function cardOf(face: CardFace, from: Uint8Array, to: Uint8Array | undefined, rev: number, at: number): ContactCard {
  return {
    from,
    to: to ?? ZERO,
    rev,
    name: face.name.normalize("NFC"),
    creature: face.creature,
    ...(face.birthday === undefined ? {} : { birthday: face.birthday }),
    at,
  };
}

/** What a card shows, from what the core opened. */
export function faceOf(card: ContactCard): CardFace {
  return { name: card.name, creature: card.creature, ...(card.birthday === undefined ? {} : { birthday: card.birthday }) };
}

/** The person's own card, if they made one. */
export async function readMyCard(
  device: Pick<LinksDevice, "openRecord">,
  ctx: LinksContext,
): Promise<{ readonly ok: true; readonly kept?: Kept<MyCardBody> } | { readonly ok: false; readonly code: string }> {
  const read = await readKind(device, ctx.records, MY_CARD_KIND, parseMyCard);
  if (!read.ok) {
    return read;
  }
  const kept = read.value.find((each) => each.id === MY_CARD_ID);
  return kept === undefined ? { ok: true } : { ok: true, kept };
}

/**
 * Saves the person's card (rule 55) at a `rev` above the one before, then puts it to every contact (`publishCard`). On a phone alone: the
 * card is sealed by its native core. `invalid_card` for words a card can't hold.
 */
export async function saveMyCard(
  ctx: LinksContext,
  face: CardFace,
): Promise<{ readonly ok: true; readonly rev: number; readonly left: number } | { readonly ok: false; readonly code: string }> {
  if (ctx.place !== "phone") {
    return { ok: false, code: "use_phone" };
  }
  if (
    cardNameProblem(face.name) !== undefined ||
    face.creature.length === 0 ||
    face.creature.length > 32 ||
    (face.birthday !== undefined && !isCardBirthday(face.birthday))
  ) {
    return { ok: false, code: "invalid_card" };
  }
  const device = await ctx.device();
  if (device === undefined) {
    return { ok: false, code: "no_device" };
  }
  const mine = await readMyCard(device, ctx);
  if (!mine.ok) {
    return mine;
  }
  const rev = (mine.kept?.body.rev ?? 0) + 1;
  const body: MyCardBody = {
    name: face.name.normalize("NFC"),
    creature: face.creature,
    ...(face.birthday === undefined ? {} : { birthday: face.birthday }),
    rev,
    at: ctx.now(),
  };
  const saved = await changeRecords(device, ctx.records, [{ op: "put", kind: MY_CARD_KIND, id: MY_CARD_ID, version: mine.kept?.version ?? 0, body }]);
  if (!saved.ok) {
    return saved;
  }
  const published = await publishCard(ctx);
  return { ok: true, rev, left: published.ok ? published.left : -1 };
}

/**
 * Puts the person's card to each contact that holds an older one (rule 57), at most 100 in a request, and records which `rev` each now holds.
 * The first card under a contact key is `rev` 1; every later one is the `my-card` `rev`, which only grows. A contact the backend answers
 * `not_a_contact` (its row is gone) is left for the row's own check (rule 60). Gives how many still hold an older card.
 */
export async function publishCard(
  ctx: LinksContext,
  only?: ReadonlySet<string>,
): Promise<{ readonly ok: true; readonly left: number } | { readonly ok: false; readonly code: string }> {
  const device = await phoneDevice(ctx);
  if (refused(device)) {
    return device;
  }
  const [mine, contacts, going] = await Promise.all([readMyCard(device, ctx), readContacts(device, ctx), ctx.outbox.going(CONTACT_KIND)]);
  if (!mine.ok || !contacts.ok) {
    return mine.ok ? (contacts as Refusal) : mine;
  }
  const card = mine.kept?.body;
  if (card === undefined || going === "all") {
    return { ok: true, left: 0 };
  }
  const behind = contacts.value.filter((each) => each.body.shown < card.rev && !going.has(each.id) && (only?.has(each.id) ?? true));
  let left = behind.length;
  for (let start = 0; start < behind.length; start += PUT_BATCH) {
    const put = await putBatch(ctx, device, card, behind.slice(start, start + PUT_BATCH));
    if (put === undefined) {
      break;
    }
    left -= put;
  }
  return { ok: true, left };
}

/** Seals the card to each of `batch` and puts the boxes in one request; how many now hold it, or undefined when the put got no answer. */
async function putBatch(ctx: LinksContext, device: LinksDevice, card: MyCardBody, batch: readonly Kept<ContactBody>[]): Promise<number | undefined> {
  const me = device.account();
  const sealed = batch.flatMap((contact) => {
    const box = sealTo(ctx, device, me, card, contact.body);
    return box === undefined ? [] : [{ contact, put: box }];
  });
  if (sealed.length === 0) {
    return 0;
  }
  const answer = await ctx.routes.putCards(sealed.map((each) => each.put));
  if (!answer.ok) {
    appLog.record("people.links", { outcome: "failed", step: "cards", code: answer.reason === "refused" ? answer.code : answer.reason });
    return undefined;
  }
  const held = new Set(answer.value.filter((each) => "rev" in each).map((each) => each.to));
  const changes: LinkChange[] = sealed
    .filter(({ contact }) => held.has(contact.body.account))
    .map(({ contact }) => ({ op: "put", kind: CONTACT_KIND, id: contact.id, version: contact.version, body: { ...contact.body, shown: card.rev } }));
  // a record another device moved meanwhile is put again next time, at a rev the backend keeps or ignores
  await changeRecords(device, ctx.records, changes);
  return changes.length;
}

/** The box of the person's card to `contact`: `rev` 1 as the first under its key, else the `my-card` `rev`. */
function sealTo(ctx: LinksContext, device: LinksDevice, me: Uint8Array, card: MyCardBody, contact: ContactBody): CardPut | undefined {
  const key = decodeBase64url(contact.key);
  const invite = decodeBase64url(contact.invite);
  const to = decodeBase64url(contact.account);
  if (key === undefined || invite === undefined || to === undefined) {
    return undefined;
  }
  const rev = contact.shown === 0 ? 1 : card.rev;
  const sealed = device.sealCard({ key, invite, card: cardOf(card, me, to, rev, ctx.now()) });
  if (!sealed.ok) {
    appLog.record("people.links", { outcome: "failed", step: "seal", code: sealed.code });
    return undefined;
  }
  return { to: contact.account, rev, card: sealed.box };
}

/** A box written to the person whose writer has no `contact` record here yet: kept until one is made (a link this device completes later). */
interface Unclaimed {
  readonly rev: number;
  readonly card: string;
  /** The reader's counter when it was stored: the backend keeps one box for each writer, so the one stored last is the one that counts. */
  readonly seq: number;
}

function cursorKey(me: string): string {
  return `sylo.people.cards.${me}`;
}

function unclaimedKey(me: string): string {
  return `sylo.people.unclaimed.${me}`;
}

async function readUnclaimed(ctx: LinksContext, me: string): Promise<Record<string, Unclaimed>> {
  try {
    const value: unknown = JSON.parse((await ctx.store.get(unclaimedKey(me))) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, Unclaimed>) : {};
  } catch {
    return {};
  }
}

/** The body of `contact` with the box applied: a newer card under its key, or the body as it was (a box that doesn't open, or isn't newer). */
function applied(
  device: LinksDevice,
  contact: ContactBody,
  me: Uint8Array,
  box: Uint8Array,
  rev: number,
): { readonly body: ContactBody; readonly failed?: string } {
  const key = decodeBase64url(contact.key);
  const invite = decodeBase64url(contact.invite);
  const from = decodeBase64url(contact.account);
  if (key === undefined || invite === undefined || from === undefined) {
    return { body: contact, failed: "malformed_card" };
  }
  const opened = device.openCard({ key, box, from, to: me, invite, rev });
  if (!opened.ok) {
    return { body: contact, failed: opened.code };
  }
  // opened first, so a box under a new key is never judged by the old key's rev; the highest rev under this key counts (rule 56)
  return rev <= contact.rev && contact.card !== undefined ? { body: contact } : { body: { ...contact, card: faceOf(opened.card), rev } };
}

/**
 * Reads the boxes written to the person since this device last read (`list_contact_cards`, by the reader's counter) and keeps each newer
 * card in its contact's record. On a phone alone, whose core opens them. A box whose writer has no record here yet is kept aside on this
 * device until one is made (`claimCard`).
 */
export async function syncCards(ctx: LinksContext): Promise<{ readonly ok: true; readonly changed: number } | { readonly ok: false; readonly code: string }> {
  const device = await phoneDevice(ctx);
  if (refused(device)) {
    return device;
  }
  const me = encodeBase64url(device.account());
  const contacts = await readContacts(device, ctx);
  if (!contacts.ok) {
    return contacts;
  }
  const reading: Reading = {
    device,
    byAccount: new Map(contacts.value.map((each) => [each.body.account, each])),
    bodies: new Map(),
    unclaimed: await readUnclaimed(ctx, me),
  };
  let after = Number((await ctx.store.get(cursorKey(me))) ?? "0") || 0;
  for (let page = 0; page < READ_PAGES; page += 1) {
    const read = await ctx.routes.listCards(after);
    if (!read.ok) {
      break;
    }
    for (const box of read.value.cards) {
      take(reading, box);
      after = Math.max(after, box.seq);
    }
    if (read.value.next === undefined) {
      break;
    }
  }
  const changes: LinkChange[] = [...reading.bodies].map(([id, body]) => ({
    op: "put",
    kind: CONTACT_KIND,
    id,
    version: reading.byAccount.get(body.account)?.version ?? 0,
    body,
  }));
  const written = await changeEach(device, ctx.records, changes);
  if (!written.ok) {
    // read again next time, from where the records stand
    return written;
  }
  await ctx.store.set(unclaimedKey(me), JSON.stringify(reading.unclaimed));
  await ctx.store.set(cursorKey(me), String(after));
  return { ok: true, changed: changes.length };
}

/** A read of new cards under way: the contacts by account, the bodies it changed, and the boxes kept aside. */
interface Reading {
  readonly device: LinksDevice;
  readonly byAccount: ReadonlyMap<string, Kept<ContactBody>>;
  readonly bodies: Map<string, ContactBody>;
  readonly unclaimed: Record<string, Unclaimed>;
}

/** Keeps `box` aside for its writer when it was stored after the one kept: one box for each writer, whatever key it is under. */
function setAside(reading: Reading, box: ListedCard): void {
  const held = reading.unclaimed[box.from];
  if (held === undefined || (held.seq ?? 0) < box.seq) {
    reading.unclaimed[box.from] = { rev: box.rev, card: encodeBase64url(box.card), seq: box.seq };
  }
}

/** One box read: applied to its writer's record, or kept aside where there is none, or where it doesn't open under the record's key. */
function take(reading: Reading, box: ListedCard): void {
  const contact = reading.byAccount.get(box.from);
  if (contact === undefined) {
    setAside(reading, box);
    return;
  }
  const now = reading.bodies.get(contact.id) ?? contact.body;
  const next = applied(reading.device, now, reading.device.account(), box.card, box.rev);
  if (next.failed !== undefined) {
    // under another key than the record's: a link made again that this device hasn't completed yet
    appLog.record("people.links", { outcome: "failed", step: "open", code: next.failed });
    setAside(reading, box);
  }
  if (next.body !== now) {
    reading.bodies.set(contact.id, next.body);
  }
}

/**
 * The newest box `account` wrote to the person that this device read before it held a record for them: opened under `contact`'s key.
 * `none` where there is none; the core's code where one is there and doesn't open (rule 51: a card that is there and fails is a failure).
 */
export async function claimCard(
  ctx: LinksContext,
  device: LinksDevice,
  contact: ContactBody,
): Promise<{ readonly ok: true; readonly body: ContactBody } | { readonly ok: false; readonly code: string }> {
  const me = device.account();
  const unclaimed = await readUnclaimed(ctx, encodeBase64url(me));
  const held = unclaimed[contact.account];
  const box = held === undefined ? undefined : decodeBase64url(held.card);
  if (held === undefined || box === undefined) {
    return { ok: true, body: contact };
  }
  const next = applied(device, contact, me, box, held.rev);
  return next.failed === undefined ? { ok: true, body: next.body } : { ok: false, code: next.failed };
}

/** Forgets the box kept aside for `account`: once its contact record holds what it said, and whenever a link with it or its redemption ends. */
export async function forgetUnclaimed(ctx: LinksContext, account: string): Promise<void> {
  const reader = await ctx.reader().catch(() => undefined);
  if (reader === undefined) {
    return;
  }
  const me = encodeBase64url(reader.account());
  const unclaimed = await readUnclaimed(ctx, me);
  if (unclaimed[account] !== undefined) {
    delete unclaimed[account];
    await ctx.store.set(unclaimedKey(me), JSON.stringify(unclaimed));
  }
}
