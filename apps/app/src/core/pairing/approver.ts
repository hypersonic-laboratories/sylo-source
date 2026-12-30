// A phone signed in adding a new device to the account (backend API spec, rules 129 to 137; crypto objects spec, rules 105 to 114), in
// either role: showing a code the new phone types ("Add a device"), renewed with a new pairing while the person stays on it, or typing the
// code the new phone shows. Then the handshake and the new phone's offer, opened against this phone's chain: what is asking, in this
// phone's own words (its label, as its own word, and where the edge saw it), and the warning. The person approves with the presence key:
// the change statement adding the offered entry, signed under one check, then the head carrying it and the transfer sealed for it. The approval
// is sent with that head and a proof by the background key, which the backend takes for the head's statement (rule 136), so the person is asked
// once on every platform. This phone polls until the new phone claims it and stores the head adding
// it; it then takes that head and writes the new device's sealed record, its name and where it was seen. Saying no declines the pairing, as
// does a handshake or an offer the core refuses, so the new phone stops waiting.
//
// A web login goes the same way from a code the browser shows, which this phone types (crypto objects spec, rule 116; backend API spec, rule
// 135): the sheet says it's a browser and asks how long, "Shared computer" or "My computer". The grant naming the browser's session key and
// the approval's proof come first, under one check; then the grant's deposit (none while the Sylo lives on a computer), its Unlock Log entry, and
// the approval.
//
// What the person sees comes from `getSnapshot()`; the hooks in use-pairing.ts hand it to the screens.
import type { OpenedWebOffer, Pairing, PairingKind, TapeMap } from "@sylo/crypto";
import { PAIRING_CLAIM_MS, PAIRING_CODE_MS } from "@sylo/protocol/api/pairing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readCode, writeCode, writeLink } from "@sylo/protocol/pairing-code";
import type { PresenceCheck } from "../device/keyholder.ts";
import type { DevicesRoutes } from "../devices/backend.ts";
import { type RecordKind, recordId, writeRecord } from "../devices/records.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { type LineReader, lineForAct, type OnLine, type TakenLine } from "../people/own-line.ts";
import type { Answered, ApproverBackend, HeldPairing, Place, Proof, ProvenRequest } from "./backend.ts";
import type { ApprovedBrowser, ApprovedDevice, ApprovedHands, ApproverDevice, WebLength } from "./devices.ts";
import { type Change, Ended, POLL_MS, patched, Stopped, sleep } from "./flow.ts";
import { askingProblem, computerName, ended, type PairingEnd, PROMPTS, typedLine } from "./words.ts";

/**
 * idle · starting: making a pairing to show · showing: its code on screen, until the new phone types it · typing: waiting for the person to
 * type the new phone's code · finding: the typed code looked up and answered · waiting: for the new phone's offer · asking: the offer open,
 * the person to approve or not · approving: the checks and the approval being sent · adding: approved, the new phone to claim it · added ·
 * ended (`ended` says why).
 */
export type ApproveStep = "idle" | "starting" | "showing" | "typing" | "finding" | "waiting" | "asking" | "approving" | "adding" | "added" | "ended";

/** What is asking to join, as this phone opened it from the offer and the backend kept the edge's place token. */
export interface Asking {
  /** A new device, which will hold all the keys, or a browser, to read through your Sylo and hold none. */
  readonly kind: PairingKind;
  /** What the new device or the browser says it is: its own word, never this phone's. */
  readonly label: string;
  readonly place?: Place;
  /** The browser is the Chrome extension, which asks for a grant that holds no data and stays until the person ends it: the sheet says so instead of asking how long. */
  readonly hands?: true;
  /** The Chrome extension says it accepts a grant that lasts (crypto objects rule 264); without it the grant is the week an extension of an older version takes. */
  readonly lasting?: true;
  /**
   * A web entry's (crypto objects spec, rules 110 and 254): what the core checked of the passkey's join, once `open_offer` passed. The sheet says what
   * it will hold, and whether the passkey may sync, from this alone and never from the offer's other words.
   */
  readonly web?: OpenedWebOffer;
  /** The name the offer says is this Mac's own name, which the app's host read from the system: only then does the sheet put it in its question. */
  readonly onThisComputer?: true;
}

export interface ApproveSnapshot {
  readonly step: ApproveStep;
  readonly role?: "show" | "type";
  /** The code shown, `K7MPQ-9WX4J`, while showing. */
  readonly code?: string;
  /** The pairing link a QR holds, where this build has a link host. */
  readonly link?: string;
  /** When the code shown stops working; a new one replaces it then. */
  readonly expires?: number;
  readonly typed: string;
  readonly typedProblem?: string;
  /** What is asking, from the offer opened: shown from `asking` on. */
  readonly asking?: Asking;
  /** How long a web login lasts, while a browser asks: "My computer" until the person picks "Shared computer" (`choose`). */
  readonly length?: WebLength;
  /** Whether this deployment lets the person approve a browser as a guest's (Code only): the choice is drawn only then. */
  readonly guests?: true;
  /** What the browser gets: `full` until the person picks `guest`, which marks its login at the person's Sylo before it is released. */
  readonly access?: "full" | "guest";
  /** The name the person typed for the computer a web login is for ("Which computer is this?"), as typed; empty means the browser's own name stands. */
  readonly computer?: string;
  /**
   * Whether the browser asking to sign in for the person gets their chats too (the chats spec, rule 55, item 1; backend API spec, rule 152): the sheet's one
   * line, on until the person turns it off (`chooseTalk`). Absent where the line isn't offered: a build without chats, or a device that can't wrap them.
   */
  readonly talk?: boolean;
  /** Why the last approval didn't go, with the sheet still up: the check dismissed, none set up, keys still moving. */
  readonly problem?: string;
  readonly ended?: PairingEnd;
  /** A code the extension handed over was no longer there to answer (stale, used or withdrawn): nothing is shown for it, and the screen it opened may go. */
  readonly gone?: true;
  /**
   * The id (base64url) of the device this approval added, once `added`: the one the change statement this device signed names, which the
   * offer opened under the code the person typed or scanned brought. Held only while the snapshot is; a new pairing clears it.
   */
  readonly added?: string;
}

/** Whether what asks is the Chrome extension: a browser offer with the hands flag. The one thing a code the extension handed over may approve. */
export function isChromeOffer(asking: Pick<Asking, "kind" | "hands">): boolean {
  return asking.kind === "browser" && asking.hands === true;
}

export interface ApproveCoreInput {
  /** This phone as the session's account's device; undefined where it isn't one or the crypto core can't run. */
  readonly device: () => Promise<ApproverDevice | undefined>;
  readonly backend: ApproverBackend;
  /** The build's link host, for the QR's link, read as each code is shown; none shows the code alone. */
  readonly linkHost?: () => string | undefined;
  /**
   * Told each time the account's devices or web logins changed under this approval, with the new device's or login's id (base64url), so the
   * list shows it at once, not at its next read, and needs no notice for what the person did here.
   */
  readonly changed?: (id: string) => void;
  /** The routes that put a web entry's scope wraps (backend API spec, rule 149), at the latest sources; none where this build can't. */
  readonly wrapRoutes?: () => DevicesRoutes | undefined;
  /**
   * Posts a talk wrap of every talk record of the account for the web device `browser` (crypto objects spec, rule 389), at the latest sources; none where this
   * build has no chats. What the sheet's chats line gives, before the pairing counts done.
   */
  readonly talkWraps?: () =>
    | ((browser: Uint8Array) => Promise<{ readonly ok: true; readonly count: number } | { readonly ok: false; readonly code: string }>)
    | undefined;
  /**
   * Takes the account's served line, checked against `device`'s own chain, just before an approval is signed (crypto objects spec, rule
   * 357), where the build reads one (`RELEASE.peers`). Left out, or answering undefined, an approval is made as it always was.
   */
  readonly takeLine?: (device: LineReader) => Promise<TakenLine> | undefined;
  /** Dev's guest marking: whether the deployment takes a mark, and the mark of a grant's id (base64url) with its label; false when the Sylo did not take it. */
  readonly guests?: { readonly available: () => Promise<boolean>; readonly mark: (grant: string, label: string) => Promise<boolean> };
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
}

/** What an approval's head and statement, not stored, came to: another head in its place, the backend's refusal, or no answer. */
function onLineOutcome(posted: "stored" | "conflict" | "network" | { readonly refused: string }): string {
  if (posted === "conflict") {
    return "head_conflict";
  }
  return typeof posted === "object" ? posted.refused : "network";
}

/** Why a code the extension handed over can end with nothing to answer: it was never there, was used, or went out of date. */
const GONE: ReadonlySet<string> = new Set(["not_found", "pairing_not_found", "expired", "withdrawn", "pairing_taken"]);

/** The name a guest's sessions carry on the person's computers: "Guest: <first line>". */
const GUEST_LABEL = "Guest";

const IDLE: ApproveSnapshot = Object.freeze({ step: "idle", typed: "" });
/** How long the head the new phone stores as it claims may take to show in the chain the backend serves. */
const HEAD_WAIT_MS = 15_000;
/** How long the new web device may take to register after it stores its head, before its wraps are only noted as owed. */
const WRAP_WAIT_MS = 10_000;
/** The most web devices an account has (crypto objects spec, rule 246). */
const MAX_WEB_DEVICES = 4;

/** Why an offer didn't open: a fifth web entry is `invalid_object` before the person is asked (rule 254), which the sheet says as one must go first; nothing is signed. */
function openFailure(device: ApproverDevice, code: string): string {
  return code === "invalid_object" && device.webEntries() >= MAX_WEB_DEVICES ? "web_limit" : code;
}
/** The longest Approve may take, the person's check included, before it says so and offers to start again, never a spinner without end. */
export const APPROVE_STALL_MS = 120_000;
/** The web login a sheet starts on, until the person picks the other: their own computer is what most logins are. */
const DEFAULT_LENGTH: WebLength = "mine";
/** The most characters the name field takes while typing: the name itself is cut to 64 code points when it is signed. */
const COMPUTER_NAME_MAX = 64;

/** The name typed for a computer: one line, trimmed, or undefined when nothing is left of it. */
export function typedComputerName(text: string | undefined): string | undefined {
  const name = [
    ...(text ?? "")
      .replaceAll(/\p{Cc}+/gu, " ")
      .replaceAll(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, COMPUTER_NAME_MAX)
    .join("")
    .trim();
  return name === "" ? undefined : name;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** The pairing in hand: its handshake in the core, its id at the backend, and what joins. */
interface Held {
  readonly pairing: Pairing;
  readonly id: Uint8Array;
  readonly kind: PairingKind;
  /** The offered entry, once a device's offer is open. */
  entry?: TapeMap;
  /** The browser's session key, once a browser's offer is open. */
  browser?: Uint8Array;
  /** The offered entry is a web entry, with what its join asked for. */
  web?: OpenedWebOffer;
  /** The browser's offer says it is the Chrome extension. */
  hands?: boolean;
  /** The extension's offer says it accepts a grant that lasts (rule 264). */
  lasting?: boolean;
  /**
   * What the first check signed, kept for a retry after the second was dismissed: the core seals one transfer for each pairing, so the
   * retry asks only the second check again.
   */
  signed?: Extract<ApprovedDevice | ApprovedBrowser | ApprovedHands, { readonly ok: true }>;
  /**
   * The first write after signing is out (a web login's deposit, a Chrome's Unlock Log entry, a device's approval): from here the backend may already hold
   * the approval and the new device may have claimed, so nothing may decline the pairing or say nothing was added.
   */
  sending?: boolean;
}

export class ApproveCore {
  readonly #input: ApproveCoreInput;
  readonly #now: () => number;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #listeners = new Set<() => void>();
  #snapshot: ApproveSnapshot = IDLE;
  #run = 0;
  /** Which Approve is the latest: an older one's stall timer stops when it sees it is not. */
  #approving = 0;
  #held: Held | undefined;
  #device: ApproverDevice | undefined;
  /** What the latest pairing joins, which says how its end is put. */
  #kind: PairingKind = "device";
  /** The code came from the extension on this Mac: only a Chrome's offer is approved, and any other is declined at once. */
  #onlyChrome: boolean = false;
  #thisComputer: string | undefined;

  constructor(input: ApproveCoreInput) {
    this.#input = input;
    this.#now = input.now ?? Date.now;
    this.#wait = input.wait ?? sleep;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): ApproveSnapshot => this.#snapshot;

  /** Shows a code for the new phone to type, a new one each time the last stops working. */
  show(): void {
    this.#onlyChrome = false;
    this.#thisComputer = undefined;
    const run = this.#restart({ step: "starting", role: "show", typed: "" });
    void this.#guard(run, () => this.#show(run));
  }

  /** Waits for the person to type the new phone's code. */
  type(): void {
    this.#onlyChrome = false;
    this.#thisComputer = undefined;
    this.#restart({ step: "typing", role: "type", typed: "" });
  }

  /**
   * From now until this core types or shows again: an offer that is not the Chrome extension's (a browser offer with the hands flag) is declined
   * at once, and ends with `not_chrome`. Said for a code the extension handed to the app by itself, which is approved only as a Chrome's.
   */
  requireChrome(computer?: string): void {
    this.#onlyChrome = true;
    this.#thisComputer = computer;
  }

  /** A code typed before the page has started the typing wait (or after a dispose) is taken, not dropped: the person may type at any time. */
  #typeIfIdle(): void {
    if (this.#snapshot.step === "idle") {
      this.type();
    }
  }

  /** What the person typed so far: read once 10 symbols are in. */
  setTyped(text: string): void {
    this.#typeIfIdle();
    if (this.#snapshot.step !== "typing") {
      return;
    }
    const isWhole = text.replaceAll(/[\s-]/g, "").length >= 10;
    const read = isWhole ? readCode(text) : undefined;
    this.#set({ typed: text, typedProblem: read !== undefined && !read.ok ? typedLine(read.code) : undefined });
  }

  /** The person is done typing: the code is read, found and answered. */
  submit(): void {
    this.#typeIfIdle();
    if (this.#snapshot.step !== "typing") {
      return;
    }
    const read = readCode(this.#snapshot.typed);
    if (!read.ok) {
      this.#set({ typedProblem: typedLine(read.code) });
      return;
    }
    const run = this.#restart({ step: "finding", role: "type", typed: this.#snapshot.typed });
    void this.#guard(run, () => this.#typed(run, read.lookup, read.secret));
  }

  /** Asks the deployment whether it takes a guest mark; the choice appears only where it does. */
  async #offerGuests(run: number): Promise<void> {
    const guests = this.#input.guests;
    if (guests === undefined || !(await guests.available().catch(() => false)) || run !== this.#run || this.#snapshot.step !== "asking") {
      return;
    }
    this.#set({ guests: true });
  }

  /** The person approves what is asking: the presence checks, then the head and the approval, or a web login's grant and its approval. */
  approve(): void {
    const held = this.#held;
    if (this.#snapshot.step !== "asking" || held === undefined) {
      return;
    }
    const run = this.#run;
    const { entry, browser } = held;
    if (entry !== undefined) {
      this.#set({ step: "approving", problem: undefined });
      void this.#guard(run, () => this.#approve(run, held, entry));
      void this.#stalled(run, held);
    } else if (browser !== undefined) {
      const length = this.#snapshot.length ?? DEFAULT_LENGTH;
      const guest = this.#snapshot.guests === true && this.#snapshot.access === "guest";
      this.#set({ step: "approving", problem: undefined });
      void this.#guard(run, () => this.#approveBrowser(run, held, browser, length, guest));
      void this.#stalled(run, held);
    }
  }

  /**
   * Ends an Approve that has not finished signing in `APPROVE_STALL_MS`: late answers are dropped, the request is declined, and the sheet says it
   * didn't finish. It stops once the first write after signing starts (`held.sending`); every request from there is bounded by its own timeout.
   */
  async #stalled(run: number, held: Held): Promise<void> {
    this.#approving += 1;
    const mine = this.#approving;
    const until = this.#now() + APPROVE_STALL_MS;
    while (this.#now() < until) {
      await this.#wait(POLL_MS);
      if (run !== this.#run || mine !== this.#approving || this.#snapshot.step !== "approving" || held.sending === true) {
        return;
      }
    }
    this.#run += 1;
    const stalled = this.#run;
    await this.#declined(held);
    this.#end(stalled, "stalled");
  }

  /** How long the web login asking lasts, picked on the sheet before approving; fixed once its grant is signed. */
  choose(length: WebLength): void {
    if (
      this.#snapshot.step === "asking" &&
      this.#snapshot.asking?.kind === "browser" &&
      this.#snapshot.asking.hands !== true &&
      this.#held?.signed === undefined
    ) {
      this.#set({ length });
    }
  }

  /** Whether the browser gets everything or only Code, picked on the sheet where the deployment offers guests; fixed once its grant is signed. */
  chooseAccess(access: "full" | "guest"): void {
    if (this.#snapshot.step === "asking" && this.#snapshot.guests === true && this.#snapshot.asking?.kind === "browser" && this.#held?.signed === undefined) {
      this.#set({ access });
    }
  }

  /** The name for the computer a web login is for, typed on the sheet before approving; fixed once its grant is signed. */
  nameComputer(text: string): void {
    if (
      this.#snapshot.step === "asking" &&
      this.#snapshot.asking?.kind === "browser" &&
      this.#snapshot.asking.hands !== true &&
      this.#held?.signed === undefined
    ) {
      this.#set({ computer: [...text].slice(0, COMPUTER_NAME_MAX).join("") });
    }
  }

  /** The person says no: the pairing is declined, so the new phone stops waiting. */
  decline(): void {
    const held = this.#held;
    if (this.#snapshot.step !== "asking" || held === undefined) {
      return;
    }
    const run = this.#run;
    void this.#declined(held).then(() => this.#end(run, "declined"));
  }

  /** Starts again in the same role, after a pairing ended. */
  retry(): void {
    if (this.#snapshot.role === "type") {
      this.type();
    } else {
      this.show();
    }
  }

  /**
   * Back to the first page (Add a device's Back from a code on show or the field): what is under way stops and the core is idle again, ready
   * to show or type anew. Only before anything asked: once a device is waiting or asking, the person answers it (Decline), so this does nothing.
   */
  stop(): void {
    const step = this.#snapshot.step;
    if (step !== "starting" && step !== "showing" && step !== "typing" && step !== "ended") {
      return;
    }
    this.#onlyChrome = false;
    this.#thisComputer = undefined;
    this.#restart(IDLE);
  }

  /** The screen left: what is under way stops, and a pairing waiting on the person is declined. */
  dispose(): void {
    const held = this.#held;
    const isOpen = held !== undefined && (this.#snapshot.step === "asking" || this.#snapshot.step === "waiting");
    this.#run += 1;
    this.#listeners.clear();
    if (isOpen) {
      void this.#declined(held).then(() => this.#forget());
    } else {
      this.#forget();
    }
  }

  async #show(run: number): Promise<void> {
    const device = await this.#approver(run);
    for (;;) {
      const exp = this.#now() + PAIRING_CODE_MS;
      const made = device.create("device", exp);
      const held: Held = { pairing: made.pairing, id: made.id, kind: "device" };
      this.#hold(held);
      const posted = await this.#input.backend.post({ id: made.id, kind: "device", exp, share: made.share }, this.#background(device));
      this.#live(run);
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
      const offered = await this.#offered(run, held, exp);
      if (offered === "renew") {
        continue;
      }
      if (offered.share === undefined) {
        throw new Ended("unexpected");
      }
      const finished = held.pairing.finish({ peer: offered.share, now: this.#now() });
      if (!finished.ok) {
        return this.#refused(run, held, finished.code);
      }
      return this.#open(run, device, held, offered);
    }
  }

  async #typed(run: number, lookup: string, secret: string): Promise<void> {
    const { backend } = this.#input;
    const found = await backend.find(lookup);
    this.#live(run);
    if (!found.ok) {
      throw new Ended(found.code === "pairing_not_found" ? "not_found" : found.code);
    }
    this.#kind = found.value.kind;
    const device = await this.#approver(run);
    let joined: { readonly pairing: Pairing; readonly share: Uint8Array };
    try {
      joined = device.join({ kind: found.value.kind, initiator: found.value.initiator, exp: found.value.exp, pairing: found.value.id, secret });
    } catch (error) {
      throw new Ended("invalid_share", { cause: error });
    }
    const held: Held = { pairing: joined.pairing, id: found.value.id, kind: found.value.kind };
    this.#hold(held);
    const finished = held.pairing.finish({ peer: found.value.share, now: this.#now() });
    if (!finished.ok) {
      throw new Ended(finished.code);
    }
    const answered = await backend.answer(held.id, joined.share, this.#background(device));
    this.#live(run);
    if (!answered.ok) {
      throw new Ended(answered.code);
    }
    this.#set({ step: "waiting" });
    const offered = await this.#offered(run, held, undefined);
    if (offered === "renew") {
      throw new Ended("expired");
    }
    return this.#open(run, device, held, offered);
  }

  /**
   * Polls this pairing until the new phone's offer is in. A pairing this phone shows renews (`renew`) once its code stops working with no
   * one on it; one this phone answered waits until the backend lets it go.
   */
  async #offered(run: number, held: Held, exp: number | undefined): Promise<HeldPairing | "renew"> {
    for (;;) {
      await this.#wait(POLL_MS);
      this.#live(run);
      const isRenewable = exp !== undefined && this.#now() >= exp;
      const next = nextOnOffer(await this.#input.backend.get(held.id), isRenewable);
      this.#live(run);
      if (next instanceof Ended) {
        throw next;
      }
      if (next !== "wait") {
        return next;
      }
    }
  }

  /** Whether `label` is this Mac's own name, as the host that took the code read it from the system (never a blank one). */
  #isThisComputer(label: string): boolean {
    const mine = this.#thisComputer === undefined ? undefined : computerName(this.#thisComputer);
    return this.#onlyChrome && mine !== undefined && computerName(label) === mine;
  }

  /** What the sheet asks about a browser: its label, the computer's own name when the host read it, and for the extension what it asked for (rules 109 and 264). */
  #browserAsking(
    opened: { readonly label: string; readonly hands: boolean; readonly lasting: boolean },
    place: Pick<Asking, "place"> | Record<string, never>,
  ): Asking {
    const hands = opened.hands ? { hands: true as const, ...(opened.lasting ? { lasting: true as const } : {}) } : {};
    // On the route the app's host took the code by, the name is this Mac's own when it is the one the host read from the system.
    const here = this.#isThisComputer(opened.label) ? { onThisComputer: true as const } : {};
    return { kind: "browser", label: opened.label, ...place, ...hands, ...here };
  }

  /** Opens the offer against this phone's chain (rule 110); refused, the pairing is declined so the new phone or the browser stops waiting. */
  async #open(run: number, device: ApproverDevice, held: Held, offered: HeldPairing): Promise<void> {
    const opened = device.openOffer(held.pairing, offered.offer ?? new Uint8Array());
    if (!opened.ok) {
      return this.#refused(run, held, openFailure(device, opened.code));
    }
    const place = offered.place === undefined ? {} : { place: offered.place };
    if (this.#onlyChrome && !(held.kind === "browser" && opened.browser !== null && opened.hands)) {
      return this.#refused(run, held, "not_chrome");
    }
    // An extension whose offer doesn't carry `background` (older than 0.1.2) refuses a grant a background key signed and the phone asks for no fingerprint
    // instead, so its offer, which doesn't say it accepts one (crypto objects rule 112), gets "Update Sylo in Chrome to connect": nothing is signed, and the pairing is declined.
    if (held.kind === "browser" && opened.browser !== null && opened.hands && !opened.background) {
      return this.#refused(run, held, "update_chrome");
    }
    if (held.kind === "browser" && opened.browser !== null) {
      held.browser = opened.browser;
      held.hands = opened.hands;
      held.lasting = opened.hands && opened.lasting;
      this.#set({ step: "asking", asking: this.#browserAsking(opened, place), length: DEFAULT_LENGTH, computer: undefined, guests: undefined, access: "full" });
      if (!opened.hands) {
        void this.#offerGuests(run);
      }
      return;
    }
    if (held.kind !== "device" || opened.device === null) {
      return this.#refused(run, held, "wrong_kind");
    }
    this.#askDevice(held, opened.device, opened, place);
  }

  /** A device's offer, opened: its entry is held for the approval, and a web entry's checked join with it, which the sheet is worded from. */
  #askDevice(
    held: Held,
    entry: TapeMap,
    opened: { readonly label: string; readonly web: OpenedWebOffer | null },
    place: Pick<Asking, "place"> | Record<string, never>,
  ): void {
    held.entry = entry;
    if (opened.web !== null) {
      held.web = opened.web;
    }
    // the chats line, on by default, only where this build has chats and this device wraps them; a browser paired otherwise has none
    const offersTalk = opened.web !== null && this.#device?.wrapsTalk === true && this.#input.talkWraps?.() !== undefined;
    this.#set({
      step: "asking",
      asking: { kind: "device", label: opened.label, ...place, ...(opened.web === null ? {} : { web: opened.web }) },
      talk: offersTalk ? true : undefined,
    });
  }

  /** Whether the browser asking gets the person's chats too, set on the sheet before approving; fixed once its head is signed. */
  chooseTalk(on: boolean): void {
    if (this.#snapshot.step === "asking" && this.#snapshot.talk !== undefined && this.#held?.signed === undefined) {
      this.#set({ talk: on });
    }
  }

  /**
   * The approval: the statement and its head, signed with the presence key under one check, then the approval sent with the head and a proof
   * by the background key (backend API spec, rule 136), so the person is asked once on every platform. The new phone stores the head as it
   * claims (rule 133), so a pairing never claimed adds no device; this phone takes the head once the backend serves it, and writes the new
   * device's sealed record (rule 138). A check dismissed sends nothing and leaves the sheet up; once signed, a retry asks for nothing.
   */
  async #approve(run: number, held: Held, entry: TapeMap): Promise<void> {
    const device = await this.#approver(run);
    await this.#stillThere(run, held);
    const signed = held.signed !== undefined && "head" in held.signed ? held.signed : undefined;
    // a computer whose days ran out is dropped first, in a head of its own, or this approval's head would be refused (crypto objects spec, rule 251)
    const dropped = signed !== undefined || (await this.#lapsedDropped(device));
    this.#live(run);
    if (!dropped) {
      return this.#notApproved(run, "lapsed");
    }
    const approved = signed ?? (await this.#signed(run, device, held, entry));
    this.#live(run);
    if (!approved.ok) {
      return this.#notApproved(run, approved.code);
    }
    held.signed = approved;
    // a web join says so (backend API spec, rule 136): the backend holds its session to the web allow-list from the claim, and refuses a web head without it
    const body = { transfer: approved.transfer, device: approved.device, head: approved.head, ...(held.web === undefined ? {} : { web: true as const }) };
    const { backend } = this.#input;
    held.sending = true;
    const sent = await backend.approve(held.id, body, this.#background(device));
    this.#live(run);
    if (!sent.ok) {
      return this.#notTaken(run, held, sent.code);
    }
    if (approved.line !== undefined) {
      // The head changes the trusted set of an account that has a line: this phone, which signed its statement, sends the two in one
      // request (rule 357), and the new device finds the head stored when it claims. Nothing else can store this head.
      const stored = await this.#storedOnLine(run, approved.head, approved.line);
      // Before the pairing is declined the chain is read once more: a head that is there after all is stored, and the pairing goes on.
      if (stored !== "stored" && !(await this.#inChain(run, approved.head))) {
        // Not stored: refused, another head in its place, or no answer twice with the chain not holding it. The pairing is declined,
        // so the new device hears it at once and no device is added. The person starts again, with a new check.
        return this.#refused(run, held, stored);
      }
    }
    this.#set({ step: "adding" });
    await this.#claimed(run, held);
    await this.#headStored(run, device, approved.head);
    await this.#named(device, "device", approved.device, undefined, held.web);
    if (held.web !== undefined) {
      await this.#wrapped(run, device, approved.head, approved.device);
      await this.#talkWrapped(run, approved.device);
    }
    this.#changed(approved.device);
    appLog.record("pairing.done", { side: "approver", role: this.#snapshot.role });
    this.#forget();
    this.#set({ step: "added", added: encodeBase64url(approved.device) });
  }

  /**
   * A web login's approval: the grant, signed with the background key so the person is asked for nothing, then the grant's deposit, which the backend
   * takes the approval only with, its Unlock Log entry, and the approval with a background key's proof. While the Sylo lives on a computer there is no
   * deposit, and the backend takes the approval without one (backend API spec, rules 136 and 163).
   */
  async #approveBrowser(run: number, held: Held, browser: Uint8Array, length: WebLength, guest: boolean): Promise<void> {
    if (held.hands === true) {
      return this.#approveHands(run, held, browser);
    }
    const device = await this.#approver(run);
    await this.#stillThere(run, held);
    const signed = held.signed !== undefined && "deposit" in held.signed ? held.signed : undefined;
    // Signed with the background key, so the person is asked for nothing: they scanned or tapped to connect this browser (crypto objects rule 32).
    const approved = signed ?? (await device.approveBrowser(held.pairing, browser, length));
    this.#live(run);
    if (!approved.ok) {
      return this.#notApproved(run, approved.code);
    }
    held.signed = approved;
    const body = { transfer: approved.transfer, grant: approved.grant };
    const { backend } = this.#input;
    held.sending = true;
    // The Sylo is told this grant is a guest's before anything releases it, so the browser's first connection is already a guest's and never a full login.
    if (guest && this.#input.guests !== undefined && !(await this.#input.guests.mark(encodeBase64url(approved.id), GUEST_LABEL).catch(() => false))) {
      this.#live(run);
      return this.#refused(run, held, "guest_mark");
    }
    this.#live(run);
    if (approved.deposit !== undefined) {
      const deposited = await backend.deposit(approved.grant, approved.deposit, this.#background(device));
      this.#live(run);
      // A Sylo that moved to a computer since this phone last read its chain takes no deposit, and the approval needs none there.
      if (!deposited.ok && deposited.code !== "home_account") {
        return this.#refused(run, held, deposited.code);
      }
    }
    await device.logIntent(approved.grant).catch(() => undefined);
    this.#live(run);
    const sent = await backend.approve(held.id, body, this.#background(device));
    this.#live(run);
    if (!sent.ok) {
      throw new Ended(sent.code);
    }
    this.#set({ step: "adding" });
    // The backend lists the login from its approval on (rule 136), so its name and place are written now, not once the browser claims it.
    const typed = typedComputerName(this.#snapshot.computer);
    await this.#named(device, "login", approved.id, typed, undefined, typed !== undefined);
    this.#changed(approved.id);
    this.#live(run);
    await this.#claimed(run, held);
    this.#changed(approved.id);
    appLog.record("pairing.done", { side: "approver", role: this.#snapshot.role, kind: "browser" });
    this.#forget();
    this.#set({ step: "added" });
  }

  /**
   * The Chrome extension's approval: the grant (kind `hands`, no data scopes, the name the extension gave its computer, lasting), signed with the
   * background key so the person is asked for nothing, then the approval with a background key's proof. Nothing is deposited, because the grant
   * opens nothing, and the grant is still entered in the Unlock Log.
   */
  async #approveHands(run: number, held: Held, browser: Uint8Array): Promise<void> {
    // The grant carries the computer's name as the offer said it and the sheet showed it ("Let Chrome on Bison use your Sylo?"), cleaned to one line. The person
    // renames it afterwards, in Devices; the grant itself is never written again.
    const label = computerName(this.#snapshot.asking?.label ?? "") ?? "this computer";
    const device = await this.#approver(run);
    await this.#stillThere(run, held);
    const signed = held.signed !== undefined && "grant" in held.signed && !("deposit" in held.signed) ? held.signed : undefined;
    // Signed with the background key, so the person is asked for nothing: they scanned or tapped to connect this Chrome (crypto objects rule 32).
    const approved = signed ?? (await device.approveHands(held.pairing, browser, label, held.lasting === true));
    this.#live(run);
    if (!approved.ok) {
      return this.#notApproved(run, approved.code);
    }
    held.signed = approved;
    const body = { transfer: approved.transfer, grant: approved.grant };
    held.sending = true;
    await device.logIntent(approved.grant).catch(() => undefined);
    this.#live(run);
    const sent = await this.#input.backend.approve(held.id, body, this.#background(device));
    this.#live(run);
    if (!sent.ok) {
      throw new Ended(sent.code);
    }
    this.#set({ step: "adding" });
    await this.#named(device, "login", approved.id, label);
    this.#live(run);
    await this.#claimed(run, held);
    appLog.record("pairing.done", { side: "approver", role: this.#snapshot.role, kind: "browser", hands: true });
    this.#forget();
    this.#set({ step: "added" });
  }

  /**
   * The approval's statement and head, signed under one check. On an account that has a line, an approval that changes the trusted set
   * is made with its `set` statement: the served line is read and checked before the person is asked for anything. One that isn't
   * read, or isn't taken, stops only an approval that would need a statement; any other is made as it always was.
   */
  async #signed(run: number, device: ApproverDevice, held: Held, entry: TapeMap): Promise<ApprovedDevice> {
    const line = await this.#line(device);
    this.#live(run);
    const prompt = held.web === undefined ? PROMPTS.statement : PROMPTS.webStatement;
    return this.#underOneCheck(device, prompt, (check) =>
      held.web === undefined ? device.approveDevice(held.pairing, entry, check, line) : device.approveWebDevice(held.pairing, entry, check, line),
    );
  }

  /**
   * The account's served line for an approval, taken and checked; undefined where this build reads none. A line that wasn't taken is
   * given as its stand-in, which carries why (`OnLine.untaken`).
   */
  async #line(device: ApproverDevice): Promise<OnLine | undefined> {
    const take = this.#input.takeLine;
    const { account, checkLine } = device;
    if (take === undefined || account === undefined || checkLine === undefined) {
      return undefined;
    }
    const asked = take({ account: () => account(), checkLine: (statements) => checkLine(statements) });
    if (asked === undefined) {
      return undefined;
    }
    // A line that wasn't taken stops only an approval that would move it: the device is given why, and decides.
    const taken = await asked.catch(() => undefined);
    return lineForAct(taken) ?? { statements: [], here: false, untaken: "network" };
  }

  /** Whether the chain the backend serves holds `head`; false when it couldn't be read. */
  async #inChain(run: number, head: Uint8Array): Promise<boolean> {
    const chain = await this.#input.backend.chain();
    this.#live(run);
    return chain.ok && chain.value.some((each) => sameBytes(each, head));
  }

  /**
   * Stores an approval's head with its `set` statement: `stored` once the backend holds it, by its answer or, when that was lost, by the
   * chain it serves. With no answer and the head not in the chain, the same bytes are sent once more. Otherwise the code: `network`
   * when it still couldn't be reached, `head_conflict` when another head took its place, or what the backend refused the two with.
   */
  async #storedOnLine(run: number, head: Uint8Array, line: Uint8Array): Promise<string> {
    const { backend } = this.#input;
    let outcome = "network";
    for (let attempt = 0; attempt < 2 && outcome === "network"; attempt += 1) {
      const posted = (await backend.postHeadOnLine?.(head, line)) ?? "network";
      this.#live(run);
      const chain = posted === "stored" ? undefined : await backend.chain();
      this.#live(run);
      outcome = posted === "stored" || (chain?.ok === true && chain.value.some((each) => sameBytes(each, head))) ? "stored" : onLineOutcome(posted);
    }
    return outcome;
  }

  /** Before anything is signed or deposited: the request must still be there, so a lapsed one never asks for a fingerprint. An unreachable backend goes on. */
  async #stillThere(run: number, held: Held): Promise<void> {
    const got = await this.#input.backend.get(held.id);
    this.#live(run);
    const gone = lapsed(got);
    if (gone !== undefined) {
      throw new Ended(gone);
    }
  }

  /**
   * The approval's one presence signature, made by `sign` under a check of the person, which shows `prompt` and ends once `sign` is done, before
   * anything is sent. What it signed is kept (`held.signed`), so a retry after a failed send asks for nothing.
   */
  async #underOneCheck<T>(device: ApproverDevice, prompt: string, sign: (check: PresenceCheck) => Promise<T>): Promise<T> {
    const check = device.check(prompt);
    try {
      return await sign(check);
    } finally {
      check.end();
    }
  }

  /** Polls until the new phone claimed what it was given; `claim_lapsed` once the backend let the pairing go first. */
  async #claimed(run: number, held: Held): Promise<void> {
    const until = this.#now() + PAIRING_CLAIM_MS;
    for (;;) {
      await this.#wait(POLL_MS);
      this.#live(run);
      const got = await this.#input.backend.get(held.id);
      this.#live(run);
      if (got.ok && got.value.state === "claimed") {
        return;
      }
      if ((!got.ok && got.code === "pairing_not_found") || this.#now() >= until) {
        throw new Ended("claim_lapsed");
      }
    }
  }

  /** Waits until the backend serves the head the new phone stored as it claimed, and takes it; `claim_lapsed` if it never comes. */
  async #headStored(run: number, device: ApproverDevice, head: Uint8Array): Promise<void> {
    const until = this.#now() + HEAD_WAIT_MS;
    for (;;) {
      const chain = await this.#input.backend.chain();
      this.#live(run);
      if (chain.ok && chain.value.some((each) => sameBytes(each, head))) {
        await device.adoptChain(chain.value);
        return;
      }
      if (this.#now() >= until) {
        throw new Ended("claim_lapsed");
      }
      await this.#wait(POLL_MS);
      this.#live(run);
    }
  }

  /**
   * The wraps a new web entry's head owes it (crypto objects rule 256), put once the entry is registered, which the new browser does right after it stores the head: without
   * them its first opening of the vault finds none until this phone's next device list look. One that doesn't go never undoes the approval and stays owed to that look.
   */
  async #wrapped(run: number, device: ApproverDevice, head: Uint8Array, id: Uint8Array): Promise<void> {
    const routes = this.#input.wrapRoutes?.();
    if (routes === undefined || device.owePaysWraps === undefined) {
      return;
    }
    try {
      const until = this.#now() + WRAP_WAIT_MS;
      for (;;) {
        const listed = await routes.devices();
        this.#live(run);
        const registered = listed.ok && listed.value.devices.some((each) => each.platform === "web" && sameBytes(each.device, id));
        if (registered || this.#now() >= until) {
          await device.owePaysWraps(head, routes);
          return;
        }
        await this.#wait(POLL_MS);
        this.#live(run);
      }
    } catch (error) {
      if (error instanceof Stopped || error instanceof Ended) {
        throw error;
      }
    }
  }

  /**
   * The talk wraps a browser given chats is owed at its pairing (crypto objects spec, rule 389): one of each talk record of the account, posted after its record
   * says `talk` and it registered. One that doesn't go never undoes the approval: the phone's next look at the talk keys wraps every record for a browser it
   * has no note of wrapping for.
   */
  async #talkWrapped(run: number, browser: Uint8Array): Promise<void> {
    const post = this.#snapshot.talk === true ? this.#input.talkWraps?.() : undefined;
    if (post === undefined) {
      return;
    }
    const posted = await post(browser).catch(() => ({ ok: false as const, code: "threw" }));
    this.#live(run);
    // content-free: how many went, or the code; none or fewer than the account's records are made up by the phone's next look, which wraps every record for a
    // browser it has no note of wrapping for (core/people/talk-wraps.ts)
    appLog.record("pairing.done", { side: "approver", ...(posted.ok ? { talk: "wrapped", count: posted.count } : { talk: "owed", code: posted.code }) });
  }

  /**
   * The sealed record of the new device, or of the web login by its grant's id (backend API spec, rule 138): the label its offer gave, as its
   * own word, and where the edge saw it, for every device's list. One that doesn't go never undoes the approval, and is kept to be written
   * again at the device list's next look (pending-records.ts).
   */
  async #named(device: ApproverDevice, kind: RecordKind, id: Uint8Array, confirmed?: string, web?: OpenedWebOffer, own = false): Promise<void> {
    const asking = this.#snapshot.asking;
    if (asking === undefined) {
      return;
    }
    // The Chrome extension's list entry carries the name the person confirmed (the grant's own), never the extension's word unseen.
    // A web device's record also says whether its passkey may sync (the join proof's BE flag) and the scopes of the join as this device verified
    // them: which scopes a full device puts wraps for, and what Devices says it holds (backend API spec, rule 152)
    const names = {
      label: confirmed ?? asking.label,
      // a name the person typed for the computer is theirs: no computer's name the browser says replaces it (rule 1103)
      ...(own ? { own: true as const } : {}),
      ...(asking.place === undefined ? {} : { place: asking.place }),
      ...(web === undefined ? {} : { synced: web.be, scopes: [...web.scopes] }),
      // whether the person left the sheet's chats line on (backend API spec, rule 152): a record without it says no
      ...(web === undefined || this.#snapshot.talk === undefined ? {} : { talk: this.#snapshot.talk }),
    };
    const written = await writeRecord(device.listing(), this.#input.backend, { kind, id: recordId(id), version: 0 }, names).catch(() => undefined);
    // A web device's record is the only copy of its scopes, and a computer that hosts the Sylo may be away as a device is added: either way the
    // name would be lost, as no other device writes it
    if (written?.ok !== true) {
      await device.keepRecord({ kind, id: recordId(id), names }).catch(() => undefined);
    }
  }

  /** Tells the device list a device or login is on the account now; what it does with that never undoes an approval. */
  #changed(id: Uint8Array): void {
    try {
      this.#input.changed?.(recordId(id));
    } catch {
      // the list reads again at its next look
    }
  }

  #notApproved(run: number, code: string): void {
    if (run !== this.#run) {
      return;
    }
    // A presence check that signed nothing leaves the sheet up, so the person can try again.
    const problem = askingProblem(code);
    if (problem !== undefined) {
      this.#set({ step: "asking", problem });
      return;
    }
    const held = this.#held;
    if (held !== undefined) {
      void this.#refused(run, held, code);
    }
  }

  /**
   * An approval the backend did not take. A head it found too old or already used is not tried again: the core seals one transfer for each
   * pairing, so a new head could not be sent for this one. The pairing is declined and forgotten, with the head it signed, so the new phone hears it at once and
   * the person starts again, rather than a tap that asks for the fingerprint and then fails.
   */
  async #notTaken(run: number, held: Held, code: string): Promise<void> {
    if (code === "stale_statement" || code === "head_used") {
      return this.#refused(run, held, code);
    }
    throw new Ended(code);
  }

  /** Whether the web entries that lapsed are dropped, or none had (the head they go in is this device's, signed with the identity key and no check). */
  async #lapsedDropped(device: ApproverDevice): Promise<boolean> {
    const { backend } = this.#input;
    const dropped = await device.listing().dropLapsed?.({
      post: (head) => backend.postHead(head),
      chain: async () => {
        const chain = await backend.chain();
        return chain.ok ? chain.value : undefined;
      },
    });
    return dropped ?? true;
  }

  /** Ends a pairing this phone refused, declining it at the backend first so the new phone hears it. */
  async #refused(run: number, held: Held, code: string): Promise<void> {
    await this.#declined(held);
    this.#end(run, code);
  }

  async #declined(held: Held): Promise<void> {
    const device = this.#device;
    if (device !== undefined) {
      await this.#input.backend.decline(held.id, this.#background(device)).catch(() => undefined);
    }
  }

  #background(device: ApproverDevice): (request: ProvenRequest) => Promise<Proof> {
    return async (request) => {
      try {
        return { ok: true, proof: device.requestProof(request) };
      } catch {
        return { ok: false, code: "proof" };
      }
    };
  }

  async #approver(run: number): Promise<ApproverDevice> {
    this.#device ??= await this.#input.device();
    this.#live(run);
    if (this.#device === undefined) {
      throw new Ended("no_device");
    }
    return this.#device;
  }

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

  #forget(): void {
    const held = this.#held;
    this.#held = undefined;
    held?.pairing.drop();
  }

  #restart(snapshot: ApproveSnapshot): number {
    this.#run += 1;
    this.#kind = "device";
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
    appLog.record("pairing.ended", { side: "approver", role: this.#snapshot.role, kind: this.#kind, outcome: code });
    // The extension offers its codes again and again and one can lapse before a screen opens for it: that is no one's mistake, so no error is shown.
    if (this.#onlyChrome && GONE.has(code)) {
      this.#set({
        step: "idle",
        typed: "",
        typedProblem: undefined,
        code: undefined,
        link: undefined,
        expires: undefined,
        problem: undefined,
        length: undefined,
        guests: undefined,
        access: undefined,
        computer: undefined,
        ended: undefined,
        gone: true,
      });
      return;
    }
    const side = this.#kind === "browser" ? "web-approver" : "approver";
    this.#set({
      step: "ended",
      code: undefined,
      link: undefined,
      expires: undefined,
      problem: undefined,
      length: undefined,
      guests: undefined,
      access: undefined,
      computer: undefined,
      ended: ended(code, side, this.#snapshot.role === "show" ? "show" : "scan"),
    });
  }

  #set(change: Change<ApproveSnapshot>): void {
    this.#snapshot = patched(this.#snapshot, change);
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** Why a pairing the backend answered about is gone, if it is: let go (`expired`) or withdrawn by the other side. Not reaching it says nothing. */
function lapsed(got: Answered<HeldPairing>): "expired" | "withdrawn" | undefined {
  if (!got.ok) {
    return got.code === "pairing_not_found" ? "expired" : undefined;
  }
  return got.value.state === "declined" ? "withdrawn" : undefined;
}

/** What a poll of a pairing waiting on the new phone's offer says to do next: open the offer, make a new pairing, wait, or end. */
function nextOnOffer(got: Answered<HeldPairing>, isRenewable: boolean): HeldPairing | "renew" | "wait" | Ended {
  if (!got.ok) {
    if (got.code === "network") {
      return "wait";
    }
    if (got.code === "pairing_not_found") {
      return isRenewable ? "renew" : new Ended("expired");
    }
    return new Ended(got.code);
  }
  if (got.value.state === "offered" && got.value.offer !== undefined) {
    return got.value;
  }
  if (got.value.state === "declined") {
    return new Ended("declined");
  }
  return got.value.state === "open" && isRenewable ? "renew" : "wait";
}
