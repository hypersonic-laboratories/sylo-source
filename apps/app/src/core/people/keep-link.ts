// Keeping a link once both of its checks passed (the people spec, rules 35, 51 and 59): this device signs a contact pin of the record it
// checked against the first id it took from a link or a join proof, keeps the pin and the `contact` record in the person's own records,
// and hands the pin to the person's Sylo, once that one's own list was read: no pin is signed that wasn't held against it. A contact already
// kept is a link made again (rule 51, step 3): walked from the furthest pin known of the line with the new first id, or as at first sight
// where that begins another (./furthest-pins.ts), a new pin, the new contact key, and cards read under it alone; the person's label, page
// link and asked questions stay.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { StoredRecord } from "../devices/backend.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { contactOf, newRecordId, readContactRecords } from "./contact-store.ts";
import type { JoinedLink } from "./joined-links.ts";
import type { Done, HeldPins, LinksContext, LinksDevice, Refusal } from "./link-context.ts";
import { type CardFace, CONTACT_KIND, type ContactBody, changeRecords, type Kept } from "./link-records.ts";
import type { ServedPerson } from "./links-backend.ts";
import { openPin, PIN_KIND, type PinSigned } from "./pin-keeper.ts";

export interface LinkToKeep {
  readonly account: string;
  readonly invite: Uint8Array;
  readonly key: Uint8Array;
  readonly made: number;
  /** When the person asked for this link, by a clock of theirs: they made the invite, or opened its link. */
  readonly asked: number;
  readonly side: ContactBody["side"];
  /** The card opened with the link: the invite card (rev 0) for a redeemer, the redeemer's (rev 1) for an inviter, when one came. */
  readonly card?: { readonly face: CardFace; readonly rev: number };
  /** The `rev` of the person's own card whose words the contact now holds. */
  readonly shown: number;
  readonly person: ServedPerson;
  readonly firstId: Uint8Array;
}

/** A `contact` record as it was read: its id and version, and the invite it named. */
export interface NamedRecord {
  readonly id: string;
  readonly version: number;
  readonly invite: string;
}

/** A link joined earlier whose record went, or names another link, since it was read: a removal or a later link came first. */
export const GONE = "gone";

export interface KeptLink {
  readonly id: string;
  readonly body: ContactBody;
  readonly kept: boolean;
  /** A link kept with no pin yet, which this phone signs once the Sylo's list can be read (`joinLater`). */
  readonly waits?: true;
}

/** What the records keep of the contact now: every `contact` record of theirs, the one that counts, and the pin's. */
interface Known {
  readonly all: readonly Kept<ContactBody>[];
  readonly was: Kept<ContactBody> | undefined;
  readonly pin: StoredRecord | undefined;
}

async function knownOf(ctx: LinksContext, device: LinksDevice, account: string): Promise<Done<Known>> {
  const [contacts, pins] = await Promise.all([readContactRecords(device, ctx), ctx.records.records(PIN_KIND)]);
  if (!contacts.ok || !pins.ok) {
    return contacts.ok ? (pins as Refusal) : contacts;
  }
  const all = contacts.value.filter((each) => each.body.account === account);
  return { ok: true, all, was: contactOf(all, account), pin: pins.value.find((record) => record.id === account) };
}

/**
 * Signs, keeps and hands over the link; gives the `contact` record's id and body, and `kept` false where a link made after this one is
 * kept already (both sides keep the link made last, rule 51.3), which is left as it is. Nothing is kept when the pin can't be signed.
 * Every other record of the same account goes (two phones that completed at once), and whatever a removal of it still owed here is let go.
 * `held` are the pins the person's Sylo holds: a pin is signed only once that list was read (`joinLater` until then).
 * `named` is the `contact` record that named a link joined earlier, as it was read then (./finish-join.ts): where the records hold it no more, or it names
 * another link, the link is `gone` (a removal or a later link came first), and it is written at that version alone, so that one coming meanwhile wins.
 */
export async function keepLink(ctx: LinksContext, device: LinksDevice, link: LinkToKeep, held: HeldPins, named?: NamedRecord): Promise<Done<KeptLink>> {
  const contact = decodeBase64url(link.account);
  const known = await knownOf(ctx, device, link.account);
  if (contact === undefined) {
    return { ok: false, code: "malformed_invite" };
  }
  if (!known.ok) {
    return known;
  }
  const { all, was, pin } = known;
  if (named !== undefined && (was?.id !== named.id || was.body.invite !== named.invite)) {
    return { ok: false, code: GONE };
  }
  if (was !== undefined && was.body.made > link.made) {
    return { ok: true, id: was.id, body: was.body, kept: false };
  }
  const signed = await signLink(ctx, device, contact, link, { kept: pin, sylo: held.get(link.account) });
  if (!signed.ok) {
    appLog.record("people.links", { outcome: "failed", step: "sign", code: signed.code });
    return signed;
  }
  const id = was?.id ?? newRecordId(ctx);
  const body = bodyOf(link, was?.body);
  const kept = await changeRecords(device, ctx.records, [
    { op: "put", kind: PIN_KIND, id: link.account, version: pin?.version ?? 0, body: signed.pin },
    { op: "put", kind: CONTACT_KIND, id, version: named?.version ?? was?.version ?? 0, body },
    ...all.filter((each) => each.id !== id).map((each) => ({ op: "delete" as const, kind: CONTACT_KIND, id: each.id, version: each.version })),
  ]);
  if (!kept.ok) {
    appLog.record("people.links", { outcome: "failed", step: "keep", code: kept.code });
    return kept;
  }
  // what their chats go by: where the pin stands, on this line and on any before, and the card they are sealed to, from the same answer
  await ctx.notes?.pinned(device, link.account, device.checkContactPin(signed.pin), { from: signed.from ?? 0, line: link.person.line });
  await ctx.notes?.served(device, { contact: link.account, link: body.invite, pin: signed.pin, served: link.person });
  // a removal of this account that waited here is older than this link
  await ctx.outbox.drop(link.account);
  // the records first: a pin the Sylo holds and the records don't would be one no device knows to remove
  ctx.outbox.handPin(link.account, encodeBase64url(signed.pin));
  return { ok: true, id, body, kept: true };
}

/**
 * Keeps a link the person joined while their Sylo's list can't be read, with no pin: the `contact` record names the new link from now on, so that a removal
 * made meanwhile, here or on another device, is of this link, and nothing more is sealed under a key the other side gave up. What signing its pin takes is
 * kept in this phone's own storage alone, with the record as it stood before, for where the link is refused (./joined-links.ts): only the phone the person
 * tapped Join on finishes it (./finish-join.ts).
 */
export async function joinLater(
  ctx: LinksContext,
  device: LinksDevice,
  link: LinkToKeep & { readonly card: { readonly face: CardFace } },
): Promise<Done<KeptLink>> {
  const known = await knownOf(ctx, device, link.account);
  if (!known.ok) {
    return known;
  }
  const { was } = known;
  if (was !== undefined && was.body.made > link.made) {
    return { ok: true, id: was.id, body: was.body, kept: false };
  }
  const me = encodeBase64url(device.account());
  const invite = encodeBase64url(link.invite);
  try {
    // a link joined here before this one that still waits: the record it took the place of is the one that comes back
    const waiting = (await ctx.joined.of(me)).find((each) => each.account === link.account && each.invite === was?.body.invite);
    const before = waiting === undefined ? was?.body : waiting.before;
    const joined: JoinedLink = {
      account: link.account,
      invite,
      key: encodeBase64url(link.key),
      first: encodeBase64url(link.firstId),
      made: link.made,
      asked: link.asked,
      shown: link.shown,
      card: link.card.face,
      ...(before === undefined || before.invite === invite ? {} : { before }),
    };
    // this phone's own part first: a record that names a link no phone can finish would wait for good
    await ctx.joined.keep(me, joined);
  } catch {
    return { ok: false, code: "note" };
  }
  const id = was?.id ?? newRecordId(ctx);
  const body = bodyOf(link, was?.body);
  const kept = await changeRecords(device, ctx.records, [{ op: "put", kind: CONTACT_KIND, id, version: was?.version ?? 0, body }]);
  if (!kept.ok) {
    appLog.record("people.links", { outcome: "failed", step: "keep", code: kept.code });
    return kept;
  }
  await ctx.outbox.drop(link.account);
  return { ok: true, id, body, kept: true, waits: true };
}

/**
 * Whether a link the person is about to join stands for a line of the contact's that ended since, as far as can be said now: it would be refused once it was
 * redeemed, when the other side already shows it.
 */
export async function isOldLink(
  ctx: LinksContext,
  device: LinksDevice,
  link: Pick<LinkToKeep, "account" | "firstId" | "asked">,
  held: HeldPins | undefined,
): Promise<boolean> {
  const contact = decodeBase64url(link.account);
  const known = await knownOf(ctx, device, link.account);
  if (contact === undefined || !known.ok) {
    return false;
  }
  const start = await startOf(ctx, device, contact, link, { kept: known.pin, sylo: held?.get(link.account) }).catch(() => undefined);
  return start?.ok === false;
}

/** The pins there are of a contact beside this device's own note. */
interface Pins {
  readonly kept: StoredRecord | undefined;
  readonly sylo: Uint8Array | undefined;
}

function startOf(ctx: LinksContext, device: LinksDevice, contact: Uint8Array, { firstId, asked }: Pick<LinkToKeep, "firstId" | "asked">, { kept, sylo }: Pins) {
  return ctx.furthest.toLink(device, contact, { firstId, asked, kept: kept === undefined ? undefined : openPin(device, kept), sylo });
}

/**
 * The link's pin, walked from the furthest pin there is of that line, the records', the Sylo's or this device's own note's, and only without one from the
 * first id: an invite is served by the backend, and one served as if nobody had completed it brings a contact already pinned (./furthest-pins.ts).
 */
async function signLink(ctx: LinksContext, device: LinksDevice, contact: Uint8Array, link: LinkToKeep, pins: Pins): Promise<PinSigned> {
  try {
    const start = await startOf(ctx, device, contact, link, pins);
    if (!start.ok) {
      return start;
    }
    const signed = device.signContactPin({ contact, line: link.person.line, card: link.person.card, from: start.from, firstId: link.firstId });
    return !signed.ok || (await ctx.furthest.signed(device, contact, signed.pin, start.ended)) ? signed : { ok: false, code: "stale_pin" };
  } catch {
    // the note couldn't be read: nothing is signed on a guess about it, and the link is kept another time
    return { ok: false, code: "note" };
  }
}

/** The `contact` record's body for `link`: a new contact's, or one linked again, which keeps the person's label, page link and asked questions. */
function bodyOf(link: LinkToKeep, was: ContactBody | undefined): ContactBody {
  // the same link kept once more goes on from the newest card and the photos read under its key; a new contact key starts again from nothing (rule 56)
  const same = was?.key === encodeBase64url(link.key) ? was : undefined;
  const rev = Math.max(link.card?.rev ?? 0, same?.rev ?? 0);
  const card = (same !== undefined && same.rev === rev ? same.card : undefined) ?? link.card?.face ?? was?.card;
  return {
    account: link.account,
    invite: encodeBase64url(link.invite),
    key: encodeBase64url(link.key),
    made: link.made,
    side: link.side,
    ...(card === undefined ? {} : { card }),
    rev,
    shown: Math.max(link.shown, same?.shown ?? 0),
    ...(same?.photoPut === undefined ? {} : { photoPut: same.photoPut }),
    ...(same?.photoRev === undefined ? {} : { photoRev: same.photoRev }),
    ...ofThePerson(was),
  };
}

/** What a contact's record says about the person rather than the link: it stays when they link again. */
export function ofThePerson(was: ContactBody | undefined): Pick<ContactBody, "label" | "asked" | "page" | "hidePhoto"> {
  return {
    label: was?.label ?? "friends",
    asked: was?.asked ?? { accepted: false, family: false, page: false },
    ...(was?.page === undefined ? {} : { page: was.page }),
    // whether the person hid theirs (rule 63)
    ...(was?.hidePhoto === undefined ? {} : { hidePhoto: was.hidePhoto }),
  };
}
