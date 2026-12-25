// The furthest pin this device has met of each contact (the people spec, rule 35; crypto objects spec, rules 349 and 350). The pins lie in the person's own
// records, which the backend serves, and it can serve an older version of one. A pin from before a contact locked a device out still passes its check,
// and from there a handoff signed by the very device they locked out would pass too. So this device keeps the furthest pin itself, walks from that one
// and from none behind it, and hands none over that is, as it takes no version of a vault item before the highest it met (rule 123).
//
// The pins are held against each other, never the records' versions: an old pin written back under a new version is an old pin. A pin counts here as it
// does anywhere (rule 349): while it passes its check, or, after a lock-out of the account's own, where this device signed it itself. One that doesn't
// count holds back no pin that passes, or a device since locked out could end a contact for good with a pin of any number.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";

/** Where a pin says it stands on a contact's line, and when it was signed. */
export interface PinPlace {
  /** The id of the line's statement 0, and the number and id of the statement the pin was signed at. */
  readonly first: Uint8Array;
  readonly n: number;
  readonly line: Uint8Array;
  /** How many devices the contact had locked out there, and the epoch of the newest card met of that identity. */
  readonly rotations: number;
  readonly epoch: number;
  readonly at: number;
}

/** What says where a pin stands and whether it counts: this device's own chain (`PinsDevice`). */
export interface PinReader {
  account(): Uint8Array;
  /** Where `pin` says it stands, with nothing checked; undefined for what isn't a pin of `contact`'s. */
  pinPlace(contact: Uint8Array, pin: Uint8Array): PinPlace | undefined;
  /** The core's check of `pin` as it counts now. */
  checkContactPin(pin: Uint8Array): { readonly ok: true; readonly contact: Uint8Array } | { readonly ok: false };
  /** Whether a walk may start from `pin`: one that passes its check, or one this device signed itself before a lock-out of the account's own (rule 349). */
  isPinStart(contact: Uint8Array, pin: Uint8Array): boolean;
}

/** A contact's note: the furthest pin met, when it was met here, and the first ids of the lines before the one it stands on. */
interface Note {
  readonly pin: Uint8Array;
  readonly met: number;
  readonly before: readonly string[];
}

/** What a link is made from: the first id its proof gave, when the person asked for it, and the pins the records keep and the person's Sylo holds, if any. */
export interface LinkStart {
  readonly firstId: Uint8Array;
  readonly asked: number;
  readonly kept: Uint8Array | undefined;
  readonly sylo: Uint8Array | undefined;
}

/** A link the person asked for before a pin of another line of the contact's was signed: it stands for a line that ended. */
export const OLD_LINK = "old_link";

export type LinkFrom =
  | {
      readonly ok: true;
      /** The pin the link is walked from; none for one walked from the first id its proof gave. */
      readonly from: Uint8Array | undefined;
      /** The first ids (b64u) of the contact's lines that end with this link. */
      readonly ended: readonly string[];
    }
  | { readonly ok: false; readonly code: typeof OLD_LINK };

/** A pin met of a contact's: where it stands, and whether a walk may start from it. */
interface Met {
  readonly pin: Uint8Array;
  readonly place: PinPlace;
  readonly counts: boolean;
}

const isSame = (one: Uint8Array, two: Uint8Array): boolean => one.length === two.length && one.every((byte, at) => byte === two[at]);

/** Whether `pin` passes its check now, and is `contact`'s. */
function isGood(device: PinReader, contact: Uint8Array, pin: Uint8Array): boolean {
  const checked = device.checkContactPin(pin);
  return checked.ok && isSame(checked.contact, contact);
}

/** Whether `one` can stand at `other` or further along the same line. On one line the lock-outs never grow fewer, and a number has one statement. */
function reaches(one: PinPlace, other: PinPlace): boolean {
  if (one.n === other.n) {
    return isSame(one.line, other.line) && one.epoch >= other.epoch;
  }
  return one.n > other.n && one.rotations >= other.rotations;
}

/** The note of one contact: `sylo.people.furthest.<account>.<contact>`; under the account alone, the list of the contacts that have one. */
const noteKey = (me: string, contact?: string): string => `sylo.people.furthest.${me}${contact === undefined ? "" : `.${contact}`}`;

export class FurthestPins {
  readonly #store: DeviceStore;
  readonly #now: () => number;
  /** The notes as read, and as they stand since. */
  readonly #notes = new Map<string, Note | undefined>();
  /** Those still to be written: one that couldn't be counts here all the same, and is written when the contact is next gone on from. */
  readonly #unwritten = new Set<string>();
  #writing: Promise<void> = Promise.resolve();

  constructor(store: DeviceStore, now: () => number = () => Date.now()) {
    this.#store = store;
    this.#now = now;
  }

  /**
   * The pin to go on from for `contact`: the furthest of the one the records keep, the one the person's Sylo holds and the one noted, which is noted from
   * then on where it is good. Undefined where there is none to go on from: the records' is no pin of theirs, or two are of lines of which this device can't
   * say which one ended. One that is given and is no start is refused by the walk (`no_start`). It throws when the note can't be read: nothing is signed or
   * handed over on a guess about it.
   */
  async from(
    device: PinReader,
    contact: Uint8Array,
    given: { readonly kept: Uint8Array; readonly sylo?: Uint8Array | undefined },
  ): Promise<Uint8Array | undefined> {
    await this.#read(device, contact);
    const note = this.#noted(device, contact);
    const best = withSylo(device, contact, note, given.sylo, chosen(device, contact, note, given.kept));
    if (best !== undefined && note !== undefined && isSame(best, note.pin)) {
      await this.#write(device, contact);
    } else if (best !== undefined && isGood(device, contact, best)) {
      await this.#keep(device, contact, note, best);
    }
    return best;
  }

  /**
   * Where a link with `contact` begins. An invite the backend serves as if it were still to be completed is walked like any pass: from the furthest pin known
   * of its line. On another line, or where the pin noted counts no more, the link starts over only where the person asked for it since: after each pin it
   * replaces was signed or met here, whichever was earlier, since the clock that signed one may have run ahead; or, for one that doesn't count, after it was
   * met, whatever its signer wrote in it.
   */
  async toLink(device: PinReader, contact: Uint8Array, { firstId, asked, kept, sylo }: LinkStart): Promise<LinkFrom> {
    await this.#read(device, contact);
    const note = this.#noted(device, contact);
    const [first, before] = [encodeBase64url(firstId), note?.before ?? []];
    const met = [note?.pin, sylo, kept].flatMap((pin) => metAt(device, contact, pin));
    const from = furthestOf(met.filter(({ place, counts }) => counts && isSame(place.first, firstId)));
    const replaced = met.filter(({ pin, place, counts }) =>
      counts ? !(isSame(place.first, firstId) || before.includes(encodeBase64url(place.first))) : from === undefined && pin === note?.pin,
    );
    const since = replaced.map(({ pin, place, counts }) => {
      const here = pin === note?.pin ? note.met : Number.POSITIVE_INFINITY;
      return counts ? Math.min(place.at, here) : here;
    });
    if (before.includes(first) || since.some((at) => asked <= at)) {
      return { ok: false, code: OLD_LINK };
    }
    return { ok: true, from: from?.pin, ended: met.map(({ place }) => encodeBase64url(place.first)).filter((line) => line !== first) };
  }

  /**
   * Notes a pin this device just signed, before it goes to the records or anywhere. False, and nothing noted, for one that the pin noted by now doesn't
   * lead to: it goes nowhere. `ended`, where the two just linked: the contact's lines that end with it, so that the pin may begin another.
   */
  async signed(device: PinReader, contact: Uint8Array, pin: Uint8Array, ended?: readonly string[]): Promise<boolean> {
    await this.#read(device, contact);
    const note = this.#noted(device, contact);
    const was = note === undefined ? undefined : device.pinPlace(contact, note.pin);
    const now = device.pinPlace(contact, pin);
    if (now === undefined) {
      return false;
    }
    if (note !== undefined && was !== undefined) {
      const isOnward = isSame(was.first, now.first) ? reaches(now, was) || !device.isPinStart(contact, note.pin) : ended !== undefined;
      if (!isOnward) {
        return false;
      }
    }
    await this.#keep(device, contact, note, pin, ended);
    return true;
  }

  /** The account `me` (base64url) leaves this device, or is deleted: what was noted of its contacts goes with it, the list of them last. */
  async forget(me: string): Promise<void> {
    for (const key of [...this.#notes.keys()].filter((each) => each.startsWith(noteKey(me)))) {
      this.#notes.delete(key);
      this.#unwritten.delete(key);
    }
    await this.#queued(async () => {
      for (const contact of await this.#listed(me)) {
        await this.#store.delete(noteKey(me, contact));
      }
      await this.#store.delete(noteKey(me));
    });
  }

  /** The note as it stands at this moment. Read with nothing awaited between it and what is noted next, or the further of two pins could be lost. */
  #noted(device: PinReader, contact: Uint8Array): Note | undefined {
    return this.#notes.get(noteKey(encodeBase64url(device.account()), encodeBase64url(contact)));
  }

  /** Has the note read from the store, once. One that can't be read throws, and is asked for again the next time. */
  async #read(device: PinReader, contact: Uint8Array): Promise<void> {
    const key = noteKey(encodeBase64url(device.account()), encodeBase64url(contact));
    if (this.#notes.has(key)) {
      return;
    }
    const note = readNote(await this.#store.get(key));
    // one noted while this was read is newer
    if (!this.#notes.has(key)) {
      this.#notes.set(key, note);
    }
  }

  /** Notes `pin` in the place of `was`, the note it was just held against, and that the lines `ended` are over. */
  #keep(device: PinReader, contact: Uint8Array, was: Note | undefined, pin: Uint8Array, ended: readonly string[] = []): Promise<void> {
    const [old, now] = [was === undefined ? undefined : device.pinPlace(contact, was.pin), device.pinPlace(contact, pin)];
    const over = old === undefined || now === undefined || isSame(old.first, now.first) ? [] : [encodeBase64url(old.first)];
    const note: Note = { pin, met: this.#now(), before: [...new Set([...(was?.before ?? []), ...over, ...ended])] };
    const key = noteKey(encodeBase64url(device.account()), encodeBase64url(contact));
    this.#notes.set(key, note);
    this.#unwritten.add(key);
    return this.#write(device, contact);
  }

  /** Writes the note as it stands, where it is still to be. A store that takes none stops nothing: what is held here counts. */
  #write(device: PinReader, contact: Uint8Array): Promise<void> {
    const [me, id] = [encodeBase64url(device.account()), encodeBase64url(contact)];
    const key = noteKey(me, id);
    return this.#queued(async () => {
      const note = this.#notes.get(key);
      if (note === undefined || !this.#unwritten.has(key)) {
        return;
      }
      const listed = await this.#listed(me);
      if (!listed.includes(id)) {
        // the list first: a stop leaves a name with no note, never a note with no name
        await this.#store.set(noteKey(me), JSON.stringify([...listed, id]));
      }
      await this.#store.set(key, JSON.stringify({ ...note, pin: encodeBase64url(note.pin) }));
      if (this.#notes.get(key) === note) {
        this.#unwritten.delete(key);
      }
    }).catch(() => undefined);
  }

  /** The contacts of `me` with a note. A list that can't be read throws, so it is never written over. */
  async #listed(me: string): Promise<readonly string[]> {
    const value = parsed(await this.#store.get(noteKey(me)));
    return Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];
  }

  /** One change of the store at a time, in order. */
  #queued(change: () => Promise<void>): Promise<void> {
    const done = this.#writing.then(change);
    this.#writing = done.catch(() => undefined);
    return done;
  }
}

/** Where `pin` stands, if it is one of the contact's. */
function metAt(device: PinReader, contact: Uint8Array, pin: Uint8Array | undefined): readonly Met[] {
  const place = pin === undefined ? undefined : device.pinPlace(contact, pin);
  return pin === undefined || place === undefined ? [] : [{ pin, place, counts: device.isPinStart(contact, pin) }];
}

/** The furthest of pins of one line; of two that don't lead to each other, the first. */
function furthestOf(met: readonly Met[]): Met | undefined {
  return met.reduce<Met | undefined>(
    (best, each) => (best === undefined || (reaches(each.place, best.place) && !reaches(best.place, each.place)) ? each : best),
    undefined,
  );
}

/**
 * The furthest of the pin noted and the one the records keep, `kept`; undefined where nothing is noted and that one is no pin of the contact's, and where
 * the two are of lines of which this device can't say which one ended.
 */
function chosen(device: PinReader, contact: Uint8Array, note: Note | undefined, kept: Uint8Array): Uint8Array | undefined {
  const was = note === undefined ? undefined : device.pinPlace(contact, note.pin);
  const now = device.pinPlace(contact, kept);
  if (note === undefined || was === undefined || isSame(kept, note.pin)) {
    return now === undefined ? undefined : kept;
  }
  if (now === undefined) {
    return note.pin;
  }
  const noted = { pin: note.pin, place: was, counts: device.isPinStart(contact, note.pin) };
  const theirs = { pin: kept, place: now, counts: isGood(device, contact, kept) };
  return isSame(was.first, now.first) ? furtherOf(noted, theirs) : ofTwoLines(noted, theirs, note.before);
}

/** Of the pin noted and the records', on one line. One that is stale too is gone on from only where it is further: at the same place, the one noted may be this device's own. */
function furtherOf(noted: Met, theirs: Met): Uint8Array {
  const isOn = reaches(theirs.place, noted.place);
  const isFurther = theirs.counts ? !noted.counts || isOn : isOn && !reaches(noted.place, theirs.place);
  return isFurther ? theirs.pin : noted.pin;
}

/**
 * Of the pin noted and the records' of another line. Signed later, the two linked again on another device. Signed earlier, it may be a line that ended or a
 * clock that ran behind: then neither, since another device that knows better would only be written over.
 */
function ofTwoLines(noted: Met, theirs: Met, before: readonly string[]): Uint8Array | undefined {
  if (before.includes(encodeBase64url(theirs.place.first)) || (noted.counts && !theirs.counts)) {
    return noted.pin;
  }
  return !noted.counts || theirs.place.at > noted.place.at ? theirs.pin : undefined;
}

/** `best`, or the pin the Sylo holds where that is further. One of a line not met here yet, signed later than `best`, says that the line of `best` ended. */
function withSylo(
  device: PinReader,
  contact: Uint8Array,
  note: Note | undefined,
  sylo: Uint8Array | undefined,
  best: Uint8Array | undefined,
): Uint8Array | undefined {
  if (sylo !== undefined && best !== undefined && isSame(sylo, best)) {
    return best;
  }
  const theirs = sylo === undefined ? undefined : device.pinPlace(contact, sylo);
  const ours = best === undefined ? undefined : device.pinPlace(contact, best);
  if (sylo === undefined || best === undefined || theirs === undefined || ours === undefined || !isGood(device, contact, sylo)) {
    return best;
  }
  if (!isSame(theirs.first, ours.first)) {
    const isEnded = note?.before.includes(encodeBase64url(theirs.first)) === true || theirs.at < ours.at;
    return isEnded ? best : undefined;
  }
  const isFurther = !device.isPinStart(contact, best) || (reaches(theirs, ours) && !reaches(ours, theirs));
  return isFurther ? sylo : best;
}

function parsed(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return undefined;
  }
}

function readNote(text: string | undefined): Note | undefined {
  const value = parsed(text);
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const [pin, met, before] = [member("pin"), member("met"), member("before")];
  const bytes = typeof pin === "string" ? decodeBase64url(pin) : undefined;
  const lines = Array.isArray(before) ? before.filter((each) => typeof each === "string") : [];
  return bytes === undefined ? undefined : { pin: bytes, met: typeof met === "number" ? met : 0, before: lines };
}
