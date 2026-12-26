// A contact's talk card, as this device holds it (crypto objects spec, rule 376): the public card their chats are sealed to. It is kept in this
// device's own store alone, under the contact's account id, as the exact bytes that passed, and only once this device's pin for them stands at the
// card's count of rotations: a card past the pin is of an identity the person hasn't been told of.
//
// The crypto core judges the card each time, with the line it was served with, the pin and the card held; this module does what each answer asks.
// Nothing here goes back to an older card, and only `held_broken` takes a held one away.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { forgetChatNotes, listContact } from "./people-notes.ts";
import { notePin, type PinWalk } from "./pin-history.ts";
import type { PinChecked, PinsDevice } from "./pin-keeper.ts";
import { isNewer, type TalkNumber } from "./talk-keys.ts";
import { inTurn } from "./turns.ts";

/** A card this device holds of a contact. */
export interface HeldCard extends TalkNumber {
  readonly card: Uint8Array;
}

/**
 * What this device seals to a contact with: `held`, the newest card that passed, none before one did. With `conflict`, nothing is sealed to
 * them though a card is held: two cards came under one number, and only a newer one that passes ends it. `refused` is why the card just served
 * wasn't taken, the core's code; `pin_behind`, it passed and the pin isn't at its count yet; `no_pin`, there is none to check it from;
 * `none_served`, the record had none.
 */
export interface ContactTalk {
  readonly held?: HeldCard;
  readonly conflict: boolean;
  readonly refused?: string;
}

/** A contact's record as the backend served it, with the talk card in it. */
export interface ServedTalk {
  readonly line: readonly Uint8Array[];
  readonly talk?: Uint8Array | undefined;
}

function cardKey(me: string, contact: string): string {
  return `sylo.people.talk.${me}.${contact}`;
}

/**
 * The note as kept for the link `link`. One of another link is none: the contact was removed since, here or on another of the person's devices,
 * and linked again, which starts from no card. One that doesn't read gives a held card of no bytes, which the core then calls broken, once
 * everything else passed.
 */
function keptOf(text: string | undefined, link: string): ContactTalk {
  if (text === undefined) {
    return { conflict: false };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  if (typeof member("link") === "string" && member("link") !== link) {
    return { conflict: false };
  }
  const [card, rotations, n] = [member("card"), member("rotations"), member("n")];
  const bytes = typeof card === "string" ? decodeBase64url(card) : undefined;
  const isNumbered = Number.isSafeInteger(rotations) && Number.isSafeInteger(n);
  return {
    held: { card: bytes ?? new Uint8Array(), rotations: isNumbered ? Number(rotations) : 0, n: isNumbered ? Number(n) : 0 },
    conflict: member("conflict") === true,
  };
}

async function keep(store: DeviceStore, me: string, { contact, link }: ContactRead, { held, conflict }: ContactTalk): Promise<void> {
  const key = cardKey(me, contact);
  if (held === undefined) {
    await store.delete(key);
    return;
  }
  await listContact(store, me, contact);
  const { card, rotations, n } = held;
  await store.set(key, JSON.stringify({ link, card: encodeBase64url(card), rotations, n, ...(conflict ? { conflict } : {}) }));
}

/** What `me` holds of `contact` (each base64url), linked with them by the invite `link`, with nothing asked or checked. */
export async function heldTalk(store: DeviceStore, me: string, contact: string, link: string): Promise<ContactTalk> {
  return keptOf(await store.get(cardKey(me, contact)), link);
}

/** A contact's record as read, and what this device holds of them. */
export interface ContactRead {
  /** The contact's account id, base64url. */
  readonly contact: string;
  /** The invite the two are linked by, as the `contact` record names it: a card held under another is of a link that was ended. */
  readonly link: string;
  /** The pin the person's records keep for them; undefined where there is none. */
  readonly pin: Uint8Array | undefined;
  readonly served: ServedTalk;
  /**
   * The newest of the contact's cards in the two's chat's log at a statement this device bore out (rule 381), where there is one: what takes a
   * broken held card's place.
   */
  readonly inLog?: HeldCard | undefined;
}

/** Checks the talk card a contact's record came with, keeps it when it may be, and says what to seal to them with now. */
export function takeContactCard(store: DeviceStore, device: PinsDevice, read: ContactRead): Promise<ContactTalk> {
  const me = encodeBase64url(device.account());
  const key = cardKey(me, read.contact);
  return inTurn(store, key, async () => {
    const was = keptOf(await store.get(key), read.link);
    const now = judge(device, read, was);
    if (now.held !== was.held || now.conflict !== was.conflict) {
      await keep(store, me, read, now);
    }
    return now;
  });
}

type PinHeld = Extract<PinChecked, { ok: true }>;
type Check = (held: HeldCard | undefined) => ReturnType<NonNullable<PinsDevice["checkTalkCard"]>>;

function judge(device: PinsDevice, read: ContactRead, was: ContactTalk): ContactTalk {
  const card = read.served.talk;
  const pin = pinHeld(device, read);
  if (pin === undefined) {
    return { ...was, refused: "no_pin" };
  }
  if (card === undefined || device.checkTalkCard === undefined) {
    return { ...was, refused: card === undefined ? "none_served" : "update" };
  }
  const asked = { contact: pin.contact, line: read.served.line, pin: read.pin ?? new Uint8Array(), card };
  const check: Check = (held) => device.checkTalkCard?.({ ...asked, held: held?.card }) ?? { ok: false, code: "update" };
  const checked = check(was.held);
  if (checked.ok) {
    return taken(pin, card, checked, was);
  }
  if (checked.code === "held_broken") {
    return mended(check, read.inLog, was, (number, held) => taken(pin, card, number, held));
  }
  return { ...was, conflict: was.conflict || checked.code === "card_conflict", refused: checked.code };
}

/** The pin this device's records keep for the contact, where it passes its check and is theirs. */
function pinHeld(device: PinsDevice, { pin, contact }: ContactRead): PinHeld | undefined {
  const checked = pin === undefined ? undefined : device.checkContactPin(pin);
  return checked?.ok === true && encodeBase64url(checked.contact) === contact ? checked : undefined;
}

/**
 * The line and the card passed every check before `held_broken`, so the held card itself is damaged, and no server can say so. The check runs once
 * more, on the same answer, with the chat's own newest in the held one's place, or nothing.
 */
function mended(check: Check, inLog: HeldCard | undefined, was: ContactTalk, take: (number: TalkNumber, held: ContactTalk) => ContactTalk): ContactTalk {
  const held: ContactTalk = { ...(inLog === undefined ? {} : { held: inLog }), conflict: false };
  const again = check(inLog);
  // a conflict under the number the damaged one had still waits for a newer card
  const conflict = was.conflict && was.held !== undefined && !(again.ok && isNewer(again, was.held));
  return again.ok ? { ...take(again, held), conflict } : { ...held, conflict: conflict || again.code === "card_conflict", refused: again.code };
}

/** A card that passed: held from now on once the pin stands at its count, and ending a conflict only when it is newer than the one held. */
function taken(pin: PinHeld, card: Uint8Array, number: TalkNumber, was: ContactTalk): ContactTalk {
  if (pin.rotations !== number.rotations) {
    return { ...was, refused: "pin_behind" };
  }
  if (was.held !== undefined && !isNewer(number, was.held)) {
    // the very card held, since any other of its number is a conflict and an older one is refused
    return was;
  }
  return { held: { card, rotations: number.rotations, n: number.n }, conflict: false };
}

/** Deletes the card held of a contact, as removing them does: linking again starts from none. */
export function forgetContactCard(store: DeviceStore, me: string, contact: string): Promise<void> {
  const key = cardKey(me, contact);
  return inTurn(store, key, () => store.delete(key));
}

/** What this device notes of its contacts for their chats, as the pins and the links are kept: only in a build that keeps talk keys up. */
export interface ContactNotes {
  /** A pin of `contact` passed its check here, with the walk that led to it when this device just signed it. */
  pinned(device: PinsDevice, contact: string, pin: PinChecked, walk?: PinWalk): Promise<void>;
  /** A contact's record was read: the talk card it came with is taken where it may be. */
  served(device: PinsDevice, read: ContactRead): Promise<void>;
  /** The contact is removed: the card held of them goes. Where the pins stood stays (./pin-history.ts). */
  removed(me: string, contact: string): Promise<void>;
}

/** Those notes with what ends them all, as the device itself holds them (core/device/this-device.ts). */
export interface DeviceNotes extends ContactNotes {
  /** The device leaves the account `me`, removed or signed out by a lock-out, and keeps nothing of it: every note goes (./people-notes.ts). */
  left(me: string): Promise<void>;
}

/** The notes in `store`. A note that can't be written never stops what is being kept: a later pass over the same pin or record writes it. */
export function contactNotes(store: DeviceStore): DeviceNotes {
  /** The pins noted in this run, so a pass over pins that haven't moved reads and writes nothing. */
  const noted = new Map<string, string>();
  return {
    pinned: async (device, contact, pin, walk) => {
      if (!pin.ok || pin.first === undefined || encodeBase64url(pin.contact) !== contact) {
        return;
      }
      const me = encodeBase64url(device.account());
      const place = `${pin.n}:${encodeBase64url(pin.line)}:${pin.rotations}`;
      if (noted.get(`${me}.${contact}`) === place) {
        return;
      }
      await notePin(store, me, contact, { first: pin.first, n: pin.n, line: pin.line, rotations: pin.rotations }, walk)
        .then(() => noted.set(`${me}.${contact}`, place))
        .catch(() => undefined);
    },
    served: async (device, read) => {
      await takeContactCard(store, device, read).catch(() => undefined);
    },
    removed: (me, contact) => forgetContactCard(store, me, contact).catch(() => undefined),
    left: async (me) => {
      // a phone that joins the account again in this run notes its pins afresh
      for (const each of [...noted.keys()].filter((key) => key.startsWith(`${me}.`))) {
        noted.delete(each);
      }
      await forgetChatNotes(store, me).catch(() => undefined);
    },
  };
}
