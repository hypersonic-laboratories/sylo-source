// The install's pin, read once for the app's run before the store, the endpoints or any crypto core is opened, and replaced only when the person
// chooses, changes or leaves their server (session/owner.ts rebuilds the install then). A build that doesn't offer a server of the person's own
// (./switch.ts), and a browser tab, never read it: they start exactly as a build from before the feature did. The app's one pin state is
// core/platform/storage.ts `installPins`, beside the store it reads: a phone's secure store, or the desktop window's page storage.
import type { DeviceStore } from "../platform/device-store.ts";
import { loadPin, type Pin, readPinText } from "./pin.ts";

/** The pin as known now: at once where nothing is read (or it was read), otherwise the read under way. */
export type PinNow = { readonly known: true; readonly pin: Pin | undefined } | { readonly known: false; readonly reading: Promise<Pin | undefined> };

/** How many times the pin is read before a store that keeps refusing counts as not saying, and the pause between reads (as the marker's). */
export const PIN_READS = 3;
const PIN_PAUSE_MS = 250;

export interface PinState {
  /** Whether this install reads a pin at all: a phone or the desktop window, in a build that offers a server of the person's own. */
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
  /**
   * The pin's text read at once, from a store that answers at once (the desktop window's page storage): the pin is known from the start, so the
   * install starts in the same turn as before the feature. One that throws is a refusal, left to `read`.
   */
  readonly readNow?: () => string | undefined;
  readonly pause?: (ms: number) => Promise<void>;
  /** Told the pin each time it becomes known: read, or adopted after a choice. */
  readonly onPin?: (pin: Pin | undefined) => void;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function pinState(deps: PinStateDeps): PinState {
  let known: { readonly pin: Pin | undefined } | undefined = deps.offered ? undefined : { pin: undefined };
  if (deps.offered && deps.readNow !== undefined) {
    known = readAtOnce(deps.readNow, deps.environment);
    if (known !== undefined) {
      deps.onPin?.(known.pin);
    }
  }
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

function readAtOnce(readNow: () => string | undefined, environment: string | undefined): { readonly pin: Pin | undefined } | undefined {
  try {
    const pin = readPinText(readNow());
    return { pin: pin?.env === environment ? pin : undefined };
  } catch {
    return undefined;
  }
}

// The app's one pin state, once core/platform/storage.ts made it (core/boot.ts loads that module first): read here by what can't import the
// store, the web's crypto opener, which every device test loads without the platform's modules.
let installed: PinState | undefined;

/** The store module's pin state, made once at the app's start. */
export function installPinState(state: PinState): void {
  installed = state;
}

/** The install's pin as the app's pin state reads it (`PinState.read`); none where no store module made one, as in a test of the device code. */
export function installedPin(): Promise<Pin | undefined> {
  return installed?.read() ?? Promise.resolve(undefined);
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
