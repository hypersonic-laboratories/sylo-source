// Ending a link (the people spec, rules 52, 58 and 60), every way it ends:
// - **Remove** is silent: this device deletes its own row at the backend and nothing else there, tells its Sylo, and deletes its `contact`
//   and `contact-pin` records; any Mepedia page stays. The other side sees no change, and keeps the card it last saw.
// - **Block** a contact: the block deletes this side's row in the same transaction at the backend; the Sylo is told `blocked` and
//   `remove`; the records go as for a removal, and a `blocked-name` record keeps the name and creature last seen for the blocked list.
// - **"Not them"**: the inviter, on a phone, for 30 days after the link: the one act that deletes the other side's row too (rule 52).
// - **A row that went away** (rule 60): read the person's own records, redemptions and invites first, and only then say, in neutral
//   words, that they aren't connected any more. Never that the person left Sylo. Where nothing says why, the Sylo also forgets every
//   record from and to that account (rule 73); every other end here keeps them, so a report after it still has its evidence.
// The backend's part is done first; what the Sylo and the records still owe waits in the outbox when they can't be reached (./outbox.ts),
// such as a Sylo on a computer that is asleep. Once the backend took the person's own removal or block, their own object is nudged to ask
// it again (the chats spec, rule 25), so a relay whose computer is away holds it within about 10 s. A phone and the desktop app may remove and block; a web device changes nothing (rule 51).
// Your Sylo never does any of this (rule 31).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { forgetUnclaimed } from "./cards.ts";
import { NOT_THEM_MS, readContactRecords, readContacts } from "./contact-store.ts";
import type { LinksContext } from "./link-context.ts";
import { BLOCKED_NAME_KIND, CONTACT_KIND, type ContactBody, type Kept } from "./link-records.ts";
import type { ListedInvite, ListedRedemption } from "./links-backend.ts";
import type { OutboxEntry } from "./outbox.ts";
import { forgetPhoto } from "./photo-boxes.ts";
import { PIN_KIND } from "./pin-keeper.ts";

/**
 * What the person is told once, by the People page: someone used an invite but it couldn't be checked, so it was cancelled (rule 51.2);
 * an invite they joined is no longer valid (rule 52); a contact isn't connected any more (rule 60). `name` is the card's, when one came.
 */
export interface Notice {
  readonly kind: "unchecked" | "no_longer_valid" | "not_connected";
  readonly name?: string;
  readonly at: number;
}

export type Ended = { readonly ok: true } | { readonly ok: false; readonly code: string };

function codeOf(answer: { readonly reason: string; readonly code?: string }): string {
  return answer.reason === "refused" ? (answer.code ?? "refused") : answer.reason;
}

/**
 * What this side still owes once the backend's part is done, for each account of `contacts`: the Sylo's contacts list, every `contact`
 * record of that account (two phones may have kept one each) while it still names the link it named, and its pin, which goes only with
 * them: a contact linked again meanwhile keeps both. `forget`: the records from and to them go too (rule 73).
 */
export function endingsOf(contacts: readonly Kept<ContactBody>[], forget = false): OutboxEntry[] {
  const accounts = [...new Set(contacts.map((contact) => contact.body.account))];
  return [
    ...accounts.map((account): OutboxEntry => ({ to: "sylo", list: "contacts", op: "remove", account, ...(forget ? { forget } : {}) })),
    ...contacts.map(
      (contact): OutboxEntry => ({
        to: "records",
        op: "delete",
        kind: CONTACT_KIND,
        id: contact.id,
        version: contact.version,
        account: contact.body.account,
        link: contact.body.invite,
      }),
    ),
    ...accounts.map((account): OutboxEntry => ({ to: "records", op: "delete", kind: PIN_KIND, id: account, version: -1, account })),
  ];
}

/** Ends `contacts` on this side alone, with every record of their accounts: the Sylo told, the records deleted, now or when they can be reached. */
export async function removeHere(
  ctx: LinksContext,
  contacts: readonly Kept<ContactBody>[],
  { more = [], forget = false }: { readonly more?: readonly OutboxEntry[]; readonly forget?: boolean } = {},
): Promise<void> {
  const accounts = new Set(contacts.map((contact) => contact.body.account));
  const reader = await ctx.reader();
  const all = reader === undefined ? undefined : await readContactRecords(reader, ctx);
  const records = all?.ok === true ? all.value.filter((each) => accounts.has(each.body.account)) : contacts;
  for (const account of accounts) {
    await forgetUnclaimed(ctx, account);
    await forgetPhoto(ctx, account);
    if (reader !== undefined) {
      // a link the person joined here with them that still waits for its pin ends with them, at once (./joined-links.ts)
      await ctx.joined.drop(encodeBase64url(reader.account()), account).catch(() => undefined);
      await ctx.notes?.removed(encodeBase64url(reader.account()), account);
    }
  }
  await ctx.outbox.send([...endingsOf(records.length > 0 ? records : contacts, forget), ...more]);
}

async function contactById(ctx: LinksContext, id: string): Promise<Kept<ContactBody> | { readonly code: string }> {
  if (ctx.place === "web") {
    return { code: "read_only" };
  }
  const device = await ctx.device();
  if (device === undefined) {
    return { code: "no_device" };
  }
  const read = await readContacts(device, ctx);
  if (!read.ok) {
    return { code: read.code };
  }
  return read.value.find((each) => each.id === id) ?? { code: "not_found" };
}

/** Removes a contact, silently (rule 58). */
export async function removeContact(ctx: LinksContext, id: string): Promise<Ended> {
  const contact = await contactById(ctx, id);
  if ("code" in contact) {
    return { ok: false, code: contact.code };
  }
  const deleted = await ctx.routes.deleteContact(contact.body.account);
  if (!deleted.ok) {
    return { ok: false, code: codeOf(deleted) };
  }
  ctx.fresh?.();
  await removeHere(ctx, [contact]);
  return { ok: true };
}

/** Blocks a contact (rules 1 and 58): the block, then everything a removal does, and the name kept for the blocked list. */
export async function blockContact(ctx: LinksContext, id: string): Promise<Ended> {
  const contact = await contactById(ctx, id);
  if ("code" in contact) {
    return { ok: false, code: contact.code };
  }
  const { account } = contact.body;
  const blocked = await ctx.blocks.block(account);
  if (!blocked.ok) {
    return { ok: false, code: codeOf(blocked) };
  }
  ctx.fresh?.();
  await removeHere(ctx, [contact], {
    more: [
      { to: "sylo", list: "blocked", op: "add", account },
      {
        to: "records",
        op: "put",
        kind: BLOCKED_NAME_KIND,
        id: contact.id,
        version: 0,
        body: { account, name: contact.body.card?.name ?? "", creature: contact.body.card?.creature ?? "hedgehog" },
      },
    ],
  });
  return { ok: true };
}

/**
 * "Not them" (rule 52): the inviter, on a phone, until 30 days after the link. `too_late` past that, or for a contact this person didn't
 * invite: the screen then offers Remove.
 */
export async function notThem(ctx: LinksContext, id: string): Promise<Ended> {
  if (ctx.place !== "phone") {
    return { ok: false, code: "use_phone" };
  }
  const contact = await contactById(ctx, id);
  if ("code" in contact) {
    return { ok: false, code: contact.code };
  }
  if (contact.body.side !== "inviter" || ctx.now() > contact.body.made + NOT_THEM_MS) {
    return { ok: false, code: "too_late" };
  }
  const undone = await ctx.routes.undo(contact.body.invite);
  if (!undone.ok) {
    const code = codeOf(undone);
    return { ok: false, code: code === "invite_invalid" ? "too_late" : code };
  }
  ctx.fresh?.();
  await removeHere(ctx, [contact]);
  return { ok: true };
}

/**
 * Rule 60: each contact whose row is gone from `list_contacts`, once the person's own records, redemptions and invites were read again.
 * Gives what the person is told. Nothing is done while a stop of all sharing is under way here (./stop-sharing.ts), which takes rows away
 * on purpose, nor for a contact whose removal already waits in the outbox.
 */
export async function rowsGone(ctx: LinksContext): Promise<readonly Notice[]> {
  if (ctx.place === "web") {
    return [];
  }
  const device = await ctx.device();
  if (device === undefined) {
    return [];
  }
  const rows = await ctx.routes.listContacts();
  if (!rows.ok) {
    return [];
  }
  const held = new Set(rows.value.map((row) => row.account));
  const going = await ctx.outbox.going(CONTACT_KIND);
  if (going === "all") {
    return [];
  }
  const missing = async (): Promise<Kept<ContactBody>[] | undefined> => {
    const read = await readContacts(device, ctx);
    return read.ok ? read.value.filter((each) => !held.has(each.body.account) && !going.has(each.id)) : undefined;
  };
  const first = await missing();
  if (first === undefined || first.length === 0) {
    return [];
  }
  // the person's own records brought up to date: one their other device removed or blocked is simply gone, and that is all
  const gone = await missing();
  const [invites, redemptions, blocks] = await Promise.all([ctx.routes.listInvites(), ctx.routes.listRedemptions(), ctx.blocks.listBlocks()]);
  if (gone === undefined || gone.length === 0 || !invites.ok || !redemptions.ok || !blocks.ok) {
    return [];
  }
  const notices = await endGone(ctx, gone, invites.value, redemptions.value, new Set(blocks.value.map((each) => each.account)));
  if (notices.length > 0) {
    appLog.record("people.links", { outcome: "rows_gone", count: notices.length });
  }
  return notices;
}

/** Ends each contact whose row went away; what the person is told of each (nothing for their own "Not them" from another device). */
async function endGone(
  ctx: LinksContext,
  gone: readonly Kept<ContactBody>[],
  invites: readonly ListedInvite[],
  redemptions: readonly ListedRedemption[],
  blocked: ReadonlySet<string>,
): Promise<Notice[]> {
  const notices: Notice[] = [];
  for (const contact of gone) {
    const { account } = contact.body;
    const own = (each: { readonly id: string; readonly undone?: number }): boolean => each.id === contact.body.invite && each.undone !== undefined;
    const undoneHere = invites.some((each) => each.usedBy === account && own(each));
    const undoneByThem = redemptions.some((each) => each.inviter === account && own(each));
    // a block from another of their devices says why as well, and keeps the records for a report
    await removeHere(ctx, [contact], { forget: !undoneHere && !undoneByThem && !blocked.has(account) });
    if (undoneHere) {
      // this person's own "Not them", from another of their devices
      continue;
    }
    const name = contact.body.card?.name;
    notices.push({ kind: undoneByThem ? "no_longer_valid" : "not_connected", ...(name === undefined ? {} : { name }), at: ctx.now() });
  }
  return notices;
}
