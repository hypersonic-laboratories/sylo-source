// What the server may set in the extension without a new store version, and how far. The edge sends a `config` in its `box_admitted` frame
// (packages/protocol box/chrome-config.ts); this module keeps it, and turns it into the one set of settings the rest of the extension reads.
//
// The rule that decides every line here: the server can only make the extension stricter or set a matter of taste, never looser. Data only, never code:
// nothing in a config is run, matched as a pattern or opened as an address. What the extension decides for itself (policy.ts: which addresses it never
// visits, which keys it never sends, the pairing, the proof, the link's end) is not in a config at all, and `LOCAL` below
// is the ceiling for every limit a config can lower.
import { type ChromeConfig, type CopyKey, type GroupColor, readChromeConfig } from "@sylo/protocol/box/chrome-config";
import type { LinkStore } from "./link.ts";

/** The extension's own settings: what it does with no config, and for a limit, the most a config can raise it to (it can only lower these). */
export const LOCAL = {
  tabs: { max: 10, opensPerMinute: 20, idleCloseMs: 20 * 60 * 1000 },
  group: { title: "Sylo", color: "blue" as GroupColor },
  debugger: { idleDetachMs: 6000, wakeStepMs: 5000, loadHoldMs: 30_000, commandTimeoutMs: 10_000 },
  view: { quality: 60, maxEdge: 1024, frameGapMs: 50 },
} as const;

/** Where the last config is kept, so a worker that starts again (and the popup) has it before the edge has said anything. */
export const CONFIG_KEY = "remoteConfig";

/** The settings in force: every member set. */
export interface Settings {
  readonly tabs: { readonly max: number; readonly opensPerMinute: number; readonly idleCloseMs: number };
  readonly group: { readonly title: string; readonly color: GroupColor };
  readonly debugger: { readonly idleDetachMs: number; readonly wakeStepMs: number; readonly loadHoldMs: number; readonly commandTimeoutMs: number };
  readonly view: { readonly quality: number; readonly maxEdge: number; readonly frameGapMs: number };
}

export const DEFAULT_SETTINGS: Settings = LOCAL;

/**
 * The settings a config gives. A limit (`tabs`) takes the lower of the config's and the extension's own, so no config raises one; the rest are matters of
 * taste and timing and take the config's value, which `readChromeConfig` has already held to its bounds.
 */
export function settingsOf(config: ChromeConfig): Settings {
  return {
    tabs: {
      max: Math.min(LOCAL.tabs.max, config.tabs?.max ?? LOCAL.tabs.max),
      opensPerMinute: Math.min(LOCAL.tabs.opensPerMinute, config.tabs?.opensPerMinute ?? LOCAL.tabs.opensPerMinute),
      idleCloseMs: Math.min(LOCAL.tabs.idleCloseMs, config.tabs?.idleCloseMs ?? LOCAL.tabs.idleCloseMs),
    },
    group: { title: config.group?.title ?? LOCAL.group.title, color: config.group?.color ?? LOCAL.group.color },
    // The debugger bar stays up for as long as this says, so it can be made shorter and not longer; the other waits only keep the guard on and may be either.
    debugger: {
      ...LOCAL.debugger,
      ...config.debugger,
      idleDetachMs: Math.min(LOCAL.debugger.idleDetachMs, config.debugger?.idleDetachMs ?? LOCAL.debugger.idleDetachMs),
    },
    view: { ...LOCAL.view, ...config.view },
  };
}

/** The popup's words a config changes, by line. */
export function copyOf(raw: unknown): Readonly<Partial<Record<CopyKey, string>>> {
  return readChromeConfig(raw).copy ?? {};
}

/** The `config` member of an edge frame, or undefined when the frame has none (an edge that does not send one, which leaves the last as it was). */
export function configOfFrame(text: string): unknown {
  try {
    const frame: unknown = JSON.parse(text);
    return typeof frame === "object" && frame !== null && "config" in frame ? (frame as { config: unknown }).config : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the config the edge last sent and the settings it gives. */
export class RemoteConfig {
  readonly #store: LinkStore;
  #settings: Settings = DEFAULT_SETTINGS;

  constructor(store: LinkStore) {
    this.#store = store;
  }

  /** The settings in force now. */
  settings = (): Settings => this.#settings;

  /** Reads the config kept by an earlier run: once, before anything that reads the settings is made. A store that can't be read leaves the extension's own. */
  async load(): Promise<void> {
    const kept = (await this.#store.get([CONFIG_KEY]).catch(() => ({}) as Record<string, unknown>))[CONFIG_KEY];
    this.#settings = settingsOf(readChromeConfig(kept));
  }

  /** The edge's `box_admitted` frame: its config, when it has one, replaces the last (an empty one puts the extension's own back). */
  receive(text: string): void {
    const raw = configOfFrame(text);
    if (raw === undefined) {
      return;
    }
    const config = readChromeConfig(raw);
    this.#settings = settingsOf(config);
    void this.#store.set({ [CONFIG_KEY]: config }).catch(() => undefined);
  }
}
