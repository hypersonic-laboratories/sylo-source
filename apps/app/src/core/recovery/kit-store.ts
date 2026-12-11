// The Emergency Kit kept in the platform's end-to-end-encrypted, synced credential store (iCloud Keychain, Google Block Store), so a lost or
// replaced phone can still recover. One item per account, found by the account's id (never the email), holding only that account's recovery
// words. The words go nowhere else: never logged, never in an error, never sent. A store that fails is "nothing found" or "not saved", and says no
// more than that.
import { readWords } from "./words.ts";

/**
 * Where a saved Kit can go: "synced", the store the platform backs up end to end where the person has it on (iCloud Keychain, Google's backup) --
 * the app cannot tell whether it is on, so it never says the Kit synced -- or "local", kept on this phone only (no end-to-end backup is possible).
 */
export type KitKeeping = "synced" | "local";

/** What a phone's store can do: "none" where there is no store here (no Google Play services, the web, a binary built before the module). */
export type KitAvailability = KitKeeping | "none";

/** The platform's store as the app takes it (modules/sylo-kit-store behind device/platform-kit.native.ts), keyed by account. */
export interface PlatformKitStore {
  availability(): Promise<KitAvailability>;
  /** Stores `words` under `account`, replacing any. Rejects when the store did not take it. */
  save(account: string, words: string): Promise<KitKeeping>;
  /** The words stored under `account`, if any. Rejects when the store could not be read. */
  find(account: string): Promise<string | undefined>;
  forget(account: string): Promise<void>;
  /** Keeps screenshots and the recents list from seeing the screen (Android); no effect elsewhere. */
  setSecure(on: boolean): void;
  /** Gives a file the app wrote the strongest protection the phone has: readable only while it is unlocked (iOS complete file protection). Undefined elsewhere. */
  protectFile?(uri: string): Promise<void>;
  /** Tells whether the screen is being recorded or mirrored now and whenever that changes (iOS); returns what stops it. Undefined elsewhere. */
  watchCapture?(listener: (captured: boolean) => void): () => void;
}

/** The native module's own shape, as modules/sylo-kit-store declares it. */
export interface NativeKitStore {
  availability(): Promise<string>;
  save(account: string, words: string): Promise<string>;
  find(account: string): Promise<string | null>;
  forget(account: string): Promise<void>;
  setSecure(on: boolean): void;
  /** iOS only: complete file protection for the file at `uri`. */
  protectFile?(uri: string): Promise<void>;
  /** iOS only: whether the screen is being recorded or mirrored. */
  isCaptured?(): Promise<boolean>;
  /** iOS only: `onCaptureChange` fires when that changes. */
  addListener?(event: "onCaptureChange", listener: (change: { captured: boolean }) => void): { remove(): void };
}

/** The module as the app takes it; a store the module names that the app doesn't know is "none", never a guess. */
export function platformKitStore(native: NativeKitStore | null): PlatformKitStore | undefined {
  if (native === null) {
    return undefined;
  }
  const known = (kind: string): KitAvailability => (kind === "synced" || kind === "local" ? kind : "none");
  return {
    availability: async () => known(await native.availability()),
    save: async (account, words) => {
      const kept = known(await native.save(account, words));
      if (kept === "none") {
        throw new Error("the kit store kept nothing");
      }
      return kept;
    },
    find: async (account) => (await native.find(account)) ?? undefined,
    forget: (account) => native.forget(account),
    setSecure: (on) => native.setSecure(on),
    ...(native.protectFile === undefined ? {} : { protectFile: (uri: string) => native.protectFile?.(uri) ?? Promise.resolve() }),
    ...(native.isCaptured === undefined || native.addListener === undefined
      ? {}
      : {
          watchCapture: (listener: (captured: boolean) => void) => {
            let live = true;
            void native.isCaptured?.().then(
              (captured) => live && listener(captured),
              () => undefined,
            );
            const sub = native.addListener?.("onCaptureChange", (change) => listener(change.captured));
            return () => {
              live = false;
              sub?.remove();
            };
          },
        }),
  };
}

export type KeepResult = { readonly ok: true; readonly keeping: KitKeeping } | { readonly ok: false };

/**
 * Whether a Kit is saved for the account: "saved" (an item is there, readable as a Kit or not), "none" (the store answered that there is none), or
 * "unknown" (the store could not be read, which is not an answer: a Kit may be there).
 */
export type KitPresence = "saved" | "none" | "unknown";

/** The store as one account's: what a Recovery carries. */
export interface SavedKit {
  availability(): Promise<KitAvailability>;
  /** Saves these words as the account's Kit, replacing any. */
  save(words: string): Promise<KeepResult>;
  /** The Kit saved for this account: 24 words of the list as one line, or undefined (none, unreadable, or not a Kit). */
  find(): Promise<string | undefined>;
  /** Whether a Kit is saved for this account; when the store can't say, that it can't (never "none" for a failed read). */
  presence(): Promise<KitPresence>;
  /**
   * Deletes the account's saved Kit and says whether it is gone: true only once the store answers that there is none. A delete the store
   * refuses, or an answer that still shows the item, is false (never thrown), so the screen can say it was not removed.
   */
  remove(): Promise<boolean>;
}

/**
 * `account` is the session's account (base64url), or undefined where the session names none: then nothing is saved or found, and there is nothing
 * to remove. A session that can't say (it rejects) is not "none": presence is "unknown" and nothing is called removed.
 */
export function savedKit(store: PlatformKitStore, account: () => Promise<string | undefined>): SavedKit {
  type Named = { readonly said: true; readonly id: string | undefined } | { readonly said: false };
  const named = (): Promise<Named> =>
    account().then(
      (id): Named => ({ said: true, id }),
      (): Named => ({ said: false }),
    );
  const presenceOf = async (id: string): Promise<KitPresence> => {
    try {
      return (await store.find(id)) === undefined ? "none" : "saved";
    } catch {
      return "unknown";
    }
  };
  return {
    availability: () => store.availability().catch((): KitAvailability => "none"),
    save: async (words) => {
      try {
        const id = await account();
        return id === undefined ? { ok: false } : { ok: true, keeping: await store.save(id, words) };
      } catch {
        return { ok: false };
      }
    },
    find: async () => {
      const who = await named();
      if (!who.said || who.id === undefined) {
        return undefined;
      }
      const text = await store.find(who.id).catch(() => undefined);
      const read = text === undefined ? undefined : readWords(text);
      return read?.ok === true ? read.words : undefined;
    },
    presence: async () => {
      const who = await named();
      if (!who.said) {
        return "unknown";
      }
      return who.id === undefined ? "none" : presenceOf(who.id);
    },
    remove: async () => {
      const who = await named();
      if (!who.said) {
        return false;
      }
      if (who.id === undefined) {
        return true;
      }
      await store.forget(who.id).catch(() => undefined);
      return (await presenceOf(who.id)) === "none";
    },
  };
}
