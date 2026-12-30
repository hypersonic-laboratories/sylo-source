// Stop all sharing (the people spec, rule 58): cancels every open invite and removes every contact as a removal does, and tells nobody. It
// keeps the person's blocks, their own card and their Mepedia pages; the people removed keep the card they last saw. It marks itself on
// this device as under way, with how far it got, and a device that stopped part way (no network, the app closed, the records asleep)
// goes on from there the next time the app starts or the Sylo connects, never running a finished backend part again. The mark, which
// holds up linking on this device, stays only while the backend's part or the person's own records wait. Every step is safe to take again: a cancel or a removal of something already gone is answered
// alike. A Sylo on the person's computer that is asleep gets its list changes when it next connects (./outbox.ts). A phone or the
// desktop app; a web device changes nothing (rule 51). Your Sylo never does it (rule 31).
import { appLog } from "../diagnostics/app-log.ts";
import type { PeopleAnswer, PeopleFailure } from "./backend.ts";
import { forgetUnclaimed } from "./cards.ts";
import { readContactRecords } from "./contact-store.ts";
import { isOpen } from "./invites.ts";
import { fullDevice, type LinksContext, type LinksDevice, refused, stopKey } from "./link-context.ts";
import { CONTACT_KIND, INVITE_KIND, type InviteBody, type Kept, parseInvite, readKind } from "./link-records.ts";
import type { ListedInvite } from "./links-backend.ts";
import type { OutboxEntry } from "./outbox.ts";
import { forgetPhoto } from "./photo-boxes.ts";
import { PIN_KIND } from "./pin-keeper.ts";
import { endingsOf } from "./removal.ts";

/** What a stop came to: how many invites it cancelled and contacts it removed, and, when it couldn't finish, why (it goes on next time). */
export type Stopped =
  | { readonly ok: true; readonly cancelled: number; readonly removed: number }
  | { readonly ok: false; readonly code: string; readonly cancelled: number; readonly removed: number };

/**
 * How far a stop got, kept on this device under its mark: `backend` while the backend's part runs (cancelling invites, deleting this
 * side's rows); `records` once that is done and what the person's own records owe waits in the outbox, with whether the `invite` records
 * were marked handled yet. The Sylo's list changes wait in the outbox without the mark: a computer asleep for days holds up nothing.
 */
type StopMark = { readonly phase: "backend" } | { readonly phase: "records"; readonly invites: boolean };

async function markOf(ctx: LinksContext, account: Uint8Array): Promise<StopMark | undefined> {
  const text = await ctx.store.get(stopKey(account)).catch(() => undefined);
  if (text === undefined) {
    return undefined;
  }
  try {
    const value = JSON.parse(text) as { phase?: unknown; invites?: unknown };
    return value.phase === "records" ? { phase: "records", invites: value.invites === true } : { phase: "backend" };
  } catch {
    return { phase: "backend" };
  }
}

async function mark(ctx: LinksContext, account: Uint8Array, value: StopMark): Promise<void> {
  await ctx.store.set(stopKey(account), JSON.stringify(value));
}

/**
 * Stops all sharing. A tap of the person's (`resume` false) always runs the backend's part from its start, so whoever was linked on
 * another phone since an earlier stop goes too; a resume the app makes by itself at a start or a connection skips a backend part that
 * finished, and only finishes what the records still owe.
 */
export async function stopAllSharing(ctx: LinksContext, options: { readonly resume?: boolean } = {}): Promise<Stopped> {
  const device = await fullDevice(ctx);
  if (refused(device)) {
    return partial(device.code, 0, 0);
  }
  const account = device.account();
  const was = await markOf(ctx, account);
  const skipBackend = options.resume === true && was?.phase === "records";
  let counts = { cancelled: 0, removed: 0 };
  let invitesHandled = skipBackend && was.invites;
  if (!skipBackend) {
    // the backend's part, from its start: every step of it is safe to take again
    await mark(ctx, account, { phase: "backend" });
    const done = await backendPart(ctx);
    if (done.removed > 0) {
      // the backend took removals, all or some: the account's own object asks it again (the chats spec, rule 25)
      ctx.fresh?.();
    }
    if (!done.ok) {
      return partial(done.code, done.cancelled, done.removed);
    }
    const owed = await owedAfter(ctx, device, done.rows);
    counts = { cancelled: done.cancelled, removed: Math.max(done.removed, owed.accounts) };
    invitesHandled = owed.invites;
    await mark(ctx, account, { phase: "records", invites: invitesHandled });
    await ctx.outbox.send(owed.entries);
  } else if (!invitesHandled) {
    // a finished backend part is never run again: only the `invite` records the last try couldn't read are marked now
    const invites = await readKind(device, ctx.records, INVITE_KIND, parseInvite);
    if (invites.ok) {
      await ctx.outbox.send(handled(invites.value));
      invitesHandled = true;
      await mark(ctx, account, { phase: "records", invites: true });
    }
  }
  await ctx.outbox.flush();
  const recordsWait = (await ctx.outbox.pending()).some((entry) => entry.to === "records");
  if (recordsWait || !invitesHandled) {
    // the person's records can't be reached yet: nothing is linked here until they are, and the next start or connection goes on from here
    return partial("waiting", counts.cancelled, counts.removed);
  }
  await ctx.store.delete(stopKey(account));
  return { ok: true, ...counts };
}

/** What the Sylo and the records owe once the backend's part is done, for the accounts its rows and the records name. */
async function owedAfter(
  ctx: LinksContext,
  device: LinksDevice,
  rows: readonly string[],
): Promise<{ readonly entries: OutboxEntry[]; readonly accounts: number; readonly invites: boolean }> {
  const [contacts, invites] = await Promise.all([readContactRecords(device, ctx), readKind(device, ctx.records, INVITE_KIND, parseInvite)]);
  const accounts = new Set([...rows, ...(contacts.ok ? contacts.value.map((each) => each.body.account) : [])]);
  for (const each of accounts) {
    await forgetUnclaimed(ctx, each);
    await forgetPhoto(ctx, each);
  }
  const entries: OutboxEntry[] = [
    ...[...accounts].map((each): OutboxEntry => ({ to: "sylo", list: "contacts", op: "remove", account: each })),
    // each record as seen, so nothing newer is taken; a whole kind only where the records couldn't be listed
    ...(contacts.ok ? endingsOf(contacts.value).filter((each) => each.to === "records") : cleared()),
    ...(invites.ok ? handled(invites.value) : []),
  ];
  return { entries, accounts: accounts.size, invites: invites.ok };
}

/** Every contact record and pin, whatever is there when the records can be reached: for records that couldn't be listed now. */
function cleared(): OutboxEntry[] {
  return [
    { to: "records", op: "clear", kind: CONTACT_KIND, id: "*" },
    { to: "records", op: "clear", kind: PIN_KIND, id: "*" },
  ];
}

/** A redemption not completed yet is never completed after this: each `invite` record not handled is marked so, at the version seen. */
function handled(invites: readonly Kept<InviteBody>[]): OutboxEntry[] {
  return invites
    .filter((record) => record.body.done === undefined)
    .map(
      (record): OutboxEntry => ({
        to: "records",
        op: "put",
        kind: INVITE_KIND,
        id: record.id,
        version: record.version,
        body: { made: record.body.made, expires: record.body.expires, done: "removed" },
      }),
    );
}

function partial(code: string, cancelled: number, removed: number): Stopped {
  appLog.record("people.links", { outcome: "partial", step: "stop", code });
  return { ok: false, code, cancelled, removed };
}

/** The backend's part: every open invite cancelled, then every row of this side's deleted; what it did, or where it stopped. */
async function backendPart(
  ctx: LinksContext,
): Promise<
  | { readonly ok: true; readonly cancelled: number; readonly removed: number; readonly invites: readonly ListedInvite[]; readonly rows: readonly string[] }
  | (Stopped & { readonly ok: false })
> {
  const invites = await ctx.routes.listInvites();
  if (!invites.ok) {
    return { ok: false, code: codeOf(invites), cancelled: 0, removed: 0 };
  }
  const cancelling = await cancelOpen(ctx, invites.value);
  if (!cancelling.ok) {
    return { ok: false, code: codeOf(cancelling), cancelled: 0, removed: 0 };
  }
  const rows = await ctx.routes.listContacts();
  if (!rows.ok) {
    return { ok: false, code: codeOf(rows), cancelled: cancelling.value, removed: 0 };
  }
  const deleting = await deleteRows(ctx, rows.value);
  if (!deleting.ok) {
    return { ok: false, code: codeOf(deleting), cancelled: cancelling.value, removed: deleting.removed };
  }
  return { ok: true, cancelled: cancelling.value, removed: deleting.value, invites: invites.value, rows: rows.value.map((row) => row.account) };
}

function codeOf(answer: { readonly reason: string; readonly code?: string }): string {
  return answer.reason === "refused" ? (answer.code ?? "refused") : answer.reason;
}

/** Cancels each open invite; how many, or the first refusal. */
async function cancelOpen(ctx: LinksContext, invites: readonly ListedInvite[]): Promise<PeopleAnswer<number>> {
  const now = ctx.now();
  let count = 0;
  for (const invite of invites.filter((each) => isOpen(each, now))) {
    const answer = await ctx.routes.cancelInvite(invite.id);
    if (!answer.ok) {
      return answer;
    }
    count += 1;
  }
  return { ok: true, value: count };
}

/** Deletes this side's row naming each contact; how many, or the first refusal with how many went before it. */
async function deleteRows(
  ctx: LinksContext,
  rows: readonly { readonly account: string }[],
): Promise<{ readonly ok: true; readonly value: number } | (PeopleFailure & { readonly removed: number })> {
  let count = 0;
  for (const row of rows) {
    const answer = await ctx.routes.deleteContact(row.account);
    if (!answer.ok) {
      return { ...answer, removed: count };
    }
    count += 1;
  }
  return { ok: true, value: count };
}
