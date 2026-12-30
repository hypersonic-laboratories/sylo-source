// Where the alert keys of the person's chats (./alert-keys.ts) are kept for the code that draws a chat's alert, over the key module (modules/sylo-keys).
//
// - An iPhone keeps them in the keychain group the app shares with its notification extension alone (ios/NoticeKeychain.swift, `NoticeSlot.alert`), as
//   the notice keys are: one item, sealed to a Secure Enclave key of that group made for it alone, usable after the first unlock and on this phone alone,
//   so never in a backup that another phone could restore. Up to about 364 KB, which the keychain holds; an app group's file would have needed an
//   entitlement this build doesn't have.
// - Android's background task is the app itself: the item is one of the key module's blobs, in the folder no backup holds, sealed to a key of its own in
//   the Keystore (StrongBox where there is one) that agrees and never signs, and asks the person nothing.
//
// Each is there only in a build that opens a chat's alert: an iPhone binary whose key module has the alert functions, an Android one whose notification
// module draws a chat's alert. Anywhere else there's no host, nothing is written, and the backend is never told this phone opens one.
import type { SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AlertKeysHost } from "./alert-keys.ts";

/** The Android Keystore alias of the key the item is sealed to, and the blob it is kept as. */
export const ANDROID_ALERT_ALIAS = "sylo.alert-keys";
export const ANDROID_ALERT_BLOB = "alert-keys";

/** What the key module gives for the item: each function absent in a binary built before it. */
export interface AlertKeysNative {
  noticeGroup?(): string | null;
  alertKey?(): Promise<Uint8Array | null>;
  alertKeep?(sealed: Uint8Array): Promise<void>;
  alertWipe?(): void;
  generate?(alias: string, purpose: string): Promise<{ publicKey: Uint8Array; level: string }>;
  publicKey?(alias: string): Uint8Array | null;
  agree?(alias: string, point: Uint8Array): Promise<Uint8Array>;
  remove?(alias: string): void;
  store?(name: string, bytes: Uint8Array): void;
  load?(name: string): Uint8Array | null;
  erase?(name: string): void;
}

// What each key module is writing now, whichever host over it asked: a wipe through any host wipes once more as each of them ends, so a write a
// stopped keeper left under way doesn't land after a session's end (auth/endSession.ts wipes through a host of its own, not the keeper's).
const underWay = new WeakMap<object, Set<Promise<unknown>>>();

/** `host` with every write it starts tracked, so its wipe also wipes once more after each one still under way. */
function tracked(native: object, host: AlertKeysHost): AlertKeysHost {
  const writes = underWay.get(native) ?? new Set<Promise<unknown>>();
  underWay.set(native, writes);
  const track = <T>(write: Promise<T>): Promise<T> => {
    writes.add(write);
    const done = () => void writes.delete(write);
    write.then(done, done);
    return write;
  };
  const again = () => {
    try {
      host.wipe();
    } catch {
      // the wipe before it is the one that counts; the key module failing twice is told by its own logs
    }
  };
  return {
    key: () => track(host.key()),
    keep: (sealed) => track(host.keep(sealed)),
    wipe: () => {
      host.wipe();
      for (const write of writes) {
        write.then(again, again);
      }
    },
  };
}

/**
 * The host on this phone, or undefined where there's nothing to keep: no module (the web), a binary built before the functions, an iPhone build with no
 * extension, or an Android one whose notification module can't draw a chat's alert (`drawsChats`).
 */
export function alertKeysHost(native: AlertKeysNative | null, os: string, drawsChats = false): AlertKeysHost | undefined {
  if (native === null) {
    return undefined;
  }
  if (os === "ios") {
    const group = native.noticeGroup?.();
    const key = native.alertKey?.bind(native);
    const keep = native.alertKeep?.bind(native);
    const wipe = native.alertWipe?.bind(native);
    if (typeof group !== "string" || group === "" || key === undefined || keep === undefined || wipe === undefined) {
      return undefined;
    }
    return tracked(native, { key: async () => (await key()) ?? undefined, keep, wipe });
  }
  if (os === "android" && drawsChats) {
    const { generate, publicKey, remove, store, erase } = native;
    if (generate === undefined || publicKey === undefined || remove === undefined || store === undefined || erase === undefined || native.agree === undefined) {
      return undefined;
    }
    return tracked(native, {
      // a phone below Android 12, or one whose Keystore refuses the key, has none: its alerts show the fixed words
      key: async () => {
        try {
          return publicKey.call(native, ANDROID_ALERT_ALIAS) ?? (await generate.call(native, ANDROID_ALERT_ALIAS, "vault")).publicKey;
        } catch {
          return undefined;
        }
      },
      keep: async (sealed) => store.call(native, ANDROID_ALERT_BLOB, sealed),
      wipe: () => {
        erase.call(native, ANDROID_ALERT_BLOB);
        remove.call(native, ANDROID_ALERT_ALIAS);
      },
    });
  }
  return undefined;
}

/** What Android's background task opens an alert with: the item as kept, and the key's ECDH answer to the point the core asks about. */
export interface AlertKeysReader {
  sealed(): Uint8Array | undefined;
  agree(point: Uint8Array): Promise<Uint8Array>;
}

/** The reader over Android's key module; undefined where it lacks a function. */
export function androidAlertReader(native: AlertKeysNative | null): AlertKeysReader | undefined {
  const load = native?.load;
  const agree = native?.agree;
  if (native === null || load === undefined || agree === undefined) {
    return undefined;
  }
  return {
    sealed: () => load.call(native, ANDROID_ALERT_BLOB) ?? undefined,
    agree: (point) => agree.call(native, ANDROID_ALERT_ALIAS, point),
  };
}

/**
 * What a chat's alert says once opened, as `ChatAlert` of the core gives it with its bytes in base64url. A group's (crypto objects rule 388) also has `group`:
 * the group's name from the phone's own alert keys, and `own`, whether `name` is one the member gave themselves; `name` is empty for a member whose own name
 * the phone hasn't got.
 */
export interface AlertSaid {
  readonly name: string;
  readonly group?: { readonly name: string; readonly own: boolean };
  readonly words: string;
  readonly from: string;
  readonly chat: string;
  readonly id: string;
  readonly at: number;
}

/** The core's two calls that open an alert on Android (a phone's native instance alone). */
export type AlertCore = Pick<SyloCrypto, "requestAlert" | "openAlert">;

/**
 * Opens `alert` at `now` with the item `reader` keeps: the core blinds the point to ask the key about, the key answers, and the core opens the item and the
 * alert in one step, so the alert secret never reaches this code. Undefined for any refusal, a missing item or a key that doesn't answer.
 */
export async function openAlertWith(core: AlertCore, reader: AlertKeysReader, alert: Uint8Array, now: number): Promise<AlertSaid | undefined> {
  const sealed = reader.sealed();
  if (sealed === undefined) {
    return undefined;
  }
  const asked = core.requestAlert(sealed);
  if (!asked.ok) {
    return undefined;
  }
  let shared: Uint8Array;
  try {
    shared = await reader.agree(asked.point);
  } catch {
    asked.request.drop();
    return undefined;
  }
  const opened = core.openAlert({ request: asked.request, sealed, shared, alert, now });
  shared.fill(0);
  if (!opened.ok) {
    return undefined;
  }
  const { name, words, from, chat, id, at, group } = opened;
  return { name, words, from: encodeBase64url(from), chat, id: encodeBase64url(id), at, ...(group === undefined ? {} : { group }) };
}
