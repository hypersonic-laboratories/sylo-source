// The contacts' photo boxes on this phone (./photo-boxes.ts): a shelf of their own beside the app's cache (core/cache), so photos never push a
// chat out of it. It opens with the cache, under the same seal by this device's keys, and is wiped with it at sign-out. A box is sealed under
// a contact key besides, so what lies here is never a picture. The web and the desktop app keep none: no shelf is made there.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { onCacheSealer, onCacheWipe } from "../cache/cache.ts";
import { type CacheLimits, type CacheSealer, type CacheShelf, SealedCache } from "../cache/sealed-cache.ts";
import { shelfNamed } from "../cache/shelf.ts";
import { type KeptBox, type KeptPhoto, NO_PHOTOS, type PhotoPlace, type PhotoShelf, type PhotoState } from "./photo-boxes.ts";

const PEOPLE_PHOTOS_SHELF = "sylo-people-photos";
const STATE_SLOT = "photo-state";
/** A photo's slot is about 22 KB: some 1000 of them. The state of all of them is one slot. */
const LIMITS: CacheLimits = { total: 24 * 1024 * 1024, slot: 1024 * 1024 };

const slotOf = (account: string): string => `person-photo:${account}`;

function isBox(value: unknown): value is KeptBox {
  const box = value as Partial<KeptBox> | null;
  return typeof box === "object" && box !== null && typeof box.rev === "number" && typeof box.seq === "number" && typeof box.box === "string";
}

function isKept(value: unknown): value is KeptPhoto {
  const { shown, waiting } = (value ?? {}) as { readonly shown?: unknown; readonly waiting?: unknown };
  const isShown = shown === undefined || (isBox(shown) && typeof (shown as { readonly invite?: unknown }).invite === "string");
  return typeof value === "object" && value !== null && isShown && (waiting === undefined || isBox(waiting));
}

function isState(value: unknown): value is PhotoState {
  const state = value as Partial<PhotoState> | null;
  return typeof state === "object" && state !== null && typeof state.after === "number" && typeof state.held === "object" && state.held !== null;
}

/** One account's boxes. Once closed (`close`), it reads as empty and keeps nothing: the disk is another account's by then. */
export class SealedPhotoShelf implements PhotoShelf {
  #cache: SealedCache | undefined;
  #state: PhotoState | undefined;

  constructor(shelf: CacheShelf, sealer: CacheSealer) {
    this.#cache = new SealedCache(shelf, sealer, LIMITS);
  }

  close(): void {
    this.#cache = undefined;
    this.#state = undefined;
  }

  state(): PhotoState {
    this.#state ??= this.#cache?.read(STATE_SLOT, isState);
    return this.#state ?? NO_PHOTOS;
  }

  setState(state: PhotoState): boolean {
    if (this.#cache === undefined) {
      return false;
    }
    if (JSON.stringify(state) === JSON.stringify(this.state())) {
      return true;
    }
    if (!this.#cache.write(STATE_SLOT, state)) {
      return false;
    }
    this.#state = state;
    return true;
  }

  has(account: string): boolean {
    return this.#cache?.has(slotOf(account)) ?? false;
  }

  get(account: string): KeptPhoto | undefined {
    return this.#cache?.read(slotOf(account), isKept);
  }

  set(account: string, kept: KeptPhoto): boolean {
    if (this.#cache?.write(slotOf(account), kept) === true) {
      return true;
    }
    this.#cache?.drop(slotOf(account));
    return false;
  }

  drop(account: string): void {
    this.#cache?.drop(slotOf(account));
  }
}

/** The shelf under this device's seal, and who that seal is for: the account id, then the device's (core/cache/device-sealer.ts). */
let open: { readonly shelf: SealedPhotoShelf; readonly owner: string } | undefined;

onCacheSealer((sealer) => {
  open?.shelf.close();
  open = undefined;
  // none on the web, where a shelf is only had once it was asked for
  const shelf = shelfNamed(PEOPLE_PHOTOS_SHELF);
  open = shelf === undefined ? undefined : { shelf: new SealedPhotoShelf(shelf, sealer), owner: sealer.owner };
});
onCacheWipe(() => {
  open?.shelf.close();
  open = undefined;
  shelfNamed(PEOPLE_PHOTOS_SHELF)?.clear();
});

export const photoShelf: PhotoPlace = {
  open: (account) => (open?.owner.startsWith(`${encodeBase64url(account)}.`) === true ? open.shelf : undefined),
};
