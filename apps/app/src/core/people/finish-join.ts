// Finishing the links the person joined while their Sylo's list couldn't be read (the people spec, rule 51.1). No pin is signed that wasn't held against the
// one the Sylo holds: a backend can serve a contact's record and line from before they locked a phone out to a device that has met neither
// (./furthest-pins.ts). So such a link is kept with no pin (./keep-link.ts `joinLater`), and the phone the person joined it on signs it here once it reads
// the list, with nothing asked of them.
//
// What signing takes is in that phone's own storage alone (./joined-links.ts), never in the person's records: any device of theirs writes those, one they
// have locked out since among them, and a phone that signed from what one wrote would vouch under their new identity for whomever it chose (rule 35, step 6;
// crypto objects spec, rule 349). A `joining` that a record holds is never read.
//
// One that is refused then ends alone: what the person had of that contact before stays, and they are told the invite is no longer valid. One whose record
// went or names another link since (a removal, a block, a link made later) is let go of silently.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { contactOf, readContactRecords } from "./contact-store.ts";
import { OLD_LINK } from "./furthest-pins.ts";
import type { JoinedLink } from "./joined-links.ts";
import { GONE, keepLink, type LinkToKeep, ofThePerson } from "./keep-link.ts";
import { type Done, type HeldPins, isCheckRefusal, isStopping, type LinksContext, type LinksDevice } from "./link-context.ts";
import { CONTACT_KIND, type ContactBody, changeRecords, type Kept } from "./link-records.ts";
import { mayRead, noteWait } from "./person-reads.ts";
import { type Notice, removeHere } from "./removal.ts";

/** What a pass over the joined links did: what the person is told, and what one that isn't finished waits for: the person's Sylo, or the contact's record. */
export interface Finished {
  readonly notices: readonly Notice[];
  readonly waits?: "sylo" | "person";
}

/** A link that waits, and the `contact` record that names it. */
interface Joining {
  readonly link: JoinedLink;
  readonly contact: Kept<ContactBody>;
}

type Outcome = "linked" | "refused" | "removed" | "gone" | "wait";

/** Signs, keeps and hands over the pin of each link this phone joined without one; a phone's alone, and nothing while a stop of all sharing is under way. */
export async function finishJoins(ctx: LinksContext): Promise<Finished> {
  const device = ctx.place === "phone" ? await ctx.device() : undefined;
  if (device === undefined || (await isStopping(ctx, device.account()))) {
    return { notices: [] };
  }
  const me = encodeBase64url(device.account());
  const links = await ctx.joined.of(me).catch(() => undefined);
  if (links === undefined) {
    return { notices: [], waits: "person" };
  }
  if (links.length === 0) {
    return { notices: [] };
  }
  const [contacts, going] = [await readContactRecords(device, ctx), await ctx.outbox.going(CONTACT_KIND)];
  if (!contacts.ok) {
    return { notices: [], waits: "person" };
  }
  const todo: Joining[] = [];
  for (const link of links) {
    const contact = contacts.value.find((each) => each.body.account === link.account && each.body.invite === link.invite);
    if (contact === undefined || going === "all" || going.has(contact.id)) {
      // removed, here or on another device, blocked, or a link made later took its place: this one is no more
      appLog.record("people.links", { outcome: "gone", step: "finish" });
      await letGo(ctx, me, link);
    } else {
      todo.push({ link, contact });
    }
  }
  if (todo.length === 0) {
    return { notices: [] };
  }
  const [held, blocks] = [await ctx.heldPins(), await ctx.blocks.listBlocks()];
  if (held === undefined || !blocks.ok) {
    return { notices: [], waits: "sylo" };
  }
  return finishAll(ctx, device, todo, { held, blocked: new Set(blocks.value.map((block) => block.account)) });
}

async function finishAll(
  ctx: LinksContext,
  device: LinksDevice,
  todo: readonly Joining[],
  { held, blocked }: { readonly held: HeldPins; readonly blocked: ReadonlySet<string> },
): Promise<Finished> {
  const me = encodeBase64url(device.account());
  const notices: Notice[] = [];
  let isWaiting = false;
  for (const joining of todo) {
    const outcome = blocked.has(joining.link.account) ? await dropBlocked(ctx, joining) : await finishOne(ctx, device, joining, held);
    appLog.record("people.links", { outcome, step: "finish" });
    if (outcome === "wait") {
      isWaiting = true;
      continue;
    }
    await letGo(ctx, me, joining.link);
    if (outcome === "refused") {
      notices.push({ kind: "no_longer_valid", name: joining.link.card.name, at: ctx.now() });
    }
  }
  return isWaiting ? { notices, waits: "person" } : { notices };
}

/** This phone's own part of a link that ended, one way or another; one that can't be let go of now is let go of at the next pass. */
async function letGo(ctx: LinksContext, me: string, link: JoinedLink): Promise<void> {
  await ctx.joined.drop(me, link.account, link.made).catch(() => undefined);
}

/** No device links to, or pins, an account the person blocked (rule 51): it goes silently, as a removal does. */
async function dropBlocked(ctx: LinksContext, { contact }: Joining): Promise<Outcome> {
  const deleted = await ctx.routes.deleteContact(contact.body.account);
  if (!deleted.ok) {
    return "wait";
  }
  await removeHere(ctx, [contact]);
  return "removed";
}

async function finishOne(ctx: LinksContext, device: LinksDevice, joining: Joining, held: HeldPins): Promise<Outcome> {
  const { account } = joining.link;
  if (!(await mayRead(ctx, device.account(), account))) {
    return "wait";
  }
  const kept = await signed(ctx, device, joining, held);
  if (kept.ok) {
    return "linked";
  }
  if (kept.code === GONE) {
    return "gone";
  }
  if (kept.code === OLD_LINK || isCheckRefusal(kept.code)) {
    return (await refuse(ctx, device, joining, held)) ? "refused" : "wait";
  }
  await noteWait(ctx, device.account(), account);
  return "wait";
}

/** The inviter's record read and checked against the link's first id, as when the person joined, and the link kept with its pin. */
async function signed(ctx: LinksContext, device: LinksDevice, { link: joined, contact: named }: Joining, held: HeldPins): Promise<Done<object>> {
  const [contact, invite, key, firstId] = [joined.account, joined.invite, joined.key, joined.first].map(decodeBase64url);
  if (contact === undefined || invite === undefined || key === undefined || firstId === undefined) {
    return { ok: false, code: "malformed_invite" };
  }
  const person = await ctx.person(contact);
  if (!person.ok) {
    return { ok: false, code: "network" };
  }
  const checked = device.checkPerson({ contact, line: person.line, card: person.card, firstId });
  if (!checked.ok) {
    return checked;
  }
  const { made, asked, shown, card } = joined;
  const link: LinkToKeep = { account: joined.account, invite, key, made, asked, side: "redeemer", card: { face: card, rev: 0 }, shown, person, firstId };
  // the record as this pass read it: one that went or changed links meanwhile isn't brought back
  return keepLink(ctx, device, link, held, { id: named.id, version: named.version, invite: joined.invite });
}

/**
 * Lets go of a link that isn't to be, and of it alone: the record as it stood before the person joined it comes back, with what they changed of the person
 * since (a label, a page); a contact they hadn't before goes, with this side's row unless they know them otherwise. False when the records can't be changed now.
 */
async function refuse(ctx: LinksContext, device: LinksDevice, { link, contact }: Joining, held: HeldPins): Promise<boolean> {
  const { id, version } = contact;
  const { before } = link;
  if (before !== undefined) {
    const body: ContactBody = { ...before, ...ofThePerson(contact.body) };
    return (await changeRecords(device, ctx.records, [{ op: "put", kind: CONTACT_KIND, id, version, body }])).ok;
  }
  const contacts = await readContactRecords(device, ctx);
  if (!contacts.ok) {
    return false;
  }
  const others = contacts.value.filter((each) => each.id !== id);
  const isKnown = held.has(link.account) || contactOf(others, link.account) !== undefined;
  if (!isKnown && !(await ctx.routes.deleteContact(link.account)).ok) {
    return false;
  }
  return (await changeRecords(device, ctx.records, [{ op: "delete", kind: CONTACT_KIND, id, version }])).ok;
}
