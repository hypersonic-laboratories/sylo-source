// The inviter's side of a link (the people spec, rules 29, 32 and 51.2): no notification tells it of a redemption in this version, so its
// phone reads its own invites when the app starts and every 30 s while the contacts list is on screen. For each invite newly used and not
// undone, it checks the join proof with the secret its `invite` record keeps, reads the redeemer's record and checks it against the first
// id the proof binds, and opens the redeemer's card where one came. Only then does it take the account and first id the backend handed
// it: it signs a pin, keeps the records, hands the pin to its Sylo and puts its own card to the redeemer at `rev` 1.
//
// When the proof, the line or a card that is there fails, it answers "Not them" itself, shows no name, and tells the person someone used the
// invite but it couldn't be checked; past "Not them"'s 30 days it removes the redeemer instead, silently. A redemption that names an
// account the person blocked is removed silently and never undone: an undo would tell the other side. A device that doesn't hold the
// invite's record yet waits for it; a card not there yet waits too, shown as "Someone". Your Sylo never completes a link (rule 31).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { claimCard, forgetUnclaimed, publishCard, syncCards } from "./cards.ts";
import { contactOf, NOT_THEM_MS, readContacts } from "./contact-store.ts";
import { keepLink, type LinkToKeep } from "./keep-link.ts";
import { isCheckRefusal, isStopping, type LinksContext, type LinksDevice } from "./link-context.ts";
import { type CardFace, type ContactBody, changeRecords, INVITE_KIND, type InviteBody, type Kept, parseInvite, readKind } from "./link-records.ts";
import type { ListedInvite } from "./links-backend.ts";
import { type Notice, removeHere } from "./removal.ts";

/** How often the inviter's phone reads its invites while the contacts list is on screen (rule 51.2). */
export const COMPLETE_EVERY_MS = 30_000;

/** What one pass did: the links kept, and what the person is told. */
export interface Completed {
  readonly linked: number;
  readonly notices: readonly Notice[];
}

const NOTHING: Completed = Object.freeze({ linked: 0, notices: [] });

/** How often one redeemer's record is read at most while its redemption waits: four times an hour. */
export const PERSON_READ_EVERY_MS = 900_000;

type Outcome = "linked" | "removed" | "unchecked" | "wait";

/** Reads the person's invites and completes each new redemption; a phone's alone, and nothing while a stop of all sharing is under way. */
export async function completeLinks(ctx: LinksContext): Promise<Completed> {
  if (ctx.place !== "phone") {
    return NOTHING;
  }
  const device = await ctx.device();
  if (device === undefined || (await isStopping(ctx, device.account()))) {
    return NOTHING;
  }
  const [listed, records] = await Promise.all([ctx.routes.listInvites(), readKind(device, ctx.records, INVITE_KIND, parseInvite)]);
  if (!listed.ok || !records.ok) {
    return NOTHING;
  }
  await prune(ctx, listed.value, records.value);
  const byId = new Map(records.value.map((record) => [record.id, record]));
  const open = (invite: ListedInvite): boolean => invite.used !== undefined && invite.usedBy !== undefined && byId.get(invite.id)?.body.done === undefined;
  // undone from another device of the person's: its secret goes
  for (const invite of listed.value.filter((each) => open(each) && each.undone !== undefined && byId.has(each.id))) {
    await markDone(ctx, device, invite, byId.get(invite.id), "removed");
  }
  // oldest first, so that of two links with the same person the one made last is the one both sides keep
  const todo = listed.value.filter((each) => open(each) && each.undone === undefined).sort((a, b) => (a.used ?? 0) - (b.used ?? 0));
  if (todo.length === 0) {
    return NOTHING;
  }
  const blocks = await ctx.blocks.listBlocks();
  if (!blocks.ok) {
    // nothing is linked on a guess about whom the person blocked
    return NOTHING;
  }
  const blocked = new Set(blocks.value.map((block) => block.account));
  // the boxes the redeemers' redemptions stored for this account, read before their records exist here
  await syncCards(ctx);
  return passOver(ctx, device, todo, byId, blocked, newestOf(listed.value));
}

/** The newest redemption not undone of each redeemer: an older one of theirs is no link of its own (rule 51.3). */
function newestOf(listed: readonly ListedInvite[]): ReadonlyMap<string, number> {
  const newest = new Map<string, number>();
  for (const invite of listed) {
    if (invite.usedBy !== undefined && invite.used !== undefined && invite.undone === undefined && invite.used > (newest.get(invite.usedBy) ?? -1)) {
      newest.set(invite.usedBy, invite.used);
    }
  }
  return newest;
}

async function passOver(
  ctx: LinksContext,
  device: LinksDevice,
  todo: readonly ListedInvite[],
  byId: ReadonlyMap<string, Kept<InviteBody>>,
  blocked: ReadonlySet<string>,
  newest: ReadonlyMap<string, number>,
): Promise<Completed> {
  let linked = 0;
  const notices: Notice[] = [];
  for (const invite of todo) {
    const record = byId.get(invite.id);
    let outcome: Outcome;
    if ((invite.used ?? 0) < (newest.get(invite.usedBy ?? "") ?? 0)) {
      // the same person redeemed a newer invite: that one is the link, and this one's secret goes
      await markDone(ctx, device, invite, record, "linked");
      outcome = "removed";
    } else {
      outcome = await completeOne(ctx, device, invite, record, blocked);
    }
    if (outcome === "wait" && ctx.now() > (invite.used ?? 0) + NOT_THEM_MS) {
      // abandoned past "Not them"'s window: removed silently, and its secret goes
      outcome = await removeSilently(ctx, device, invite, record);
    }
    if (outcome === "wait" && record?.body.secret !== undefined) {
      // a wait once its record was read (or skipped for a read too soon): the next read waits its turn
      await noteWait(ctx, device.account(), invite.usedBy ?? "");
    }
    appLog.record("people.links", { outcome, step: "complete" });
    linked += outcome === "linked" ? 1 : 0;
    if (outcome === "unchecked") {
      notices.push({ kind: "unchecked", at: ctx.now() });
    }
  }
  return { linked, notices };
}

function readsKey(me: Uint8Array): string {
  return `sylo.people.reads.${encodeBase64url(me)}`;
}

async function readsOf(ctx: LinksContext, me: Uint8Array): Promise<Record<string, number>> {
  try {
    const value: unknown = JSON.parse((await ctx.store.get(readsKey(me))) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Whether a waiting redeemer's record may be read again now: at most once in `PERSON_READ_EVERY_MS`, across app starts. */
async function mayRead(ctx: LinksContext, me: Uint8Array, account: string): Promise<boolean> {
  const last = (await readsOf(ctx, me))[account];
  const now = ctx.now();
  return last === undefined || now < last || now - last >= PERSON_READ_EVERY_MS;
}

/** Notes that `account`'s redemption waits, so its record isn't read again for a while; notes older than a day go. */
async function noteWait(ctx: LinksContext, me: Uint8Array, account: string): Promise<void> {
  const now = ctx.now();
  const reads = await readsOf(ctx, me);
  const last = reads[account];
  if (last !== undefined && now >= last && now - last < PERSON_READ_EVERY_MS) {
    // a pass that didn't read keeps the time of the read before it
    return;
  }
  const kept = Object.fromEntries(Object.entries(reads).filter(([, at]) => now - at < 86_400_000));
  await ctx.store.set(readsKey(me), JSON.stringify({ ...kept, [account]: now }));
}

/** The `invite` records whose invite is cancelled, ran out unused, or the backend no longer keeps: deleted, so no record holds a secret for nothing. */
async function prune(ctx: LinksContext, listed: readonly ListedInvite[], records: readonly Kept<InviteBody>[]): Promise<void> {
  const now = ctx.now();
  const byId = new Map(listed.map((invite) => [invite.id, invite]));
  const stale = records.filter((record) => {
    const invite = byId.get(record.id);
    if (invite === undefined) {
      // made on a device whose post hasn't landed yet stays a while; one the backend let go (90 days) goes
      return now - record.body.made > 86_400_000;
    }
    return invite.cancelled !== undefined || (invite.used === undefined && now > invite.expires);
  });
  if (stale.length > 0) {
    await ctx.outbox.send(stale.map((record) => ({ to: "records", op: "delete", kind: INVITE_KIND, id: record.id, version: record.version })));
  }
}

async function completeOne(
  ctx: LinksContext,
  device: LinksDevice,
  invite: ListedInvite,
  record: Kept<InviteBody> | undefined,
  blocked: ReadonlySet<string>,
): Promise<Outcome> {
  if (blocked.has(invite.usedBy ?? "")) {
    // never pinned, never handed over, never undone (rule 51)
    return removeSilently(ctx, device, invite, record);
  }
  const secret = record?.body.secret === undefined ? undefined : decodeBase64url(record.body.secret);
  if (record === undefined || secret === undefined) {
    // the record hasn't reached this device yet: it waits (past "Not them"'s window, the redeemer is removed silently)
    return "wait";
  }
  const checked = await checkRedemption(ctx, device, invite, secret);
  if (checked === "wait") {
    return "wait";
  }
  if (checked === "fail") {
    return fail(ctx, device, invite, record);
  }
  const kept = await keepLink(ctx, device, { ...checked, side: "inviter", made: invite.used ?? 0, shown: 0 });
  if (!kept.ok) {
    return "wait";
  }
  await forgetUnclaimed(ctx, checked.account);
  if (kept.kept) {
    // nothing of this person's card is theirs yet: this gives them `rev` 1
    await publishCard(ctx, new Set([kept.id]));
  }
  await markDone(ctx, device, invite, record, "linked");
  return "linked";
}

/** What a redemption that passed its checks gives to keep: everything of `LinkToKeep` but the side, the time and the card the person shows. */
type Checked = Omit<LinkToKeep, "side" | "made" | "shown">;

/**
 * The redemption's checks, in order: the join proof against the kept secret, then the redeemer's served line against the proof's first id,
 * then the redeemer's card where one came. `fail` for any that fails; `wait` for what may pass later (an answer that didn't come, a line
 * not served that far yet).
 */
async function checkRedemption(ctx: LinksContext, device: LinksDevice, invite: ListedInvite, secret: Uint8Array): Promise<Checked | "fail" | "wait"> {
  const named = namedBy(invite);
  if (named === undefined) {
    return "fail";
  }
  const { id, account, first, proof } = named;
  const parts = { secret, inviter: device.account(), invite: id };
  const proven = device.checkAcceptProof({ ...parts, redeemer: account, first, proof });
  if (!proven.ok) {
    appLog.record("people.links", { outcome: "unchecked", step: "proof", code: proven.code });
    return "fail";
  }
  // only now are the account and first id the backend named taken (rule 32)
  if (!(await mayRead(ctx, device.account(), invite.usedBy ?? ""))) {
    return "wait";
  }
  const person = await ctx.person(account);
  if (!person.ok) {
    appLog.record("people.links", { outcome: "wait", step: "person", code: person.code });
    return "wait";
  }
  const line = device.checkPerson({ contact: account, line: person.line, card: person.card, firstId: first });
  if (!line.ok) {
    // a contact that rotated, or whose card isn't served yet, waits: only a line that isn't the one the proof names fails
    appLog.record("people.links", { outcome: isCheckRefusal(line.code) ? "unchecked" : "wait", step: "line", code: line.code });
    return isCheckRefusal(line.code) ? "fail" : "wait";
  }
  const key = device.contactKey(parts);
  if (!key.ok) {
    return "wait";
  }
  const card = await redeemerCard(ctx, device, invite, key.key);
  if (card === "fail" || card === "wait") {
    return card;
  }
  return {
    account: invite.usedBy ?? "",
    invite: id,
    key: key.key,
    ...(card === undefined ? {} : { card }),
    person: { line: person.line, card: person.card },
    firstId: first,
  };
}

/** What the redemption names, as bytes of their sizes; undefined where one isn't. */
function namedBy(
  invite: ListedInvite,
): { readonly id: Uint8Array; readonly account: Uint8Array; readonly first: Uint8Array; readonly proof: Uint8Array } | undefined {
  const id = decodeBase64url(invite.id);
  const account = decodeBase64url(invite.usedBy ?? "");
  const first = decodeBase64url(invite.first ?? "");
  const proof = decodeBase64url(invite.proof ?? "");
  return id === undefined || account?.length !== 32 || first?.length !== 32 || proof === undefined ? undefined : { id, account, first, proof };
}

/** The redeemer's card as its redemption stored it, opened under the new contact key; undefined when none came yet; `fail` when it doesn't open. */
async function redeemerCard(
  ctx: LinksContext,
  device: LinksDevice,
  invite: ListedInvite,
  key: Uint8Array,
): Promise<{ readonly face: CardFace; readonly rev: number } | undefined | "fail" | "wait"> {
  const base: ContactBody = {
    account: invite.usedBy ?? "",
    invite: invite.id,
    key: encodeBase64url(key),
    made: invite.used ?? 0,
    side: "inviter",
    label: "friends",
    rev: 0,
    shown: 0,
    asked: { accepted: false, family: false, page: false },
  };
  const card = await claimCard(ctx, device, base);
  if (!card.ok) {
    appLog.record("people.links", { outcome: isCheckRefusal(card.code) ? "unchecked" : "wait", step: "card", code: card.code });
    return isCheckRefusal(card.code) ? "fail" : "wait";
  }
  return card.body.card === undefined ? undefined : { face: card.body.card, rev: card.body.rev };
}

/** The redemption failed its checks: "Not them" within its 30 days, a silent removal after; the person is told, with no name. */
async function fail(ctx: LinksContext, device: LinksDevice, invite: ListedInvite, record: Kept<InviteBody> | undefined): Promise<Outcome> {
  if (ctx.now() > (invite.used ?? 0) + NOT_THEM_MS) {
    const removed = await removeSilently(ctx, device, invite, record);
    return removed === "removed" ? "unchecked" : removed;
  }
  const undone = await ctx.routes.undo(invite.id);
  if (undone.ok) {
    // both rows are gone at the backend, an earlier link's included: whatever this side kept of the redeemer goes too
    await removeKept(ctx, device, invite.usedBy ?? "");
    await markDone(ctx, device, invite, record, "removed");
    return "unchecked";
  }
  if (undone.reason === "refused" && undone.code === "invite_invalid") {
    // "Not them" closed meanwhile
    const removed = await removeSilently(ctx, device, invite, record);
    return removed === "removed" ? "unchecked" : removed;
  }
  // asked again next pass
  return "wait";
}

/** Whatever this side keeps of `account`: its records and its pin at the Sylo. */
async function removeKept(ctx: LinksContext, device: LinksDevice, account: string): Promise<void> {
  const contacts = await readContacts(device, ctx);
  const was = contacts.ok ? contactOf(contacts.value, account) : undefined;
  if (was !== undefined) {
    await removeHere(ctx, [was]);
  }
}

/** This side's row naming the redeemer deleted, and anything kept of them; the other side sees nothing (rule 58). */
async function removeSilently(ctx: LinksContext, device: LinksDevice, invite: ListedInvite, record: Kept<InviteBody> | undefined): Promise<Outcome> {
  const deleted = await ctx.routes.deleteContact(invite.usedBy ?? "");
  if (!deleted.ok) {
    return "wait";
  }
  await removeKept(ctx, device, invite.usedBy ?? "");
  await markDone(ctx, device, invite, record, "removed");
  return "removed";
}

/** The invite's record marked handled, its secret dropped: every device of the person's then leaves the redemption alone. */
async function markDone(
  ctx: LinksContext,
  device: LinksDevice,
  invite: ListedInvite,
  record: Kept<InviteBody> | undefined,
  done: "linked" | "removed",
): Promise<void> {
  const body: InviteBody = { made: record?.body.made ?? invite.made, expires: record?.body.expires ?? invite.expires, done };
  const written = await changeRecords(device, ctx.records, [{ op: "put", kind: INVITE_KIND, id: invite.id, version: record?.version ?? 0, body }]);
  if (!written.ok) {
    appLog.record("people.links", { outcome: "failed", step: "done", code: written.code });
  }
  if (done === "removed" && invite.usedBy !== undefined) {
    await forgetUnclaimed(ctx, invite.usedBy);
  }
}
