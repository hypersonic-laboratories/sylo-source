// The shelf this phone's chats lie on: a store of its own in a folder that no backup of the phone holds, sealed by this device under a scope that no intent
// names, so no Sylo is given its keys (crypto objects spec, rule 199). It is wiped when the person signs out, when another account signs in, when this device was
// removed, and when the account's device is erased here; never because the phone's store wouldn't be read just then, as what waits to be sent is nowhere else.
// In the desktop window the shelf is the app's own store in its data folder, which Time Machine leaves out, sealed here the same way (core/cache/window-shelf.ts;
// the chats spec, rule 54.1). In a browser with chats it is a database of its own in the app origin's IndexedDB, holding only envelopes its key page sealed
// under `vault`, one tab at a time (core/cache/shelf.ts `preparePrivateShelf`; rule 55.5); a wipe there deletes it on disk where the page didn't load it. An
// older phone or desktop build, which has no such folder, has none, and keeps no chats.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { onCacheSealer, onCacheWipe } from "../cache/cache.ts";
import { type CacheShelf, ownerOn } from "../cache/sealed-cache.ts";
import { preparePrivateShelf, privateShelfNamed, shelfNamed, wipeBrowserShelf } from "../cache/shelf.ts";
import { KeptChats } from "./kept-chats.ts";
import { type ChatsSealer, SealedChats } from "./sealed-chats.ts";

const CHATS_SHELF = "sylo-chats";
/** A shelf of its own for the one word that a wipe of the chats' is owed: the phone refused it. */
const OWED_SHELF = "sylo-chats-owed";
/** The word's key: one the sealed cache never writes, and a name the desktop app's store takes (core/cache/window-shelf.ts). */
const OWED = "wipe";
/** A slot no store writes: what the seal is tried with. */
const TRIED = "tried";
/**
 * How long the next open waits for the store before it to write what it took (`settled`). A browser's seal is its key page's answer, which may never come (a
 * page gone, or stuck): past this the store before is let go of, what it hadn't written with it, and the open goes on.
 */
export const SETTLE_MOST_MS = 15_000;

/** The part of an open device that keeps chats. Its seal and its open answer by promise: a browser's keys answer from another origin's frame. */
export interface ChatsDevice {
  readonly id: Uint8Array;
  account(): Uint8Array;
  sealChats(name: string, slot: string, plaintext: Uint8Array): Promise<Uint8Array | undefined>;
  openChats(name: string, slot: string, envelope: Uint8Array): Promise<Uint8Array | undefined>;
}

/** The store can't be had just now, and is to be tried again: this device's keys don't open, or the phone won't read it or make a wipe that comes first. */
export class ChatsShut extends Error {
  constructor(message = "this device can't open its chats now", options?: ErrorOptions) {
    super(message, options);
    this.name = "ChatsShut";
  }
}

async function attempt(run: () => Promise<Uint8Array | undefined>): Promise<Uint8Array | undefined> {
  try {
    return await run();
  } catch {
    return;
  }
}

/** The store's seal. One that opens nothing at all throws, so a store is never taken for damaged, and let go, while the keys are what's missing. */
function sealerOf(device: ChatsDevice, name: string): ChatsSealer {
  const seal = (slot: string, plaintext: Uint8Array): Promise<Uint8Array | undefined> => attempt(() => device.sealChats(name, slot, plaintext));
  const open = (slot: string, envelope: Uint8Array): Promise<Uint8Array | undefined> => attempt(() => device.openChats(name, slot, envelope));
  const isShut = async (): Promise<boolean> => {
    const sealed = await seal(TRIED, new Uint8Array(1));
    return sealed === undefined || (await open(TRIED, sealed)) === undefined;
  };
  return {
    owner: `${encodeBase64url(device.account())}.${name}`,
    seal,
    open: async (slot, envelope) => {
      const plaintext = await open(slot, envelope);
      if (plaintext === undefined && (await isShut())) {
        throw new ChatsShut();
      }
      return plaintext;
    },
  };
}

/** The store given last, open or closed: until another is given, a wipe lets go of what it took and hasn't written yet. */
let opened: KeptChats | undefined;
/** A wipe was refused in this run, whether or not the phone took the word of it. */
let isOwed = false;
/**
 * How many times the store was wiped, or began to be opened: an open reads the whole store before it gives it, and one that a wipe or a later open came
 * during gives nothing, as what it read may be what the wipe took away.
 */
let wipes = 0;
let openings = 0;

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

/**
 * Where the word that a wipe is owed lies, so it outlives the run: on a phone, a store of its own beside the chats'. The desktop window has no such store
 * that its page can read at once (its web shelves load later, from IndexedDB), so it lies in the chats' own store, under a key the sealed cache never
 * reads, and goes with the rest at the wipe it stands for.
 */
const owedShelf = (): CacheShelf | undefined => shelfNamed(OWED_SHELF) ?? privateShelfNamed(CHATS_SHELF);

/** Whether a wipe was refused, in this run or in an earlier one, and not made since. */
const owesWipe = (): boolean => isOwed || owedShelf()?.getText(OWED) !== undefined;

/** Wipes the store, and says whether that is done. One the phone refuses, or a store it can't reach, is owed: nothing is kept there until it is wiped. */
function wiped(): boolean {
  wipes += 1;
  opened?.discard();
  opened = undefined;
  try {
    const shelf = privateShelfNamed(CHATS_SHELF);
    // a browser's store this page didn't load is deleted on disk, where it lies whoever's it is
    if (shelf === undefined && !wipeBrowserShelf(CHATS_SHELF)) {
      throw new Error("the store can't be reached");
    }
    shelf?.clear();
    if (owesWipe()) {
      owedShelf()?.remove(OWED);
    }
    isOwed = false;
  } catch {
    isOwed = true;
    try {
      owedShelf()?.setText(OWED, "1");
    } catch {
      // this run knows it; after it, what is left is sealed, and opens for its own account alone
    }
  }
  return !isOwed;
}

/**
 * Opens the store for this device, closing the one that was open. A phone that locked another device out has a new id and goes on with the store it had, under
 * the id that was begun with. None where the shelf isn't to be had. A wipe that was refused is taken up here first, and another account's store is wiped.
 * Every slot is opened before it is given (./sealed-chats.ts); a wipe, or another open, while that goes leaves this one with nothing. The store closed here
 * writes what it took first, so nothing the engine was told is kept is lost to this one: a wipe or another account's sign-in lets go of it instead.
 *
 * @throws ChatsShut while the device's keys don't open, while the phone refuses that wipe or a read of the store, or when a wipe or another open came meanwhile.
 */
export async function openKeptChats(device: ChatsDevice): Promise<KeptChats | undefined> {
  const before = opened;
  before?.close();
  openings += 1;
  const opening = openings;
  // a browser's store is read from its IndexedDB first; a phone's and the window's are there at once
  const loading = privateShelfNamed(CHATS_SHELF) === undefined ? browserShelf(opening) : undefined;
  if (loading !== undefined) {
    await loading;
  }
  const shelf = privateShelfNamed(CHATS_SHELF);
  if (shelf === undefined) {
    return;
  }
  const account = encodeBase64url(device.account());
  let cache: SealedChats;
  let wipesBefore: number;
  try {
    if ((owesWipe() || (accountHere() ?? account) !== account) && !wiped()) {
      throw new Error("the phone refuses the wipe that comes first");
    }
    wipesBefore = wipes;
    // what the store before took goes to the shelf before this one reads it: the same account's, as another's was wiped just above
    await settledWithin(before);
    if (wipes !== wipesBefore || openings !== opening) {
      throw new Error("the store was wiped or opened again while the one before wrote what it took");
    }
    const owner = ownerOn(shelf);
    const name = owner === undefined ? encodeBase64url(device.id) : owner.slice(owner.indexOf(".") + 1);
    cache = await SealedChats.open(shelf, sealerOf(device, name));
  } catch (cause) {
    throw new ChatsShut("the store of this device's chats can't be had now", { cause });
  }
  if (wipes !== wipesBefore || openings !== opening) {
    // what was read may be what the wipe took, and the store is the later open's to give: nothing of this one touches the shelf
    cache.discard();
    throw new ChatsShut("the store of this device's chats was wiped or opened again while it was read");
  }
  // the store's now: the shelf is made what it found, before anything is read or written of it
  cache.settle();
  const store = new KeptChats(cache);
  opened = store;
  return store;
}

/**
 * A browser's store, read from its IndexedDB, by this tab alone (core/cache/shelf.ts `preparePrivateShelf`).
 *
 * @throws ChatsShut while another tab of the app holds it, which is tried again later, or when a wipe or another open came while it was read.
 */
async function browserShelf(opening: number): Promise<void> {
  const wipesThen = wipes;
  const prepared = await preparePrivateShelf(CHATS_SHELF);
  if (prepared === "elsewhere" || wipes !== wipesThen || openings !== opening) {
    throw new ChatsShut("the store of this device's chats is held by another tab, or was wiped or opened again while it was read");
  }
}

/**
 * What the store before wrote of what it took, waited for `SETTLE_MOST_MS` at most: one that hasn't by then is discarded, and writes nothing more, so a seal
 * that never answers holds up no open after it.
 */
async function settledWithin(before: KeptChats | undefined): Promise<void> {
  if (before === undefined) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), SETTLE_MOST_MS);
  });
  try {
    if ((await Promise.race([before.settled().then(() => "settled" as const), late])) === "late") {
      before.discard();
    }
  } finally {
    clearTimeout(timer);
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
