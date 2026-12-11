// The desktop app's window after it handed Stripe's page to the person's own browser (./open-stripe.ts): it stays, and reads the plan again once each
// time the person comes back to it. A return fires `focus` and, where the window had been hidden, `visibilitychange` too: the first of them reads, and
// the rest find nothing left to read until the person leaves again.

export class WindowReturn {
  readonly #read: () => void;
  #handedOff: boolean = false;
  #away: boolean = false;

  constructor(read: () => void) {
    this.#read = read;
  }

  /** Stripe's page went to the person's browser: the person is away from the window from now, whether or not it has seen them leave yet. */
  handedOff(): void {
    this.#handedOff = true;
    this.#away = true;
  }

  /** The window lost the person (blurred, or hidden). Before any hand-off it means nothing. */
  left(): void {
    if (this.#handedOff) {
      this.#away = true;
    }
  }

  /** The window has the person again (focused, or shown): one read for the return, however many events it fires. */
  came(): void {
    if (!this.#away) {
      return;
    }
    this.#away = false;
    this.#read();
  }
}

type Events = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** Tells `returns` when the person leaves the window and comes back; the returned function stops listening. */
export function listenForReturns(win: Events, doc: Events & { readonly visibilityState: string }, returns: WindowReturn): () => void {
  const left = () => returns.left();
  const came = () => returns.came();
  const shown = () => (doc.visibilityState === "visible" ? returns.came() : returns.left());
  win.addEventListener("blur", left);
  win.addEventListener("focus", came);
  doc.addEventListener("visibilitychange", shown);
  return () => {
    win.removeEventListener("blur", left);
    win.removeEventListener("focus", came);
    doc.removeEventListener("visibilitychange", shown);
  };
}
