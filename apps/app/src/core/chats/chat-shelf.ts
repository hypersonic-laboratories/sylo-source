// The shelf this phone's chats lie on: a store of its own in a folder that no backup of the phone holds, sealed by this device under a scope that no intent
// names, so no Sylo is given its keys (crypto objects spec, rule 199). It is wiped when the person signs out, when another account signs in, when this device was
// removed, and when the account's device is erased here; never because the phone's store wouldn't be read just then, as what waits to be sent is nowhere else.
// A build without that folder (the web, the desktop, an older phone build) has none, and keeps no chats.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { onCacheSealer, onCacheWipe } from "../cache/cache.ts";
import { type CacheLimits, type CacheSealer, ownerOn, SealedCache } from "../cache/sealed-cache.ts";
import { privateShelfNamed, shelfNamed } from "../cache/shelf.ts";
import { KeptChats } from "./kept-chats.ts";

const CHATS_SHELF = "sylo-chats";
/** A shelf of its own for the one word that a wipe of the chats' is owed: the phone refused it. */
const OWED_SHELF = "sylo-chats-owed";
const OWED = "wipe";
/** Nothing is let go for room: what was checked of a chat isn't to be had again as it was, and what waits to be sent is nowhere else. */
export const CHAT_LIMITS: CacheLimits = { total: Number.POSITIVE_INFINITY, slot: Number.POSITIVE_INFINITY };
/** A slot no store writes: what the seal is tried with. */
const TRIED = "tried";

/** The part of an open device that keeps chats. */
export interface ChatsDevice {
  readonly id: Uint8Array;
  account(): Uint8Array;
  sealChats(name: string, slot: string, plaintext: Uint8Array): Uint8Array | undefined;
  openChats(name: string, slot: string, envelope: Uint8Array): Uint8Array | undefined;
}

/** The store can't be had just now, and is to be tried again: this device's keys don't open, or the phone won't read it or make a wipe that comes first. */
export class ChatsShut extends Error {
  constructor(message = "this device can't open its chats now", options?: ErrorOptions) {
    super(message, options);
    this.name = "ChatsShut";
  }
}

function attempt(run: () => Uint8Array | undefined): Uint8Array | undefined {
  try {
    return run();
  } catch {
    return;
  }
}

/** The store's seal. One that opens nothing at all throws, so a store is never taken for damaged, and let go, while the keys are what's missing. */
function sealerOf(device: ChatsDevice, name: string): CacheSealer {
  const seal = (slot: string, plaintext: Uint8Array): Uint8Array | undefined => attempt(() => device.sealChats(name, slot, plaintext));
  const open = (slot: string, envelope: Uint8Array): Uint8Array | undefined => attempt(() => device.openChats(name, slot, envelope));
  const isShut = (): boolean => {
    const sealed = seal(TRIED, new Uint8Array(1));
    return sealed === undefined || open(TRIED, sealed) === undefined;
  };
  return {
    owner: `${encodeBase64url(device.account())}.${name}`,
    seal,
    open: (slot, envelope) => {
      const plaintext = open(slot, envelope);
      if (plaintext === undefined && isShut()) {
        throw new ChatsShut();
      }
      return plaintext;
    },
  };
}

let opened: KeptChats | undefined;
/** A wipe was refused in this run, whether or not the phone took the word of it. */
let isOwed = false;

/** The account (base64url) in a shelf's owner: what stands before its device's id. */
const accountIn = (owner: string): string => owner.slice(0, owner.indexOf("."));

/** Whose store lies on this phone; none when there is none, or when the phone won't say. */
function accountHere(): string | undefined {
  try {
    const shelf = privateShelfNamed(CHATS_SHELF);
    const owner = shelf === undefined ? undefined : ownerOn(shelf);
    return owner === undefined ? undefined : accountIn(owner);
  } catch {
    return;
  }
}

/** Whether a wipe was refused, in this run or in an earlier one, and not made since. */
const owesWipe = (): boolean => isOwed || shelfNamed(OWED_SHELF)?.getText(OWED) !== undefined;

/** Wipes the store, and says whether that is done. One the phone refuses, or a store it can't reach, is owed: nothing is kept there until it is wiped. */
function wiped(): boolean {
  opened?.close();
  opened = undefined;
  try {
    const shelf = privateShelfNamed(CHATS_SHELF);
    if (shelf === undefined) {
      throw new Error("the store can't be reached");
    }
    shelf.clear();
    if (owesWipe()) {
      shelfNamed(OWED_SHELF)?.remove(OWED);
    }
    isOwed = false;
  } catch {
    isOwed = true;
    try {
      shelfNamed(OWED_SHELF)?.setText(OWED, "1");
    } catch {
      // this run knows it; after it, what is left is sealed, and opens for its own account alone
    }
  }
  return !isOwed;
}

/**
 * Opens the store for this device, closing the one that was open. A phone that locked another device out has a new id and goes on with the store it had, under
 * the id that was begun with. None where the shelf isn't to be had. A wipe that was refused is taken up here first, and another account's store is wiped.
 *
 * @throws ChatsShut while the device's keys don't open, or while the phone refuses that wipe or a read of the store.
 */
export function openKeptChats(device: ChatsDevice): KeptChats | undefined {
  opened?.close();
  opened = undefined;
  const shelf = privateShelfNamed(CHATS_SHELF);
  if (shelf === undefined) {
    return;
  }
  const account = encodeBase64url(device.account());
  try {
    if ((owesWipe() || (accountHere() ?? account) !== account) && !wiped()) {
      throw new Error("the phone refuses the wipe that comes first");
    }
    const owner = ownerOn(shelf);
    const name = owner === undefined ? encodeBase64url(device.id) : owner.slice(owner.indexOf(".") + 1);
    opened = new KeptChats(new SealedCache(shelf, sealerOf(device, name), CHAT_LIMITS));
    return opened;
  } catch (cause) {
    throw new ChatsShut("the store of this device's chats can't be had now", { cause });
  }
}

/** Wipes the store, whoever's it is and whether or not it is open: at once, or before the next one opens (`openKeptChats`) when the phone refuses it now. */
export function wipeChats(): void {
  wiped();
}

/** Wipes the store when it is `account`'s (base64url): its device is erased from this phone. */
export function wipeChatsOf(account: string): void {
  if (accountHere() === account) {
    wipeChats();
  }
}

/** Makes the wipe that an earlier run, or this one, was refused. */
function takeUpWipe(): void {
  try {
    if (owesWipe()) {
      wipeChats();
    }
  } catch {
    // the phone won't say whether one is owed: it's asked again before the store opens
  }
}

onCacheWipe(({ next, isUnsure }) => {
  if (isUnsure === true) {
    takeUpWipe();
    return;
  }
  const here = accountHere();
  // a lock-out made on this phone gives its device a new id, and the cache a new owner of the same account: what waits to be sent stays
  if (next === undefined || (here !== undefined && here !== accountIn(next))) {
    wipeChats();
  }
});

// The cache opens for whoever signs in, who may never open a chat. Where it was closed already, no wipe of it says that somebody else came.
onCacheSealer(({ owner }) => {
  const here = accountHere();
  if (here !== undefined && here !== accountIn(owner)) {
    wipeChats();
  }
});
