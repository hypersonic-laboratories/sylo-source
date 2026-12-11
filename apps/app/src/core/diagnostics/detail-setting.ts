// "Include error text" on this device: whether the error messages the app writes into its diagnostic log are kept in it (masked) and sent with it
// to the person's own Sylo. Off until the person turns it on; per device, kept in the app's own storage beside the log.
import type { FlagStore } from "./local-store.ts";

export class DetailSetting {
  #isOn = false;
  #store: FlagStore | undefined;
  readonly #listeners = new Set<() => void>();

  /** Reads what this device kept; anything but a clear yes is off. */
  attach(store: FlagStore | undefined): void {
    this.#store = store;
    let kept: boolean | undefined;
    try {
      kept = store?.read();
    } catch {
      kept = undefined;
    }
    this.#set(kept === true);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly get = (): boolean => this.#isOn;

  set(isOn: boolean): void {
    try {
      this.#store?.write(isOn);
    } catch {
      // Not kept: it holds for this launch, and the next one starts off.
    }
    this.#set(isOn);
  }

  #set(isOn: boolean): void {
    if (isOn === this.#isOn) {
      return;
    }
    this.#isOn = isOn;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** The app's one setting. */
export const detailSetting = new DetailSetting();
