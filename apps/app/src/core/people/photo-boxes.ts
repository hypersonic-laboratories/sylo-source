// Reading the photos contacts put to the person (the people spec, rule 63), and keeping them on this device: each box as it came, still sealed
// under the pair's contact key, on a shelf of its own (./photo-shelf.ts) that seals it once more. A picture is opened to be drawn and no more
// (./photos.ts `PhotoViews`).
//
// How far this device read lies on the same shelf as the boxes, so the two are lost together: a shelf that was cleared is read into again from
// the start. The number moves past a box only once that box is kept. What the shelf let go of by itself is read for again, once a day at most.
import type { ContactPhoto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import { type Changed, NOT_THEM_MS, readContacts, updateContact } from "./contact-store.ts";
import { type LinksContext, type LinksDevice, phoneDevice, refused } from "./link-context.ts";
import { CONTACT_KIND, type ContactBody, changeEach, type Kept, type LinkChange } from "./link-records.ts";

/** The most pages of boxes read in one step, so a page's read never waits behind a long list; the rest is the next step's. */
const READ_PAGES = 4;
const DAY_MS = 86_400_000;
/** How long a box whose link never completed here is kept: "Not them"'s 30 days, when the redemption it came with ends either way. */
const WAIT_MS = NOT_THEM_MS;
/** How long nothing is read after the shelf refused to keep something: a full disk isn't asked every 30 s. */
const PAUSE_MS = 600_000;
/** Above this many contacts with a photo, more than the shelf holds, what it let go of isn't read for again. */
const REREAD_UP_TO = 800;

/** A box as the backend gave it, still sealed. */
export interface KeptBox {
  readonly rev: number;
  readonly box: string;
  /** The reader's counter when it was stored: the one stored last is the one that counts. */
  readonly seq: number;
}

/** What the shelf keeps of one contact's photo. */
export interface KeptPhoto {
  /** The newest box that opened, and the invite whose contact key opened it; `gone` where it says the photo was taken away. */
  readonly shown?: KeptBox & { readonly invite: string; readonly gone?: true };
  /** The newest box that didn't open, when it came, and the invite whose key it was last tried under: tried again under another. */
  readonly waiting?: KeptBox & { readonly at: number; readonly tried?: string };
}

/** What `PhotoState` says of a kept photo, so that nothing is opened to learn it. */
export interface HeldPhoto {
  readonly shown?: { readonly rev: number; readonly seq: number; readonly invite: string; readonly gone?: true };
  readonly waiting?: { readonly at: number; readonly tried?: string };
}

/** What the shelf keeps beside the boxes. */
export interface PhotoState {
  /** The counter of the last box read: the photo list's own, though cards take theirs from the same one. */
  readonly after: number;
  readonly held: Readonly<Record<string, HeldPhoto>>;
  /** When the list was last begun again for what was missing, and whether that isn't finished. */
  readonly reread?: number;
  readonly recovering?: true;
  /** From when the person's own photo may be put again (./photos.ts), and the contacts the backend had no row for. */
  readonly putFrom?: number;
  readonly rowless?: readonly string[];
}

export const NO_PHOTOS: PhotoState = { after: 0, held: {} };

/** The boxes on this device, for one account: once that account's cache is wiped, a shelf it had keeps nothing more. */
export interface PhotoShelf {
  state(): PhotoState;
  /** Whether it was kept, here and in `set`; a box that couldn't be takes the one before it along, so an old picture never stands in. */
  setState(state: PhotoState): boolean;
  has(account: string): boolean;
  get(account: string): KeptPhoto | undefined;
  set(account: string, kept: KeptPhoto): boolean;
  drop(account: string): void;
}

/** Where `account`'s shelf is had: undefined while this device's cache isn't open, or is open for another account. */
export interface PhotoPlace {
  open(account: Uint8Array): PhotoShelf | undefined;
}

/** The ids of a link as the core takes them; undefined where the record's aren't base64url. */
export function partsOf(contact: ContactBody): { readonly key: Uint8Array; readonly invite: Uint8Array; readonly account: Uint8Array } | undefined {
  const [key, invite, account] = [contact.key, contact.invite, contact.account].map((text) => decodeBase64url(text));
  return key === undefined || invite === undefined || account === undefined ? undefined : { key, invite, account };
}

/** The photo a box holds, opened under `contact`'s key; undefined where it doesn't open. */
export function openedBy(device: LinksDevice, contact: ContactBody, box: Pick<KeptBox, "rev" | "box">): ContactPhoto | undefined {
  const parts = partsOf(contact);
  const bytes = decodeBase64url(box.box);
  if (parts === undefined || bytes === undefined) {
    return undefined;
  }
  const opened = device.openPhoto({ key: parts.key, box: bytes, from: parts.account, to: device.account(), invite: parts.invite, rev: box.rev });
  return opened.ok ? opened.photo : undefined;
}

function heldOf({ shown, waiting }: KeptPhoto): HeldPhoto {
  return {
    ...(shown === undefined
      ? {}
      : { shown: { rev: shown.rev, seq: shown.seq, invite: shown.invite, ...(shown.gone === true ? { gone: true as const } : {}) } }),
    ...(waiting === undefined ? {} : { waiting: { at: waiting.at, ...(waiting.tried === undefined ? {} : { tried: waiting.tried }) } }),
  };
}

type Box = KeptBox & { readonly at: number };

/** One step of reading: what is held of each account, as it changes. */
class Reading {
  readonly #device: LinksDevice;
  readonly #shelf: PhotoShelf;
  readonly #contacts: ReadonlyMap<string, Kept<ContactBody>>;
  /** The highest `rev` opened in this step, by account: the record learns of it even where the box couldn't be kept. */
  readonly #opened = new Map<string, { readonly invite: string; readonly rev: number }>();
  readonly held: Map<string, HeldPhoto>;
  /** Whether what a page shows may have changed. */
  changed = false;

  constructor(device: LinksDevice, shelf: PhotoShelf, contacts: readonly Kept<ContactBody>[], held: PhotoState["held"]) {
    this.#device = device;
    this.#shelf = shelf;
    this.#contacts = new Map(contacts.map((each) => [each.body.account, each]));
    this.held = new Map(Object.entries(held));
  }

  /** Takes a box from the list; false where it should be kept and couldn't be. */
  take(account: string, box: Box): boolean {
    return this.#judge(account, this.#shelf.get(account) ?? {}, box);
  }

  /**
   * Opens a box first, and judges its `rev` only then (rule 63): at least the record's `photoRev`, and above what this device's own picture
   * came from, unless that came under another key. One that doesn't open waits, and changes nothing shown.
   */
  #judge(account: string, kept: KeptPhoto, box: Box): boolean {
    const contact = this.#contacts.get(account)?.body;
    const photo = contact === undefined ? undefined : openedBy(this.#device, contact, box);
    // what is held follows the box on the shelf: the two are written apart, and the app may have stopped between
    this.#hold(account, kept);
    return contact === undefined || photo === undefined ? this.#wait(account, kept, box, contact) : this.#show(contact, kept, box, photo.jpeg === undefined);
  }

  #wait(account: string, kept: KeptPhoto, { rev, box, seq, at }: Box, contact: ContactBody | undefined): boolean {
    if (kept.waiting !== undefined && kept.waiting.seq >= seq) {
      return true;
    }
    return this.#keep(account, { ...kept, waiting: { rev, box, seq, at, ...(contact === undefined ? {} : { tried: contact.invite }) } });
  }

  #show(contact: ContactBody, { shown, waiting }: KeptPhoto, { rev, box, seq }: Box, gone: boolean): boolean {
    const { account, invite } = contact;
    const own = shown?.invite === invite ? shown.rev : 0;
    // a later box of theirs opened, so one that waited is behind it
    const later = waiting !== undefined && waiting.seq > seq ? { waiting } : {};
    if (rev >= (contact.photoRev ?? 0) && rev > own) {
      this.#opened.set(account, { invite, rev });
      return this.#keep(account, { shown: { rev, box, seq, invite, ...(gone ? { gone } : {}) }, ...later });
    }
    const same = waiting === undefined || later.waiting !== undefined;
    return same || this.#keep(account, shown === undefined ? later : { shown, ...later });
  }

  /** Tries each box that waits under a key it wasn't tried under, and lets go of what belongs to nobody any more or to a link made again. */
  settle(now: number): void {
    for (const [account, held] of [...this.held]) {
      const contact = this.#contacts.get(account)?.body;
      if (contact === undefined && (held.waiting === undefined || now > held.waiting.at + WAIT_MS)) {
        this.#drop(account);
      } else if (this.#shelf.has(account)) {
        this.#settleOne(account, held, contact);
      }
    }
  }

  #settleOne(account: string, held: HeldPhoto, contact: ContactBody | undefined): void {
    const stale = held.shown !== undefined && held.shown.invite !== contact?.invite;
    const retry = held.waiting !== undefined && contact !== undefined && held.waiting.tried !== contact.invite;
    if (!stale && !retry) {
      return;
    }
    // by the box on the shelf, not by what is held of it: it may have been opened just before the app stopped
    const { shown, waiting } = this.#shelf.get(account) ?? {};
    const rest: KeptPhoto = shown === undefined || shown.invite !== contact?.invite ? {} : { shown };
    if (waiting === undefined && rest.shown !== undefined) {
      this.#hold(account, rest);
    } else if (retry && waiting !== undefined) {
      this.#judge(account, rest, waiting);
    } else if (waiting === undefined) {
      this.#drop(account);
    } else {
      this.#keep(account, { ...rest, waiting });
    }
  }

  #hold(account: string, kept: KeptPhoto): void {
    const held = heldOf(kept);
    if (JSON.stringify(held) !== JSON.stringify(this.held.get(account) ?? {})) {
      this.changed = true;
      this.held.set(account, held);
    }
  }

  #keep(account: string, kept: KeptPhoto): boolean {
    this.changed = true;
    if (this.#shelf.set(account, kept)) {
      this.held.set(account, heldOf(kept));
      return true;
    }
    // still named, with nothing on the shelf: it is missed (`misses`) until it's read again
    this.held.set(account, this.held.get(account) ?? {});
    return false;
  }

  #drop(account: string): void {
    this.changed = true;
    this.#shelf.drop(account);
    this.held.delete(account);
  }

  /** Whether the shelf let go of a box, or a contact is known to have put a newer photo than this device kept. */
  misses(): boolean {
    if (this.held.size > REREAD_UP_TO) {
      return false;
    }
    const lost = [...this.held.keys()].some((account) => !this.#shelf.has(account));
    return lost || [...this.#contacts.values()].some(({ body }) => (body.photoRev ?? 0) > this.#revOf(body));
  }

  #revOf(contact: ContactBody): number {
    const shown = this.held.get(contact.account)?.shown;
    return shown?.invite === contact.invite && this.#shelf.has(contact.account) ? shown.rev : 0;
  }

  /** The list was read again to its end: what is still missing isn't there any more. */
  forgetLost(): void {
    for (const account of [...this.held.keys()].filter((each) => !this.#shelf.has(each))) {
      this.held.delete(account);
    }
  }

  /** Each contact's record with the highest `rev` opened under its key, where it says a lower one. */
  changes(): LinkChange[] {
    return [...this.#contacts.values()].flatMap(({ id, version, body }): LinkChange[] => {
      const opened = this.#opened.get(body.account);
      const rev = Math.max(this.#revOf(body), opened?.invite === body.invite ? opened.rev : 0);
      return rev > (body.photoRev ?? 0) ? [{ op: "put", kind: CONTACT_KIND, id, version, body: { ...body, photoRev: rev } }] : [];
    });
  }
}

/** Shelves that refused to keep something, and until when they're left alone. */
const paused = new WeakMap<PhotoShelf, number>();

function isPaused(shelf: PhotoShelf, now: number): boolean {
  const until = paused.get(shelf);
  return until !== undefined && now < until && until - now <= PAUSE_MS;
}

/** What a step of reading came to: whether there is more to read now, and whether what a page shows may have changed. */
export interface PhotosRead {
  readonly more: boolean;
  readonly changed: boolean;
}

const NOTHING: PhotosRead = { more: false, changed: false };

/**
 * Reads the boxes put to the person since this device last read (`list_contact_photos`), keeps each newer one, and tries again those that
 * waited for a key. Once at the list's end, a device that misses one begins the list again, at most once a day.
 */
export async function syncPhotos(ctx: LinksContext): Promise<PhotosRead> {
  const device = await phoneDevice(ctx);
  const shelf = refused(device) ? undefined : ctx.photos?.open(device.account());
  if (refused(device) || shelf === undefined || !device.takesPhotos() || isPaused(shelf, ctx.now())) {
    return NOTHING;
  }
  const contacts = await readContacts(device, ctx);
  if (!contacts.ok) {
    return NOTHING;
  }
  const was = shelf.state();
  const reading = new Reading(device, shelf, contacts.value, was.held);
  const read = await readPages(ctx, reading, was.after);
  reading.settle(ctx.now());
  const { recovering, ...rest } = was;
  let next: PhotoState = { ...rest, after: read.after, ...(recovering === true && read.end !== "done" ? { recovering } : {}) };
  let again = false;
  if (read.end === "done" && recovering === true) {
    reading.forgetLost();
  } else if (read.end === "done" && reading.misses() && dayPassed(was.reread, ctx.now())) {
    next = { ...next, after: 0, reread: ctx.now(), recovering: true };
    again = true;
  }
  const kept = shelf.setState({ ...next, held: Object.fromEntries(reading.held) });
  if (!kept || read.end === "unkept") {
    paused.set(shelf, ctx.now() + PAUSE_MS);
    appLog.record("people.links", { outcome: "failed", step: "photo_shelf", code: "unkept" });
  }
  // one that isn't taken is owed again by the next step, from what is held
  await changeEach(device, ctx.records, reading.changes());
  await followHidden(ctx, device.account(), contacts.value);
  // a backend that names a next page and gives nothing new is read no further
  return { more: kept && (again || (read.end === "pages" && read.after > was.after)), changed: reading.changed };
}

/** Whether a day passed since `at`; one still to come was noted by a clock that was wrong. */
function dayPassed(at: number | undefined, now: number): boolean {
  return at === undefined || at > now || now - at >= DAY_MS;
}

/** Reads pages from `from`, up to the list's end, a step's worth, an answer that didn't come, or a box that couldn't be kept. */
async function readPages(
  ctx: LinksContext,
  reading: Reading,
  from: number,
): Promise<{ readonly after: number; readonly end: "done" | "pages" | "failed" | "unkept" }> {
  let after = from;
  for (let page = 0; page < READ_PAGES; page += 1) {
    const read = await ctx.routes.listPhotos(after);
    if (!read.ok) {
      return { after, end: "failed" };
    }
    for (const each of read.value.photos) {
      if (!reading.take(each.from, { rev: each.rev, box: encodeBase64url(each.photo), seq: each.seq, at: ctx.now() })) {
        return { after, end: "unkept" };
      }
      after = Math.max(after, each.seq);
    }
    if (read.value.next === undefined || read.value.photos.length === 0) {
      return { after, end: "done" };
    }
  }
  return { after, end: "pages" };
}

// ── Hiding a contact's photo

function hiddenKey(me: Uint8Array): string {
  return `sylo.people.hidden-photos.${encodeBase64url(me)}`;
}

/** The contacts whose photo the person hid, as this device noted it: an app older than photos drops the choice from the record. */
export async function readHidden(ctx: LinksContext, me: Uint8Array): Promise<ReadonlySet<string>> {
  try {
    const value: unknown = JSON.parse((await ctx.store.get(hiddenKey(me))) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((each) => typeof each === "string") : []);
  } catch {
    return new Set();
  }
}

/** Notes the hidden ones, where that changes anything. The record is what counts, so a store that refuses costs nothing more. */
async function noteHidden(ctx: LinksContext, me: Uint8Array, was: ReadonlySet<string>, now: ReadonlySet<string>): Promise<void> {
  if (was.size !== now.size || [...now].some((each) => !was.has(each))) {
    await ctx.store.set(hiddenKey(me), JSON.stringify([...now])).catch(() => undefined);
  }
}

/** Follows what each record says, as another device may have changed it, and writes the choice back where an older app left it out. */
async function followHidden(ctx: LinksContext, me: Uint8Array, contacts: readonly Kept<ContactBody>[]): Promise<void> {
  const was = await readHidden(ctx, me);
  const now = new Set(contacts.filter(({ body }) => body.hidePhoto ?? was.has(body.account)).map(({ body }) => body.account));
  await noteHidden(ctx, me, was, now);
  for (const { id, body } of contacts) {
    if (body.hidePhoto === undefined && now.has(body.account)) {
      await updateContact(ctx, id, (each) => (each.hidePhoto === undefined ? { ...each, hidePhoto: true } : each));
    }
  }
}

/** Hides a contact's photo on the person's own screens, or shows it again: nobody else learns it (rule 63). */
export async function setPhotoHidden(ctx: LinksContext, id: string, hide: boolean): Promise<Changed> {
  let account: string | undefined;
  const changed = await updateContact(ctx, id, (body) => {
    account = body.account;
    return { ...body, hidePhoto: hide };
  });
  const device = changed.ok ? await ctx.device() : undefined;
  if (device !== undefined && account !== undefined) {
    const was = await readHidden(ctx, device.account());
    const now = new Set(was);
    if (hide) {
      now.add(account);
    } else {
      now.delete(account);
    }
    await noteHidden(ctx, device.account(), was, now);
  }
  return changed;
}

/**
 * Lets go of what a phone keeps of `account`'s photo: the link ended. It never fails the step that ended it: what stays is let go of by the
 * next read, as no contact has it.
 */
export async function forgetPhoto(ctx: LinksContext, account: string): Promise<void> {
  if (ctx.place !== "phone") {
    return;
  }
  try {
    const reader = await ctx.reader();
    const shelf = reader === undefined ? undefined : ctx.photos?.open(reader.account());
    if (reader === undefined || shelf === undefined) {
      return;
    }
    const state = shelf.state();
    shelf.drop(account);
    if (state.held[account] !== undefined) {
      const { [account]: _gone, ...held } = state.held;
      shelf.setState({ ...state, held });
    }
    const was = await readHidden(ctx, reader.account());
    await noteHidden(ctx, reader.account(), was, new Set([...was].filter((each) => each !== account)));
  } catch {
    appLog.record("people.links", { outcome: "failed", step: "forget_photo" });
  }
}
