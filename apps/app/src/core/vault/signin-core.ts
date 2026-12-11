// Signing in from this device (client protocol, rules 591 to 600 and 736 to 744; crypto objects spec, rules 126, 127, 178 and 182 to 184).
// Each sign-in request your Sylo opens becomes a card's state, written from the request alone; the person's choice becomes one seal to the
// box's filler: a saved login or an authenticator's code, behind the biometric check remembered for the task, or what they typed in the
// card's form, a login kept in the vault only on their yes. A login or seed of another port of the site is allowed on the request's origin only
// at their yes, then sealed; so is one kept for another page of the site before it is used with no tap, asked once and then written in (change
// `signin-site-asks-once`). "Fill the emailed code" asks your Sylo to look in their mail. What goes to your Sylo is the request's id and a
// padded seal it can't open, an ask to look, or a decline: never which logins, seeds, sites or usernames the vault holds.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninFrame, SigninHoldWord } from "@sylo/protocol/client/frames";
import type { SigninKept } from "@sylo/protocol/client/session";
import { answersByItself, asksOnce, type ByItselfHints, type ByItselfNot, byItselfChoice, type Near } from "@sylo/protocol/client/signin-by-itself";
import { typedCodeOf } from "@sylo/protocol/client/typed-code";
import { nearestFirst, nearOf } from "@sylo/protocol/client/vault-look";
import type { RunEvent, SigninEvent } from "../chat/store.ts";
import { FILL_MS, type FillInput, fillContents, fits, hostOf } from "./items.ts";
import type { Answer, FillTarget, VaultKeys } from "./keys.ts";
import type { AllowableView, LoginView, SeedView, VaultCore } from "./vault-core.ts";

/** What the sign-in core needs of the chat: the session's sign-in requests and frames, and runs ending (core/chat/store.ts has them). */
export interface SigninChat {
  readonly signins: ReadonlyMap<string, SigninFrame>;
  /** The requests a word this device kept is for that the server has not named: each as last seen, so its card is drawn as sent before the connection speaks (rule 594). */
  readonly keptSignins: ReadonlyMap<string, SigninFrame>;
  answerSignin(requestId: string, sealed: string, how?: "saved" | "seed" | "typed", kept?: SigninKept): void;
  /**
   * The answer this device holds for the request whose seal has run out while the request is still open here, with the choice behind it: the person's
   * word for that one request, sealed again from their vault by `resealSignin` or let go by `releaseSignin` (client protocol, rule 594). Undefined otherwise.
   */
  signinStale?(requestId: string):
    | {
        readonly how: "saved" | "seed" | "typed" | undefined;
        readonly kept: SigninKept | undefined;
        /** Whether the request is still the one the person answered, where a seal for it would go as they saw it. */
        readonly same: boolean;
      }
    | undefined;
  resealSignin?(requestId: string, sealed: string, kept: SigninKept): void;
  releaseSignin?(requestId: string): void;
  declineSignin(requestId: string): void;
  askSigninMail(requestId: string): void;
  /** Says `signin_clear` for the open request `requestId` (rule 739): whether it could be said now. A chat without it never lets your Sylo look by itself. */
  clearSignin?(requestId: string): boolean;
  /**
   * Says `signin_hold` for the open request `requestId` (capability `signin_hold`): this device is signing in by itself, or the person has to and the one word why.
   * Whether it could be said now; a chat that cannot say it, or a connection that does not speak it, leaves every screen on its own clock.
   */
  holdSignin?(requestId: string, hold: SigninHoldWord): boolean;
  /** What this device has said to the request that its Sylo has not yet settled: kept by the session, and sent whenever it can (client protocol, rule 594). */
  signinReplyOf(requestId: string): "answer" | "decline" | undefined;
  /** How an answer kept for the request was given (saved, seed or typed): what a card shows of it, never what was typed. */
  signinHowOf(requestId: string): "saved" | "seed" | "typed" | undefined;
  /**
   * Where the run is carried out, from the chat's own record of it and of the computers your Sylo listed: no check, only what was last heard. Undefined when the
   * run is not held. A chat without it says nothing of where.
   */
  placeOf?(runId: string): SigninWhere | undefined;
  /**
   * Whether the connection of this launch has named the open request `requestId` (its sync or a live frame told it): a request drawn from what a previous launch
   * kept, or held over from an earlier connection, is not, and may have ended while this device was away. A chat without it never lets your Sylo answer by itself.
   */
  isSigninNamed?(requestId: string): boolean;
  /**
   * Says whether this device can answer a sign-in from its Vault now (capability `signin_answers`): see `SigninCore.answers`. A chat without it says
   * nothing, and its Sylo counts the device as it always did.
   */
  answersSignins?(can: boolean): void;
  /** Whether the connection to its Sylo is open now: the card's connection note follows it, so it clears itself when the connection returns. */
  readonly online: boolean;
  /**
   * Whether its Sylo ends a request by itself on this device's `never_fill` or `vault_unreadable` word, and says why (capability `signin_vault_unreadable`).
   * False while the connection is down or its Sylo has not said it; a chat without it is taken as one whose Sylo has not.
   */
  readonly takesSigninVaultUnreadable?: boolean;
  /** Hears the connection (and the chat) change: a listener reads `online` itself. */
  onConnection(listener: () => void): () => void;
  onSignins(listener: (event: SigninEvent) => void): () => void;
  onRuns(listener: (event: RunEvent) => void): () => void;
}

/**
 * Where a card stands: waiting for the person (`open`); the biometric check up (`checking`); the person's answer or decline given and not yet settled
 * by your Sylo (`sent`: it goes whenever the connection allows, the app being closed in between included, and the card says so while it is down);
 * this device's answer taken and the box typing it (`filling`); then how the request ended, as your Sylo said it (`filled`, `failed`,
 * `declined`, `taken`, `ended`, `expired`), another device's answer taken (`elsewhere`: the card closes), or not named by the last sync
 * (`gone`). Only what your Sylo said ends a card; `gone` is this device's belief from one sync, so it hides the card and ends nothing: the next
 * frame for the request puts the card back in that frame's state (client protocol, rule 596).
 */
export type SigninPhase = "open" | "checking" | "sent" | "filling" | "filled" | "failed" | "declined" | "taken" | "ended" | "expired" | "elsewhere" | "gone";

/** The phases in which the card still shows what it offered. */
const SHOWS_OFFERS: ReadonlySet<SigninPhase> = new Set<SigninPhase>(["open", "checking", "sent", "filling"]);

/**
 * The allowance prompt (client protocol, rule 741), with the one choice of that `origin`, for the logins (a password's field) or seeds (a code's) of the same
 * site, by `reason`: `sibling`, "Also use this login on login.example.com:8443?", for ones of another port, when none takes the request's origin in; `site`,
 * "Use your example.com login on login.example.com?", for ones kept for another page of the site, when none is the origin's own or its `www.` twin (change
 * `signin-site-asks-once`: asked once, then written in). Only on a device with a check of the class `biometric` or `passkey`, and never for a site never filled.
 */
export interface AllowOffer {
  readonly reason: "sibling" | "site";
  readonly items: readonly AllowItem[];
  /** The request's frame origin, and its host and port as the question names it. */
  readonly origin: string;
  readonly host: string;
  /** The registrable domain the login is kept for, when the core could read one. */
  readonly domain?: string;
}

/** A login or seed the allowance prompt offers, with the host it was saved for: the first of its origins on the request's login site. */
export type AllowItem = AllowableView & { readonly savedFor: string };

/** What the card offers (rules 592 and 737). Taking the browser over is always among them. */
export interface SigninOffers {
  /** The saved logins it may fill with: for a password field, on a device with a check of the class `biometric` or `passkey`, taking in this origin, on no never-fill site. */
  readonly saved: readonly LoginView[];
  /** "Use your authenticator code": the seeds that take in this origin, for a code field, offered as `saved` is (rule 737). */
  readonly seeds: readonly SeedView[];
  /** Why no saved login or seed is looked for: this device checks with a passcode (not of the class `passkey`), which waits the vault's delay, or with nothing, or has no vault now. */
  readonly savedWithheld?: "passcode" | "no_check" | "unavailable" | "offline";
  /** The allowance prompt, when no saved login or seed takes the origin in but one of the same registrable domain could (rule 741). */
  readonly allow?: AllowOffer;
  /**
   * Of `saved` and `seeds`, the ones kept for another page of the site, by id, with the host each was saved for: a pick of one is the person's yes to it here,
   * written in before it fills (change `signin-site-asks-once`).
   */
  readonly asks?: Readonly<Record<string, string>>;
  /** "Fill the emailed code": the request says your Sylo can look for its code in the person's mail (rule 736). */
  readonly mail: boolean;
  /** The form, typed on this device and never into the page: false when the request's fill key isn't one for its task. */
  readonly form: boolean;
  /** Why the request is refused outright, when its key is not one this device seals to for where the request says it goes (rule 782). */
  readonly refused?: SigninRefused;
}

/** Where "Fill the emailed code" stands: asked and not yet heard of (`asking`), your Sylo looking (`looking`), or none found in its window (`none`). */
export type MailState = "asking" | "looking" | "none";

/** "Keep this login in your Sylo?" after a login typed here filled (rule 597): asked, being kept, kept, not kept, or refused by the vault. */
export type KeepState = "ask" | "keeping" | "kept" | "not_kept" | "refused";

/**
 * What went wrong with the person's last tap: "Fill the emailed code" found no connection (`offline`, shown only while the connection is down: a
 * answer or a decline given offline is not a problem but kept and sent), they dismissed the check (`cancelled`), no biometric check
 * is set up (`no_check`), the core sealed nothing (`seal`), the request lapsed (`expired`), what was typed can't be sealed (`text`), the
 * login or seed isn't in the vault any more (`gone`), the allowance couldn't be written (`allow`), the request was no longer open (`closed`),
 * this connection's Sylo can't look in mail (`mail`), or the answer given while away could not be sealed again after its seal ran out (`stale`).
 */
export type SigninProblem = "offline" | "cancelled" | "no_check" | "seal" | "expired" | "text" | "gone" | "allow" | "closed" | "mail" | "stale";

/** Where a sign-in goes (rule 782): `chrome` once the request's signed key checked against its hands grant, with that grant's label; else the cloud's. */
export type SigninWhere = { readonly kind: "cloud" } | { readonly kind: "chrome"; readonly label: string | null };

/** Why a request is not typed into: its signed key did not check (`unverified`), or a plain key came for a run that had carried a signed one (`downgrade`). */
export type SigninRefused = "unverified" | "downgrade";

export interface SigninCard {
  readonly requestId: string;
  /**
   * The card's own id: the first request of its run's sign-in, kept while newer requests of the run replace it in place (the card is drawn once, never ended and
   * drawn again). `requestId`, the one to answer, is the latest; either leads to this card (`SigninCore.card`).
   */
  readonly cardId: string;
  readonly runId: string;
  readonly phase: SigninPhase;
  readonly field: "password" | "code" | "username";
  /** The site, from the field's frame origin; `top`, the page's host, only when it isn't the same. */
  readonly site: string;
  readonly top?: string;
  /** Whether the page has a username field, so the form asks for one. */
  readonly username: boolean;
  readonly expires: number;
  /** For a code split over that many fields of one character (rule 736): the form takes exactly that many. */
  readonly parts?: number;
  /** A request for the sign-in link the site emailed (rule 739): nothing to fill or type, only "Open the emailed link" and taking over. */
  readonly link?: true;
  readonly offers: SigninOffers;
  /**
   * Where a login typed here would go, from this device's own check of the request and never from the words of the server: the person's own
   * Chrome (named by the label of the hands grant its key was checked under) or the Sylo's browser in the cloud. Absent when it can't be told: the
   * request can't be checked without the vault's keys (offline, the session can't be renewed to open them) and the chat does not hold its run.
   */
  readonly where?: SigninWhere;
  /** "Fill the emailed code", once asked here. */
  readonly mail?: MailState;
  /** How this device answered, for the card's own words: never sent anywhere. `declined` is a "Not now" given and not yet settled. */
  readonly answered?: "saved" | "seed" | "typed" | "declined";
  /** This device answered with no tap, as the person's level allows: the card is told after, in the words of a receipt that says so. */
  readonly byItself?: true;
  /**
   * Which saved login (or, for a code, which seed) answered with no tap, for the receipt to name (on this device alone: nothing here is sent or kept), and
   * the logins the person could use instead at this site ("Use another login"; none for a seed), each kept for another page of the site naming the host it
   * was saved for (`savedFor`): a pick of it adds the address to it, after a check (change `signin-site-asks-once`). Absent once the item is no longer in the vault.
   */
  readonly byItselfAs?: {
    readonly id: string;
    readonly username?: string;
    readonly choices: readonly (LoginView & { readonly savedFor?: string })[];
  };
  /** The person's word is waiting for the connection: set while the phase is `sent` and the connection is down, and gone the moment it returns. */
  readonly offline?: true;
  readonly keep?: KeepState;
  /** The box's code, when it failed. */
  readonly code?: string;
  readonly problem?: SigninProblem;
}

/** What the person typed in the card's form: a username and password, a username alone for a `username` request, or a code for a code field. */
export type Typed =
  | { readonly username?: string; readonly password: string }
  | { readonly username: string; readonly password?: undefined }
  | { readonly code: string };

export interface SigninCoreInput {
  readonly chat: SigninChat;
  readonly vault: VaultCore;
  readonly now?: () => number;
  readonly later?: (ms: number, run: () => void) => () => void;
  /** How long a passed check covers a login for its task: 60 minutes (provisional). */
  readonly approvalMs?: number;
}

/** How long one check of the class `biometric` or `passkey` covers a saved login for the rest of its task (rule 593, provisional). */
export const APPROVAL_MS = 3_600_000;
/** The note under which this device keeps when it last filled each login or seed: `{ [item id]: time }`, ids and times only, never sent. */
const LOGINS_USED = "logins-used";
/**
 * The note under which the logins the person chose for an address are kept ("Use this one from now on", "Use another login"): `[item id, origin]`, never sent.
 * A bare id, kept by a build before change `signin-exact-first`, is a default of no one origin, which ranks after how near a login is.
 */
const LOGINS_DEFAULT = "logins-default";
/** The most items either note keeps, the newest. */
const MAX_NOTED = 512;
/** The most cards held: the oldest finished ones go first. */
const MAX_CARDS = 32;
/** The note under which the runs that were a computer's are kept, and how many of the newest are. */
const COMPUTER_RUNS = "computer-runs";
const MAX_COMPUTER_RUNS = 256;
/** Why "Fill the emailed code" didn't go, by the session's outcome for it. */
const MAIL_PROBLEMS: Readonly<Record<"offline" | "unsupported" | "closed", SigninProblem>> = { offline: "offline", unsupported: "mail", closed: "closed" };
/** The phases your Sylo said, which are final: a card that reached one never opens again. `gone` is not among them. */
const ENDED: ReadonlySet<SigninPhase> = new Set(["filled", "failed", "declined", "taken", "ended", "expired", "elsewhere"]);

interface Held {
  frame: SigninFrame;
  phase: SigninPhase;
  /** The id of the first request of the card this one stands in (one card for a run's sign-in, kept in place as its requests replace one another): its own when it is the first. */
  cardId: string;
  /** A newer request of the run took this one's place: it is no card of its own, and its id leads to the newer (`#heirs`). */
  succeeded?: true;
  answered?: "saved" | "seed" | "typed" | "declined" | undefined;
  /** Whether this device answered it with no tap (`yes`), or settled that it would not (`no`); undefined while it may still. */
  byItself?: "yes" | "no" | undefined;
  /** The saved login or seed this device's answer was made from: kept to note it as used when the fill is heard to have gone in. */
  item?: string | undefined;
  /** Whether this device has judged the request against the person's never-fill sites, so its word on them is given once. */
  vetted?: boolean | undefined;
  /** Whether that word was `signin_clear`, which a closed connection may have lost. */
  cleared?: boolean | undefined;
  /** What this device decided of the request (capability `signin_hold`), and the word of it that went out: said once for each word, and again after a connection that may have lost it. */
  hold?: SigninHoldWord | undefined;
  said?: string | undefined;
  mail?: MailState | undefined;
  keep?: KeepState | undefined;
  problem?: SigninProblem | undefined;
  /** A login typed here, held in memory alone until the person says whether to keep it, or the card closes. */
  typed?: { readonly username?: string; readonly password: string } | undefined;
  /** Whether the fill key decoded as one for this task, once there were keys to ask. */
  keyFits?: boolean | undefined;
  /** The plain fill key to seal to when the request came from a paired Chrome: the one its signature, checked against its grant, held. */
  hostKey?: Uint8Array | undefined;
  /** The label of the grant that signed key checked under; null when the grant has none. */
  chromeLabel?: string | null | undefined;
  refused?: SigninRefused | undefined;
  cancelExpiry?: (() => void) | undefined;
  /** Lets go of the wait for the request that follows one your Sylo said `ended` (`ENDED_GRACE_MS`). */
  cancelEnding?: (() => void) | undefined;
}

/**
 * How long a request your Sylo says `ended` while its task goes on (replaced by the next, which it opens in the same breath) stands as it was: the card is drawn once,
 * so the person never sees it end and come again. Past this with nothing following, it ends as any request does.
 */
export const ENDED_GRACE_MS = 1_500;

const LATER = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export class SigninCore {
  readonly #chat: SigninChat;
  readonly #vault: VaultCore;
  readonly #now: () => number;
  readonly #later: (ms: number, run: () => void) => () => void;
  readonly #approvalMs: number;
  /** The login (or, for a code, the seed) a task answered with at an origin, by task, origin and field: in memory, so every page of one form uses one account. */
  readonly #pins = new Map<string, string>();
  /**
   * When this device last filled each login or seed (a note of ids and times); the login the person chose for each origin, by origin; and the logins an
   * earlier build kept as defaults with no origin (ids).
   */
  readonly #used = new Map<string, number>();
  readonly #chosen = new Map<string, string>();
  readonly #defaults = new Set<string>();
  readonly #held = new Map<string, Held>();
  /** Where the id of a request a newer request replaced leads: the id of the latest request of its card, so a card drawn under the first id still answers the one open now. */
  readonly #heirs = new Map<string, string>();
  /**
   * The runs a request of this device's has carried a signed key for: a plain key for one of them is a downgrade, refused (rule 782). A run id
   * is never reused, so a run's end does not lift it; it is kept in the device's store, so a relaunch does not either. A plain key
   * judged before the store has been read is judged again once it has.
   */
  readonly #computerRuns = new Set<string>();
  /** The saved logins the person passed the check for, by task and item, and when: in memory alone, never stored (rule 593). */
  readonly #approvals = new Map<string, number>();
  readonly #listeners = new Set<() => void>();
  /** True while a stale answer is being sealed again: its own publish does not start another pass. */
  #resealing = false as boolean;
  readonly #unsubscribe: readonly (() => void)[];
  #snapshot: readonly SigninCard[] = [];
  /** Whether the connection was open when the cards were last drawn: a change of it redraws them. */
  #online: boolean;

  constructor(input: SigninCoreInput) {
    this.#chat = input.chat;
    this.#vault = input.vault;
    this.#now = input.now ?? Date.now;
    this.#later = input.later ?? LATER;
    this.#approvalMs = input.approvalMs ?? APPROVAL_MS;
    this.#online = input.chat.online;
    this.#unsubscribe = [
      input.chat.onSignins((event) => this.#heard(event)),
      input.chat.onConnection(() => {
        if (this.#chat.online !== this.#online) {
          const returned = this.#chat.online;
          this.#publish();
          if (returned) {
            this.#readVaultAgain();
          }
        }
      }),
      input.chat.onRuns((event) => this.#run(event)),
      input.vault.subscribe(() => {
        this.#tellAnswers();
        this.#publish();
      }),
    ];
    for (const frame of input.chat.signins.values()) {
      this.#request(frame);
    }
    // A request this device answered before the app was closed, drawn from what was kept of it when the connection has said nothing yet.
    for (const [requestId, frame] of input.chat.keptSignins) {
      if (!this.#held.has(requestId)) {
        this.#request(frame);
      }
    }
    this.#tellAnswers();
    this.#publish();
    void this.#remember();
  }

  /**
   * Whether this device can answer a sign-in from its Vault, which is whether it offers any saved login or seed at all: its presence check is of the class
   * `biometric` or `passkey` (the computer's own user verification, crypto objects rule 250; a `passkey` fills like a biometric check and is nothing else here), the one fact `#withheld` has of the device itself (rules 31 and 593). The Vault's own reading (`unavailable`) and the connection (`offline`) are
   * moments, not a property of the device, so they do not take the capability away: a device that is reading or away is still one the person owns for this.
   * Said in `hello` as `signin_answers`, so the edge counts only such devices as holders.
   */
  answers(): boolean {
    const presence = this.#vault.getSnapshot().presence;
    return presence === "biometric" || presence === "passkey";
  }

  #tellAnswers(): void {
    this.#chat.answersSignins?.(this.answers());
  }

  /**
   * The Vault is read as a launch starts, and a read that failed while the phone was away (no keys yet, a backend not reached) stays failed, however
   * long the phone is then online: an answer waiting to be sealed again (rule 594) would wait for ever. The phone reaching its Sylo again reads it again.
   * A read already on its way is the one waited for, and it may have begun before the network returned, so when it ends unread a read is made once more.
   */
  #readVaultAgain(): void {
    if (this.#vaultUnread()) {
      const again = () => {
        if (this.#vaultUnread() && this.#chat.online) {
          void this.#vault.refresh({ soft: true }).catch(() => undefined);
        }
      };
      this.#vault.refresh({ soft: true }).then(again, again);
    }
  }

  #vaultUnread(): boolean {
    const { status } = this.#vault.getSnapshot();
    return status === "loading" || status === "offline" || status === "unavailable";
  }

  /** What a kept note holds as a list, nothing when it holds none, and undefined when it can't be read: what this session has seen still holds. */
  async #kept(name: string): Promise<readonly unknown[] | undefined> {
    try {
      const text = await this.#vault.note(name).read();
      const kept: unknown = text === undefined ? [] : JSON.parse(text);
      return Array.isArray(kept) ? kept : undefined;
    } catch {
      return undefined;
    }
  }

  /** The used note as `{ item id: time }`: nothing where it holds none or can't be read. */
  async #keptUsed(): Promise<Record<string, number>> {
    try {
      const text = await this.#vault.note(LOGINS_USED).read();
      const kept: unknown = text === undefined ? {} : JSON.parse(text);
      const used: Record<string, number> = {};
      if (typeof kept === "object" && kept !== null && !Array.isArray(kept)) {
        for (const [item, at] of Object.entries(kept)) {
          if (typeof at === "number" && Number.isFinite(at)) {
            used[item] = at;
          }
        }
      }
      return used;
    } catch {
      return {};
    }
  }

  /** The runs kept from before: read once, after which the plain keys held back are looked at again. */
  /** What only orders the logins: unreadable, it is read as nothing (the newest login answers), and never stops an answer. */
  async #rememberOrder(): Promise<void> {
    const used = await this.#keptUsed();
    for (const [item, at] of Object.entries(used)) {
      this.#used.set(item, Math.max(at, this.#used.get(item) ?? 0));
    }
    for (const entry of (await this.#kept(LOGINS_DEFAULT)) ?? []) {
      if (typeof entry === "string") {
        this.#defaults.add(entry);
      } else if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" && !this.#chosen.has(entry[1])) {
        // a choice made in this launch before the note was read is newer than the note's
        this.#chosen.set(entry[1], entry[0]);
      }
    }
  }

  async #remember(): Promise<void> {
    for (const run of (await this.#kept(COMPUTER_RUNS)) ?? []) {
      if (typeof run === "string") {
        this.#computerRuns.add(run);
      }
    }
    await this.#rememberOrder();
    // A plain key judged before what was kept had been read is judged again with it.
    for (const held of this.#held.values()) {
      if (held.frame.signed === undefined && !ENDED.has(held.phase)) {
        held.keyFits = undefined;
        held.refused = undefined;
      }
    }
    this.#publish();
  }

  /** Keeps the run as a computer's, the newest 256 of them. */
  #markComputerRun(runId: string): void {
    this.#computerRuns.delete(runId);
    this.#computerRuns.add(runId);
    for (const old of [...this.#computerRuns].slice(0, -MAX_COMPUTER_RUNS)) {
      this.#computerRuns.delete(old);
    }
    void this.#vault
      .note(COMPUTER_RUNS)
      .write(JSON.stringify([...this.#computerRuns]))
      .catch(() => undefined);
  }

  getSnapshot = (): readonly SigninCard[] => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  card(requested: string): SigninCard | undefined {
    const requestId = this.#resolve(requested);
    return this.#snapshot.find((card) => card.requestId === requestId);
  }

  /** Lets go of the chat and the vault, and forgets every approval and everything typed. */
  dispose(): void {
    for (const unsubscribe of this.#unsubscribe) {
      unsubscribe();
    }
    for (const held of this.#held.values()) {
      held.cancelExpiry?.();
      held.cancelEnding?.();
      held.typed = undefined;
    }
    this.#held.clear();
    this.#heirs.clear();
    this.#approvals.clear();
    this.#listeners.clear();
  }

  /**
   * "Use saved login": the login `itemId` sealed to the request's fill key from its record, inside the core (rules 126, 127 and 143), after
   * the check of the class `biometric` or `passkey` the first time this task uses it; for the rest of the task, at the person's tap alone (rule 593). With `fromNowOn`
   * ("Use this one from now on" on a card that offers several) it also becomes the login chosen for the request's origin, once the check has passed: the one
   * every sign-in at that address starts from, on this device alone.
   */
  async useSaved(requested: string, itemId: string, options?: { readonly fromNowOn?: boolean }): Promise<void> {
    const requestId = this.#resolve(requested);
    const held = this.#open(requestId);
    const card = this.card(requestId);
    if (held === undefined || card === undefined) {
      return;
    }
    if (this.#vault.keys === undefined || !card.offers.saved.some((offered) => offered.id === itemId)) {
      this.#problem(held, "gone");
      return;
    }
    // The check took its time: the request may have lapsed meanwhile.
    if (!(await this.#approved(held, `Sign in to ${card.site} with your saved login`, itemId)) || this.#open(requestId) === undefined) {
      return;
    }
    // A login kept for another page of the site: this pick is the person's yes to it here, written in before it fills (change `signin-site-asks-once`).
    if (card.offers.asks?.[itemId] !== undefined && !(await this.#allowed(held, itemId, "site"))) {
      return;
    }
    if (options?.fromNowOn === true) {
      this.#setDefault(held, itemId);
    }
    this.#sealSaved(held, itemId);
  }

  /**
   * "Use another login", on the receipt of a sign-in this device made by itself: the person says the login `itemId` is the one to use at that address. Nothing is
   * sealed (the fill is done; this only orders what the next sign-in there starts from): the login is noted as the last one used and as the one chosen for the
   * request's origin, so a login nearer the address does not override the person's pick (change `signin-exact-first`). Only a login with a password that takes
   * in the request's origin, so it can't name anything else. One kept for another page of the site is the person's yes to it there: after the check rule 593
   * asks of a first pick, the address is written into it (change `signin-site-asks-once`), so the next sign-in there can use it with no tap.
   */
  async chooseInstead(requested: string, itemId: string): Promise<void> {
    const requestId = this.#resolve(requested);
    const held = this.#held.get(requestId);
    if (held === undefined || held.byItself !== "yes" || held.answered !== "saved" || held.frame.field === "code") {
      return;
    }
    const chosen = this.#loginsOf(held.frame).find((each) => each.id === itemId);
    if (chosen === undefined) {
      this.#problem(held, "gone");
      return;
    }
    if (asksOnce({ near: this.#nearOf(chosen, held.frame.origin) }) && !(await this.#allowedAfterCheck(held, itemId))) {
      return;
    }
    this.#setDefault(held, itemId);
    this.#noteUsed(itemId);
    this.#publish();
  }

  /**
   * The person's yes to a login kept for another page of the site, given on a receipt (the request is answered already): the check rule 593 asks of a first pick
   * in the run, then the address written in. False, the card told why, when either did not go; a seventeenth origin the core refuses is true (the choice still
   * orders the next sign-in, which asks again).
   */
  async #allowedAfterCheck(held: Held, itemId: string): Promise<boolean> {
    if (this.#vault.keys === undefined) {
      this.#problem(held, "gone");
      return false;
    }
    const approval = `${held.frame.runId} ${itemId}`;
    const checkedAt = this.#approvals.get(approval);
    if (checkedAt === undefined || this.#now() - checkedAt >= this.#approvalMs) {
      const checked = await this.#vault.keys.checkFill(`Use this login on ${hostOf(held.frame.origin)}`);
      if (checked !== "passed") {
        this.#problem(held, checked === "cancelled" ? "cancelled" : "no_check");
        return false;
      }
      this.#approvals.set(approval, this.#now());
    }
    const allowed = await this.#vault.allow(itemId, held.frame.origin);
    if (!allowed.ok && allowed.code !== "too_large") {
      this.#problem(held, allowed.code === "gone" ? "gone" : "allow");
      return false;
    }
    return true;
  }

  /** The saved login `itemId` sealed from its record inside the core: its password never reaches this code (rules 143 and 183). */
  #sealSaved(held: Held, itemId: string): void {
    const target = this.#target(held);
    const sealed = target === undefined ? undefined : this.#vault.sealLogin(itemId, target);
    if (target !== undefined && sealed === undefined) {
      this.#problem(held, "gone");
      return;
    }
    this.#send(held, "saved", sealed, itemId);
  }

  /**
   * "Use your authenticator code": the code of seed `seedId` at this device's own clock, sealed to the request's fill key inside the core
   * (rules 737 and 738; crypto objects spec, rule 178), after the biometric check the first time this task uses the seed (rule 593).
   */
  async fillSeed(requested: string, seedId: string): Promise<void> {
    const requestId = this.#resolve(requested);
    const held = this.#open(requestId);
    const card = this.card(requestId);
    if (held === undefined || card === undefined) {
      return;
    }
    if (this.#vault.keys === undefined || !card.offers.seeds.some((offered) => offered.id === seedId)) {
      this.#problem(held, "gone");
      return;
    }
    if (!(await this.#approved(held, `Fill your authenticator code for ${card.site}`, seedId)) || this.#open(requestId) === undefined) {
      return;
    }
    // A seed kept for another page of the site: this pick is the person's yes to it here, written in before it fills, as a login's is (change `signin-site-asks-once`).
    if (card.offers.asks?.[seedId] !== undefined && !(await this.#allowed(held, seedId, "site"))) {
      return;
    }
    this.#sealSeed(held, seedId);
  }

  #sealSeed(held: Held, seedId: string): void {
    const target = this.#target(held);
    const sealed = target === undefined ? undefined : this.#vault.sealCode(seedId, { ...target, now: this.#now() });
    if (target !== undefined && sealed === undefined) {
      this.#problem(held, "gone");
      return;
    }
    this.#send(held, "seed", sealed, seedId);
  }

  /**
   * The allowance prompt's yes (rule 741): login or seed `itemId` allowed on the request's origin, another port of its domain or another page of its site
   * (change `signin-site-asks-once`), written inside the core after the same biometric check a saved login asks (rule 593), then sealed for this request.
   * Nothing is written without this call; a dismissed check writes nothing.
   */
  async allowAndUse(requested: string, itemId: string): Promise<void> {
    const requestId = this.#resolve(requested);
    const held = this.#open(requestId);
    const card = this.card(requestId);
    if (held === undefined || card === undefined) {
      return;
    }
    const offered = card.offers.allow?.items.find((item) => item.id === itemId);
    if (this.#vault.keys === undefined || offered === undefined) {
      this.#problem(held, "gone");
      return;
    }
    const prompt = offered.kind === "login" ? `Use your saved login on ${card.site}` : `Use your authenticator code on ${card.site}`;
    const allow = card.offers.allow;
    if (
      !(await this.#approved(held, prompt, itemId)) ||
      this.#open(requestId) === undefined ||
      !(await this.#allowed(held, itemId, allow?.reason ?? "sibling"))
    ) {
      return;
    }
    if (offered.kind === "login") {
      this.#sealSaved(held, itemId);
    } else {
      this.#sealSeed(held, itemId);
    }
  }

  /**
   * The allowance written for the request's origin; false, the card told why, when it wasn't or the request ended meanwhile. For another page of the site
   * (`site`), which the core seals at a tap already, an item that holds 16 origins (the core's `invalid_object`, `too_large` here) is still true: the person
   * said yes to this request, and is asked again next time. Another port can't be sealed without the write.
   */
  async #allowed(held: Held, itemId: string, reason: AllowOffer["reason"]): Promise<boolean> {
    held.phase = "sent";
    this.#publish();
    const allowed = await this.#vault.allow(itemId, held.frame.origin);
    if (held.phase !== "sent") {
      return false;
    }
    held.phase = "open";
    if (!allowed.ok && !(reason === "site" && allowed.code === "too_large")) {
      this.#problem(held, allowed.code === "gone" ? "gone" : "allow");
      return false;
    }
    return this.#open(held.frame.requestId) !== undefined;
  }

  /**
   * "Fill the emailed code" (rule 739): asks your Sylo to look for the request's code in the person's mail, whose own code seals it to the
   * filler; nothing of the code or the mail reaches this device. Asking again after none was found looks again.
   */
  askMail(requested: string): void {
    const requestId = this.#resolve(requested);
    const held = this.#open(requestId);
    if (held === undefined || held.frame.mail !== true || held.mail === "asking" || held.mail === "looking") {
      return;
    }
    // a link is looked for only where the card offers it: never on a site the person never fills
    if (held.frame.link === true && this.card(requestId)?.offers.mail !== true) {
      return;
    }
    held.mail = "asking";
    held.problem = undefined;
    this.#publish();
    this.#chat.askSigninMail(requestId);
  }

  /**
   * Whether the person approved login or seed `itemId` for this task: a check this task already passed for it within the hour, or the
   * check of the class `biometric` or `passkey` now, showing `prompt`, remembered in memory alone (rule 593). A request that ended during the check is left as it ended.
   */
  async #approved(held: Held, prompt: string, itemId: string): Promise<boolean> {
    const keys = this.#vault.keys;
    const approval = `${held.frame.runId} ${itemId}`;
    const checkedAt = this.#approvals.get(approval);
    if (checkedAt !== undefined && this.#now() - checkedAt < this.#approvalMs) {
      return true;
    }
    if (keys === undefined) {
      return false;
    }
    held.phase = "checking";
    held.problem = undefined;
    this.#publish();
    const checked = await keys.checkFill(prompt);
    if (held.phase !== "checking") {
      return false;
    }
    held.phase = "open";
    if (checked !== "passed") {
      this.#problem(held, checked === "cancelled" ? "cancelled" : "no_check");
      return false;
    }
    this.#approvals.set(approval, this.#now());
    return true;
  }

  /** The card's form: what the person typed, sealed for this one fill the same way (rule 594); a login is held for "Keep this login" alone. */
  submit(requested: string, typed: Typed): void {
    const requestId = this.#resolve(requested);
    const held = this.#open(requestId);
    const card = this.card(requestId);
    if (held === undefined || card === undefined) {
      return;
    }
    if (!card.offers.form) {
      this.#problem(held, "closed");
      return;
    }
    if ("code" in typed) {
      const parts = held.frame.parts;
      if (held.frame.field !== "code" || !fits.code(typed.code) || (parts !== undefined && [...typed.code].length !== parts)) {
        this.#problem(held, "text");
        return;
      }
      this.#answer(held, "typed", { kind: "code", ...this.#place(held), code: typed.code });
      return;
    }
    this.#submitLogin(held, typed);
  }

  // A typed login (or, for a step that asks for the email or username alone, that alone); held for "Keep this login" only with a password.
  #submitLogin(held: Held, typed: { readonly username?: string | undefined; readonly password?: string | undefined }): void {
    const username = typed.username === undefined || typed.username.trim() === "" ? undefined : typed.username.trim();
    if (held.frame.field === "username") {
      this.#submitUsername(held, typed.password === undefined ? username : undefined);
      return;
    }
    if (
      held.frame.field !== "password" ||
      typed.password === undefined ||
      !fits.password(typed.password) ||
      (username !== undefined && !fits.username(username))
    ) {
      this.#problem(held, "text");
      return;
    }
    const login = { ...(username === undefined ? {} : { username }), password: typed.password };
    if (this.#answer(held, "typed", { kind: "login", ...this.#place(held), ...login })) {
      held.typed = login;
    }
  }

  // The step asks for the email or username alone: that is all that is sealed (a password typed beside it is refused: `username` is then undefined), and a
  // username alone is never offered to keep.
  #submitUsername(held: Held, username: string | undefined): void {
    if (username === undefined || !fits.username(username)) {
      this.#problem(held, "text");
      return;
    }
    this.#answer(held, "typed", { kind: "login", ...this.#place(held), username });
  }

  /**
   * Words typed in the chat's composer that are only a code for the one code request open on this device (`typedCodeOf`: its box's field count, or a
   * plain 6 to 8 digit run), sealed into that request as the card's own form seals it, so the code goes to the page and never to the chat or the model
   * (rule 744). Undefined, with nothing done, for any other words, for no request or several open: those words are a message. Once the words are that
   * code they are never a message, whatever happens to them: `sent` is false when the card could not take them (its key did not check, nothing could be
   * sealed), the card then shows why and the words are dropped.
   */
  answerWithCode(text: string): { readonly site: string; readonly sent: boolean } | undefined {
    const open = [...this.#held.values()].filter(
      (held) => held.phase === "open" && held.frame.field === "code" && held.frame.link !== true && this.#now() < held.frame.expires,
    );
    const only = open[0];
    const code = only === undefined ? undefined : typedCodeOf(text, only.frame.parts);
    if (only === undefined || code === undefined || open.length !== 1) {
      return undefined;
    }
    const site = hostOf(only.frame.origin);
    if (this.card(only.frame.requestId)?.offers.form !== true) {
      return { site, sent: false };
    }
    this.submit(only.frame.requestId, { code });
    return { site, sent: only.phase === "sent" };
  }

  /**
   * "Keep this login in your Sylo?", once a login typed here was filled or its fill failed: on a yes, kept in the vault for the request's origin
   * (rule 597); dropped either way.
   */
  async keep(requested: string, yes: boolean): Promise<void> {
    const requestId = this.#resolve(requested);
    const held = this.#held.get(requestId);
    const typed = held?.typed;
    if (held === undefined || held.keep !== "ask" || typed === undefined) {
      return;
    }
    held.typed = undefined;
    if (!yes) {
      held.keep = "not_kept";
      this.#publish();
      return;
    }
    held.keep = "keeping";
    this.#publish();
    const kept = await this.#vault.addLogin({ origin: held.frame.origin }, typed);
    held.keep = kept.ok ? "kept" : "refused";
    this.#publish();
  }

  /**
   * The person closed the card without choosing (rule 594). Whether their "Not now" stands: false only for a card that isn't open. Otherwise it
   * is kept by the session until your Sylo settles the request, offline included, and your Sylo ends the task's wait when it has it (rule 596).
   */
  decline(requested: string): boolean {
    const requestId = this.#resolve(requested);
    const held = this.#open(requestId);
    if (held === undefined) {
      return false;
    }
    held.phase = "sent";
    held.answered = "declined";
    held.problem = undefined;
    this.#publish();
    this.#chat.declineSignin(requestId);
    // a request that was no longer open puts the card back (`signin_sent`, heard as the call returns)
    return held.phase === "sent";
  }

  /** A finished card the screen let go of: forgotten here, with anything typed in it. */
  dismiss(requested: string): void {
    const requestId = this.#resolve(requested);
    const held = this.#held.get(requestId);
    if (held !== undefined && ENDED.has(held.phase)) {
      held.cancelExpiry?.();
      this.#held.delete(requestId);
      // the requests it replaced went with it
      for (const [from, to] of [...this.#heirs]) {
        if (to === requestId) {
          this.#held.delete(from);
          this.#heirs.delete(from);
        }
      }
      this.#publish();
    }
  }

  /** The request, when it is open here and still before its time; a lapsed one is marked so. */
  #open(requestId: string): Held | undefined {
    const held = this.#held.get(requestId);
    if (held === undefined || held.phase !== "open") {
      return undefined;
    }
    if (this.#now() >= held.frame.expires) {
      held.phase = "expired";
      this.#publish();
      return undefined;
    }
    return held;
  }

  /** The fill key a seal goes to: the request's own plain one, or a signed one's the signature checked to; none when the request didn't check. */
  #keyToSealTo(held: Held): Uint8Array | undefined {
    const { frame } = held;
    if (frame.signed !== undefined) {
      // A signed key is checked again at every seal, by this device's own clock and cancel records (rule 206): the check made when the card was drawn
      // does not stand for a seal made hours later, whether the person tapped just now or the answer is sealed again for a request that waited.
      const keys = this.#vault.keys;
      return keys !== undefined && this.#signedFits(held, keys, frame.signed, frame.grant) ? held.hostKey : undefined;
    }
    return this.#keyFits(held) ? decodeBase64url(frame.key ?? "") : undefined;
  }

  /** Where a fill may be typed and until when (rule 126): the request's frame origin and page, for the longest a fill may be used. */
  #place(held: Held): Pick<FillInput, "origin" | "top" | "exp"> {
    return { origin: held.frame.origin, top: held.frame.top, exp: this.#now() + FILL_MS };
  }

  /** What the person typed, sealed to the request's fill key and sent as this device's answer; false when nothing was sealed. */
  #answer(held: Held, how: "typed", input: FillInput): boolean {
    const keys = this.#vault.keys;
    const target = this.#target(held);
    const sealed =
      keys === undefined || target === undefined
        ? undefined
        : keys.sealFill({ key: target.key, run: target.run, fill: target.fill, contents: fillContents(input), now: target.now });
    return this.#send(held, how, sealed);
  }

  /** The request's fill key, run, fill, field, frame and page, until the longest a fill may be used (rule 126); undefined for a bad key or fill. */
  #target(held: Held): FillTarget | undefined {
    // A paired Chrome's request has no key until its signature has checked; a request that failed the check seals nothing.
    const key = this.#keyToSealTo(held);
    const fill = held.frame.fill === undefined ? undefined : decodeBase64url(held.frame.fill);
    if (key === undefined || fill === undefined) {
      return undefined;
    }
    const now = this.#now();
    return {
      key,
      run: held.frame.runId,
      fill,
      field: held.frame.field === "code" ? "code" : "password",
      origin: held.frame.origin,
      top: held.frame.top,
      exp: now + FILL_MS,
      now,
    };
  }

  /** Sends a seal as this device's answer to the request; false, with the card told so, when nothing was sealed. */
  #send(held: Held, how: "saved" | "seed" | "typed", sealed: Answer<{ readonly sealed: Uint8Array }> | undefined, itemId?: string): boolean {
    if (sealed === undefined || !sealed.ok) {
      this.#problem(held, "seal");
      return false;
    }
    held.phase = "sent";
    held.answered = how;
    held.problem = undefined;
    if (itemId !== undefined && (how === "saved" || how === "seed")) {
      held.item = itemId;
      // every page of this task's form at this site, and every code after, uses the account answered with first
      this.#pins.set(this.#pinKey(held.frame), itemId);
    }
    this.#publish();
    // The choice goes with the answer for its one request: when the seal runs out before the request settles, the device seals it again from this.
    // The seal was made an instant ago, to run `FILL_MS`; the session sends it again with a margin before that.
    const now = this.#now();
    const checked = itemId === undefined ? now : (this.#approvals.get(`${held.frame.runId} ${itemId}`) ?? now);
    this.#chat.answerSignin(held.frame.requestId, encodeBase64url(sealed.sealed), how, {
      ...(itemId === undefined ? {} : { item: itemId }),
      exp: now + FILL_MS,
      checked,
      // an answer made with no tap is held to the level at every seal it is given, this one and each later one (rule 593)
      ...(held.byItself === "yes" ? { byItself: true as const } : {}),
    });
    return true;
  }

  #problem(held: Held, problem: SigninProblem): void {
    held.problem = problem;
    this.#publish();
  }

  /** How your Sylo's look for an emailed code goes, and what became of this device's ask for one (rule 739). */
  #heardMail(event: Extract<SigninEvent, { readonly kind: "signin_mail" | "signin_mail_sent" }>): void {
    const held = this.#held.get(event.requestId);
    if (held === undefined) {
      return;
    }
    if (event.kind === "signin_mail") {
      held.mail = held.phase === "open" ? event.state : held.mail;
    } else if (held.mail === "asking" && event.outcome !== "sent") {
      held.mail = undefined;
      held.problem = MAIL_PROBLEMS[event.outcome];
    }
  }

  #heard(event: SigninEvent): void {
    if (event.kind === "signin") {
      this.#request(event.request);
    } else if (event.kind === "signin_mail" || event.kind === "signin_mail_sent") {
      this.#heardMail(event);
    } else if (event.kind === "signin_released") {
      // an answer given while away that could not be sealed again was let go: the request is still open, so the card asks again
      const held = this.#held.get(event.requestId);
      if (held !== undefined && held.phase === "sent") {
        held.phase = phaseOf(held.frame);
        held.answered = undefined;
        held.typed = undefined;
        held.problem = "stale";
      }
    } else if (event.kind === "signin_gone") {
      const held = this.#held.get(event.requestId);
      if (held !== undefined && !ENDED.has(held.phase)) {
        this.#end(held, "gone");
      }
    } else {
      this.#heardSent(event);
    }
    this.#publish();
  }

  /**
   * What became of this device's answer or decline (rule 594). Sent or kept for the connection (`queued`), it stands and the card stays `sent`;
   * only a request that was no longer open here (`closed`), or a connection that takes none (`unsupported`), puts the card back.
   */
  #heardSent(event: Extract<SigninEvent, { readonly kind: "signin_sent" }>): void {
    const held = this.#held.get(event.requestId);
    // a word a previous launch kept, given back after this card opened (a cache that opened late): the card shows it as given
    if (held !== undefined && held.phase === "open" && (event.outcome === "sent" || event.outcome === "queued")) {
      this.#adopt(held);
    }
    if (held !== undefined && held.phase === "sent" && (event.outcome === "closed" || event.outcome === "unsupported")) {
      held.phase = event.outcome === "closed" ? phaseOf(held.frame) : "open";
      held.answered = undefined;
      held.typed = undefined;
      held.problem = "closed";
    }
  }

  /**
   * A request your Sylo says `ended` while the card still stands for it: the next request of the task may be on its way (`#replace`), so the card waits for it
   * (`ENDED_GRACE_MS`) before it ends. Whether this was one: nothing more is done with the frame then.
   */
  #endsSoon(held: Held, frame: SigninFrame): boolean {
    if (frame.state !== "ended" || ENDED.has(held.phase) || held.phase === "gone") {
      return false;
    }
    held.cancelEnding?.();
    held.cancelEnding = this.#later(ENDED_GRACE_MS, () => {
      held.cancelEnding = undefined;
      if (held.succeeded === undefined && !ENDED.has(held.phase)) {
        held.frame = frame;
        this.#end(held, "ended");
        this.#publish();
      }
    });
    return true;
  }

  /** What was checked of a key belongs to the key it was checked of: another key, grant or run is checked afresh (a plain key where a signed one
   * was is the downgrade rule 782 refuses). */
  #forgetCheckedKey(held: Held, before: SigninFrame): void {
    const frame = held.frame;
    if (before.key !== frame.key || before.signed !== frame.signed || before.grant !== frame.grant || before.runId !== frame.runId) {
      held.keyFits = undefined;
      held.hostKey = undefined;
      held.chromeLabel = undefined;
      held.refused = undefined;
    }
  }

  /** A request as your Sylo said it: a new one opens a card (and ends an older open one of the same task), a known one moves on. */
  #request(frame: SigninFrame): void {
    const held = this.#held.get(frame.requestId);
    if (held === undefined) {
      if (frame.state === "open" || frame.state === "filling") {
        this.#opened(frame);
      }
      return;
    }
    if (this.#endsSoon(held, frame)) {
      return;
    }
    const before = held.frame;
    held.frame = frame;
    this.#forgetCheckedKey(held, before);
    // A frame replaces the past: whatever the last tap left on the card is the server's to correct, not the card's to keep. The note that a choice ran
    // out while the person was away is not the last tap's: it stays until they choose again.
    held.problem = held.problem === "stale" ? "stale" : undefined;
    // A card the last sync did not name comes back as the request says it now (rule 596): the sync that missed it was one blip, not the end.
    // The person's word, if one is still kept for it, is still on its way.
    if (held.phase === "gone") {
      this.#adopt(held);
      this.#arm(held);
    }
    if (frame.state === "open") {
      return;
    }
    held.mail = undefined;
    if (frame.state === "filling") {
      if (frame.mine === true) {
        held.phase = "filling";
      } else {
        this.#end(held, "elsewhere");
      }
      return;
    }
    // A login the person typed is theirs to keep whether or not the page took it: a fill that failed (the page moved on, say) failed for the
    // page, and the next fill on that site would find it (rule 597).
    const kept = (frame.state === "filled" || frame.state === "failed") && frame.mine === true && held.typed !== undefined;
    this.#noteIfFilled(held, frame);
    this.#end(held, frame.state, kept);
  }

  /** This device's own answer for a saved login or seed went in: it is the one last filled here, which the next sign-in there starts from. */
  #noteIfFilled(held: Held, frame: SigninFrame): void {
    const answeredSaved = held.answered === "saved" || held.answered === "seed";
    if (frame.state === "filled" && frame.mine === true && held.item !== undefined && answeredSaved && !ENDED.has(held.phase)) {
      this.#noteUsed(held.item);
    }
  }

  /** A card shows the person's word still kept for its request (one a previous launch kept included) as given: `sent`, until your Sylo settles it. */
  #adopt(held: Held): void {
    const kept = held.frame.state === "open" ? this.#chat.signinReplyOf(held.frame.requestId) : undefined;
    held.phase = kept === undefined ? phaseOf(held.frame) : "sent";
    if (kept !== undefined && held.answered === undefined) {
      held.answered = kept === "decline" ? "declined" : this.#chat.signinHowOf(held.frame.requestId);
    }
  }

  /** A request this device hadn't held: its card, ending an older open one of the same task, and closing itself when it lapses. */
  #opened(frame: SigninFrame): void {
    const held: Held = { frame, phase: phaseOf(frame), cardId: frame.requestId };
    this.#adopt(held);
    this.#held.set(frame.requestId, held);
    if (frame.signed !== undefined) {
      this.#markComputerRun(frame.runId);
    }
    // The vault read again: a login kept on another device since is offered too. Soft: a burst of requests, or a vault that can't be read now, is
    // one read, and the backend is asked again only after a wait that grows while reads fail.
    void this.#vault.refresh({ soft: true });
    this.#replace(held);
    this.#arm(held);
    this.#trim();
  }

  /**
   * A request of the run takes the place of the run's card: the newest request of the run that is open, or that your Sylo ended with no answer (`ended`, which it says of
   * a request it replaces before the next opens), is replaced in place. The card keeps its id and its place in the chat, and nothing is ended in the person's eyes: the
   * older request is no card of its own any more, and its id leads to this one. One that was answered, or that failed or lapsed, is a receipt and stays as one.
   */
  #replace(held: Held): void {
    let before: Held | undefined;
    for (const other of this.#held.values()) {
      if (other !== held && other.frame.runId === held.frame.runId && other.succeeded === undefined) {
        before = other;
      }
    }
    if (before === undefined || (ENDED.has(before.phase) && before.phase !== "ended") || before.frame.expires > held.frame.expires) {
      return;
    }
    if (!ENDED.has(before.phase)) {
      this.#end(before, "ended");
    }
    // Another site's request is a card of its own: what was typed on the old card is for the site it was typed for, and a card never takes another site's request in.
    if (this.#siteOf(before.frame) !== this.#siteOf(held.frame)) {
      return;
    }
    before.cancelEnding?.();
    before.cancelEnding = undefined;
    before.succeeded = true;
    held.cardId = before.cardId;
    for (const [from, to] of this.#heirs) {
      if (to === before.frame.requestId) {
        this.#heirs.set(from, held.frame.requestId);
      }
    }
    this.#heirs.set(before.frame.requestId, held.frame.requestId);
  }

  /** The registrable domain of the page a request is for (its host when the vault cannot read one). */
  #siteOf(frame: SigninFrame): string {
    return this.#vault.domainOf(frame.top) ?? hostOf(frame.top);
  }

  /** The id of the latest request of the card that `requestId` leads to (its own when no newer request replaced it). */
  #resolve(requestId: string): string {
    return this.#heirs.get(requestId) ?? requestId;
  }

  /** The card closes itself `expired` when its request lapses: armed when it opens, and again when a card the sync dropped comes back. */
  #arm(held: Held): void {
    held.cancelExpiry?.();
    held.cancelExpiry = this.#later(Math.max(0, held.frame.expires - this.#now()), () => {
      if (held.phase === "open" || held.phase === "checking") {
        this.#end(held, "expired");
        this.#publish();
      }
    });
  }

  #end(held: Held, phase: SigninPhase, askToKeep = false): void {
    held.phase = phase;
    held.cancelExpiry?.();
    held.cancelEnding?.();
    held.cancelEnding = undefined;
    held.problem = undefined;
    held.mail = undefined;
    if (askToKeep) {
      held.keep = "ask";
    } else {
      held.typed = undefined;
    }
  }

  /** A task's end forgets every approval it held (rule 593). */
  #run(event: RunEvent): void {
    if (event.kind !== "run_end") {
      // A request that waited for its task to be heard of is looked at again when it is.
      if ([...this.#held.values()].some((held) => held.frame.runId === event.run.runId && held.byItself === undefined && held.phase === "open")) {
        this.#publish();
      }
      return;
    }
    // the pins live as long as the task: a task's end lets go of the account it used at each site
    for (const pin of [...this.#pins.keys()]) {
      if (pin.startsWith(`${event.run.runId} `)) {
        this.#pins.delete(pin);
      }
    }
    // The run stays a computer's: its id is never reused, and a request that came after its end must not read as the cloud's.
    for (const approval of [...this.#approvals.keys()]) {
      if (approval.startsWith(`${event.run.runId} `)) {
        this.#approvals.delete(approval);
      }
    }
  }

  #trim(): void {
    for (const [requestId, held] of this.#held) {
      if (this.#held.size <= MAX_CARDS) {
        return;
      }
      if (ENDED.has(held.phase) || held.phase === "gone") {
        this.#held.delete(requestId);
        this.#heirs.delete(requestId);
      }
    }
  }

  /** Whether the request's fill key is one for its task (rule 592): asked of the core once there are keys, and kept. */
  #keyFits(held: Held): boolean {
    if (held.keyFits !== undefined) {
      return held.keyFits;
    }
    const keys = this.#vault.keys;
    if (keys === undefined) {
      return false;
    }
    const { frame } = held;
    if (frame.signed !== undefined) {
      return this.#signedFits(held, keys, frame.signed, frame.grant);
    }
    // A plain key for a run that has carried a signed one is a downgrade: the run is a computer's, and this device never goes back (rule 782).
    if (this.#computerRuns.has(frame.runId)) {
      held.refused = "downgrade";
      held.keyFits = false;
      return false;
    }
    const key = decodeBase64url(frame.key ?? "");
    const checked = key === undefined ? undefined : keys.checkFillKey(key, frame.runId);
    held.keyFits = checked?.ok === true && checked.run === frame.runId;
    return held.keyFits;
  }

  /**
   * A paired Chrome's key is its own signed key: this device seals to it only once the signature checks against the grant it signed for it (rule
   * 206), and then to the key the core returns, never the bytes the request carried. What the card names is the person's rename of that Chrome when this device has read one (rule 144), and otherwise that grant's.
   */
  #signedFits(held: Held, keys: VaultKeys, signed: string, grantText: string | undefined): boolean {
    const bytes = decodeBase64url(signed);
    const grant = decodeBase64url(grantText ?? "");
    const verified =
      bytes === undefined || grant === undefined ? undefined : keys.verifyHostFillKey({ grant, signed: bytes, run: held.frame.runId, now: this.#now() });
    held.hostKey = verified?.ok === true ? verified.key : undefined;
    held.chromeLabel = verified?.ok === true ? verified.label : undefined;
    held.keyFits = held.hostKey !== undefined;
    held.refused = held.keyFits ? undefined : "unverified";
    return held.keyFits;
  }

  #offers(held: Held): SigninOffers {
    // A request this device refused to look in the mail for (`#refuseMail`) offers nothing while it waits for your Sylo to end it: not the mail, not a seed, not a form.
    if (
      held.vetted === true &&
      held.cleared !== true &&
      held.hold?.state === "needs_you" &&
      (held.hold.why === "never_fill" || held.hold.why === "vault_unreadable")
    ) {
      return { saved: [], seeds: [], mail: false, form: false };
    }
    if (held.frame.link === true) {
      return this.#linkOffers(held.frame);
    }
    // Without the vault's keys nothing is known of the request's key or of the vault's contents: that is "can't tell", never "no saved login".
    if (this.#vault.keys === undefined) {
      // away from your Sylo the session can't be renewed to open the Vault: the card says it opens when the person is back, not that it is shut
      return { saved: [], seeds: [], savedWithheld: this.#chat.online ? "unavailable" : "offline", mail: false, form: false };
    }
    const form = this.#keyFits(held);
    const mail = form && held.frame.field === "code" && held.frame.mail === true;
    const withheld = form ? this.#withheld() : undefined;
    if (!form || withheld !== undefined) {
      return {
        saved: [],
        seeds: [],
        ...(withheld === undefined ? {} : { savedWithheld: withheld }),
        mail,
        form,
        ...(held.refused === undefined ? {} : { refused: held.refused }),
      };
    }
    return { ...this.#fromVault(held.frame), mail, form };
  }

  /**
   * A link request has no key and no login to fill: it offers the look in the person's mail and nothing else, and not on a site the person never fills
   * (rule 739). With the Vault's never-fill list not read yet, it offers nothing.
   */
  #linkOffers({ origin, top, mail }: SigninFrame): SigninOffers {
    const status = this.#vault.getSnapshot().status;
    const known = status === "ready" || status === "offline";
    const asks = mail === true && known && !this.#vault.neverFilled(origin) && !this.#vault.neverFilled(top);
    return { saved: [], seeds: [], mail: asks, form: false };
  }

  /** Why this device offers nothing of its vault now (rules 593 and 737): no vault read, or no check of the class `biometric` or `passkey`; undefined when it may. */
  #withheld(): SigninOffers["savedWithheld"] {
    const vault = this.#vault.getSnapshot();
    if (vault.status !== "ready" && vault.status !== "offline") {
      return "unavailable";
    }
    if (this.answers()) {
      return undefined;
    }
    return vault.presence === "passcode" ? "passcode" : "no_check";
  }

  /**
   * The saved logins or seeds that take the request's origin in, else the allowance prompt for one of its registrable domain (rule 741). When every one that
   * takes it in is kept for another page of the site (none is the origin's own or its `www.` twin), the card is the allowance prompt for those, `site`: the
   * person is asked once, and the yes writes the address in (change `signin-site-asks-once`). When a nearer one is there too, the list shows them all, the
   * nearest first, and each kept for another page is named in `asks`.
   */
  #fromVault({ field, origin, top }: SigninFrame): Pick<SigninOffers, "saved" | "seeds" | "allow" | "asks"> {
    const saved = field === "code" ? [] : this.#loginsOf({ field, origin, top });
    const seeds = field === "code" ? this.#nearestFirst(this.#vault.seedsFor(origin, top), origin) : [];
    const domain = this.#vault.domainOf(origin);
    const prompt = (reason: AllowOffer["reason"], offered: readonly AllowableView[]): AllowOffer => ({
      reason,
      items: offered.map((item) => ({ ...item, savedFor: this.#savedFor(item.origins, origin) })),
      origin,
      host: hostAndPort(origin),
      ...(domain === undefined ? {} : { domain }),
    });
    const others: readonly AllowableView[] = [
      ...saved.map((login) => ({ kind: "login" as const, ...login })),
      ...seeds.map((seed) => ({ kind: "otp" as const, ...seed })),
    ].filter((item) => asksOnce({ near: this.#nearOf(item, origin) }));
    if (others.length > 0 && others.length === saved.length + seeds.length) {
      return { saved: [], seeds: [], allow: prompt("site", others) };
    }
    if (others.length > 0) {
      return { saved, seeds, asks: Object.fromEntries(others.map((item) => [item.id, this.#savedFor(item.origins, origin)])) };
    }
    const sibling = saved.length === 0 && seeds.length === 0 ? this.#vault.allowableFor(field === "code" ? "code" : "password", origin, top) : [];
    // a `username` request is answered by a login that holds a username, so the allowance prompt offers only those
    const items = field === "username" ? sibling.filter((item) => item.kind === "login" && (item.username ?? "") !== "") : sibling;
    if (items.length === 0) {
      return { saved, seeds };
    }
    return { saved, seeds, allow: prompt("sibling", items) };
  }

  /** The host and port a login or seed was saved for, as a card names it: the first of its origins on `origin`'s login site, else its first. */
  #savedFor(origins: readonly string[], origin: string): string {
    const same = origins.find((each) => this.#vault.matchAt({ origins: [each] }, origin) !== "none");
    return hostAndPort(same ?? origins[0] ?? origin);
  }

  /**
   * The logins that can answer the request: those with a password to fill, or, for a `username` request, those that hold a username (a password is not needed);
   * the nearest to the request's origin first, then the newest (change `signin-exact-first`).
   */
  #loginsOf({ field, origin, top }: Pick<SigninFrame, "field" | "origin" | "top">): readonly LoginView[] {
    return this.#nearestFirst(field === "username" ? this.#vault.loginsAt(origin, top).filter(holdsUsername) : this.#vault.loginsFor(origin, top), origin);
  }

  /** How near a login or seed that takes in `origin` is to it, from the core's word (crypto objects rule 181; change `signin-exact-first`). */
  #nearOf(item: { readonly origins: readonly string[]; readonly allow?: "site" }, origin: string): Near | undefined {
    return nearOf(item.origins, origin, this.#vault.matchAt(item, origin));
  }

  /** `items` in a card's order for `origin`: the nearest first, then the newest (the shared `nearestFirst`). */
  #nearestFirst<Item extends { readonly id: string; readonly origins: readonly string[]; readonly allow?: "site"; readonly at: number }>(
    items: readonly Item[],
    origin: string,
  ): readonly Item[] {
    return nearestFirst(items, (each) => this.#nearOf(each, origin));
  }

  #cardOf(held: Held): SigninCard {
    const { frame } = held;
    const site = hostOf(frame.origin);
    const top = hostOf(frame.top);
    return {
      requestId: frame.requestId,
      cardId: held.cardId,
      runId: frame.runId,
      phase: held.phase,
      field: frame.field,
      site,
      ...(top === site ? {} : { top }),
      username: frame.username,
      expires: frame.expires,
      ...(frame.parts === undefined ? {} : { parts: frame.parts }),
      ...(frame.link === true ? { link: true as const } : {}),
      // what was offered stays while the answer is on its way (sent, filling), so the card keeps showing the login the person chose and not "no saved login";
      // nothing can be answered from it, the answer paths all need the card open
      offers: SHOWS_OFFERS.has(held.phase) ? this.#offers(held) : { saved: [], seeds: [], mail: false, form: false },
      ...(held.phase === "sent" && !this.#online ? { offline: true as const } : {}),
      ...this.#whereOf(held),
      ...(held.mail === undefined ? {} : { mail: held.mail }),
      ...(held.answered === undefined ? {} : { answered: held.answered }),
      ...(held.byItself === "yes" && held.answered !== undefined ? { byItself: true as const } : {}),
      ...this.#byItselfAs(held),
      ...(held.keep === undefined ? {} : { keep: held.keep }),
      ...(frame.code === undefined ? {} : { code: frame.code }),
      // an offline note is the connection's, and is gone with it: never a problem that outlives the cut that caused it
      ...(held.problem === undefined || (held.problem === "offline" && this.#online) ? {} : { problem: held.problem }),
    };
  }

  // The login this device answered with no tap, as the receipt names it, with the logins it offers instead; for a seed, only its id and no choices; nothing for an item the vault dropped.
  #byItselfAs(held: Held): Pick<SigninCard, "byItselfAs"> {
    const { frame } = held;
    if (held.byItself !== "yes" || held.item === undefined || (held.answered !== "saved" && held.answered !== "seed")) {
      return {};
    }
    if (frame.field === "code") {
      return this.#vault.seedsFor(frame.origin, frame.top).some((each) => each.id === held.item) ? { byItselfAs: { id: held.item, choices: [] } } : {};
    }
    const choices = this.#loginsOf(frame).map((each) =>
      asksOnce({ near: this.#nearOf(each, frame.origin) }) ? { ...each, savedFor: this.#savedFor(each.origins, frame.origin) } : each,
    );
    const used = choices.find((each) => each.id === held.item);
    return used === undefined ? {} : { byItselfAs: { id: used.id, ...(used.username === undefined ? {} : { username: used.username }), choices } };
  }

  /**
   * Where a login typed here goes: as this device's own check says (the Chrome a signed key checked to, else the cloud's browser, rule 782) once there are keys
   * to check with. With none (a relaunch with no connection cannot renew the session that opens them) nothing is checked, and the card does not say it is
   * the cloud's for want of a Chrome's proof: it says a signed request is a Chrome's (by the name the chat last heard for its computer), else where the chat last heard the run was carried out,
   * else that the run is a computer's, else nothing.
   */
  #whereOf(held: Held): { readonly where: SigninWhere } | Record<string, never> {
    const { frame } = held;
    if (this.#vault.keys !== undefined) {
      return { where: frame.signed !== undefined && held.hostKey !== undefined ? { kind: "chrome", label: held.chromeLabel ?? null } : { kind: "cloud" } };
    }
    const heard = this.#chat.placeOf?.(frame.runId);
    if (frame.signed !== undefined) {
      // a signed request is a Chrome's (the cloud's browser signs nothing): a run kept without its computer must not read as the cloud's
      return { where: { kind: "chrome", label: heard?.kind === "chrome" ? heard.label : null } };
    }
    if (heard !== undefined) {
      return { where: heard };
    }
    return this.#computerRuns.has(frame.runId) ? { where: { kind: "chrome", label: null } } : {};
  }

  /**
   * An answer the person gave to this request whose seal has run out before the request was settled (they were away longer than the seal lasts) is
   * sealed again from the same choice, for the same request, once the Vault is open: nothing is asked and nothing carries to another request. When the
   * hour that their check covers has passed, or the login is no longer offered, or the answer was typed words (which are not kept), the answer is
   * let go and the card asks again, as it did before they answered.
   */
  #resealStale(): void {
    if (this.#resealing) {
      return;
    }
    this.#resealing = true;
    try {
      for (const held of this.#held.values()) {
        if (held.phase === "sent") {
          this.#resealOne(held);
        }
      }
    } finally {
      this.#resealing = false;
    }
  }

  // Whether the login or seed the answer was made from is still offered to a tap for this request.
  #stillOffered(held: Held, how: "saved" | "seed", item: string): boolean {
    const offers = this.#offers(held);
    return (how === "saved" ? offers.saved : offers.seeds).some((one) => one.id === item);
  }

  // Whether this device answered by itself, as it knows in this run (`held`) or as what was kept across a restart says.
  #madeByItself(held: Held, kept: SigninKept | undefined): boolean {
    return held.byItself === "yes" || kept?.byItself === true;
  }

  // An answer made with no tap is held to the login's own word at every seal, as a first answer is: when the person has since set the login to `ask`, the answer is
  // let go and the card asks again. An answer the person gave is sealed again as it was given. One whose login or seed is no longer exact or `www` for the
  // request's origin (an origin removed meanwhile, or one an earlier build answered for another page of the site) is let go too: another page is asked once.
  #resealMay(held: Held, kept: SigninKept | undefined): "yes" | "no" {
    if (!this.#madeByItself(held, kept)) {
      return "yes";
    }
    const { field, origin, top } = held.frame;
    const id = kept?.item;
    const made =
      id === undefined ? undefined : (field === "code" ? this.#vault.seedsFor(origin, top) : this.#vault.loginsAt(origin, top)).find((each) => each.id === id);
    // A Vault still being read holds no item yet: that waits, below; only an item read as another page of the site is let go here.
    if (made !== undefined && asksOnce({ near: this.#nearOf(made, origin) })) {
      return "no";
    }
    const fills = kept?.item === undefined ? undefined : this.#vault.getSnapshot().logins.find((login) => login.id === kept.item)?.fills;
    return answersByItself(fills) ? "yes" : "no";
  }

  #resealOne(held: Held): void {
    const requestId = held.frame.requestId;
    const stale = this.#chat.signinStale?.(requestId);
    if (stale === undefined) {
      return;
    }
    const { how, kept, same } = stale;
    const item = kept?.item;
    if (this.#resealMay(held, kept) === "no") {
      this.#release(held);
      return;
    }
    const covered = kept !== undefined && this.#now() - kept.checked < this.#approvalMs && kept.checked <= this.#now();
    // a request whose key, frame or page is not what the person answered gets no seal from their word: it asks again
    if (!same || !covered || item === undefined || (how !== "saved" && how !== "seed")) {
      this.#release(held);
      return;
    }
    if (this.#vault.keys === undefined || this.#vaultUnread()) {
      // the Vault opens with the connection and is read after it (a launch has its keys before its logins): the answer waits for both
      return;
    }
    if (!this.#stillOffered(held, how, item)) {
      this.#release(held);
      return;
    }
    const target = this.#target(held);
    const sealed = target === undefined ? undefined : this.#sealAgain(how, item, target);
    if (target === undefined || sealed === undefined || !sealed.ok) {
      this.#release(held);
      return;
    }
    this.#chat.resealSignin?.(requestId, encodeBase64url(sealed.sealed), {
      item,
      exp: target.exp,
      checked: kept.checked,
      ...(this.#madeByItself(held, kept) ? { byItself: true as const } : {}),
    });
  }

  /**
   * An open request this device reads, however long after its opening, is answered with no tap and no biometric check with the one login (a password's
   * field) or seed (a code's) that the shared ranking picks among those taking in its origin (rule 593), unless the login's own word is `ask`. The person's
   * choice, made under their passkey, is the confirmation, and the receipt says which one answered. One kept for another page of the site is asked once
   * first (change `signin-site-asks-once`): the card's yes writes the page in, and it answers by itself there from then on. None, one kept for another port
   * alone, a site on a never-fill list or a frame and a page of two sites leave the card. A word that may still change (the vault not open) is tried again at
   * the next change; every other is final for this request.
   */
  #answerByItself(held: Held): void {
    this.#sayAgain(held);
    if (held.byItself !== undefined || held.phase !== "open") {
      return;
    }
    const chosen = this.#byItselfAsk(held);
    if (typeof chosen !== "string") {
      // The one place the person is told they are needed: a no with its reason, said once.
      // Without the Vault's keys this core cannot tell what the Vault holds, and the web's key page, which may hold them, speaks for it: nothing is said.
      if (chosen.why !== undefined && this.#vault.keys !== undefined) {
        this.#say(held, { state: "needs_you", why: chosen.why });
      }
      if (chosen.final) {
        held.byItself = "no";
      }
      return;
    }
    const { frame } = held;
    this.#say(held, { state: "answering" });
    held.byItself = "yes";
    if (frame.field === "code") {
      this.#sealSeed(held, chosen);
    } else {
      this.#sealSaved(held, chosen);
    }
  }

  // Tells its Sylo what this device decided for the request, content-free (capability `signin_hold`), once for each word: a word not sent (no connection, a
  // build that does not speak it) is tried again at the next change.
  #say(held: Held, hold: SigninHoldWord): void {
    held.hold = hold;
    this.#sayAgain(held);
  }

  // A word that went by a connection that has since closed may never have arrived: it is said again once the connection is back.
  #sayAgain(held: Held): void {
    const { hold } = held;
    if (hold === undefined || held.phase !== "open") {
      return;
    }
    if (held.said !== undefined && !this.#chat.online) {
      held.said = undefined;
    }
    const key = hold.state === "answering" ? "answering" : `needs_you:${hold.why}`;
    if (held.said === key) {
      return;
    }
    // Marked before it is said: saying it publishes again, and the word is given once. Not said (no connection, a build that does not speak it), it is tried again.
    held.said = key;
    if (this.#chat.holdSignin?.(held.frame.requestId, hold) !== true) {
      held.said = undefined;
    }
  }

  /**
   * Your Sylo cannot read the person's never-fill list, so it asks the devices that can (rule 739): at Transcendence it looks in the person's mail by
   * itself for a request that offers it (a code or a link) only after a device says `signin_clear` for that request, and the word is given here, from the
   * list this device has read: the site named by the request's `origin` or `top` is one the person never fills, and the device
   * says `signin_hold` `needs_you` with `never_fill`; or it is not, and `signin_clear` is said. Nothing is said
   * while the list is not known, so your Sylo makes no look: the vault still loading, or offline with no read of it yet. A vault that cannot be read at all
   * (unavailable, or needing an update) or whose never-fill records did not all open says `vault_unreadable`, as a site that may be one. Neither word is a
   * "Not now": the device never speaks for the person, and the request stays open for your Sylo to end with the reason (capability `signin_vault_unreadable`).
   * Only to a Sylo that has not said the capability does the device decline by itself with no tap, as it always did (rule 596). A request your Sylo would
   * not look at by itself (the frame and the page not one login site, or a social network's) is left alone, and so is one at a level other than Transcendence chosen
   * with the acts-first wording, or in a store build: the card and the person's tap are as they are (a level not read yet is waited for).
   */
  #judgeMail(held: Held): void {
    const { frame } = held;
    // A word that went by a connection that has since closed may never have arrived: it is said again once the connection is back.
    if (held.cleared === true && !this.#chat.online) {
      held.cleared = false;
      held.vetted = false;
    }
    if (held.vetted === true || held.phase !== "open" || frame.state !== "open" || frame.mail !== true) {
      return;
    }
    if (!this.#looksByItself(frame)) {
      return;
    }
    const verdict = this.#neverFillVerdict(frame);
    if (verdict === "wait") {
      return;
    }
    if (verdict !== "clear") {
      this.#refuseMail(held, verdict);
    } else {
      // Marked before it is said: saying it may publish again, and the word is given once. Not said (a connection that is not open, a build below 190), it is judged again.
      held.vetted = true;
      held.cleared = true;
      if (this.#chat.clearSignin?.(frame.requestId) !== true) {
        held.vetted = false;
        held.cleared = false;
      }
    }
  }

  // A request this device will not look in the mail for: it says why when its Sylo can read the word, and the request stays open for it to end (the person's "Not now" is
  // theirs alone); a Sylo that has not said the capability gets the decline without the tap, as it always did.
  #refuseMail(held: Held, why: "never_fill" | "vault_unreadable"): void {
    if (this.#chat.takesSigninVaultUnreadable === true) {
      held.vetted = true;
      held.byItself = "no";
      this.#say(held, { state: "needs_you", why });
      return;
    }
    if (this.#chat.takesSigninVaultUnreadable === false && !this.#chat.online) {
      // Whether the Sylo on the other end can read the word is not known until the connection is back: judged again then, and never a "Not now" the person did not give.
      return;
    }
    held.vetted = true;
    // the publish this runs in draws the card
    held.phase = "sent";
    held.answered = "declined";
    held.problem = undefined;
    this.#chat.declineSignin(held.frame.requestId);
  }

  // Whether your Sylo would look in the mail by itself for this request: the frame and the page one login site, both `https`. One registrable domain is
  // not enough: on a host the core lists as shared by unrelated customers (crypto objects rule 181) one customer's code field on another's page is two
  // sites, as the saved-login look reads them (`oneSite`, change `signin-mail-one-login-site`). A site this device cannot name the domain of is taken to be one,
  // so it is judged and not let go.
  #looksByItself(frame: SigninFrame): boolean {
    const [one, other] = [this.#vault.domainOf(frame.origin), this.#vault.domainOf(frame.top)];
    const oneSite = one !== undefined && one === other && this.#vault.oneSite(frame.origin, frame.top);
    // A site this device cannot name is not looked for, and two customers' hosts are a security floor: never one site.
    return oneSite;
  }

  // The vault's word on the request's sites: "wait" while the list is not known and may be, "never_fill" for a site on the list (the person's own:
  // `neverFilled`), "vault_unreadable" when the list cannot be known, "clear" when the list is read and holds neither site (rule 739). An offline vault is
  // trusted only after one good read of the list.
  #neverFillVerdict(frame: SigninFrame): "wait" | "never_fill" | "vault_unreadable" | "clear" {
    const { status } = this.#vault.getSnapshot();
    if (status === "loading") {
      return "wait";
    }
    if (status === "unavailable" || status === "update") {
      return "vault_unreadable";
    }
    if (!this.#vault.neverFillRead()) {
      return status === "offline" ? "wait" : "vault_unreadable";
    }
    // A link the site emailed may open on any host of its domain, so for a link every never-fill site of that domain counts, not the two hosts alone.
    const never = frame.link === true ? (origin: string) => this.#vault.neverFilledAcross(origin) : (origin: string) => this.#vault.neverFilled(origin);
    return never(frame.origin) || never(frame.top) ? "never_fill" : "clear";
  }

  // The rule-593 choice is made by the shared module (`signin-by-itself.ts`); this reads this device's facts for it, in the order the rule gives them:
  // without the vault's keys, or on a device that doesn't check with a biometric key, nothing is known or offered; only a request this connection has
  // named (one kept from an earlier launch may have ended, and an answer to it would spend a cap and say "signed in" for nothing); only a task this
  // device's chat holds (its card is drawn on that task, so the person is told after). Each is tried again when it changes.
  #byItselfAsk(held: Held): string | ByItselfNot {
    const { frame } = held;
    return byItselfChoice({
      request: frame,
      now: this.#now(),
      look: () => {
        if (this.#vault.keys === undefined || this.#withheld() !== undefined || !this.#keyFits(held)) {
          return "wait";
        }
        if (this.#chat.isSigninNamed?.(frame.requestId) !== true || this.#chat.placeOf?.(frame.runId) === undefined) {
          return "wait";
        }
        const found =
          frame.field === "code"
            ? this.#vault.seedsFor(frame.origin, frame.top).map((seed) => ({ ...seed, near: this.#nearOf(seed, frame.origin) }))
            : this.#vault
                .loginsAt(frame.origin, frame.top)
                .map((login) => ({ ...login, hasUsername: holdsUsername(login), near: this.#nearOf(login, frame.origin) }));
        return {
          neverFilled: this.#vault.neverFilled(frame.origin) || this.#vault.neverFilled(frame.top),
          found,
          domain: this.#vault.domainOf(frame.origin),
          topDomain: this.#vault.domainOf(frame.top),
          sameSite: this.#vault.oneSite(frame.origin, frame.top),
          hints: this.#hintsFor(frame, found),
        };
      },
    });
  }

  // The key a task's pin is kept under: the task, the request's origin and its field. An identifier step (`username`) and the password step of the same site
  // share one pin, so the password step after a username answer is answered with the same login or not at all, never another account.
  #pinKey({ runId, origin, field }: SigninFrame): string {
    return `${runId} ${origin} ${field === "username" ? "password" : field}`;
  }

  /**
   * What only orders the candidates for this request (ids and times, nothing that names a site or a username): the item this task already answered with at the
   * origin (for a code, the seed of the login it filled there, else the seed it answered with before), the login the person chose for this origin, the defaults
   * an earlier build kept, and when each was last filled here. The shared choice never lets a hint add an item.
   */
  #hintsFor(frame: SigninFrame, found: readonly { readonly id: string; readonly login?: string | undefined }[]): ByItselfHints {
    let pinned = this.#pins.get(this.#pinKey(frame));
    if (pinned === undefined && frame.field === "code") {
      const login = this.#pins.get(this.#pinKey({ ...frame, field: "password" }));
      pinned = login === undefined ? undefined : found.find((each) => each.login === login)?.id;
    }
    return { pinned, chosen: this.#chosen.get(frame.origin), defaults: [...this.#defaults], used: Object.fromEntries(this.#used) };
  }

  /** This device filled `item` just now: noted by id and time, the newest kept, those the vault no longer holds let go of. */
  #noteUsed(item: string): void {
    // strictly after every other fill noted: a fill and a choice made in the same millisecond still order
    const [now, latest] = [this.#now(), Math.max(0, ...this.#used.values())];
    this.#used.set(item, now > latest ? now : latest + 1);
    this.#prune(this.#used);
    void this.#vault
      .note(LOGINS_USED)
      .write(JSON.stringify(Object.fromEntries(this.#used)))
      .catch(() => undefined);
  }

  /** Lets go of the ids the vault no longer holds (once it has been read), and of all but the newest 512. */
  #prune(kept: Map<string, number>): void {
    const snapshot = this.#vault.getSnapshot();
    if (snapshot.status === "ready") {
      const held = new Set([...snapshot.logins, ...snapshot.seeds].map((each) => each.id));
      for (const item of [...kept.keys()]) {
        if (!held.has(item)) {
          kept.delete(item);
        }
      }
    }
    for (const [item] of [...kept].sort((x, y) => y[1] - x[1]).slice(MAX_NOTED)) {
      kept.delete(item);
    }
  }

  /**
   * The login `item` made the one chosen for the request's origin, which every sign-in at that address uses first (change `signin-exact-first`): another
   * origin keeps its own choice, and a default an earlier build kept for a login here is let go of.
   */
  #setDefault(held: Held, item: string): void {
    const { origin, top } = held.frame;
    for (const each of this.#vault.loginsAt(origin, top)) {
      this.#defaults.delete(each.id);
    }
    // newest last, so the note keeps the newest choices
    this.#chosen.delete(origin);
    this.#chosen.set(origin, item);
    const snapshot = this.#vault.getSnapshot();
    if (snapshot.status === "ready") {
      const kept = new Set(snapshot.logins.map((each) => each.id));
      for (const each of [...this.#defaults]) {
        if (!kept.has(each)) {
          this.#defaults.delete(each);
        }
      }
      for (const [at, each] of [...this.#chosen]) {
        if (!kept.has(each)) {
          this.#chosen.delete(at);
        }
      }
    }
    const entries: (string | [string, string])[] = [...this.#defaults, ...[...this.#chosen].map(([at, each]): [string, string] => [each, at])];
    void this.#vault
      .note(LOGINS_DEFAULT)
      .write(JSON.stringify(entries.slice(-MAX_NOTED)))
      .catch(() => undefined);
  }

  #sealAgain(how: "saved" | "seed", item: string, target: FillTarget) {
    return how === "saved" ? this.#vault.sealLogin(item, target) : this.#vault.sealCode(item, { ...target, now: this.#now() });
  }

  // The answer could not be sealed again: the card is open again and says so; the person answers once more.
  #release(held: Held): void {
    this.#chat.releaseSignin?.(held.frame.requestId);
  }

  #publish(): void {
    this.#resealStale();
    for (const held of [...this.#held.values()]) {
      this.#judgeMail(held);
      this.#answerByItself(held);
    }
    this.#online = this.#chat.online;
    this.#snapshot = [...this.#held.values()].filter((held) => held.succeeded === undefined).map((held) => this.#cardOf(held));
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/** A request's phase as your Sylo said it, for one this device hasn't answered. */
/** Whether a login holds a username to fill (the answer to a `username` request needs no password). */
function holdsUsername(login: LoginView): boolean {
  return (login.username ?? "") !== "";
}

/** An origin's host and its port, where it has one: how the allowance prompt names the other port. */
function hostAndPort(origin: string): string {
  return origin.slice("https://".length);
}

function phaseOf(frame: SigninFrame): SigninPhase {
  if (frame.state !== "filling") {
    return frame.state;
  }
  return frame.mine === true ? "filling" : "elsewhere";
}
