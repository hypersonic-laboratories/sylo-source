// Keeping a link once both of its checks passed (the people spec, rules 35, 51 and 59): this device signs a contact pin of the record it
// checked against the first id it took from a link or a join proof, keeps the pin and the `contact` record in the person's own records,
// and hands the pin to the person's Sylo. A contact already kept is a link made again (rule 51, step 3): checked as at first sight with the
// new first id, a new pin, the new contact key, and cards read under it alone; the person's label, page link and asked questions stay.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { contactOf, newRecordId, readContactRecords } from "./contact-store.ts";
import type { Done, LinksContext, LinksDevice, Refusal } from "./link-context.ts";
import { type CardFace, CONTACT_KIND, type ContactBody, changeRecords } from "./link-records.ts";
import type { ServedPerson } from "./links-backend.ts";
import { PIN_KIND } from "./pin-keeper.ts";

export interface LinkToKeep {
  readonly account: string;
  readonly invite: Uint8Array;
  readonly key: Uint8Array;
  readonly made: number;
  readonly side: ContactBody["side"];
  /** The card opened with the link: the invite card (rev 0) for a redeemer, the redeemer's (rev 1) for an inviter, when one came. */
  readonly card?: { readonly face: CardFace; readonly rev: number };
  /** The `rev` of the person's own card whose words the contact now holds. */
  readonly shown: number;
  readonly person: ServedPerson;
  readonly firstId: Uint8Array;
}

/**
 * Signs, keeps and hands over the link; gives the `contact` record's id and body, and `kept` false where a link made after this one is
 * kept already (both sides keep the link made last, rule 51.3), which is left as it is. Nothing is kept when the pin can't be signed.
 * Every other record of the same account goes (two phones that completed at once), and whatever a removal of it still owed here is let go.
 */
export async function keepLink(
  ctx: LinksContext,
  device: LinksDevice,
  link: LinkToKeep,
): Promise<Done<{ readonly id: string; readonly body: ContactBody; readonly kept: boolean }>> {
  const contact = decodeBase64url(link.account);
  const [contacts, pins] = await Promise.all([readContactRecords(device, ctx), ctx.records.records(PIN_KIND)]);
  if (contact === undefined) {
    return { ok: false, code: "malformed_invite" };
  }
  if (!contacts.ok || !pins.ok) {
    return contacts.ok ? (pins as Refusal) : contacts;
  }
  const all = contacts.value.filter((each) => each.body.account === link.account);
  const was = contactOf(all, link.account);
  if (was !== undefined && was.body.made > link.made) {
    return { ok: true, id: was.id, body: was.body, kept: false };
  }
  const signed = device.signContactPin({ contact, line: link.person.line, card: link.person.card, from: undefined, firstId: link.firstId });
  if (!signed.ok) {
    appLog.record("people.links", { outcome: "failed", step: "sign", code: signed.code });
    return signed;
  }
  const id = was?.id ?? newRecordId(ctx);
  const body = bodyOf(link, was?.body);
  const pinVersion = pins.value.find((record) => record.id === link.account)?.version ?? 0;
  const kept = await changeRecords(device, ctx.records, [
    { op: "put", kind: PIN_KIND, id: link.account, version: pinVersion, body: signed.pin },
    { op: "put", kind: CONTACT_KIND, id, version: was?.version ?? 0, body },
    ...all.filter((each) => each.id !== id).map((each) => ({ op: "delete" as const, kind: CONTACT_KIND, id: each.id, version: each.version })),
  ]);
  if (!kept.ok) {
    appLog.record("people.links", { outcome: "failed", step: "keep", code: kept.code });
    return kept;
  }
  // a removal of this account that waited here is older than this link
  await ctx.outbox.drop(link.account);
  // the records first: a pin the Sylo holds and the records don't would be one no device knows to remove
  ctx.outbox.handPin(link.account, encodeBase64url(signed.pin));
  return { ok: true, id, body, kept: true };
}

/** The `contact` record's body for `link`: a new contact's, or one linked again, which keeps the person's label, page link and asked questions. */
function bodyOf(link: LinkToKeep, was: ContactBody | undefined): ContactBody {
  const card = link.card?.face ?? was?.card;
  return {
    account: link.account,
    invite: encodeBase64url(link.invite),
    key: encodeBase64url(link.key),
    made: link.made,
    side: link.side,
    label: was?.label ?? "friends",
    ...(card === undefined ? {} : { card }),
    // a new contact key starts again from nothing (rule 56)
    rev: link.card?.rev ?? 0,
    shown: link.shown,
    ...(was?.page === undefined ? {} : { page: was.page }),
    asked: was?.asked ?? { accepted: false, family: false, page: false },
    // the photos start again too, but for the same link kept once more; whether the person hid theirs is about the person (rule 63)
    ...(was?.key === encodeBase64url(link.key) && was.photoPut !== undefined ? { photoPut: was.photoPut } : {}),
    ...(was?.key === encodeBase64url(link.key) && was.photoRev !== undefined ? { photoRev: was.photoRev } : {}),
    ...(was?.hidePhoto === undefined ? {} : { hidePhoto: was.hidePhoto }),
  };
}
