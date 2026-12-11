// The extension's pairing, run in the service worker so it goes on while the popup is closed (a popup closes the moment the person looks at their
// phone). It is the web companion's browser login (apps/app core/pairing/browser-join.ts) with this extension's pieces: its session key in
// IndexedDB, the crypto core in WebAssembly, the build's backend and edge, and chrome.storage for what the pairing gives. The offer says it is the
// Chrome extension and carries the computer's own name (the Sylo app's, read from the system, else the platform's), never one typed here; the
// approving device then signs a `hands` grant, which opens no data.
//
// Nothing is started by a click. The pairing starts by itself when the worker starts with no link (at most once in 15 minutes, and not again for a
// day after a grant was ended on purpose), and when the popup is opened with no link. It shows a code, as it always did, and hands the code to the
// Sylo app on this computer when one is running: the app asks the person to approve there, and signs the grant with its background key, so
// nothing else is asked. Its offer says it accepts such a grant (`ext.background`, from version 0.1.2); an app that sees an offer without that
// says "Update Sylo in Chrome to connect" and signs nothing. With no app the code stays where only a person looking at it can read it: the
// popup's QR and code. The order of things never matters: the code is offered to the app again and again for as long as it lives (the app may not be
// signed in yet, or on a page that cannot take it, and a host that answered `running` may have lost the code on its way to a screen), and a code that
// lapses with the app having answered is replaced and offered again, up to `APP_PAIRING_MAX_MS`, until the person approves or declines there. A code is
// never renewed for no one to look at when no app is there to ask the person: the popup's QR is then all there is.
import type { SyloCrypto } from "@sylo/crypto";
import { browserIndexedDb, indexedDbShelf, type KeyShelf, keptSessionKey, makeSessionKey } from "../../app/src/core/companion/session-key.ts";
import { joinerBackend } from "../../app/src/core/pairing/backend.ts";
import { BrowserJoinCore, type BrowserJoinStep, type BrowserLogin } from "../../app/src/core/pairing/browser-join.ts";
import type { PairingEnd } from "../../app/src/core/pairing/words.ts";
import { ACCOUNT_KEY, HEAD_KEY, LINK_KEY, type Link, type LinkStore, NEWEST_KEY, readStoredLink } from "./link.ts";
import type { JoinAnswer } from "./machine.ts";
import type { OwnAddress, PairBuild } from "./pair-build.ts";

/** What the popup says once the link to the person's Sylo is gone, whether they disconnected or removed this Chrome in Devices. */
export const NOT_CONNECTED_LINE = "This Chrome is no longer connected to your Sylo.";

/** What the popup says when the link went because this Chrome lost the key that proves it (its site data was cleared, or dropped when the disk filled): never a bare "not connected". */
export const LOST_LINE = "This Chrome lost its link to your Sylo, because it lost the key that proves it. Connect it again from the Sylo menu on your Mac.";

/** The line for a link that ended for `reason`. */
function endedLine(reason: string): string {
  return reason === "lost" ? LOST_LINE : NOT_CONNECTED_LINE;
}

/** What the popup shows of the pairing. */
export type PopupState =
  | { readonly phase: "idle"; readonly ended?: PairingEnd }
  | {
      readonly phase: "pairing";
      readonly step: BrowserJoinStep;
      readonly label: string;
      /** The Sylo app on this computer holds the code and asks the person to approve there. */
      readonly app?: boolean;
      /**
       * What the app on this computer said when it did not take the code: `closed` (a Sylo app is here but not open, not set up, or not yet aware of this
       * extension) or `elsewhere` (one runs, but it connects to another Sylo than this extension does).
       */
      readonly host?: "closed" | "elsewhere";
      readonly code?: string;
      readonly link?: string;
      readonly expires?: number;
      readonly ended?: PairingEnd;
    }
  | {
      readonly phase: "paired";
      readonly label: string;
      readonly exp: number;
      readonly connection: ConnectionStatus;
      /** The person pressed Disconnect and can undo it until this time: the link is already cut. */
      readonly undoUntil?: number;
      /** The Undo time passed and the edge has not yet been told the Chrome is leaving (it can't be reached): the link is cut, the pairing waits to finish. */
      readonly leaving?: boolean;
      /** Which Sylo this joined: its backend's host and a short tag of the account, as the pairing kept them. */
      readonly sylo?: { readonly host: string; readonly tag?: string };
      /** A person's web login is watching a task in this Chrome (crypto objects spec, rule 287); the latest time its grant lets the view last. */
      readonly watchedUntil?: number;
    };

/** Where the link to your Sylo stands: `connecting`, `online`, `offline` (will try again), `ended` (the grant is over). */
export type ConnectionStatus = "connecting" | "online" | "offline" | "ended";

export interface PairHostInput {
  readonly build: PairBuild;
  /** This build's own edges and their backends (`ownAddresses`), which a kept link must name to be shown as paired. */
  readonly own: () => Promise<readonly OwnAddress[]>;
  readonly store: LinkStore;
  /** What lives only as long as this browser run (`chrome.storage.session`): a pairing starts by itself once per browser run. */
  readonly session?: LinkStore;
  /** The crypto core for this build's environment. */
  readonly crypto: () => Promise<SyloCrypto>;
  /** A pairing kept its link: connect with it. */
  readonly linked: () => void;
  readonly now?: () => number;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** This computer's name as the Sylo app on it says it (the native host); undefined without the app. */
  readonly computer?: () => Promise<string | undefined>;
  /** The platform's word for this computer ("Mac"), for when no app names it. */
  readonly platform?: () => Promise<string>;
  /** Hands the app on this computer a code (ten symbols, no hyphen). */
  readonly join?: (code: string) => Promise<JoinAnswer>;
  /** The time the app is asked again while none has taken the code. */
  readonly appRetryMs?: number;
  readonly wait?: (ms: number) => Promise<void>;
  /** Where the session key is kept: this browser's IndexedDB, unless a test gives another. */
  readonly shelf?: KeyShelf;
}

const KEEPALIVE_MS = 20_000;
/** How soon a pairing the person did not answer may start again by itself, and how long one they ended or declined waits. */
export const AUTO_AGAIN_MS = 15 * 60_000;
export const AUTO_AFTER_ENDED_MS = 24 * 60 * 60_000;
/** When the next pairing may start by itself, in milliseconds (a number kept in the extension's storage). */
export const AUTO_KEY = "pairing.auto";
/** How many automatic pairings went unanswered in a row: each waits longer than the last, up to a day. */
export const AUTO_TRIES_KEY = "pairing.autoTries";
/** Kept in the browser run's own storage: set once a pairing has started by itself in this run. */
export const AUTO_RUN_KEY = "pairing.autoRun";
/** The wait after the first, second and later automatic pairings the person did not answer. */
export const AUTO_WAITS_MS: readonly number[] = [AUTO_AGAIN_MS, 60 * 60_000, 24 * 60 * 60_000];
const APP_RETRY_MS = 4000;
/** The steps of a pairing that is still going: one that ended, or that joined and is about to let go, is not. */
const UNDER_WAY: ReadonlySet<BrowserJoinStep> = new Set(["starting", "showing", "waiting", "joining"]);
/** What the popup is told of an app that did not take the code, by the app's answer: a Sylo app is on this computer but not open (or not yet aware of this extension), or runs for another Sylo. */
const HOST_WORD: Readonly<Record<JoinAnswer, "closed" | "elsewhere" | undefined>> = {
  running: undefined,
  closed: "closed",
  unnamed: "closed",
  elsewhere: "elsewhere",
  absent: undefined,
  none: undefined,
};
/**
 * How long a pairing the Sylo app on this computer has answered keeps getting new codes with no page showing them. The person sees the approval in the
 * app, not here, so a code that lapsed unanswered is replaced rather than ending the pairing; it still stops at a decline, a cancel or this long.
 */
export const APP_PAIRING_MAX_MS = 10 * 60_000;
const MAX_NAME = 64;
const UNSHOWN = /[\p{Cc}\u2028\u2029]/gu;
/** The invisible formatting characters (Cf), which include the direction marks and isolates that reorder the text around a name. */
const FORMATTING = /\p{Cf}/gu;

/** A computer's name as the offer and the grant hold it: 1 to 64 code points, no control or invisible formatting characters. */
export function cleanName(text: string): string {
  const clean = text.replaceAll(UNSHOWN, " ").replaceAll(FORMATTING, "").trim().replaceAll(/\s+/g, " ");
  return [...clean].slice(0, MAX_NAME).join("");
}

/** The link a pairing of this build keeps: the build's own edge (`connectUrl`) and backend, the only ones `readStoredLink` reads a kept link with. */
export function keptLink(endpoints: PairBuild["endpoints"], login: BrowserLogin, hands: NonNullable<BrowserLogin["hands"]>): Link {
  return {
    edge: endpoints.connectUrl,
    token: hands.edgeToken,
    tokenExpires: hands.edgeExpires,
    hostId: login.id,
    grant: login.grant,
    label: hands.label,
    exp: login.exp,
    session: login.session,
    user: login.user,
    ...(endpoints.apiOrigin === undefined ? {} : { api: endpoints.apiOrigin }),
  };
}

/** Which Sylo a link joined: where its backend is, and a short tag of the account (the first characters of its id, which are not secret). */
export function syloOf(link: Link): { readonly host: string; readonly tag?: string } {
  let host = "";
  try {
    host = new URL(link.api ?? link.edge).host;
  } catch {
    host = "";
  }
  return { host, ...(typeof link.user === "string" && link.user !== "" ? { tag: link.user.slice(0, 8) } : {}) };
}

export class PairHost {
  readonly #input: PairHostInput;
  readonly #listeners = new Set<() => void>();
  #core: BrowserJoinCore | undefined;
  #label = "";
  #opening: Promise<SyloCrypto> | undefined;
  #keepalive: ReturnType<typeof setInterval> | undefined;
  #state: PopupState = { phase: "idle" };
  #connection: ConnectionStatus = "connecting";
  #starting = false;
  /** `look` is reading the kept link. */
  #looking = false;
  #watchers = 0;
  #delivered: boolean = false;
  /** What the app on this computer said to the code being shown, when it did not take it. */
  #hostSaid: "closed" | "elsewhere" | undefined;
  /** The app on this computer answered `running` to a code of this pairing, and when the pairing began. */
  #appSeen: boolean = false;
  #beganAt = 0;
  #shownCode: string | undefined;
  #appRetry: ReturnType<typeof setTimeout> | undefined;
  #first: ((answer: "app" | "none") => void) | undefined;
  #undoUntil: number | undefined;
  #leaving: boolean = false;
  #watchedUntil: number | undefined;
  #paired: { readonly label: string; readonly exp: number; readonly sylo?: { readonly host: string; readonly tag?: string } } | undefined;
  /** How many pairings have begun keeping their login in this worker (`keeps`). */
  #keeps = 0;

  constructor(input: PairHostInput) {
    this.#input = input;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** A page that is showing the pairing to the person (the popup, the welcome page): while one is, a code lapsing is replaced; with none, it is not. */
  readonly watch = (listener: () => void): (() => void) => {
    this.#watchers += 1;
    const unsubscribe = this.subscribe(listener);
    return () => {
      this.#watchers -= 1;
      unsubscribe();
    };
  };

  /** What the popup shows now. */
  state(): PopupState {
    return this.#paired === undefined
      ? this.#state
      : {
          phase: "paired",
          ...this.#paired,
          connection: this.#connection,
          ...(this.#undoUntil === undefined ? {} : { undoUntil: this.#undoUntil }),
          ...(this.#leaving ? { leaving: true } : {}),
          ...(this.#watchedUntil === undefined ? {} : { watchedUntil: this.#watchedUntil }),
        };
  }

  /** The kept link, if any, shown as paired. */
  adopt(link: Link | undefined): void {
    this.#paired =
      link?.grant !== undefined && link.exp !== undefined ? { label: link.label ?? "this computer", exp: link.exp, sylo: syloOf(link) } : undefined;
    this.#tell();
  }

  /** A Disconnect can be undone until `until`, or (undefined) it can no longer be. */
  undoable(until: number | undefined): void {
    this.#undoUntil = until;
    this.#tell();
  }

  /** The time to undo a Disconnect passed and its leave is still to be told to the edge (or no longer is). */
  leaving(on: boolean): void {
    this.#leaving = on;
    this.#tell();
  }

  /** A web login is watching a task here until `until` (the latest end of the grants its views rest on), or none is (undefined). */
  watched(until: number | undefined): void {
    this.#watchedUntil = until;
    this.#tell();
  }

  /** The connection's standing, from the service worker's link. */
  connection(status: ConnectionStatus): void {
    this.#connection = status;
    this.#tell();
  }

  /**
   * The worker started with no link, or the extension was just installed: starts a pairing by itself unless one ran lately (15 minutes) or the
   * person ended or declined one (a day). Says whether the app on this computer took the code, after its first try.
   */
  async auto(): Promise<"app" | "none" | "later"> {
    if (this.#paired !== undefined || this.#core !== undefined) {
      return "later";
    }
    const now = this.#now();
    // Once per browser run: the service worker stops when idle and starts again on an event, which is not the person starting Chrome.
    const run: Record<string, unknown> = (await this.#input.session?.get([AUTO_RUN_KEY]).catch(() => ({}))) ?? {};
    if (run[AUTO_RUN_KEY] === true) {
      return "later";
    }
    const kept: Record<string, unknown> = await this.#input.store.get([AUTO_KEY, AUTO_TRIES_KEY]).catch(() => ({}));
    const after = kept[AUTO_KEY];
    // A wait kept further off than the longest one is a clock that was wrong when it was written: it is not believed.
    if (typeof after === "number" && now < after && after - now <= AUTO_AFTER_ENDED_MS) {
      return "later";
    }
    const tries = typeof kept[AUTO_TRIES_KEY] === "number" && Number.isSafeInteger(kept[AUTO_TRIES_KEY]) ? Math.max(0, kept[AUTO_TRIES_KEY]) : 0;
    const wait = AUTO_WAITS_MS[Math.min(tries, AUTO_WAITS_MS.length - 1)] ?? AUTO_AFTER_ENDED_MS;
    await this.#input.session?.set({ [AUTO_RUN_KEY]: true }).catch(() => undefined);
    await this.#input.store.set({ [AUTO_KEY]: now + wait, [AUTO_TRIES_KEY]: tries + 1 }).catch(() => undefined);
    return this.#begin();
  }

  /**
   * The popup was opened: with no link and no pairing under way, one starts, since the person is looking. The kept link is read first: a popup that wakes a
   * stopped worker comes before the worker has read its link (it loads the crypto core first), and a pairing started then showed "Approve on your phone"
   * to a Chrome that was still paired. A kept link is shown as paired instead; a storage that can't be read starts nothing.
   */
  look(): void {
    if (this.#paired !== undefined || this.#core !== undefined || this.#starting || this.#looking) {
      return;
    }
    this.#looking = true;
    void this.#input
      .own()
      .then((own) => readStoredLink(this.#input.store, own))
      .then(
        (kept) => {
          if (kept !== undefined) {
            if (this.#paired === undefined) {
              this.adopt(kept);
            }
            return;
          }
          if (this.#paired === undefined && this.#core === undefined && !this.#starting) {
            void this.#begin();
          }
        },
        () => undefined,
      )
      .finally(() => {
        this.#looking = false;
      });
  }

  /** The person says to try again, after a pairing ended. */
  retry(): void {
    if (this.#paired === undefined && !this.#starting) {
      this.#stop();
      void this.#begin();
    }
  }

  async #begin(): Promise<"app" | "none"> {
    this.#starting = true;
    try {
      const said = await this.#input.computer?.().catch(() => undefined);
      const os = said === undefined ? await this.#input.platform?.().catch(() => undefined) : undefined;
      const label = cleanName(said ?? os ?? "") || "this computer";
      if (this.#paired !== undefined || this.#core !== undefined) {
        return "none";
      }
      this.#label = label;
      this.#delivered = false;
      this.#hostSaid = undefined;
      this.#appSeen = false;
      this.#beganAt = this.#now();
      this.#shownCode = undefined;
      const core = this.#newCore();
      this.#core = core;
      core.subscribe(() => this.#fromCore(core));
      this.#keepalive = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEPALIVE_MS);
      const first = new Promise<"app" | "none">((resolve) => {
        this.#first = resolve;
      });
      core.show();
      this.#fromCore(core);
      return await first;
    } finally {
      this.#starting = false;
    }
  }

  /** The person closed the pairing: whatever is under way stops and its key goes. */
  cancel(): void {
    this.#stop();
    this.#state = { phase: "idle" };
    this.#tell();
  }

  /** The grant ended here: it ran out (and the next start asks again), or it was ended on purpose (and nothing asks again for a day). */
  forgetLocal(reason?: string): void {
    this.#paired = undefined;
    this.#undoUntil = undefined;
    this.#leaving = false;
    this.#watchedUntil = undefined;
    // A link that ended on purpose or by the cloud's word says so, with the way to connect again; one that only ran out starts a pairing by itself.
    this.#state = reason === undefined || reason === "expired" ? { phase: "idle" } : { phase: "idle", ended: { code: reason, line: endedLine(reason) } };
    // Another build's link is said as gone too, but nobody ended it: pairing again keeps its usual limits, with no day's wait.
    if (reason !== undefined && reason !== "expired" && reason !== "other_edge") {
      void this.#input.store.set({ [AUTO_KEY]: this.#now() + AUTO_AFTER_ENDED_MS }).catch(() => undefined);
    }
    // A pairing under way is the way back, and the popup goes on showing it (a popup opened as the worker started began one before the link was forgotten).
    const core = this.#core;
    if (core !== undefined && UNDER_WAY.has(core.getSnapshot().step)) {
      this.#fromCore(core);
      return;
    }
    this.#tell();
  }

  /**
   * The worker started with no link kept and the last one ended on purpose or by the cloud's word (`ENDED_KEY`): the popup says so, as it did before the worker
   * last stopped. One that only ran out says nothing, as `forgetLocal` has it. Nothing is written: it is only what the popup shows.
   */
  recall(reason: string): void {
    if (this.#paired === undefined && this.#state.phase === "idle" && reason !== "expired") {
      this.#state = { phase: "idle", ended: { code: reason, line: endedLine(reason) } };
      this.#tell();
    }
  }

  /**
   * How many pairings have begun keeping their login in this worker. It moves before a pairing writes anything, so a forgetting that read the link before
   * it moved knows the link, the pin and the key in storage may be the new pairing's (`LinkRunner.settle`).
   */
  keeps(): number {
    return this.#keeps;
  }

  /** The kept session key's public half, for the proof this extension makes on each connection. */
  async sessionKey(): Promise<Awaited<ReturnType<typeof keptSessionKey>>> {
    return keptSessionKey(this.#shelf(), globalThis.crypto.subtle);
  }

  /**
   * Deletes the session key: a grant that no longer has it can never be proven again. Not while a pairing under way holds a key of its own (from `waiting`,
   * when it made one for its offer): a popup opened as the worker starts may begin a pairing before the runner forgets another build's link, and that
   * pairing must not lose its key to the forgetting. Before that step the key kept is the old link's, and goes. The step is read and the delete issued in
   * one turn, so a key the pairing makes after it is stored after the delete.
   */
  async dropKey(): Promise<void> {
    const step = this.#core?.getSnapshot().step;
    if (step === "waiting" || step === "joining") {
      return;
    }
    await this.#shelf().delete();
  }

  #shelf(): KeyShelf {
    return this.#input.shelf ?? indexedDbShelf(browserIndexedDb());
  }

  #stop(): void {
    clearInterval(this.#keepalive);
    this.#keepalive = undefined;
    clearTimeout(this.#appRetry);
    this.#appRetry = undefined;
    this.#core?.dispose();
    this.#core = undefined;
    this.#first?.("none");
    this.#first = undefined;
  }

  get #now(): () => number {
    return this.#input.now ?? Date.now;
  }

  /** The code that came to show: it goes to the app, and a code renewed for no one to look at ends the pairing, unless the app has it in hand. */
  #shown(core: BrowserJoinCore, code: string): void {
    if (code === this.#shownCode) {
      return;
    }
    const renewed = this.#shownCode !== undefined;
    this.#shownCode = code;
    if (renewed) {
      // The code the app took has lapsed without the person answering there: the new one is offered to the app again, and the popup shows the QR.
      this.#delivered = false;
      this.#hostSaid = undefined;
      const keeps = this.#appSeen && this.#now() - this.#beganAt < APP_PAIRING_MAX_MS;
      if (this.#watchers === 0 && !keeps) {
        this.#stop();
        this.#state = { phase: "idle" };
        this.#tell();
        return;
      }
    }
    this.#tryApp(core);
  }

  /**
   * Offers the code to the app, and offers it again every few seconds while it is still the code being shown, whatever the app said last: an app that is
   * not signed in yet or has not made its host known answers `closed` or `absent` until it can take one, and one that answered `running` may have
   * lost the code before a screen could show it (it takes one code per look, and drops it unshown after a while). The host keeps at most four, and the
   * app takes each once. The retries stop when the pairing moves on (the app answered the code, so the step is no longer `showing`), the code lapses,
   * or the pairing ends. A host that answers wrongly or late (`none`) is not started over and over with no page showing the pairing.
   */
  #tryApp(core: BrowserJoinCore): void {
    clearTimeout(this.#appRetry);
    const code = this.#shownCode?.replaceAll("-", "");
    if (code === undefined || this.#input.join === undefined) {
      this.#first?.("none");
      this.#first = undefined;
      return;
    }
    void this.#input
      .join(code)
      .catch((): JoinAnswer => "none")
      .then(async (answer) => {
        if (core !== this.#core || this.#shownCode?.replaceAll("-", "") !== code) {
          return;
        }
        if (answer === "running") {
          // The app answered, so its host is there now: a fresh install may have asked for the computer's name before the app had made the
          // host known to this Chrome, and called it by the platform. The offer is made after the person approves, so it still takes the name.
          await this.#nameFromApp(core);
          if (core !== this.#core || this.#shownCode?.replaceAll("-", "") !== code) {
            return;
          }
          this.#appSeen = true;
          this.#delivered = true;
          this.#first?.("app");
          this.#first = undefined;
          this.#fromCore(core);
        } else {
          this.#first?.("none");
          this.#first = undefined;
          this.#hear(core, answer);
        }
        if (this.#showing(core, code) && (answer !== "none" || this.#watchers > 0)) {
          this.#appRetry = setTimeout(() => this.#tryApp(core), this.#input.appRetryMs ?? APP_RETRY_MS);
        }
      });
  }

  /** What the app said instead of taking the code is kept for the popup, which says it in words. */
  #hear(core: BrowserJoinCore, answer: JoinAnswer): void {
    const said = HOST_WORD[answer];
    if (said !== this.#hostSaid) {
      this.#hostSaid = said;
      this.#fromCore(core);
    }
  }

  /**
   * Whether `core` is still showing `code` (ten symbols, no hyphen) to be taken: the only time it is offered to the app. A pairing that was declined, that
   * the app answered, or that ended is not offered again, however late a native call of its comes back.
   */
  #showing(core: BrowserJoinCore, code: string): boolean {
    if (core !== this.#core || this.#shownCode?.replaceAll("-", "") !== code) {
      return false;
    }
    const snapshot = core.getSnapshot();
    return snapshot.step === "showing" && snapshot.code?.replaceAll("-", "") === code;
  }

  /** The computer's name from the app on it, when it says one now: it replaces the platform's word the pairing began with. */
  async #nameFromApp(core: BrowserJoinCore): Promise<void> {
    const said = cleanName((await this.#input.computer?.().catch(() => undefined)) ?? "");
    if (said !== "" && core === this.#core) {
      this.#label = said;
    }
  }

  #fromCore(core: BrowserJoinCore): void {
    if (core !== this.#core) {
      return;
    }
    const snapshot = core.getSnapshot();
    if (snapshot.step === "joined") {
      // The core finished keeping the login; it has nothing left to do.
      this.#stop();
      return;
    }
    if (snapshot.step === "ended") {
      clearInterval(this.#keepalive);
      this.#keepalive = undefined;
      this.#first?.("none");
      this.#first = undefined;
      if (snapshot.ended?.code === "declined") {
        void this.#input.store.set({ [AUTO_KEY]: this.#now() + AUTO_AFTER_ENDED_MS }).catch(() => undefined);
      }
    }
    if (snapshot.step === "showing" && snapshot.code !== undefined) {
      this.#shown(core, snapshot.code);
    } else {
      clearTimeout(this.#appRetry);
      this.#appRetry = undefined;
    }
    if (core !== this.#core) {
      return;
    }
    this.#state = {
      phase: "pairing",
      step: snapshot.step,
      label: this.#label,
      ...this.#appPart(),
      ...(snapshot.code === undefined ? {} : { code: snapshot.code }),
      ...(snapshot.link === undefined ? {} : { link: snapshot.link }),
      ...(snapshot.expires === undefined ? {} : { expires: snapshot.expires }),
      ...(snapshot.ended === undefined ? {} : { ended: snapshot.ended }),
    };
    this.#tell();
  }

  /** What the state says of the app on this computer: that it holds the code, or what it said when it did not. */
  #appPart(): { readonly app: true } | { readonly host: "closed" | "elsewhere" } | Record<string, never> {
    if (this.#delivered) {
      return { app: true };
    }
    return this.#hostSaid === undefined ? {} : { host: this.#hostSaid };
  }

  #newCore(): BrowserJoinCore {
    const { build, store } = this.#input;
    const { apiOrigin, edgeOrigin } = build.endpoints;
    const shelf = this.#shelf();
    const subtle = globalThis.crypto.subtle;
    const routes =
      apiOrigin === undefined ? undefined : joinerBackend({ apiOrigin, edgeOrigin, ...(this.#input.fetch === undefined ? {} : { fetch: this.#input.fetch }) });
    // A build that names no backend can't pair: it says so, rather than blame the browser.
    const unavailable = Promise.resolve({ ok: false as const, code: "no_backend" });
    return new BrowserJoinCore({
      crypto: () => this.#open(),
      companion: {
        newSessionKey: () => makeSessionKey(shelf, subtle),
        forgetKey: () => shelf.delete(),
        keep: (login) => this.#keep(login, store),
      },
      backend: {
        post: (made) => routes?.post(made) ?? unavailable,
        offer: (pairing, body) => routes?.offer(pairing, body) ?? unavailable,
        poll: (pairing, ticket) => routes?.poll(pairing, ticket) ?? unavailable,
        place: () => routes?.place() ?? unavailable,
      },
      label: () => this.#label,
      hands: true,
      ...(build.linkHost === undefined ? {} : { linkHost: () => build.linkHost }),
      ...(this.#input.now === undefined ? {} : { now: this.#input.now }),
      ...(this.#input.wait === undefined ? {} : { wait: this.#input.wait }),
    });
  }

  #open(): Promise<SyloCrypto> {
    this.#opening ??= this.#input.crypto().catch((error: unknown) => {
      this.#opening = undefined;
      throw error;
    });
    return this.#opening;
  }

  /** What the pairing gives, kept as the service worker's link reads it: the link, the pinned head and the account. */
  async #keep(login: BrowserLogin, store: LinkStore): Promise<void> {
    const hands = login.hands;
    if (hands === undefined) {
      throw new Error("a pairing without a hands grant");
    }
    this.#keeps += 1;
    const link = keptLink(this.#input.build.endpoints, login, hands);
    // A new pairing starts clean, whatever an earlier one or a Chrome left behind (the sites an earlier version let a person allow are among it).
    await store.remove(["sites", NEWEST_KEY, AUTO_TRIES_KEY]);
    await store.set({ [LINK_KEY]: link, [HEAD_KEY]: hands.head, [ACCOUNT_KEY]: login.account });
    this.#paired = { label: hands.label, exp: login.exp, sylo: syloOf(link) };
    this.#connection = "connecting";
    this.#state = { phase: "idle" };
    this.#tell();
    this.#input.linked();
  }

  #tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
