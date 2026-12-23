// The person's own invites (the people spec, rules 16 to 18, 22, 24 and 54 to 56): made on a phone, once the person has a card and the
// account a line, and shared only through the phone's own share sheet, so the link's fragment never passes Sylo's edge or the model. The
// device draws the invite's id and secret, derives the lookup and the contact key bound to the inviter, seals its card as the invite card
// under that key, keeps the secret in an `invite` record so each of its full devices can complete the link, and only then posts the
// invite. The link carries the inviter's first id, the id of its line statement 0 as this device remembers it (rule 22). Your Sylo never
// makes, shares or cancels one (rule 31).

import { INVITE_LIMITS } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { writeInviteLink } from "@sylo/protocol/invite-link";
import { appLog } from "../diagnostics/app-log.ts";
import { cardOf, readMyCard } from "./cards.ts";
import { isStopping, type LinksContext, type LinksDevice, phoneDevice, refused } from "./link-context.ts";
import { changeRecords, INVITE_KIND, type InviteBody } from "./link-records.ts";
import type { ListedInvite } from "./links-backend.ts";
import { finishSetUp, firstIdOrSetUp, type SetUpProblem } from "./set-up.ts";

/** An invite made: its link, to hand to the share sheet and nowhere else, its id and when it runs out. */
export interface MadeInvite {
  readonly url: string;
  readonly id: string;
  readonly expires: number;
}

/** An open invite as the People list shows it (rule 16: neither used, cancelled nor past `expires`). */
export interface OpenInvite {
  readonly id: string;
  readonly made: number;
  readonly expires: number;
}

/**
 * Why an invite wasn't made: `use_phone` off a phone; `no_card` before the person made their card; `line_required` or
 * another `SetUpProblem` while the account's line can't be made (./set-up.ts); the backend's refusal (`too_many_invites`, `rate_limited`, `restricted`, `terms_required`,
 * `too_many_contacts`, `line_required`); `network`; `signed_out`; `no_device`; the core's code.
 */
export type InviteRefused = { readonly ok: false; readonly code: string };

export async function makeInvite(ctx: LinksContext): Promise<({ readonly ok: true } & MadeInvite) | InviteRefused> {
  const device = await phoneDevice(ctx);
  if (refused(device)) {
    return device;
  }
  if (await isStopping(ctx, device.account())) {
    return { ok: false, code: "stopping" };
  }
  const drawn = await drawInvite(ctx, device);
  if (!drawn.ok) {
    return drawn;
  }
  const { id, body } = drawn;
  // the secret is kept before the backend holds the invite: a redemption can then never come that no device of the person's can check
  const kept = await changeRecords(device, ctx.records, [{ op: "put", kind: INVITE_KIND, id, version: 0, body }]);
  if (!kept.ok) {
    return kept;
  }
  const posted = await ctx.routes.postInvite({ id: drawn.invite, lookup: drawn.lookup, card: drawn.box });
  if (!posted.ok) {
    // no link was shared: the invite is taken back wherever it may have landed, and its record goes
    const code = posted.reason === "refused" ? posted.code : posted.reason;
    await ctx.routes.cancelInvite(id);
    await changeRecords(device, ctx.records, [{ op: "delete", kind: INVITE_KIND, id, version: 1 }]);
    appLog.record("people.links", { outcome: "refused", step: "invite", code });
    return { ok: false, code };
  }
  const { made, expires } = posted.value;
  await changeRecords(device, ctx.records, [{ op: "put", kind: INVITE_KIND, id, version: 1, body: { ...body, made, expires } }]);
  return { ok: true, url: drawn.url, id, expires };
}

/** A new invite drawn on this device: its id and secret, its lookup, its invite card sealed, its link and its record's body. Nothing is sent. */
async function drawInvite(
  ctx: LinksContext,
  device: LinksDevice,
): Promise<
  | {
      readonly ok: true;
      readonly id: string;
      readonly invite: Uint8Array;
      readonly lookup: Uint8Array;
      readonly box: Uint8Array;
      readonly url: string;
      readonly body: InviteBody;
    }
  | InviteRefused
> {
  if (ctx.linkHost === undefined) {
    return { ok: false, code: "no_link_host" };
  }
  const mine = await readMyCard(device, ctx);
  const card = mine.ok ? mine.kept?.body : undefined;
  if (card === undefined) {
    return mine.ok ? { ok: false, code: "no_card" } : mine;
  }
  const inviter = device.account();
  const ready = await firstIdOrSetUp(ctx, inviter);
  if ("problem" in ready) {
    return { ok: false, code: refusalOf(ready.problem) };
  }
  const { first } = ready;
  const published = await publishedOrSetUp(ctx, inviter, ready);
  if (published !== undefined) {
    return published;
  }
  const invite = ctx.random(16);
  const secret = ctx.random(32);
  const parts = { secret, inviter, invite };
  const keys = device.inviteKeys(parts);
  const contact = device.contactKey(parts);
  const sealed = contact.ok ? device.sealCard({ key: contact.key, invite, card: cardOf(card, inviter, undefined, 0, ctx.now()) }) : contact;
  const link = writeInviteLink(ctx.linkHost, invite, secret, inviter, first);
  if (!keys.ok || !sealed.ok || !link.ok) {
    return [keys, sealed, link].find((each): each is InviteRefused => !each.ok) ?? { ok: false, code: "malformed_invite" };
  }
  const now = ctx.now();
  const body: InviteBody = { secret: encodeBase64url(secret), made: now, expires: now + INVITE_LIMITS.lifeMs };
  return { ok: true, id: encodeBase64url(invite), invite, lookup: keys.lookup, box: sealed.box, url: link.url, body };
}

/** A set-up's problem as an invite's refusal: an invite says `network` where a join says `offline`. */
function refusalOf(problem: SetUpProblem): string {
  return problem === "offline" ? "network" : problem;
}

/**
 * Rule 17: an invite is made only once the backend holds the person's line and card, which the redeemer checks before any name is
 * shown: `line_required` or `card_required` until then (the start-up look publishes them), or why the record couldn't be read.
 */
async function publishedRecord(ctx: LinksContext, account: Uint8Array): Promise<InviteRefused | undefined> {
  const own = await ctx.person(account);
  if (!own.ok) {
    return { ok: false, code: own.code };
  }
  if (own.line.length === 0) {
    return { ok: false, code: "line_required" };
  }
  return own.card === undefined ? { ok: false, code: "card_required" } : undefined;
}

/** The same, with the set-up run where the backend lacks the line or the card, unless it just ran (`ready`): what stopped it, if anything did. */
async function publishedOrSetUp(
  ctx: LinksContext,
  account: Uint8Array,
  ready: { readonly ran: boolean; readonly left?: SetUpProblem },
): Promise<InviteRefused | undefined> {
  const missing = await publishedRecord(ctx, account);
  if (missing?.code !== "line_required" && missing?.code !== "card_required") {
    return missing;
  }
  const left = ready.ran ? ready.left : await finishSetUp(ctx);
  if (left === undefined) {
    return publishedRecord(ctx, account);
  }
  return left === "line_required" ? missing : { ok: false, code: refusalOf(left) };
}

/** Whether `invite` is open (rule 16): neither used, cancelled nor past `expires`. */
export function isOpen(invite: ListedInvite, now: number): boolean {
  return invite.used === undefined && invite.cancelled === undefined && now <= invite.expires;
}

/** The person's open invites, newest first. */
export async function openInvites(ctx: LinksContext): Promise<{ readonly ok: true; readonly invites: readonly OpenInvite[] } | InviteRefused> {
  const listed = await ctx.routes.listInvites();
  if (!listed.ok) {
    return { ok: false, code: listed.reason === "refused" ? listed.code : listed.reason };
  }
  const now = ctx.now();
  return { ok: true, invites: listed.value.filter((each) => isOpen(each, now)).map((each) => ({ id: each.id, made: each.made, expires: each.expires })) };
}

/**
 * Cancels an invite of the person's (rule 18): never refused for standing or terms, and answered alike for an id that isn't theirs, or
 * one used meanwhile (which then completes as any other). Its record goes at the next completion pass, once the backend lists it
 * cancelled (./complete.ts). On a phone or the desktop app; a web device changes nothing (rule 51).
 */
export async function cancelInvite(ctx: LinksContext, id: string): Promise<{ readonly ok: true } | InviteRefused> {
  if (ctx.place === "web") {
    return { ok: false, code: "read_only" };
  }
  if (decodeBase64url(id)?.length !== 16) {
    return { ok: false, code: "malformed_invite" };
  }
  const cancelled = await ctx.routes.cancelInvite(id);
  if (!cancelled.ok) {
    return { ok: false, code: cancelled.reason === "refused" ? cancelled.code : cancelled.reason };
  }
  return { ok: true };
}
