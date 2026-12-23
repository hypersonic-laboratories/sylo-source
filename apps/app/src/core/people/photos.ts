// The photo each person may show their contacts (the people spec, rules 61 to 63): the person's own, kept in their `my-photo` record and put
// to each contact as a box of its own beside the card, and the ones their contacts put to them. The box is sealed under the pair's contact
// key, which the backend never holds. Making a picture clean, sealing and opening are a phone's native core's: any other device, and a phone
// whose core is older, puts and shows none, and every contact is drawn by their name.
//
// What is owed follows the records and nothing else: a contact whose `photoPut` is behind `my-photo`'s `rev` is put it, a photo taken away
// included, so an answer that got lost, a second device or a link made again costs one more put and never leaves an old picture showing.
// A contact's picture is in no record. This device keeps the box as it came, still sealed, and opens it to draw it.
import type { ContactPhoto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { type Changed, NOT_THEM_MS, readContacts } from "./contact-store.ts";
import { isStopping, type LinksContext, type LinksDevice, phoneDevice, refused } from "./link-context.ts";
import {
  CONTACT_KIND,
  type ContactBody,
  changeRecords,
  type Kept,
  type LinkChange,
  MY_PHOTO_ID,
  MY_PHOTO_KIND,
  type MyPhotoBody,
  parseMyPhoto,
  readKind,
} from "./link-records.ts";
import type { PhotoPut } from "./links-backend.ts";
import { type HeldPhoto, openedBy, type PhotoShelf, partsOf, readHidden } from "./photo-boxes.ts";

/** The most bytes a photo's clean JPEG has (rule 61). */
export const PHOTO_BYTES = 16_384;
/** The most boxes one put takes (backend API spec, rule 235). */
const PUT_BATCH = 25;
const DAY_MS = 86_400_000;
/** The most requests of boxes put in one step, so a page's read never waits behind hundreds; the rest is the next step's. */
const PUT_REQUESTS = 4;

/** The person's own photo record: none before they first added one, and one with no `jpeg` once they took it away. */
export async function readMyPhoto(
  device: Pick<LinksDevice, "openRecord">,
  ctx: LinksContext,
): Promise<{ readonly ok: true; readonly kept?: Kept<MyPhotoBody> } | { readonly ok: false; readonly code: string }> {
  const read = await readKind(device, ctx.records, MY_PHOTO_KIND, parseMyPhoto);
  if (!read.ok) {
    return read;
  }
  const kept = read.value.find((each) => each.id === MY_PHOTO_ID);
  return kept === undefined ? { ok: true } : { ok: true, kept };
}

/** The qualities a picture is tried at, high to low, until its clean bytes fit. */
const QUALITIES = [0.85, 0.7, 0.55, 0.4, 0.25] as const;

/** A picture made clean and small enough: `encode` gives it as a JPEG at a quality, and undefined when it can't be read. */
async function fitted(
  device: LinksDevice,
  encode: (quality: number) => Promise<Uint8Array | undefined>,
): Promise<{ readonly ok: true; readonly jpeg: Uint8Array } | { readonly ok: false; readonly code: string }> {
  for (const quality of QUALITIES) {
    const picture = await encode(quality).catch(() => undefined);
    if (picture === undefined) {
      return { ok: false, code: "unreadable_photo" };
    }
    const clean = device.cleanPhoto({ picture });
    if (!clean.ok) {
      appLog.record("people.links", { outcome: "failed", step: "clean", code: clean.code });
      return { ok: false, code: "unreadable_photo" };
    }
    if (clean.jpeg.length <= PHOTO_BYTES) {
      return { ok: true, jpeg: clean.jpeg };
    }
  }
  return { ok: false, code: "unreadable_photo" };
}

/**
 * Saves the person's photo, or takes it away with `undefined`. Every contact is owed it from then (`publishPhoto`). The record is
 * written first, at the version read: where another device changed it meanwhile it is read again, and this change goes on top (rule 63).
 */
export async function saveMyPhoto(ctx: LinksContext, encode: ((quality: number) => Promise<Uint8Array | undefined>) | undefined): Promise<Changed> {
  const device = await phoneDevice(ctx);
  if (refused(device)) {
    return device;
  }
  if (!device.takesPhotos()) {
    return { ok: false, code: "old_app" };
  }
  const picture = encode === undefined ? undefined : await fitted(device, encode);
  if (picture?.ok === false) {
    return picture;
  }
  return keepMyPhoto(ctx, device, picture?.jpeg);
}

/** Writes the photo, or its absence, at the next `rev`; nothing where there was none to take away. */
async function keepMyPhoto(ctx: LinksContext, device: LinksDevice, jpeg: Uint8Array | undefined): Promise<Changed> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mine = await readMyPhoto(device, ctx);
    if (!mine.ok) {
      return mine;
    }
    const was = mine.kept;
    if (jpeg === undefined && was?.body.jpeg === undefined) {
      return { ok: true };
    }
    const body: MyPhotoBody = { rev: (was?.body.rev ?? 0) + 1, at: ctx.now(), ...(jpeg === undefined ? {} : { jpeg: encodeBase64url(jpeg) }) };
    const saved = await changeRecords(device, ctx.records, [{ op: "put", kind: MY_PHOTO_KIND, id: MY_PHOTO_ID, version: was?.version ?? 0, body }]);
    if (saved.ok) {
      return { ok: true };
    }
    if (saved.code !== "version_conflict") {
      return { ok: false, code: saved.code };
    }
  }
  return { ok: false, code: "version_conflict" };
}

/**
 * Whether the person said yes to `contact` (rule 63): by joining, by "OK" beside Not them, or by letting Not them's time go by. A link
 * completes by itself on the inviter's side and its invite may have been passed on, so until then neither side's photo is shown.
 */
export function saidYes(contact: Pick<ContactBody, "side" | "asked" | "made">, now: number): boolean {
  return contact.side === "redeemer" || contact.asked.accepted || now > contact.made + NOT_THEM_MS;
}

/** The contacts owed the photo at `rev`: those last put a lower one, whom the person said yes to. */
function owed(contacts: readonly Kept<ContactBody>[], rev: number, now: number): Kept<ContactBody>[] {
  return contacts.filter((each) => (each.body.photoPut ?? 0) < rev && saidYes(each.body, now));
}

/**
 * Puts the person's photo, or its removal, to the contacts owed it, at most 25 in a request, and notes what each was put. A person who never
 * added one owes nothing, and nothing goes out while a stop of all sharing isn't finished. After the backend's limit nothing is put until it
 * says to try again. `true` where more is owed than one step puts.
 */
export async function publishPhoto(ctx: LinksContext): Promise<boolean> {
  const device = await phoneDevice(ctx);
  const shelf = refused(device) ? undefined : ctx.photos?.open(device.account());
  if (refused(device) || !device.takesPhotos() || waits(shelf?.state().putFrom, ctx.now()) || (await isStopping(ctx, device.account()))) {
    return false;
  }
  const [mine, contacts, going] = await Promise.all([readMyPhoto(device, ctx), readContacts(device, ctx), ctx.outbox.going(CONTACT_KIND)]);
  const photo = mine.ok ? mine.kept?.body : undefined;
  if (photo === undefined || !contacts.ok || going === "all") {
    return false;
  }
  const due = owed(contacts.value, photo.rev, ctx.now()).filter((each) => !going.has(each.id));
  const rowless = await stillRowless(ctx, shelf, due);
  const behind = due.filter((each) => !rowless.has(each.body.account));
  let done = 0;
  for (let start = 0; start < Math.min(behind.length, PUT_REQUESTS * PUT_BATCH); start += PUT_BATCH) {
    const put = await putBatch(ctx, device, shelf, photo, behind.slice(start, start + PUT_BATCH));
    if (put === undefined) {
      return false;
    }
    done += put;
  }
  // a step that put nothing would do the same again
  return done > 0 && behind.length > PUT_REQUESTS * PUT_BATCH;
}

/** Whether `until` is still to come; one further off than the longest wait was noted by a clock that was wrong. */
function waits(until: number | undefined, now: number): boolean {
  return until !== undefined && now < until && until - now <= DAY_MS;
}

/** Which of the contacts owed a photo have no row at the backend yet, of those it said so for at an earlier put (rule 63). */
async function stillRowless(ctx: LinksContext, shelf: PhotoShelf | undefined, due: readonly Kept<ContactBody>[]): Promise<ReadonlySet<string>> {
  const noted = shelf?.state().rowless ?? [];
  if (!due.some((each) => noted.includes(each.body.account))) {
    return new Set();
  }
  const rows = await ctx.routes.listContacts();
  if (!rows.ok) {
    return new Set(noted);
  }
  const listed = new Set(rows.value.map((each) => each.account));
  const rowless = noted.filter((each) => !listed.has(each));
  if (shelf !== undefined && rowless.length < noted.length) {
    shelf.setState({ ...shelf.state(), rowless });
  }
  return new Set(rowless);
}

/** When the backend takes puts again: as it says, or else as its count starts again, with the next UTC day. */
function putAgainAt(now: number, retryAfter: number | undefined): number {
  return retryAfter === undefined ? now - (now % DAY_MS) + DAY_MS : now + Math.min(retryAfter * 1000, DAY_MS);
}

/** One request of boxes, and what each contact was put written to its record: how many were, or undefined where the rest should wait. */
async function putBatch(
  ctx: LinksContext,
  device: LinksDevice,
  shelf: PhotoShelf | undefined,
  photo: MyPhotoBody,
  batch: readonly Kept<ContactBody>[],
): Promise<number | undefined> {
  const sealed = batch.flatMap(({ body }) => {
    const put = sealTo(ctx, device, photo, body);
    return put === undefined ? [] : [{ body, put }];
  });
  if (sealed.length === 0) {
    return 0;
  }
  const answer = await ctx.routes.putPhotos(sealed.map((each) => each.put));
  if (!answer.ok) {
    const code = answer.reason === "refused" ? answer.code : answer.reason;
    appLog.record("people.links", { outcome: "failed", step: "photos", code });
    if (answer.reason === "refused" && code === "rate_limited") {
      shelf?.setState({ ...shelf.state(), putFrom: putAgainAt(ctx.now(), answer.retryAfter) });
    }
    return undefined;
  }
  // a contact with no row any more is left to the row's own check (rule 60)
  const none = answer.value.filter((each) => "code" in each && each.code === "not_a_contact").map((each) => each.to);
  if (none.length > 0 && shelf !== undefined) {
    const state = shelf.state();
    shelf.setState({ ...state, rowless: [...new Set([...(state.rowless ?? []), ...none])] });
  }
  const held = new Set(answer.value.filter((each) => "rev" in each).map((each) => each.to));
  const put = new Map(sealed.filter(({ body }) => held.has(body.account)).map(({ body }) => [body.account, body.key]));
  return (await notePut(ctx, device, put, photo.rev)) ? put.size : undefined;
}

/**
 * Writes the `rev` put to each contact's record, read again first: one that names another contact key by now was linked again meanwhile, and
 * is written 0, so that the photo is owed under the new key. Only the number this device put is ever written, never one the backend gave.
 */
async function notePut(ctx: LinksContext, device: LinksDevice, put: ReadonlyMap<string, string>, rev: number): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const contacts = await readContacts(device, ctx);
    if (!contacts.ok) {
      return false;
    }
    const changes = contacts.value.flatMap(({ id, version, body }): LinkChange[] => {
      const key = put.get(body.account);
      const was = body.photoPut ?? 0;
      if (key === undefined) {
        return [];
      }
      const next = key === body.key ? Math.max(was, rev) : 0;
      return next === was ? [] : [{ op: "put", kind: CONTACT_KIND, id, version, body: { ...body, photoPut: next } }];
    });
    const written = await changeRecords(device, ctx.records, changes);
    if (written.ok || written.code !== "version_conflict") {
      return written.ok;
    }
  }
  return false;
}

function sealTo(ctx: LinksContext, device: LinksDevice, mine: MyPhotoBody, contact: ContactBody): PhotoPut | undefined {
  const parts = partsOf(contact);
  const jpeg = mine.jpeg === undefined ? undefined : decodeBase64url(mine.jpeg);
  if (parts === undefined || (mine.jpeg !== undefined && jpeg === undefined)) {
    return undefined;
  }
  const photo: ContactPhoto = { from: device.account(), to: parts.account, rev: mine.rev, at: ctx.now(), ...(jpeg === undefined ? {} : { jpeg }) };
  const sealed = device.sealPhoto({ key: parts.key, invite: parts.invite, photo });
  if (!sealed.ok) {
    appLog.record("people.links", { outcome: "failed", step: "seal_photo", code: sealed.code });
    return undefined;
  }
  return { to: contact.account, rev: mine.rev, photo: sealed.box };
}

/** How a contact's photo is drawn: the picture as a data address, and whether there is one the person hid. */
export interface ShownPhoto {
  readonly photo?: string;
  readonly hidden: boolean;
}

/** A clean JPEG as the address an image is drawn from. */
export function photoAddress(jpeg: Uint8Array): string {
  let text = "";
  for (const byte of jpeg) {
    text += String.fromCharCode(byte);
  }
  return `data:image/jpeg;base64,${btoa(text)}`;
}

/**
 * The contacts' photos as this device can draw them: opened from the kept boxes, each once for as long as it is the one kept, and only those
 * the person said yes to. A device that opens none gives none, and every contact is drawn by their name.
 */
export class PhotoViews {
  readonly #opened = new Map<string, { readonly invite: string; readonly seq: number; readonly photo: string | undefined }>();

  async read(ctx: LinksContext, contacts: readonly Kept<ContactBody>[]): Promise<ReadonlyMap<string, ShownPhoto>> {
    const shown = new Map<string, ShownPhoto>();
    const device = ctx.place === "phone" ? await ctx.device() : undefined;
    const shelf = device === undefined ? undefined : ctx.photos?.open(device.account());
    if (device === undefined || shelf === undefined || !device.takesPhotos()) {
      return shown;
    }
    const hidden = await readHidden(ctx, device.account());
    const { held } = shelf.state();
    for (const { id, body } of contacts) {
      const photo = saidYes(body, ctx.now()) ? this.#open(device, shelf, body, held[body.account]) : undefined;
      if (photo !== undefined) {
        shown.set(id, (body.hidePhoto ?? hidden.has(body.account)) ? { hidden: true } : { photo, hidden: false });
      }
    }
    return shown;
  }

  #open(device: LinksDevice, shelf: PhotoShelf, contact: ContactBody, held: HeldPhoto | undefined): string | undefined {
    const shown = held?.shown;
    // one that another of the person's phones already saw replaced isn't drawn, though this one hasn't the newer
    if (shown === undefined || shown.gone === true || shown.invite !== contact.invite || shown.rev < (contact.photoRev ?? 0)) {
      this.#opened.delete(contact.account);
      return undefined;
    }
    const was = this.#opened.get(contact.account);
    if (was !== undefined && was.invite === shown.invite && was.seq === shown.seq) {
      return was.photo;
    }
    const box = shelf.get(contact.account)?.shown;
    const jpeg = box === undefined ? undefined : openedBy(device, contact, box)?.jpeg;
    const photo = jpeg === undefined ? undefined : photoAddress(jpeg);
    this.#opened.set(contact.account, { invite: shown.invite, seq: shown.seq, photo });
    return photo;
  }
}
