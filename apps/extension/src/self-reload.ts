// A development or staging build kept current on disk reloads itself: Chrome reads an unpacked extension's files from where they are, so when whatever keeps the
// folder current writes a new `build.json`, the worker sees an id that is not its own and calls `chrome.runtime.reload()`. It waits while Sylo is working in the
// person's Chrome (a call running, a tab of Sylo's open, the person's hands on a view): a reload lets go of the debugger and closes what a task holds, so a build
// waits for as long as a task holds a window, however long the task waits on the person, and is picked up at the first look after the last one is let go.
// Only `build.mjs --self-reload` turns this on, and a copy the Chrome Web Store installed (its manifest names an update address) never reloads itself.
// What the pairing keeps (the link and the pinned head) is in `chrome.storage.local`, which a reload leaves alone.
import type { BrokerLog } from "../../browser/src/broker/calls.ts";

/** The file beside the worker the build writes last. */
export const BUILD_FILE = "build.json";
export const RELOAD_ALARM = "sylo-self-reload";
/** Chrome's shortest repeating alarm is thirty seconds; a minute is cheap and soon enough. */
export const RELOAD_PERIOD_MINUTES = 1;

/** What `build.mjs --self-reload` wrote into the bundle; `undefined` in every other build. */
export interface SelfReloadChoice {
  readonly id: string;
}

/** The id the build file names, or undefined when what was read isn't a build file. */
export function buildIdOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" && /^[0-9a-f]{8,64}$/.test(id) ? id : undefined;
}

export type CheckResult = "same" | "reloaded" | "busy" | "unreadable";

export interface SelfReloadOptions {
  /** The id baked into this worker's own bundle. */
  readonly id: string;
  /** The parsed build file on disk now, or undefined when it can't be read (mid-swap, missing). */
  readonly read: () => Promise<unknown>;
  readonly reload: () => void;
  /** True while Sylo is working in the person's Chrome. */
  readonly busy: () => boolean;
  readonly log: BrokerLog;
}

export class SelfReload {
  readonly #options: SelfReloadOptions;
  #reloading: boolean = false;

  constructor(options: SelfReloadOptions) {
    this.#options = options;
  }

  /** One look at the build on disk: reload if it is not the one running and nothing is mid-run. A look that finds Sylo busy simply happens again at the next alarm. */
  async check(): Promise<CheckResult> {
    if (this.#reloading) {
      return "reloaded";
    }
    const disk = buildIdOf(await this.#options.read().catch(() => undefined));
    if (disk === undefined) {
      return "unreadable";
    }
    if (disk === this.#options.id) {
      return "same";
    }
    if (this.#options.busy()) {
      this.#options.log("box.chrome", { selfReload: "deferred" });
      return "busy";
    }
    this.#reloading = true;
    this.#options.log("box.chrome", { selfReload: "reloading", from: this.#options.id, to: disk });
    this.#options.reload();
    return "reloaded";
  }
}

/** Whether this copy is one a person loaded unpacked: the Chrome Web Store adds an update address to the manifest of what it installs. */
export function isUnpacked(manifest: { readonly update_url?: unknown }): boolean {
  return manifest.update_url === undefined;
}

export interface InstallOptions {
  readonly choice: SelfReloadChoice;
  readonly busy: () => boolean;
  readonly log: SelfReloadOptions["log"];
}

/**
 * Registers the alarm and its listener. Called in the worker's first turn, as Chrome wakes a stopped worker for an alarm only through a listener registered then;
 * `busy` is replaced once the worker has made what tells whether Sylo is working.
 */
export function installSelfReload(install: InstallOptions): { readonly setBusy: (busy: () => boolean) => void } | undefined {
  if (!isUnpacked(chrome.runtime.getManifest())) {
    return undefined;
  }
  let busy = install.busy;
  const reload = new SelfReload({
    id: install.choice.id,
    read: async () =>
      fetch(`${chrome.runtime.getURL(BUILD_FILE)}?t=${Date.now()}`, { cache: "no-store" }).then((answer) =>
        answer.ok ? (answer.json() as Promise<unknown>) : undefined,
      ),
    reload: () => chrome.runtime.reload(),
    busy: () => busy(),
    log: install.log,
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RELOAD_ALARM) {
      void reload.check();
    }
  });
  // An alarm made again would push its next ring back, and a worker that wakes more often than the period would never see it ring.
  void chrome.alarms.get(RELOAD_ALARM).then((kept) => {
    if (kept === undefined) {
      void chrome.alarms.create(RELOAD_ALARM, { periodInMinutes: RELOAD_PERIOD_MINUTES });
    }
  });
  void reload.check();
  return {
    setBusy: (next) => {
      busy = next;
    },
  };
}
