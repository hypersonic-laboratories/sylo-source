// What this device keeps of the Unlock Log between launches (backend API spec, rules 71 and 73; key release spec, rule 37): its log pin, the
// seq and hash of each entry it appended past that pin, the keys whose carried pins the person set aside here, and of the key-release
// Worker's receipt chain the storage start it saw last, the head it last matched, when it first saw each newer head, and the restarts it
// saw. All of it is hashes, key ids, counts and times: no entry's content.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";

const KEY = "sylo.unlock-log";
/** The appended entries kept past the pin: a device appends one per intent, and the pin moves past them at each read. */
const MAX_APPENDED = 512;
const MAX_RESTARTS = 16;
const MAX_HEADS = 64;
const MAX_SET_ASIDE = 16;

export interface LogHead {
  readonly seq: number;
  readonly hash: Uint8Array;
}

/** A head of the receipt chain: a receipt's `seq` and id, as `routines` lists it (client protocol, rule 116). */
export interface ReceiptHead {
  readonly seq: number;
  readonly id: string;
}

/** The key-release Worker's chain started again: when its storage began before and now, and the last head this device matched before. */
export interface Restart {
  readonly since: number;
  readonly before: number;
  readonly matched?: ReceiptHead;
}

export interface KeptLog {
  readonly pin?: LogHead;
  readonly appended: readonly LogHead[];
  /** The per-person object's storage start this device saw last, and the newest head of that chain it found the log matches. */
  readonly releases?: { readonly since: number; readonly matched?: ReceiptHead };
  /** When this device first saw a head reach each `seq`, for the heads past the one it matched: what "seen for 10 minutes" counts from. */
  readonly heads: readonly { readonly seq: number; readonly at: number }[];
  readonly restarts: readonly Restart[];
  /** The key ids whose carried log pins the person set aside on this device, after seeing the fork one showed (rule 73). */
  readonly setAside: readonly Uint8Array[];
}

const EMPTY: KeptLog = Object.freeze({ appended: [], heads: [], restarts: [], setAside: [] });

/** This device's store couldn't be read or written: what is kept of the log is out of reach, which isn't the backend's doing. */
export class KeptLogUnavailable extends Error {
  override readonly name = "KeptLogUnavailable";
}

interface Stored {
  readonly account: string;
  readonly pin?: { readonly seq: number; readonly hash: string };
  readonly appended?: readonly { readonly seq: number; readonly hash: string }[];
  readonly releases?: KeptLog["releases"];
  readonly heads?: KeptLog["heads"];
  readonly restarts?: readonly Restart[];
  readonly setAside?: readonly string[];
}

/** The kept state of one account's log, read and changed one change at a time, so the appender and the reader never write over each other. */
export class LogKeeper {
  readonly #store: DeviceStore;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(store: DeviceStore) {
    this.#store = store;
  }

  /** What is kept for `account`; nothing when the store holds another account's, or nothing. */
  read(account: Uint8Array): Promise<KeptLog> {
    return this.#serial(() => this.#load(encodeBase64url(account)));
  }

  /** Keeps an entry this device appended, as `post_unlock_log` answered it (rule 71). */
  appended(account: Uint8Array, entry: LogHead): Promise<KeptLog> {
    return this.change(account, (kept) =>
      kept.pin !== undefined && entry.seq <= kept.pin.seq ? kept : { ...kept, appended: [...kept.appended, entry].slice(-MAX_APPENDED) },
    );
  }

  /** Applies `change` to what is kept for `account` and stores the result. */
  change(account: Uint8Array, change: (kept: KeptLog) => KeptLog): Promise<KeptLog> {
    return this.#serial(async () => {
      const name = encodeBase64url(account);
      const next = change(await this.#load(name));
      await this.#store.set(KEY, JSON.stringify(toStored(name, next))).catch((cause: unknown) => {
        throw new KeptLogUnavailable("this device's store refused the log's kept state", { cause });
      });
      return next;
    });
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #load(account: string): Promise<KeptLog> {
    const text = await this.#store.get(KEY).catch((cause: unknown) => {
      throw new KeptLogUnavailable("this device's store couldn't be read", { cause });
    });
    let stored: Partial<Stored> | undefined;
    try {
      stored = text === undefined ? undefined : (JSON.parse(text) as Partial<Stored>);
    } catch {
      stored = undefined;
    }
    return stored?.account === account ? fromStored(stored) : EMPTY;
  }
}

function fromStored(stored: Partial<Stored>): KeptLog {
  const head = (kept: { readonly seq: number; readonly hash: string } | undefined): LogHead | undefined => {
    const hash = kept === undefined ? undefined : decodeBase64url(kept.hash);
    return kept === undefined || hash === undefined ? undefined : { seq: kept.seq, hash };
  };
  const pin = head(stored.pin);
  return {
    ...(pin === undefined ? {} : { pin }),
    appended: (stored.appended ?? []).map(head).filter((kept): kept is LogHead => kept !== undefined),
    ...(stored.releases === undefined ? {} : { releases: stored.releases }),
    heads: stored.heads ?? [],
    restarts: stored.restarts ?? [],
    setAside: (stored.setAside ?? []).map(decodeBase64url).filter((kid): kid is Uint8Array => kid !== undefined),
  };
}

function toStored(account: string, kept: KeptLog): Stored {
  const head = (entry: LogHead) => ({ seq: entry.seq, hash: encodeBase64url(entry.hash) });
  return {
    account,
    ...(kept.pin === undefined ? {} : { pin: head(kept.pin) }),
    appended: kept.appended.map(head),
    ...(kept.releases === undefined ? {} : { releases: kept.releases }),
    heads: kept.heads.slice(-MAX_HEADS),
    restarts: kept.restarts.slice(-MAX_RESTARTS),
    setAside: kept.setAside.slice(-MAX_SET_ASIDE).map(encodeBase64url),
  };
}
