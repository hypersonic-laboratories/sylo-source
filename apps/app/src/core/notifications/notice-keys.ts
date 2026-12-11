// What this iPhone's notification extension opens a sealed notice with (backend API spec, rule 109; crypto core `notice_keys`). The
// extension is a process of its own that can't reach the app's keychain group (the device record, the vault and its key), so the app keeps
// one narrow item for it in a keychain group the two alone share: the current `conversation` and `core` epochs' secrets, and each previous
// one for 75 minutes after a turn, sealed in the crypto core to a Secure Enclave key of that shared group. The item is written when the
// session starts and the app comes forward, rewritten each time this device keeps newer heads (an epoch turn) and 76 minutes after each write
// while the app runs (a previous epoch past its end leaves it), and wiped once another device removed this one (the devices core's `onRemoved`,
// and each write after it) and whenever the session ends: at sign-out the keeper stops and wipes (notifications-core.ts), and every way out of a
// session (Log out, the account deleted, its keys erased) wipes once more itself (auth/endSession.ts), keeper or none. Lab and default are the
// same: alerts are delivery, not a gate.
//
// Still open: iOS keeps keychain items when the app is deleted, so the item and the extension's key outlive a delete. After a reinstall the
// extension can open the last account's notices until the new session's first write or wipe; a wipe on the first run after an install needs
// a first-run marker the app doesn't have yet.

/** The shared keychain group's side, in the key module (modules/sylo-keys): iOS builds with the extension only. */
export interface NoticeKeysHost {
  /** The extension key's public half (65 bytes), made in the shared group the first time; undefined where this build has no extension. */
  key(): Promise<Uint8Array | undefined>;
  /** Keeps `sealed` as the item, in place of the one there. */
  keep(sealed: Uint8Array): Promise<void>;
  /** Removes the item and the extension's key: the extension then shows the fixed words. */
  wipe(): void;
}

/** This device as the item needs it (core/device/app-device.ts). */
export interface NoticeKeysDevice {
  /** The item sealed to `noticePk`; `not_listed` once the chain no longer lists this device; undefined when the core refuses otherwise. */
  sealNoticeKeys(noticePk: Uint8Array): Uint8Array | "not_listed" | undefined;
  /** Hears each time this device keeps newer heads of its account; returns the stop. */
  onHeadsMoved(listener: () => void): () => void;
}

export interface NoticeKeeper {
  /** Writes the item again (the app came forward: a previous epoch's 75 minutes may have passed, or an epoch become current). */
  refresh(): void;
  /** Stops writing; the item stays, for the extension, until the person signs out or the device is removed. */
  stop(): void;
  /**
   * Stops writing and removes the item and the extension's key (the person signs out): now, and once more when a write already under way ends,
   * so neither a key it was making nor an item it was keeping outlives the sign-out.
   */
  wipe(): void;
}

/**
 * How long after each write the item is written again while the app runs: rule 109's 75 minutes and a minute more, so a previous epoch the
 * last write held (until at most 75 minutes after it) leaves the item soon after its end, not only at the next turn or foreground.
 */
export const REWRITE_MS = 76 * 60_000;

/**
 * Keeps the item in `host` for `device`, asked again at each write: this device while it is the session's account's, `removed` once another
 * device removed it, undefined when it can't be told now (no backend token yet, offline), which writes nothing until the next write asks again.
 * `report` hears a content-free code for each kind of failure, once per keeper.
 */
export function keepNoticeKeys(
  host: NoticeKeysHost,
  device: () => Promise<NoticeKeysDevice | "removed" | undefined>,
  report?: (failure: string) => void,
): NoticeKeeper {
  let stopped = false;
  let heard: NoticeKeysDevice | undefined;
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One write at a time, in order: a head kept while the last write ran writes again after it, never beside it, and writes asked for while
  // one waits are that one.
  let writing: Promise<void> = Promise.resolve();
  let waiting = false;
  const told = new Set<string>();
  const tell = (failure: string) => {
    if (!told.has(failure)) {
      told.add(failure);
      report?.(failure);
    }
  };
  const halt = () => {
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(timer);
    timer = undefined;
  };
  // Hears this device's heads moving, once for each device the keeper is told of.
  const listen = (found: NoticeKeysDevice) => {
    if (heard !== found) {
      unsubscribe?.();
      heard = found;
      unsubscribe = found.onHeadsMoved(write);
    }
  };
  // Seals the item to the extension's key and keeps it, then writes again REWRITE_MS later; wipes once the chain no longer lists the device.
  const seal = async (found: NoticeKeysDevice): Promise<void> => {
    const key = await host.key();
    if (key === undefined || stopped) {
      return;
    }
    const sealed = found.sealNoticeKeys(key);
    if (sealed === "not_listed") {
      host.wipe();
      return;
    }
    if (sealed === undefined) {
      tell("seal");
      return;
    }
    await host.keep(sealed);
    if (!stopped) {
      clearTimeout(timer);
      timer = setTimeout(write, REWRITE_MS);
    }
  };
  const once = async (): Promise<void> => {
    const found = await device().catch(() => undefined);
    if (stopped || found === undefined) {
      return;
    }
    if (found === "removed") {
      host.wipe();
      return;
    }
    listen(found);
    await seal(found);
  };
  function write(): void {
    if (stopped || waiting) {
      return;
    }
    waiting = true;
    writing = writing.then(async () => {
      waiting = false;
      if (stopped) {
        return;
      }
      try {
        await once();
      } catch (error) {
        tell(`threw:${error instanceof Error ? error.name : "NonError"}`);
      }
    });
  }
  write();
  return {
    refresh: write,
    stop: halt,
    wipe: () => {
      halt();
      host.wipe();
      void writing.then(() => {
        try {
          host.wipe();
        } catch {
          // the first wipe above is the one that counts; the key module failing twice is told by its own logs
        }
      });
    },
  };
}

/** What the key module (modules/sylo-keys) gives for the shared group: each function absent in a binary built before it. */
export interface NoticeKeysNative {
  noticeGroup?(): string | null;
  noticeKey?(): Promise<Uint8Array | null>;
  noticeKeep?(sealed: Uint8Array): Promise<void>;
  noticeWipe?(): void;
}

// What each key module is writing now (a key it makes, an item it keeps), whichever host over it asked: a wipe through any host wipes once
// more as each of them ends, so a write a stopped keeper left under way doesn't land after a session's end (auth/endSession.ts wipes through
// a host of its own, not the keeper's).
const underWay = new WeakMap<NoticeKeysNative, Set<Promise<unknown>>>();

/**
 * The host over the key module, or undefined where there's nothing to keep: no module (the web, Android, which takes null here), a binary built
 * before the functions, or a build with no extension, whose module names no shared group.
 */
export function noticeKeysHost(native: NoticeKeysNative | null): NoticeKeysHost | undefined {
  if (native === null) {
    return undefined;
  }
  const group = native.noticeGroup?.();
  const key = native.noticeKey?.bind(native);
  const keep = native.noticeKeep?.bind(native);
  const wipe = native.noticeWipe?.bind(native);
  if (typeof group !== "string" || group === "" || key === undefined || keep === undefined || wipe === undefined) {
    return undefined;
  }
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
      wipe();
    } catch {
      // the wipe before it is the one that counts; the key module failing twice is told by its own logs
    }
  };
  return {
    key: async () => (await track(key())) ?? undefined,
    keep: (sealed) => track(keep(sealed)),
    wipe: () => {
      wipe();
      for (const write of writes) {
        write.then(again, again);
      }
    },
  };
}
