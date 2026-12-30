// When a phone looks at its account's own talk keys (./talk-keys.ts), and what the last look came to. By itself at a start and at each connection until the
// account is ready, never waited for, and no sooner than a while after a look that didn't finish; at once for whoever is about to seal or sign a chat.
// One look runs at a time. What it came to is held in memory for the screens that show it: a card and a record that is sealed, and never a secret.
import { appLog } from "../diagnostics/app-log.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import type { TalkLook } from "./talk-keys.ts";

/** How long a look that didn't finish waits before the next one may run by itself. */
const AGAIN_MS = 300_000;
/** The same where only the person, or an update, changes anything. */
const LATER_MS = 3_600_000;

export interface TalkKeeperInput<Device> {
  /** One look, for a device past any move to its platform's keys; undefined where this one has no part in talk keys. */
  readonly look: (device: Device, target: BackendTarget) => Promise<TalkLook | undefined>;
  /** Told, once each, the content-free code of a look that found an epoch that isn't the person's, or that threw. */
  readonly report?: (failure: string) => void;
  readonly now?: () => number;
  /**
   * Whether a look that found the account ready still lets the next ones run, `LATER_MS` apart: where a look also turns the account's card for a browser that
   * left and wraps it for the ones given chats (./talk-wraps.ts `keepTalkWraps`), which another device's head can make due at any time. Asked of the device
   * after each look that found it ready, so one with no browser listed stops looking as before.
   */
  readonly keepsLooking?: (device: Device) => boolean;
}

export class TalkKeeper<Device extends object> {
  readonly #input: TalkKeeperInput<Device>;
  #running: { readonly device: Device; readonly look: Promise<TalkLook | undefined> } | undefined;
  /** The device whose account a look of this run found ready. One that locked another out is a new one, and is looked at again. */
  #readyFor: Device | undefined;
  #after = 0;
  #seen: { readonly device: Device; readonly look: TalkLook | undefined } | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #reported = new Set<string>();

  constructor(input: TalkKeeperInput<Device>) {
    this.#input = input;
  }

  /** The look a start or a connection sets going: nothing while one runs, once the account is ready, or before the last one's wait is over. */
  look(device: Device, target: BackendTarget): void {
    const isOther = this.#seen !== undefined && this.#seen.device !== device;
    if (this.#running === undefined && this.#readyFor !== device && (isOther || (this.#input.now ?? Date.now)() >= this.#after)) {
      void this.#run(device, target);
    }
  }

  /** The look now, whatever the wait: the one that runs already, when it is of this device. */
  async lookNow(device: Device, target: BackendTarget): Promise<TalkLook | undefined> {
    while (this.#running !== undefined) {
      const { device: of, look } = this.#running;
      const came = await look;
      if (of === device) {
        return came;
      }
    }
    return this.#run(device, target);
  }

  /**
   * A look begun now, never one that runs already: that one may have read what this device keeps (the number a next card must be past, the chain) before the
   * caller changed it. It waits for any look under way to end first, so two never run at once.
   */
  async lookAfter(device: Device, target: BackendTarget): Promise<TalkLook | undefined> {
    while (this.#running !== undefined) {
      await this.#running.look;
    }
    return this.#run(device, target);
  }

  /** Something a look waited for is there now, the account's line for one: the next call looks at once. */
  again(): void {
    this.#after = 0;
  }

  /** What the last look of `device` came to; undefined before one ended, and where the device has no part in talk keys. */
  seen(device: Device | undefined): TalkLook | undefined {
    return device !== undefined && this.#seen?.device === device ? this.#seen.look : undefined;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #run(device: Device, target: BackendTarget): Promise<TalkLook | undefined> {
    const look = this.#look(device, target).finally(() => {
      this.#running = undefined;
    });
    this.#running = { device, look };
    return look;
  }

  async #look(device: Device, target: BackendTarget): Promise<TalkLook | undefined> {
    const at = (this.#input.now ?? Date.now)();
    let look: TalkLook | undefined;
    try {
      look = await this.#input.look(device, target);
    } catch (error) {
      const code = `threw:${error instanceof Error ? error.name : "NonError"}`;
      this.#tell(code);
      look = { state: "waiting", why: code };
    }
    this.#after = at + waitOf(look);
    this.#readyFor = look?.state === "ready" && this.#input.keepsLooking?.(device) !== true ? device : undefined;
    this.#seen = { device, look };
    if (look !== undefined && look.state !== "ready") {
      appLog.record("people.talk", { outcome: look.state, code: look.state === "waiting" ? look.why : "none" });
    }
    if (look?.state === "lock_out") {
      this.#tell("lock_out");
    }
    for (const listener of this.#listeners) {
      listener();
    }
    return look;
  }

  #tell(code: string): void {
    if (!this.#reported.has(code)) {
      this.#reported.add(code);
      this.#input.report?.(code);
    }
  }
}

function waitOf(look: TalkLook | undefined): number {
  if (look?.state === "waiting") {
    return Math.max(look.again ?? 0, AGAIN_MS);
  }
  // a date put right shows at the next look, so it isn't kept waiting as long as an update or a lock-out is
  return look?.state === "clock" ? AGAIN_MS : LATER_MS;
}
