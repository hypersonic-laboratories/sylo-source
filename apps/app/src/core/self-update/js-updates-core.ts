/**
 * New JavaScript for an installed build (expo-updates), between launches. expo-updates asks for it only as the app launches, and a launch only
 * downloads it: the update runs from the launch after. Android keeps an app alive for days, so a person who only switches back to it would
 * stay that far behind. Coming to the front therefore asks too, at most every ten minutes, and downloads what it finds; the next launch runs
 * it, quietly, with nothing to tap. A download already waiting needs no second one.
 *
 * Switching away mid-download is the case this is built for. expo-updates has no download that outlives the app (and nothing can resume one
 * a closed app was making), but it keeps every asset it finished, so asking again costs only what was left. So:
 *  - the launch's own check counts as this one only when it ended cleanly: an interrupted or failed one is asked again at the next foreground;
 *  - an attempt that never answers (the app was frozen mid-download, the radio dropped without an error) is given up after a while, and the
 *    next foreground starts a fresh one beside it rather than waiting on it for ever;
 *  - an attempt that fails while the app is in front is tried again shortly, twice, before it is left to the next foreground.
 *
 * Everything the device does comes in through `JsUpdatePorts`, so the rules are tested in Node.
 */
import { checkDue } from "./manifest.ts";

export interface JsUpdatePorts {
  /** False where the build takes no updates (the web, a development build, a build without an update address). */
  readonly enabled: boolean;
  /** True when an update is already downloaded and waits for the next launch (expo-updates' isUpdatePending). */
  pending(): boolean;
  /**
   * What expo-updates' own state says of its launch-time check: when it last checked (none if it never did), whether that check or its
   * download ended in an error, and whether it is checking or downloading right now.
   */
  native(): { readonly checkedAt: number | undefined; readonly failed: boolean; readonly working: boolean };
  /** True when a newer update was found. Rejects when the check failed. */
  check(): Promise<boolean>;
  /** Downloads the update the last check found, to run from the next launch. Rejects when the download failed. */
  fetch(): Promise<void>;
  /** True while the app is in front. */
  active(): boolean;
  /** Resolves after `ms`. */
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** An attempt that has not answered in this long is given up on: a download of a few megabytes does not take minutes. */
export const GIVE_UP_AFTER_MS = 2 * 60 * 1000;
const RETRY_AFTER_MS: readonly number[] = [20_000, 90_000];

export class JsUpdates {
  readonly #ports: JsUpdatePorts;
  #checkedAt: number | undefined;
  /** The attempt in flight (its number and when it began), or null. */
  #attempt: { readonly n: number; readonly at: number } | null = null;
  #count = 0;
  #downloaded = false;

  constructor(ports: JsUpdatePorts) {
    this.#ports = ports;
  }

  /** When an ask last succeeded: ours, or expo-updates' own at launch if that ended cleanly. */
  #lastGood(): number | undefined {
    const { checkedAt, failed } = this.#ports.native();
    const known = [this.#checkedAt, failed ? undefined : checkedAt].filter((at): at is number => at !== undefined);
    return known.length === 0 ? undefined : Math.max(...known);
  }

  /** The app came to the front. Resolves once any check and download it started have ended. */
  async foreground(): Promise<void> {
    const { enabled, pending, native, now } = this.#ports;
    if (!enabled || this.#downloaded || pending() || native().working) {
      return;
    }
    const held = this.#attempt;
    if (held !== null && now() - held.at < GIVE_UP_AFTER_MS) {
      return;
    }
    if (!checkDue(this.#lastGood(), now())) {
      return;
    }
    this.#count += 1;
    const mine = { n: this.#count, at: now() };
    this.#attempt = mine;
    try {
      for (let tries = 0; (await this.#askOnce(mine)) === false; tries += 1) {
        // no signal, or the server is down: asked again shortly if the app is still in front, else at the next foreground
        const wait = RETRY_AFTER_MS[tries];
        if (wait === undefined) {
          return;
        }
        await this.#ports.sleep(wait);
        if (this.#attempt?.n !== mine.n || !this.#ports.active() || this.#downloaded || this.#ports.pending()) {
          return;
        }
      }
    } finally {
      // only the attempt that is current clears itself: one given up on must not clear its successor
      if (this.#attempt?.n === mine.n) {
        this.#attempt = null;
      }
    }
  }

  /** One check, and the download it calls for. False when it failed. */
  async #askOnce(mine: { readonly n: number }): Promise<boolean> {
    try {
      const found = await this.#ports.check();
      // an attempt given up on that answers late leaves the download to the one that replaced it
      if (found && this.#attempt?.n === mine.n && !this.#downloaded) {
        await this.#ports.fetch();
        this.#downloaded = true;
      }
      this.#checkedAt = this.#ports.now();
      return true;
    } catch {
      return false;
    }
  }
}
