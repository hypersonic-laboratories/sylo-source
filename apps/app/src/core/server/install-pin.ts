// The install's pin, read once for the app's run before the store, the endpoints or any crypto core is opened, and replaced only when the person
// chooses, changes or leaves their server (session/owner.ts rebuilds the install then). A build that doesn't offer a server of the person's own
// (./switch.ts), and the web and the desktop window, never read it: they start exactly as a build from before the feature did. The app's one
// pin state is core/platform/storage.ts `installPins`, beside the secure store it reads.
import type { DeviceStore } from "../platform/device-store.ts";
import { loadPin, type Pin } from "./pin.ts";

/** The pin as known now: at once where nothing is read (or it was read), otherwise the read under way. */
export type PinNow = { readonly known: true; readonly pin: Pin | undefined } | { readonly known: false; readonly reading: Promise<Pin | undefined> };

/** How many times the pin is read before a store that keeps refusing counts as not saying, and the pause between reads (as the marker's). */
export const PIN_READS = 3;
const PIN_PAUSE_MS = 250;

export interface PinState {
  /** Whether this install reads a pin at all: a phone, in a build that offers a server of the person's own. */
  readonly offered: boolean;
  now(): PinNow;
  /** The pin, read once; a store that refused is asked again at the next call, so a refusal is never taken for "no pin". */
  read(): Promise<Pin | undefined>;
  /** What the person chose, changed or left, once it is written: the install rebuilt after it reads this without asking the store. */
  adopt(pin: Pin | undefined): void;
}

export interface PinStateDeps {
  readonly offered: boolean;
  /** The build's environment: a pin of another one is never this build's (the core refused every proof of another). */
  readonly environment: string | undefined;
  readonly raw: () => DeviceStore;
  readonly pause?: (ms: number) => Promise<void>;
  /** Told the pin each time it becomes known: read, or adopted after a choice. */
  readonly onPin?: (pin: Pin | undefined) => void;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function pinState(deps: PinStateDeps): PinState {
  let known: { readonly pin: Pin | undefined } | undefined = deps.offered ? undefined : { pin: undefined };
  let reading: Promise<Pin | undefined> | undefined;
  const read = (): Promise<Pin | undefined> => {
    if (known !== undefined) {
      return Promise.resolve(known.pin);
    }
    if (reading === undefined) {
      const mine = readWithRetries(deps.raw(), deps.pause ?? wait).then((pin) => (pin?.env === deps.environment ? pin : undefined));
      reading = mine;
      mine.then(
        (pin) => {
          if (reading === mine) {
            known = { pin };
            deps.onPin?.(pin);
          }
        },
        () => {
          if (reading === mine) {
            reading = undefined;
          }
        },
      );
    }
    return reading;
  };
  return {
    offered: deps.offered,
    now: () => (known !== undefined ? { known: true, pin: known.pin } : { known: false, reading: read() }),
    read,
    adopt: (pin) => {
      if (!deps.offered) {
        throw new Error("this build offers no server of the person's own");
      }
      known = { pin };
      reading = undefined;
      deps.onPin?.(pin);
    },
  };
}

async function readWithRetries(raw: DeviceStore, pause: (ms: number) => Promise<void>): Promise<Pin | undefined> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await loadPin(raw);
    } catch (error) {
      if (attempt >= PIN_READS) {
        throw error;
      }
      await pause(PIN_PAUSE_MS * attempt);
    }
  }
}
