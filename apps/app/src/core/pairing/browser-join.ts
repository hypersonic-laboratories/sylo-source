// A browser logging in through one of the person's full devices (backend API spec, rules 127 to 135; crypto objects spec, rules 105 to 113
// and 116). It always shows its code, renewed with a new pairing while the person stays on the page, and the phone types it. Then the
// handshake, the offer with a session key made for this login (WebCrypto's, never extractable) and the place the edge saw it at, and polling
// until the person approves or says no on the phone. Approved, the claim gives the transfer and the companion session: the transfer opens to
// the grant naming that key, which the browser keeps with the session (core/companion) and connects with. It holds no key of the person's.
//
// What the page shows comes from `getSnapshot()`; `useBrowserJoin` (use-browser-join.ts) hands it to the sign-in page. The ticket that ties
// this browser's requests to its pairing lives in this object alone, and is wiped once claimed or when the pairing ends.
import type { Pairing, SyloCrypto } from "@sylo/crypto";
import { PAIRING_APPROVAL_MS, PAIRING_CODE_MS } from "@sylo/protocol/api/pairing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { writeCode, writeLink } from "@sylo/protocol/pairing-code";
import type { CompanionCore } from "../companion/companion-core.ts";
import { pinOfHead } from "../companion/home-device.ts";
import type { CompanionLogin } from "../companion/login.ts";
import { CryptoUnavailable } from "../device/open-crypto.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { randomBytes } from "../platform/random.ts";
import type { ClaimedSession, JoinerBackend } from "./backend.ts";
import {
  type Change,
  Ended,
  type JoinerClock,
  type JoinerWait,
  limitedFor,
  outwaiting,
  patched,
  Stopped,
  sleep,
  untilAnswered,
  untilApproved,
} from "./flow.ts";
import { ended, type PairingEnd } from "./words.ts";

/**
 * idle: nothing started · starting: making a pairing to show · showing: its code on the page, until the phone types it · waiting: the offer
 * sent, the person to approve on the phone · joining: approved, the login being kept · joined: kept, the chat connects · ended (`ended` says why).
 */
export type BrowserJoinStep = "idle" | "starting" | "showing" | "waiting" | "joining" | "joined" | "ended";

export interface BrowserJoinSnapshot {
  readonly step: BrowserJoinStep;
  /** The code shown, `K7MPQ-9WX4J`, while showing. */
  readonly code?: string;
  /** The pairing link a QR holds, where this build has a link host. */
  readonly link?: string;
  /** When the code shown stops working; a new one replaces it then. */
  readonly expires?: number;
  readonly ended?: PairingEnd;
}

/**
 * What a login the browser keeps is: the companion login, and for an extension (`hands`) also what its connection needs: the account's head
 * the grant was signed against, the name the person gave the computer, and the first edge token with when it ends.
 */
export interface BrowserLogin extends CompanionLogin {
  readonly hands?: { readonly head: string; readonly label: string; readonly edgeToken: string; readonly edgeExpires: number };
}

export interface BrowserJoinInput {
  /** The crypto core, opened in this browser for the build's environment: each pairing's handshake is made in it. */
  readonly crypto: () => Promise<SyloCrypto | undefined>;
  /** The browser's login: the session key the offer names, made anew for each offer and dropped if no login comes, and the login kept. */
  readonly companion: Pick<CompanionCore, "newSessionKey" | "forgetKey"> & { keep(login: BrowserLogin): Promise<void> };
  readonly backend: Pick<JoinerBackend, "post" | "offer" | "poll" | "place">;
  /** What this browser says it is: its name and system ("Chrome on macOS"), from the platform. */
  readonly label: () => string;
  /** The offer says this is the Chrome extension, which asks for a grant that holds no data (crypto objects spec, rule 116) and takes only that. */
  readonly hands?: boolean;
  /** The build's link host, for the QR's link, read as each code is shown; none shows the code alone. */
  readonly linkHost?: () => string | undefined;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly random?: (length: number) => Uint8Array;
}

const TICKET_BYTES = 32;

const IDLE: BrowserJoinSnapshot = Object.freeze({ step: "idle" });

/** The pairing in hand: its handshake in the core, its id, and the ticket this browser's requests carry. */
interface Held {
  readonly pairing: Pairing;
  readonly id: Uint8Array;
  readonly ticket: Uint8Array;
}

export class BrowserJoinCore {
  readonly #input: BrowserJoinInput;
  readonly #now: () => number;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #random: (length: number) => Uint8Array;
  readonly #listeners = new Set<() => void>();
  #snapshot: BrowserJoinSnapshot = IDLE;
  #crypto: Promise<SyloCrypto | string> | undefined;
  /** Each start takes the next number; a run that isn't the latest stops at its next step. */
  #run = 0;
  #held: Held | undefined;
  /** A session key was made for an offer and no login kept it yet: it goes if the pairing ends. */
  #madeKey: boolean = false;

  constructor(input: BrowserJoinInput) {
    this.#input = input;
    this.#now = input.now ?? Date.now;
    this.#wait = input.wait ?? sleep;
    this.#random = input.random ?? randomBytes;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): BrowserJoinSnapshot => this.#snapshot;

  /** Shows this browser's code for the phone to type, a new one each time the last stops working. */
  show(): void {
    const run = this.#restart({ step: "starting" });
    void this.#guard(run, () => this.#show(run));
  }

  /** Starts again, after a pairing ended. */
  retry(): void {
    this.show();
  }

  /** The page left: whatever is under way stops, and the pairing in hand is dropped. */
  dispose(): void {
    this.#run += 1;
    this.#forget();
    this.#listeners.clear();
  }

  async #show(run: number): Promise<void> {
    const crypto = await this.#core(run);
    for (;;) {
      const shown = await this.#showCode(run, crypto);
      const answered = await untilAnswered(this.#polling(run, shown.held), shown.exp);
      if (answered === "renew") {
        continue;
      }
      if (answered.state !== "answered" || answered.share === undefined) {
        throw new Ended(answered.state === "declined" ? "declined" : "unexpected");
      }
      const finished = shown.held.pairing.finish({ peer: answered.share, now: this.#now() });
      if (!finished.ok) {
        throw new Ended(finished.code);
      }
      return this.#offer(run, shown.held);
    }
  }

  /**
   * A new pairing made, posted and its code shown, until `exp`. While the backend asks this address to wait, no code shows, and once the
   * wait is out a new pairing is made, its `exp` from then.
   */
  async #showCode(run: number, crypto: SyloCrypto): Promise<{ readonly held: Held; readonly exp: number }> {
    for (;;) {
      const exp = this.#now() + PAIRING_CODE_MS;
      const made = crypto.createPairing({ kind: "browser", me: "joiner", exp });
      const held: Held = { pairing: made.pairing, id: made.id, ticket: this.#random(TICKET_BYTES) };
      this.#hold(held);
      const posted = await this.#input.backend.post({ id: made.id, kind: "browser", exp, share: made.share, ticket: held.ticket });
      this.#live(run);
      const limited = limitedFor(posted);
      if (limited !== undefined) {
        this.#set({ step: "starting", code: undefined, link: undefined, expires: undefined });
        await this.#wait(limited);
        this.#live(run);
        continue;
      }
      if (!posted.ok) {
        throw new Ended(posted.code);
      }
      const written = writeCode(posted.value.lookup, made.secret);
      if (!written.ok) {
        throw new Ended("unexpected");
      }
      const host = this.#input.linkHost?.();
      const link = host === undefined ? undefined : writeLink("pairing", host, written.code);
      this.#set({ step: "showing", code: written.display, expires: exp, link: link?.ok === true ? link.url : undefined });
      return { held, exp };
    }
  }

  /** The offer, with a new session key, and the place, sent; then the wait for the person on the phone, and the claim. */
  async #offer(run: number, held: Held): Promise<void> {
    this.#set({ step: "waiting", code: undefined, link: undefined, expires: undefined });
    let publicKey: Uint8Array;
    try {
      this.#madeKey = true;
      publicKey = (await this.#input.companion.newSessionKey()).publicKey;
    } catch (error) {
      throw new Ended("no_key_store", { cause: error });
    }
    this.#live(run);
    const offered = held.pairing.offerBrowser({
      label: this.#input.label(),
      browser: publicKey,
      // An extension of this version says it accepts a grant that lasts (crypto objects rule 264); the approver signs one only then, and a week for one that does not say.
      ...(this.#input.hands === true ? { hands: true as const, lasting: true as const } : {}),
    });
    if (!offered.ok) {
      throw new Ended(offered.code);
    }
    // Each try asks for a place token just before it offers (rule 141), so none goes stale while a limit is waited out.
    const sent = await outwaiting(this.#clock(run), this.#now() + PAIRING_APPROVAL_MS, async () => {
      const place = await this.#input.backend.place();
      this.#live(run);
      return place.ok ? this.#input.backend.offer(held.id, { ticket: held.ticket, offer: offered.box, place: place.value }) : place;
    });
    if (!sent.ok) {
      throw new Ended(sent.code);
    }
    const claimed = await untilApproved(this.#polling(run, held), this.#now() + PAIRING_APPROVAL_MS);
    if (claimed.state === "declined") {
      throw new Ended("declined");
    }
    if (claimed.transfer === undefined || claimed.session === undefined) {
      throw new Ended("unexpected");
    }
    held.ticket.fill(0);
    return this.#claim(run, held, claimed.transfer, claimed.session);
  }

  /**
   * The claim: the transfer opened, which the core checks names the session key this browser offered (crypto objects rule 112), and the
   * grant kept with the companion session. The browser checks no signature on the grant: your Sylo does, at every connection (rule 118).
   */
  async #claim(run: number, held: Held, transfer: Uint8Array, session: ClaimedSession): Promise<void> {
    this.#set({ step: "joining" });
    const opened = held.pairing.openTransfer({ box: transfer });
    if (!opened.ok) {
      throw new Ended(opened.code);
    }
    if (opened.joined !== "browser") {
      throw new Ended("invalid_object");
    }
    const isHands = this.#input.hands === true;
    if (isHands !== (opened.kind === "hands")) {
      throw new Ended("invalid_object");
    }
    const head = opened.head;
    if (isHands && (head === null || opened.label === null)) {
      throw new Ended("invalid_object");
    }
    // a web grant's transfer carries the account's head from crypto objects 1.33: the browser's pin, from which it reads where the Sylo lives
    const crypto = isHands || head === null || opened.pin === null ? undefined : await this.#input.crypto().catch(() => undefined);
    const pinned = opened.pin;
    const pin =
      crypto === undefined || head === null || pinned?.seq === undefined || pinned.head === undefined
        ? undefined
        : pinOfHead(crypto, head, { seq: pinned.seq, head: pinned.head });
    const login: BrowserLogin = {
      account: encodeBase64url(opened.account),
      grant: encodeBase64url(opened.grant),
      id: encodeBase64url(opened.id),
      exp: opened.exp,
      session: session.session,
      user: session.user,
      ...(pin === undefined ? {} : { pin }),
      ...(isHands && head !== null && opened.label !== null
        ? { hands: { head: encodeBase64url(head), label: opened.label, edgeToken: session.edgeToken, edgeExpires: session.expires } }
        : {}),
    };
    try {
      await this.#input.companion.keep(login);
    } catch (error) {
      throw new Ended("no_key_store", { cause: error });
    }
    this.#madeKey = false;
    this.#live(run);
    this.#forget();
    appLog.record("pairing.done", { side: "joiner", role: "show", kind: "browser" });
    this.#set({ step: "joined" });
  }

  /** This run's clock: a wait on it stops at its next step once another start replaced the run. */
  #clock(run: number): JoinerClock {
    return { now: this.#now, wait: this.#wait, live: () => this.#live(run) };
  }

  /** This run's polls of the pairing in hand. */
  #polling(run: number, held: Held): JoinerWait {
    return { ...this.#clock(run), poll: () => this.#input.backend.poll(held.id, held.ticket) };
  }

  async #core(run: number): Promise<SyloCrypto> {
    if (this.#crypto === undefined) {
      const opening = this.#input.crypto().then(
        // none made for want of an environment is the page's own fault, not the browser's
        (opened) => opened ?? "no_core",
        // A browser that can't run the core at all can't log in; one whose core didn't load might on a reload, so it says so.
        (error: unknown) => (error instanceof CryptoUnavailable && error.reason === "load" ? "no_core" : "no_device"),
      );
      this.#crypto = opening;
      // One that didn't open is asked for again at the next start.
      void opening.then((opened) => {
        if (typeof opened === "string" && this.#crypto === opening) {
          this.#crypto = undefined;
        }
      });
    }
    const crypto = await this.#crypto;
    this.#live(run);
    if (typeof crypto === "string") {
      throw new Ended(crypto);
    }
    return crypto;
  }

  /** Runs one pairing, ending it with the code of whatever stopped it; a run another start replaced just stops. */
  async #guard(run: number, body: () => Promise<void>): Promise<void> {
    try {
      await body();
    } catch (error) {
      if (!(error instanceof Stopped)) {
        this.#end(run, error instanceof Ended ? error.code : "unexpected");
      }
    }
  }

  #hold(held: Held): void {
    this.#forget();
    this.#held = held;
  }

  /** Drops the pairing in hand and wipes its ticket, and a session key made for it that no login kept. */
  #forget(): void {
    const held = this.#held;
    this.#held = undefined;
    if (held !== undefined) {
      held.ticket.fill(0);
      held.pairing.drop();
    }
    if (this.#madeKey) {
      this.#madeKey = false;
      void this.#input.companion.forgetKey().catch(() => undefined);
    }
  }

  #restart(snapshot: BrowserJoinSnapshot): number {
    this.#run += 1;
    this.#forget();
    this.#snapshot = snapshot;
    this.#tell();
    return this.#run;
  }

  #live(run: number): void {
    if (run !== this.#run) {
      throw new Stopped();
    }
  }

  #end(run: number, code: string): void {
    if (run !== this.#run) {
      return;
    }
    this.#forget();
    appLog.record("pairing.ended", { side: "joiner", role: "show", kind: "browser", outcome: code });
    this.#set({ step: "ended", code: undefined, link: undefined, expires: undefined, ended: ended(code, "browser") });
  }

  #set(change: Change<BrowserJoinSnapshot>): void {
    this.#snapshot = patched(this.#snapshot, change);
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
