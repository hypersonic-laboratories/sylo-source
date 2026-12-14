// Back from the web billing's page in the phone's browser: the backend's return opens the app at its Plan screen through the build's scheme, with a
// `checkout` in the address, or the person switches back by hand. Either reads the plan again, once, as the desktop app's window does (../window-return.ts).
import type { StripeOpened } from "../open-stripe.ts";
import { WindowReturn } from "../window-return.ts";

/** What the app's state is called as it changes (react-native's AppState): only "background" and "active" say the person left and came back. */
export interface AppStates {
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void };
}

export class PhoneReturns {
  readonly #read: () => void;
  readonly #returns: WindowReturn;
  #checkout: string | undefined;

  /** `checkout`: what the address said as the screen opened, which its own first read already covers. */
  constructor(read: () => void, checkout: string | undefined) {
    this.#read = read;
    this.#returns = new WindowReturn(read);
    this.#checkout = checkout;
  }

  /** The page went to the browser: the next time the app is in front again, the plan is read. */
  handedOff(): void {
    this.#returns.handedOff();
  }

  /** The app's state changed. */
  state(now: string): void {
    if (now === "background") {
      this.#returns.left();
    } else if (now === "active") {
      this.#returns.came();
    }
  }

  /** The screen's address now: a `checkout` it didn't have is the backend's return through the scheme, read at once. */
  address(checkout: string | undefined): void {
    const fresh = checkout !== undefined && checkout !== this.#checkout;
    this.#checkout = checkout;
    if (fresh) {
      this.#read();
    }
  }

  /** Hears the app's state; returns the stop. */
  listen(states: AppStates): () => void {
    const subscription = states.addEventListener("change", (now) => this.state(now));
    return () => subscription.remove();
  }
}

/** Opens the page with `open`, and tells the returns it went out only once the system took it. */
export async function handOff(
  returns: Pick<PhoneReturns, "handedOff">,
  url: string,
  open: (url: string) => Promise<StripeOpened | undefined>,
): Promise<StripeOpened | undefined> {
  const opened = await open(url);
  if (opened !== undefined) {
    returns.handedOff();
  }
  return opened;
}
