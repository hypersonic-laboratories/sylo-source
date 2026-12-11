// What the web app does with the key page: it reads its state, decides whether to offer a set-up (offer.ts), runs a join or an unlock while the
// frame's panel is up, and says why one did not happen. Pure over its inputs (a client, a reader of the browser's authenticators, a clock), so a test
// drives it with the fake key page; the hook (use-key-page.ts) and the host (KeyFrameHost) are the React side of it.
import type { KeyFrameClient, KeyState } from "./key-frame.ts";
import { type OfferFacts, offerJoin, type PlatformFacts } from "./offer.ts";
import { webJoinRefusal, webUnlockRefusal } from "./words.ts";

/** What a screen draws from. A new object on every change. */
export interface KeyPageView {
  /** What the key page said it is; undefined until it answers (and where there is no key page). */
  readonly state: KeyState | undefined;
  /** The Devices screen offers the set-up. */
  readonly offer: boolean;
  /** Which of the key page's own sheets is up in the panel; the panel is shown exactly while this is set. */
  readonly panel: "join" | "unlock" | "signin" | "locked" | undefined;
  /** Why the last join or unlock did not happen, in words. */
  readonly problem: string | undefined;
  /** The key page answered the sign-in op `bad_request`: it is an older page that does not know it, so it can't sign in here until it is updated. */
  readonly outdated: boolean;
}

export interface ControllerDeps {
  readonly client: Pick<KeyFrameClient, "status" | "join" | "unlock" | "signin" | "lock" | "touch" | "retire" | "cancel" | "onState">;
  /** What this browser says of its authenticators; asked once, at start. */
  readonly platform: () => Promise<PlatformFacts>;
  /** What this browser calls itself to the phone that approves it ("Chrome on macOS"). */
  readonly label: () => string;
  readonly now?: () => number;
  /** False where there is no web build to offer on (tests of the rest set it true). */
  readonly web?: boolean;
}

export class KeyPageController {
  readonly #deps: ControllerDeps;
  readonly #listeners = new Set<() => void>();
  #platform: PlatformFacts | undefined;
  #companionExp: number | undefined;
  #started: Promise<void> | undefined;
  #ceremonies = 0;
  #view: KeyPageView = { state: undefined, offer: false, panel: undefined, problem: undefined, outdated: false };

  constructor(deps: ControllerDeps) {
    this.#deps = deps;
    deps.client.onState((state) => this.#set({ state }));
  }

  readonly getView = (): KeyPageView => this.#view;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** When the companion login ends (ms epoch); undefined with none. The offer follows it. */
  setCompanion(exp: number | undefined): void {
    this.#companionExp = exp;
    this.#set({});
  }

  /** Reads the key page's state and this browser's authenticators, once. */
  start(): Promise<void> {
    this.#started ??= this.#read();
    return this.#started;
  }

  async #read(): Promise<void> {
    const [reply, platform] = await Promise.all([this.#deps.client.status(), this.#deps.platform().catch(() => undefined)]);
    this.#platform = platform;
    this.#set(reply.ok ? { state: reply.state } : {});
  }

  /** Sets this computer up. The panel is up from the tap until the key page ends the join (its unlock after it included) or the person cancels. */
  async join(): Promise<void> {
    if (this.#view.panel !== undefined || !this.#view.offer) {
      return;
    }
    this.#set({ panel: "join", problem: undefined });
    const reply = await this.#deps.client.join(this.#deps.label());
    this.#set({ panel: undefined, problem: reply.ok ? undefined : webJoinRefusal(reply.code) });
    if (!reply.ok) {
      await this.#resync();
    }
  }

  /** Unlocks. The panel is up while the key page's ceremony runs. */
  async unlock(): Promise<void> {
    if (this.#view.panel !== undefined || this.#view.state !== "locked") {
      return;
    }
    this.#set({ panel: "unlock", problem: undefined });
    const reply = await this.#deps.client.unlock();
    this.#set({ panel: undefined, problem: reply.ok ? undefined : webUnlockRefusal(reply.code) });
    if (!reply.ok) {
      await this.#resync();
    }
  }

  /**
   * Signs in here for run `run`: the key page draws its own sheet for the open request of that run in the panel. A locked key page is unlocked first, with the
   * panel up throughout (two checks the first time in a run: the unlock and the sign-in's; one later). The panel is up from the tap until the key page ends it.
   * An older key page that does not know the op answers `bad_request`: the app remembers it, and the card says the page needs an update. Every other end
   * (`none`: the request may be about to open; `level`; `cancelled`; a lock meanwhile) leaves the card as it was, for another tap.
   */
  async signin(run: string): Promise<void> {
    const state = this.#view.state;
    if (this.#view.panel !== undefined || (state !== "locked" && state !== "unlocked")) {
      return;
    }
    this.#set({ panel: "signin", problem: undefined });
    if (state === "locked") {
      const unlocked = await this.#deps.client.unlock();
      if (!unlocked.ok) {
        this.#set({ panel: undefined, problem: webUnlockRefusal(unlocked.code) });
        await this.#resync();
        return;
      }
    }
    const reply = await this.#deps.client.signin(run);
    this.#set({ panel: undefined, ...(!reply.ok && reply.code === "bad_request" ? { outdated: true } : {}) });
    if (!reply.ok) {
      await this.#resync();
    }
  }

  /**
   * Runs one of Locked's own key-page ceremonies (an opening, a keep, a statement for a move or an opening) with the panel up, so the key page's sheet has a frame to draw in.
   * The panel goes down when the last one ends.
   */
  async ceremony<T>(run: () => Promise<T>): Promise<T> {
    this.#ceremonies += 1;
    // a join, unlock or sign-in already in the panel keeps it, and is not hidden when this ends
    if (this.#view.panel === undefined) {
      this.#set({ panel: "locked", problem: undefined });
    }
    try {
      return await run();
    } finally {
      this.#ceremonies -= 1;
      if (this.#ceremonies === 0 && this.#view.panel === "locked") {
        this.#set({ panel: undefined });
      }
    }
  }

  async lock(): Promise<void> {
    await this.#deps.client.lock();
  }

  /** The person closed the panel: the key page ends what was pending (a join, an unlock, a sign-in sheet). */
  async cancel(): Promise<void> {
    if (this.#view.panel === undefined) {
      return;
    }
    this.#set({ panel: undefined, problem: undefined });
    await this.#deps.client.cancel();
  }

  /** The person's input in the app, for the key page's idle lock (at most one in 30 s goes). */
  touch(): void {
    if (this.#view.state === "unlocked") {
      void this.#deps.client.touch();
    }
  }

  /** Signs out of the key page: it wipes this computer's device. Resolves when it has answered, or after its own short cap. */
  async retire(): Promise<void> {
    // only a device the key page has told of: where its frame never answered (the desktop app's window, a build whose key page isn't up) sign-out
    // does not wait 3 s for nothing
    const state = this.#view.state;
    if (state === undefined || state === "empty") {
      return;
    }
    await this.#deps.client.retire();
  }

  async #resync(): Promise<void> {
    const reply = await this.#deps.client.status();
    if (reply.ok) {
      this.#set({ state: reply.state });
    }
  }

  #set(change: Partial<KeyPageView>): void {
    const next = { ...this.#view, ...change };
    const now = (this.#deps.now ?? Date.now)();
    const facts: OfferFacts = {
      web: this.#deps.web ?? true,
      companionExp: this.#companionExp,
      now,
      platformAuthenticator: this.#platform?.platformAuthenticator === true,
      prf: this.#platform?.prf,
      keyState: next.state,
    };
    // the offer is not withdrawn from under a join that is running, whatever the state says meanwhile
    const offer = next.panel === "join" ? true : offerJoin(facts);
    const view: KeyPageView = { ...next, offer };
    if (
      view.state === this.#view.state &&
      view.offer === this.#view.offer &&
      view.panel === this.#view.panel &&
      view.problem === this.#view.problem &&
      view.outdated === this.#view.outdated
    ) {
      return;
    }
    this.#view = view;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}
