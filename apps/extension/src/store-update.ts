// A copy the Chrome Web Store installed asks Chrome for a newer version itself, soon after the worker starts and the link is up, instead of waiting for Chrome's own
// check (about every five hours), and takes the new version once Sylo is not working in the person's Chrome. Nothing here fetches or runs code: Chrome downloads and
// installs the store's package, and `chrome.runtime.reload()` only starts the worker again from the files Chrome already holds. The permissions are the same as
// before (`requestUpdateCheck`, `onUpdateAvailable` and `reload` need none). An unpacked copy has no store to ask and never runs this (`self-reload.ts` is its own).
// What the pairing keeps (the link and the pinned head) is in `chrome.storage.local`, which a reload leaves alone.
import type { BrokerLog } from "../../browser/src/broker/calls.ts";
import { isUnpacked } from "./self-reload.ts";

/** The least time between two asks of Chrome, however many times the worker starts or the link is made. */
export const MIN_ASK_MS = 5 * 60_000;
/** After Chrome answered `throttled`, nothing is asked for this long. */
export const THROTTLED_WAIT_MS = 15 * 60_000;
/** How often a newer version waits to see whether Sylo has stopped working. */
export const IDLE_LOOK_MS = 15_000;
/** The longest a newer version waits for Sylo to stop working before the worker is started again anyway. */
export const IDLE_LIMIT_MS = 10 * 60_000;

const KEPT_KEY = "storeUpdate";

export type AskReason = "start" | "connected" | "wake";
export type AskResult = "asked" | "too_soon" | "throttled" | "failed" | "pending";

/** When Chrome was last asked and when it may be asked again; kept for the browser session, so a worker that starts again does not ask again at once. */
export interface Kept {
  readonly at: number;
  readonly until: number;
}

export interface StoreUpdateOptions {
  /** `chrome.runtime.requestUpdateCheck`. */
  readonly check: () => Promise<{ readonly status: string; readonly version?: string }>;
  readonly reload: () => void;
  /** True while Sylo is working in the person's Chrome. */
  readonly busy: () => boolean;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly read: () => Promise<Kept | undefined>;
  readonly write: (kept: Kept) => Promise<void>;
  readonly log: BrokerLog;
}

export function keptOf(value: unknown): Kept | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { at, until } = value as Record<string, unknown>;
  return typeof at === "number" && Number.isFinite(at) && typeof until === "number" && Number.isFinite(until) ? { at, until } : undefined;
}

export class StoreUpdate {
  readonly #options: StoreUpdateOptions;
  #asking: boolean = false;
  #pending: boolean = false;

  constructor(options: StoreUpdateOptions) {
    this.#options = options;
  }

  /** Asks Chrome for a newer version, unless it was asked a moment ago, said `throttled`, or a newer version is already on its way in. Never rejects. */
  async ask(reason: AskReason): Promise<AskResult> {
    const { check, now, read, write, log } = this.#options;
    if (this.#pending) {
      return "pending";
    }
    if (this.#asking) {
      return "too_soon";
    }
    this.#asking = true;
    try {
      const kept = await read().catch(() => undefined);
      if (kept !== undefined && now() < kept.until && now() >= kept.at) {
        return "too_soon";
      }
      const result = await check().catch(() => undefined);
      if (result === undefined) {
        await write({ at: now(), until: now() + MIN_ASK_MS }).catch(() => undefined);
        log("box.chrome", { storeUpdate: "failed", reason });
        return "failed";
      }
      if (result.status === "throttled") {
        await write({ at: now(), until: now() + THROTTLED_WAIT_MS }).catch(() => undefined);
        log("box.chrome", { storeUpdate: "throttled", reason });
        return "throttled";
      }
      await write({ at: now(), until: now() + MIN_ASK_MS }).catch(() => undefined);
      // A newer version is announced by `onUpdateAvailable`, which `available` answers; the status here is only logged.
      log("box.chrome", { storeUpdate: result.status, reason });
      return "asked";
    } finally {
      this.#asking = false;
    }
  }

  /**
   * Chrome has a newer version and has not put it in place because Sylo's worker is running. It is put in place by starting the worker again, but not while Sylo is
   * working in a tab: that is looked at every `IDLE_LOOK_MS`, for at most `IDLE_LIMIT_MS`, and then the worker starts again anyway. A worker Chrome stops sooner
   * takes the new version then, as Chrome does without any of this.
   */
  async available(version?: string): Promise<void> {
    if (this.#pending) {
      return;
    }
    this.#pending = true;
    const { busy, now, wait, reload, log } = this.#options;
    const limit = now() + IDLE_LIMIT_MS;
    let deferred = false;
    while (busy() && now() < limit) {
      if (!deferred) {
        deferred = true;
        log("box.chrome", { storeUpdate: "deferred", ...(version === undefined ? {} : { version }) });
      }
      await wait(IDLE_LOOK_MS);
    }
    log("box.chrome", { storeUpdate: "reloading", late: deferred && busy(), ...(version === undefined ? {} : { version }) });
    reload();
  }
}

/**
 * Registers `onUpdateAvailable` in the worker's first turn (Chrome wakes a stopped worker only for listeners registered then) and asks for a newer version now.
 * `busy` starts as always busy, until the worker has made what tells whether Sylo is working, so a newer version found in the first turns waits for it.
 * A copy that is not from the store (no update address in its manifest) installs nothing.
 */
export function installStoreUpdate(install: {
  readonly log: BrokerLog;
}): { readonly ask: (reason: AskReason) => void; readonly setBusy: (busy: () => boolean) => void } | undefined {
  if (isUnpacked(chrome.runtime.getManifest())) {
    return undefined;
  }
  let busy = (): boolean => true;
  const update = new StoreUpdate({
    check: async () => chrome.runtime.requestUpdateCheck(),
    reload: () => chrome.runtime.reload(),
    busy: () => busy(),
    now: () => Date.now(),
    wait: async (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    read: async () => keptOf((await chrome.storage.session.get([KEPT_KEY]))[KEPT_KEY]),
    write: async (kept) => chrome.storage.session.set({ [KEPT_KEY]: kept }),
    log: install.log,
  });
  chrome.runtime.onUpdateAvailable.addListener((details) => void update.available(details.version));
  void update.ask("start");
  return {
    ask: (reason) => void update.ask(reason),
    setBusy: (next) => {
      busy = next;
    },
  };
}
