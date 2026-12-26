// Opening someone's invite link, and joining (the people spec, rules 19, 23, 28, 32, 50 and 51.1): the phone reads the link, looks at the
// invite at the backend (which changes nothing), opens the invite card with the contact key the link's secret derives, and checks the
// inviter's served line against the first id the link carries. Only when all of that passed does the app show a name. Join is always the
// person's own tap (rule 24): the device then makes the join proof bound to its own account and first id, seals its own card to the
// inviter at `rev` 1, redeems, checks the inviter's record again if the look is old, and keeps the link (./keep-link.ts). A refusal after a
// look that passed keeps nothing. While the person's Sylo can't be asked which pins it holds, the link is kept with no pin, and finished by
// itself later (./finish-join.ts). Your Sylo never looks, joins or redeems (rule 31).
//
// After joining, the redeemer's device reads its own redemptions at most once an hour for 30 days (rule 52, `checkRedemptions`): an invite
// its inviter answered "Not them" removes the inviter here as a removal does, and tells the person the invite is no longer valid.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { InviteLinkError } from "@sylo/protocol/invite-link";
import { readInviteLink } from "@sylo/protocol/invite-link";
import { appLog } from "../diagnostics/app-log.ts";
import { cardOf, faceOf, readMyCard } from "./cards.ts";
import { contactOf, contactView, NOT_THEM_MS, type PeopleContact, readContacts } from "./contact-store.ts";
import { OLD_LINK } from "./furthest-pins.ts";
import { isOldLink, joinLater, type KeptLink, keepLink } from "./keep-link.ts";
import {
  type Done,
  type HeldPins,
  isCheckRefusal,
  isStopping,
  type LinksContext,
  type LinksDevice,
  phoneDevice,
  type Refusal,
  refused,
} from "./link-context.ts";
import type { CardFace, MyCardBody } from "./link-records.ts";
import type { ServedPerson } from "./links-backend.ts";
import { type Notice, removeHere } from "./removal.ts";
import { firstIdOrSetUp, type SetUpProblem } from "./set-up.ts";

/** How old a look may be when the redemption is answered before the inviter's record is read and checked again (rule 51.1): 10 minutes. */
export const LOOK_FRESH_MS = 600_000;
/** How often the redeemer reads its redemptions at most (rule 52): an hour. */
export const REDEMPTIONS_EVERY_MS = 3_600_000;

/** The backend's refusals of a look or a redemption that say something of the person's own state alone (rule 19); every other is `no_longer_valid`. */
type OwnState = "restricted" | "terms_required" | "too_many_contacts" | "rate_limited" | "line_required";

/** What opening a link came to: a link that isn't one, a reason not to show anyone, or someone to join. */
export type LinkLook =
  | { readonly state: InviteLinkError }
  | {
      readonly state: "use_phone" | "own_invite" | "no_longer_valid" | "unchecked" | "try_later" | "offline" | "signed_out" | "no_device" | OwnState;
    }
  | {
      readonly state: "ready";
      readonly name: string;
      readonly creature: string;
      readonly birthday?: string;
      readonly expires: number;
      /** The person is already linked with them: joining links them again (rule 51.3). */
      readonly already: boolean;
      /** This account used the invite already (a retry that didn't finish here). */
      readonly used?: number;
      readonly look: Look;
    };

/** What a look holds for joining: kept by the screen between the look and Join, and never shown. */
export interface Look {
  readonly invite: Uint8Array;
  readonly secret: Uint8Array;
  readonly inviter: Uint8Array;
  readonly first: Uint8Array;
  readonly lookupKey: Uint8Array;
  readonly key: Uint8Array;
  readonly card: CardFace;
  readonly person: ServedPerson;
  readonly at: number;
}

/** What Join came to. */
export type Joined =
  | {
      readonly state: "joined";
      readonly contact: PeopleContact;
      /** Its pin is signed once the person's Sylo can be asked, by itself: nothing is left for the person to do. */
      readonly waits?: true;
    }
  | {
      readonly state:
        | "use_phone"
        | "no_card"
        | "no_longer_valid"
        | "unchecked"
        | "try_later"
        | "stopping"
        | "offline"
        | "signed_out"
        | "no_device"
        | SetUpProblem
        | "own_invite"
        | OwnState;
    };

const OWN_STATE: ReadonlySet<string> = new Set(["restricted", "terms_required", "too_many_contacts", "rate_limited", "line_required"]);

function refusalState(answer: {
  readonly reason: string;
  readonly code?: string;
}): "no_longer_valid" | "offline" | "signed_out" | "no_device" | "own_invite" | OwnState {
  if (answer.reason === "refused") {
    const code = answer.code ?? "";
    if (OWN_STATE.has(code)) {
      return code as OwnState;
    }
    return code === "own_account" ? "own_invite" : "no_longer_valid";
  }
  return answer.reason === "signed_out" || answer.reason === "no_device" ? answer.reason : "offline";
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

/** `unchecked` for a check that says the inviter isn't who the link names; `try_later` for one that may pass later (rule 51.1). */
function failedCheck(step: string, code: string): "unchecked" | "try_later" {
  const state = isCheckRefusal(code) ? "unchecked" : "try_later";
  appLog.record("people.links", { outcome: state, step, code });
  return state;
}

/**
 * Opens the invite card and checks the inviter's line against the link's first id; the card's words, or why not. A record served with no
 * card yet is a wait: no pin could be signed on it.
 */
function checked(device: LinksDevice, look: Omit<Look, "card" | "at">, box: Uint8Array): CardFace | "unchecked" | "try_later" {
  const card = device.openCard({ key: look.key, box, from: look.inviter, to: new Uint8Array(32), invite: look.invite, rev: 0 });
  if (!card.ok) {
    return failedCheck("invite_card", card.code);
  }
  if (look.person.card === undefined) {
    return failedCheck("line", "no_card");
  }
  const person = device.checkPerson({ contact: look.inviter, line: look.person.line, card: look.person.card, firstId: look.first });
  return person.ok ? faceOf(card.card) : failedCheck("line", person.code);
}

/** Reads `url` as an invite link of this build's host and looks at the invite (rules 23 and 50). Shows no name unless every check passed. */
export async function openLink(ctx: LinksContext, url: string): Promise<LinkLook> {
  if (ctx.linkHost === undefined) {
    return { state: "not_an_invite_link" };
  }
  const link = readInviteLink(url.trim(), ctx.linkHost);
  if (!link.ok) {
    return { state: link.code };
  }
  if (ctx.place !== "phone") {
    return { state: "use_phone" };
  }
  const device = await ctx.device();
  if (device === undefined) {
    return { state: "no_device" };
  }
  if (same(link.inviter, device.account())) {
    return { state: "own_invite" };
  }
  const parts = { secret: link.secret, inviter: link.inviter, invite: link.invite };
  const keys = device.inviteKeys(parts);
  const contact = keys.ok ? device.contactKey(parts) : keys;
  if (!keys.ok || !contact.ok) {
    return { state: "unchecked" };
  }
  const peeked = await ctx.routes.peek(encodeBase64url(link.invite), keys.lookupKey);
  if (!peeked.ok) {
    return { state: refusalState(peeked) };
  }
  if (peeked.value.inviter !== encodeBase64url(link.inviter)) {
    // a backend that names another inviter than the link: no name is shown
    return { state: "unchecked" };
  }
  const look = {
    invite: link.invite,
    secret: link.secret,
    inviter: link.inviter,
    first: link.first,
    lookupKey: keys.lookupKey,
    key: contact.key,
    person: peeked.value.person,
  };
  const card = checked(device, look, peeked.value.card);
  if (typeof card === "string") {
    return { state: card };
  }
  const contacts = await readContacts(device, ctx);
  const already = contacts.ok && contactOf(contacts.value, encodeBase64url(link.inviter)) !== undefined;
  return {
    state: "ready",
    name: card.name,
    creature: card.creature,
    ...(card.birthday === undefined ? {} : { birthday: card.birthday }),
    expires: peeked.value.expires,
    already,
    ...(peeked.value.used === undefined ? {} : { used: peeked.value.used }),
    look: { ...look, card, at: ctx.now() },
  };
}

/**
 * Joins the invite a look passed (rule 51.1): the person's own tap. Needs the person's card (`no_card`: the screen asks for it first) and
 * the account's line. A refusal keeps nothing; a redemption whose inviter's record then fails its check is removed on this side, silently.
 */
export async function join(ctx: LinksContext, look: Look): Promise<Joined> {
  const device = await phoneDevice(ctx);
  if (refused(device)) {
    return { state: device.code === "use_phone" ? "use_phone" : "no_device" };
  }
  const ready = await readyToJoin(ctx, device, look);
  if ("state" in ready) {
    return ready;
  }
  const inviter = encodeBase64url(look.inviter);
  const held = await ctx.heldPins();
  if (await isOldLink(ctx, device, { account: inviter, firstId: look.first, asked: look.at }, held)) {
    // refused before anything is sent, or the inviter's side would show a link that this side never keeps
    return { state: "no_longer_valid" };
  }
  const redeemed = await redeem(ctx, device, look, ready);
  if ("state" in redeemed) {
    return redeemed;
  }
  // from here a failure that may pass later keeps nothing and leaves the row: the person opens the link again and the redemption, a
  // retry the backend answers as the first time for 30 days, finishes here. Only a check that says the inviter isn't who the link names
  // takes this side's row away, silently, so nothing is half linked here; but not the row of a contact the person has already
  const kept = await keepJoined(ctx, device, look, { made: redeemed.used, shown: ready.card.rev, held });
  if (kept.ok) {
    const waits = kept.waits === true ? { waits: true as const } : {};
    return { state: "joined", contact: contactView({ id: kept.id, version: 1, body: kept.body }), ...waits };
  }
  return { state: await notKept(ctx, device, inviter, kept.code, held) };
}

/** Redeems the invite with the join proof and the person's card sealed to the inviter; when it was used, or why it wasn't. */
async function redeem(
  ctx: LinksContext,
  device: LinksDevice,
  look: Look,
  ready: { readonly card: MyCardBody; readonly first: Uint8Array },
): Promise<{ readonly used: number } | Exclude<Joined, { readonly state: "joined" }>> {
  const me = device.account();
  const proof = device.acceptProof({ secret: look.secret, inviter: look.inviter, invite: look.invite, redeemer: me, first: ready.first });
  const sealed = device.sealCard({ key: look.key, invite: look.invite, card: cardOf(ready.card, me, look.inviter, 1, ctx.now()) });
  if (!proof.ok || !sealed.ok) {
    appLog.record("people.links", { outcome: "failed", step: "join", code: proof.ok ? (sealed as Refusal).code : proof.code });
    return { state: "unchecked" };
  }
  const redeemed = await ctx.routes.redeem(encodeBase64url(look.invite), {
    lookupKey: look.lookupKey,
    proof: proof.proof,
    first: ready.first,
    card: sealed.box,
  });
  return redeemed.ok ? { used: redeemed.value.used } : { state: refusalState(redeemed) };
}

/** Keeps the link of an invite just redeemed: with its pin, or while the Sylo's list can't be read without one, which is signed later by itself (./finish-join.ts). */
async function keepJoined(
  ctx: LinksContext,
  device: LinksDevice,
  look: Look,
  { made, shown, held }: { readonly made: number; readonly shown: number; readonly held: HeldPins | undefined },
): Promise<Done<KeptLink>> {
  const person = await freshPerson(ctx, device, look);
  if (typeof person === "string") {
    return { ok: false, code: person === "unchecked" ? "contact_mismatch" : "try_later" };
  }
  const link = {
    account: encodeBase64url(look.inviter),
    invite: look.invite,
    key: look.key,
    made,
    asked: look.at,
    side: "redeemer" as const,
    card: { face: look.card, rev: 0 },
    shown,
    firstId: look.first,
    person,
  };
  return held === undefined ? joinLater(ctx, device, link) : keepLink(ctx, device, link, held);
}

/** Why a link that was redeemed isn't kept, with this side's row gone where the inviter isn't who the link names and the person has no contact there. */
async function notKept(
  ctx: LinksContext,
  device: LinksDevice,
  inviter: string,
  code: string,
  held: HeldPins | undefined,
): Promise<"no_longer_valid" | "unchecked" | "try_later"> {
  if (code === OLD_LINK) {
    return "no_longer_valid";
  }
  if (!isCheckRefusal(code)) {
    return "try_later";
  }
  const contacts = await readContacts(device, ctx);
  if (contacts.ok && contactOf(contacts.value, inviter) === undefined && held?.has(inviter) !== true) {
    await ctx.routes.deleteContact(inviter);
  }
  return "unchecked";
}

/** What joining needs before anything is sent: the person's card and the account's first id, and the inviter not on the blocked list. */
async function readyToJoin(ctx: LinksContext, device: LinksDevice, look: Look): Promise<{ readonly card: MyCardBody; readonly first: Uint8Array } | Joined> {
  if (await isStopping(ctx, device.account())) {
    return { state: "stopping" };
  }
  const mine = await readMyCard(device, ctx);
  if (!mine.ok) {
    return { state: "offline" };
  }
  if (mine.kept === undefined) {
    return { state: "no_card" };
  }
  const ready = await firstIdOrSetUp(ctx, device.account());
  if ("problem" in ready) {
    return { state: ready.problem };
  }
  const { first } = ready;
  const blocks = await ctx.blocks.listBlocks();
  if (!blocks.ok) {
    return { state: refusalState(blocks) };
  }
  const inviter = encodeBase64url(look.inviter);
  // no device links to an account the person blocked (rule 51); the backend would refuse the same
  return blocks.value.some((block) => block.account === inviter) ? { state: "no_longer_valid" } : { card: mine.kept.body, first };
}

/** The inviter's record to pin: the look's, or read and checked again when the look is more than 10 minutes old; why not where that fails. */
async function freshPerson(ctx: LinksContext, device: LinksDevice, look: Look): Promise<ServedPerson | "unchecked" | "try_later"> {
  if (ctx.now() - look.at <= LOOK_FRESH_MS) {
    return look.person;
  }
  const read = await ctx.person(look.inviter);
  if (!read.ok) {
    return failedCheck("reread", "network");
  }
  const again = device.checkPerson({ contact: look.inviter, line: read.line, card: read.card, firstId: look.first });
  return again.ok ? { line: read.line, card: read.card, talk: read.talk } : failedCheck("reread", again.code);
}

function redemptionsKey(me: string): string {
  return `sylo.people.redemptions.${me}`;
}

/**
 * Reads the person's own redemptions (rule 52), at most once an hour and only while a link this device joined is under 30 days old (or
 * `force`, for a row gone, rule 60): an invite its inviter answered "Not them" removes that inviter here, and the person is told the invite
 * is no longer valid. A phone's only, as joining is.
 */
export async function checkRedemptions(ctx: LinksContext, force = false): Promise<readonly Notice[]> {
  if (ctx.place !== "phone") {
    return [];
  }
  const device = await ctx.device();
  if (device === undefined) {
    return [];
  }
  const me = encodeBase64url(device.account());
  const now = ctx.now();
  const last = Number((await ctx.store.get(redemptionsKey(me))) ?? "0") || 0;
  if (!force && now >= last && now - last < REDEMPTIONS_EVERY_MS) {
    return [];
  }
  const contacts = await readContacts(device, ctx);
  if (!contacts.ok) {
    return [];
  }
  const joined = contacts.value.filter((each) => each.body.side === "redeemer" && now - each.body.made <= NOT_THEM_MS);
  if (joined.length === 0) {
    return [];
  }
  const listed = await ctx.routes.listRedemptions();
  if (!listed.ok) {
    return [];
  }
  await ctx.store.set(redemptionsKey(me), String(now));
  const notices: Notice[] = [];
  for (const redemption of listed.value) {
    const contact = joined.find((each) => each.body.invite === redemption.id && each.body.account === redemption.inviter);
    if (redemption.undone === undefined || contact === undefined) {
      continue;
    }
    // the backend deleted both rows: only this side's records and its Sylo's list are left to change
    await removeHere(ctx, [contact]);
    notices.push({ kind: "no_longer_valid", ...(contact.body.card === undefined ? {} : { name: contact.body.card.name }), at: now });
  }
  return notices;
}
