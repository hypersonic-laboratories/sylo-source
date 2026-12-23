// The person's contacts as their own `contact` records hold them (the people spec, rule 59): read for the People list, and changed by the
// person alone: a label (Friends, Family or Trusted), a Mepedia page linked or unlinked (data only: the page itself is Mepedia's), and the
// one-time questions the app asked. Labels and page links go to no route and no other person; your Sylo reads none of it (rule 31). A web
// device reads and shows them and changes nothing (rule 51).
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Answered } from "../devices/backend.ts";
import type { LinksContext, LinksDevice } from "./link-context.ts";
import { CONTACT_KIND, type ContactBody, changeRecords, type Kept, LABELS, type Label, parseContact, type Question, readKind } from "./link-records.ts";

/** How long after a link its inviter may answer "Not them" (rule 52): 30 days from `used`, that moment included. */
export const NOT_THEM_MS = 2_592_000_000;
/** The creatures a card of 1.6 is written with (rule 55); a reader draws a name it doesn't know as the hedgehog. */
export const CARD_CREATURES = ["hedgehog", "fox", "bunny", "bear", "penguin", "owl"] as const;
export type CardCreature = (typeof CARD_CREATURES)[number];

/** The creature to draw for a name a card gave (rule 55). */
export function drawnCreature(name: string | undefined): CardCreature {
  return CARD_CREATURES.find((each) => each === name) ?? "hedgehog";
}

/** A contact as the People list shows it. No account id is ever shown (rule 32): `id` is the record's, `account` is for the steps alone. */
export interface PeopleContact {
  readonly id: string;
  readonly account: string;
  /** The name their newest card gave; none until a card came, which the screen shows as "Someone" (rule 51). */
  readonly name?: string;
  readonly creature: CardCreature;
  readonly birthday?: string;
  readonly label: Label;
  readonly page?: string;
  /** Until when this person may answer "Not them": the inviter's side, for 30 days after the link (rule 52). */
  readonly notThemUntil?: number;
  readonly asked: Readonly<Record<Question, boolean>>;
  readonly made: number;
  /**
   * How the person's Sylo holds this contact's keys, as its contacts list last said (client protocol rule 1112; the people spec, rule 35):
   * `moved` while the contact rotated and no pin of their new identity came yet, `changed` when a check answered `contact_mismatch` (only
   * removing them and linking again mends it), `ahead` while this device signs the pin again, `ok` otherwise. None until the list was read.
   */
  readonly keys?: ContactKeys;
  /** Their photo as a data address, where they put one, the person said yes to them, and this device opens it (./photos.ts). */
  readonly photo?: string;
  /** Whether there is a photo the person hid. */
  readonly photoHidden?: true;
}

export type ContactKeys = "ok" | "moved" | "changed" | "ahead";

export function contactView(kept: Kept<ContactBody>): PeopleContact {
  const { body } = kept;
  return {
    id: kept.id,
    account: body.account,
    ...(body.card === undefined ? {} : { name: body.card.name }),
    creature: drawnCreature(body.card?.creature),
    ...(body.card?.birthday === undefined ? {} : { birthday: body.card.birthday }),
    label: body.label,
    ...(body.page === undefined ? {} : { page: body.page }),
    ...(body.side === "inviter" ? { notThemUntil: body.made + NOT_THEM_MS } : {}),
    asked: body.asked,
    made: body.made,
  };
}

/** Every `contact` record that opens. */
export async function readContacts(device: Pick<LinksDevice, "openRecord">, ctx: LinksContext): Promise<Answered<readonly Kept<ContactBody>[]>> {
  const read = await readContactRecords(device, ctx);
  return read.ok ? { ok: true, value: onePerAccount(read.value) } : read;
}

/** Every `contact` record that opens, two for one account included (two phones that completed the same link at once). */
export function readContactRecords(device: Pick<LinksDevice, "openRecord">, ctx: LinksContext): Promise<Answered<readonly Kept<ContactBody>[]>> {
  return readKind(device, ctx.records, CONTACT_KIND, parseContact);
}

/** One record for each account: the link made last, and of two made at once the lower id, so every device picks the same. */
export function onePerAccount(records: readonly Kept<ContactBody>[]): Kept<ContactBody>[] {
  const chosen = new Map<string, Kept<ContactBody>>();
  for (const record of records) {
    const held = chosen.get(record.body.account);
    if (held === undefined || record.body.made > held.body.made || (record.body.made === held.body.made && record.id < held.id)) {
      chosen.set(record.body.account, record);
    }
  }
  return [...chosen.values()];
}

/** A new `contact` record's id: 16 random bytes, never the account id (rule 59). */
export function newRecordId(ctx: LinksContext): string {
  return encodeBase64url(ctx.random(16));
}

/** The contact record of `account`, if one is kept: the one made last where two devices raced. */
export function contactOf(contacts: readonly Kept<ContactBody>[], account: string): Kept<ContactBody> | undefined {
  return onePerAccount(contacts.filter((each) => each.body.account === account))[0];
}

/** How a change the person made came out. */
export type Changed = { readonly ok: true } | { readonly ok: false; readonly code: string };

/**
 * Changes the record `id` with `change`, read again and tried once more where another device moved it first. `not_found` where it's
 * gone; `read_only` on a web device (rule 51).
 */
export async function updateContact(ctx: LinksContext, id: string, change: (body: ContactBody) => ContactBody): Promise<Changed> {
  if (ctx.place === "web") {
    return { ok: false, code: "read_only" };
  }
  const device = await ctx.device();
  if (device === undefined) {
    return { ok: false, code: "no_device" };
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const read = await readContacts(device, ctx);
    if (!read.ok) {
      return read;
    }
    const kept = read.value.find((each) => each.id === id);
    if (kept === undefined) {
      return { ok: false, code: "not_found" };
    }
    const applied = await changeRecords(device, ctx.records, [{ op: "put", kind: CONTACT_KIND, id, version: kept.version, body: change(kept.body) }]);
    if (applied.ok || applied.code !== "version_conflict") {
      return applied.ok ? { ok: true } : applied;
    }
  }
  return { ok: false, code: "version_conflict" };
}

/** Sets the person's own label for a contact (rule 59): only they see it. */
export function setLabel(ctx: LinksContext, id: string, label: Label): Promise<Changed> {
  if (!LABELS.includes(label)) {
    return Promise.resolve({ ok: false, code: "invalid_label" });
  }
  return updateContact(ctx, id, (body) => ({ ...body, label }));
}

/** Links a Mepedia page to a contact, or unlinks it (`undefined`): data only. Removing the contact later keeps the page (rule 58). */
export function linkPage(ctx: LinksContext, id: string, page: string | undefined): Promise<Changed> {
  return updateContact(ctx, id, (body) => {
    const { page: _was, ...rest } = body;
    return page === undefined ? rest : { ...rest, page };
  });
}

/** Marks a one-time question as asked, so the app never asks it again on any of the person's devices. */
export function markAsked(ctx: LinksContext, id: string, question: Question): Promise<Changed> {
  return updateContact(ctx, id, (body) => ({ ...body, asked: { ...body.asked, [question]: true } }));
}
