// The person's devices and web logins, as this device lists them (backend API spec, rules 25 and 138 to 140; client protocol, rules 256 to
// 259): every full device the last head of this device's chain lists and every web login the backend keeps, each with its name and rough
// place from its sealed record, its type and its last use, this device marked. Remove for another full device; End for a web login, through
// the web companion's core; the notice for a device or a login this device hasn't shown the person before. A device another one removed
// sees it in the chain, through the backend or, once its sessions ended, the edge's heads route; it then sends nothing more, tells the
// person, and erases its keys only once they say so.
//
// What a screen shows comes from `getSnapshot()`; use-devices.ts hands it to the screens. This core decides nothing of what a removal or a
// login means: the crypto core signs and checks, the backend and both objects enforce.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceRemovedFrame, DevicesFrame, ListedHost } from "@sylo/protocol/client/frames";
import type { HomeState } from "@sylo/protocol/client/home";
import type { EndWebLogin } from "../companion/end-login.ts";
import { PUTTING_BACK } from "../home/records.ts";
import type { HomeView } from "../home/transport.ts";
import { isBrowserLabel, tidyLabel } from "../pairing/model-name.ts";
import type { LineReader, LineSource, TakenLine } from "../people/own-line.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { type AfterRotation, afterOf, keepAfter, readAfter } from "../rotation/after.ts";
import { type RotationRoutes, rotationRoutes } from "../rotation/backend.ts";
import { type LockedOut, type LockOutChoice, type LockOutInput, lockOut, resumeLockOut } from "../rotation/lock-out.ts";
import { loadLockedOut, lockedOutNotice, noteErased, noteLockedOut } from "../rotation/locked-out.ts";
import { type HomeNamed, type HomeSystem, LOCK_OUT_OFF, type LockOutStanding, placeOf, standingOf } from "../rotation/standing.ts";
import { lockOutLine, lockOutPrompt } from "../rotation/words.ts";
import { type DevicesRoutes, type DevicesTarget, devicesRoutes, type LoginRow, type Registration } from "./backend.ts";
import type { DevicesDevice, ListedEntry } from "./device.ts";
import { payWraps } from "./lapsed-wraps.ts";
import { resendRecords } from "./pending-records.ts";
import { cleanLabel, deleteRecord, isMachineId, type KeptRecord, type Names, type RecordPlace, readRecords, recordId, writeRecord } from "./records.ts";
import { dropHome, type Removed, removeDevice, resumeRemoval } from "./removal.ts";
import { forgetRemoved, markRemoved, removedAt } from "./removed.ts";
import {
  chromeName,
  type DevicePlatformName,
  deviceName,
  endLine,
  loginName,
  readLine,
  removalLine,
  removalPrompt,
  renameLine,
  takeChatsBackLine,
} from "./words.ts";

export interface DevicesSource {
  /** This device when it is the account's the session names, and not removed; undefined otherwise. */
  device(): Promise<DevicesDevice | undefined>;
  /** This phone's current device whatever the session: how it notices its own removal once its sessions ended. */
  current(): Promise<DevicesDevice | undefined>;
  readonly target: DevicesTarget;
  /** Where this device keeps what it showed the person, a removal it hasn't seen through, and that it was removed. */
  readonly store: DeviceStore;
  /** What this device registers as (rule 24). */
  readonly platform: string;
  /** This device's own label, from the platform (crypto objects spec, rule 109): what its own record says when it writes one. */
  label(): string;
  /** Erases what this phone keeps of `account` (base64url), its devices and their keys, and nothing of another account's. */
  erase(account: string): Promise<void>;
  /** Where the app hears the backend refuse the session's tokens (core/auth/refusals.ts): each is a cue to look for this device's removal. */
  readonly refusals?: { listen(listener: () => void): () => void };
  /**
   * "End it" for a web login (core/companion/end-login.ts): a cancel statement naming the grant (base64url), sent as client protocol rule
   * 257 says. Without it, logins are listed and can't be ended here.
   */
  readonly endLogin?: EndWebLogin["end"];
  /** Told of the grant (base64url) of every login that has ended, however it ended: a computer ended here or on another device is no longer a view's target. */
  readonly onLoginEnded?: (grant: string) => void;
  /** Told once this device's keys are erased after its removal. */
  readonly onErased?: () => void;
  /** Told once, the moment this device is known to have been removed: what it kept of the account on the device goes then, not at the next launch. */
  readonly onRemoved?: () => void;
  /**
   * Told each time this device, signed out by a rotation, is about to erase its keys (client protocol, rule 258): the desktop app unlinks
   * its host then, whose link was made under the identity the rotation replaced. Only ever takes away, so it may be told more than once.
   * The erase waits for what it returns, for `letGoWithin` at most, and goes ahead whether it settled, failed or didn't answer in time.
   */
  readonly onLockedOut?: () => void | Promise<void>;
  /** How long the erase waits for `onLockedOut`, in ms; `LET_GO_MS` when left out. */
  readonly letGoWithin?: number;
  readonly now?: () => number;
  /**
   * Opens this device again from what it keeps, once "Remove and lock out" gave it the account's new root key and a new id (crypto objects
   * spec, rule 340): the same device, for the session it is in. Without it this device makes no rotation.
   */
  readonly reopen?: () => Promise<DevicesDevice | undefined>;
  /**
   * Whether this build offers "Remove and lock out" (the app's `RELEASE.lockOut`). Off or left out, no new rotation is offered or begun.
   * It gates nothing else: a rotation on the chain is still read, a device it signed out still says so and erases, and a rotation whose
   * new key this phone already keeps is still seen through.
   */
  readonly offersLockOut?: boolean;
  /**
   * Whether this build offers "Remove and lock out" on the computer that hosts the person's Sylo too (the app's `RELEASE.lockOutAtHome`;
   * client protocol change `rotation-at-home`), beside `offersLockOut`, which it needs. On that computer the desktop app then signs it as a
   * phone does, once `homeFollows` says yes; anywhere else on such an account the words send the person to that computer, by its name.
   * Off or left out, a computer starts none and the words say only the move back to the cloud.
   */
  readonly offersLockOutAtHome?: boolean;
  /**
   * On the desktop app, whether the agent running on this computer says its keeper follows a rotation made here (`home_status`'s
   * `carries`): the window can update before the agent restarts onto the same build (home spec, rule 49), and an agent without it would
   * take its own rotation for its removal and wipe the person's Sylo. Left out, or no yes, nothing is begun here.
   */
  readonly homeFollows?: () => Promise<boolean>;
  /**
   * Takes the account's served line, checked against `device`'s own chain, just before a head that may move it is signed (crypto objects
   * spec, rule 357), where the build reads one (`RELEASE.peers`). Left out, every head is made as it always was.
   */
  readonly takeLine?: (device: LineReader, lockOut?: boolean) => Promise<TakenLine>;
  /** Told the code when a lock-out signed on a served line that isn't the one this device remembered: recorded, never shown. */
  readonly reportLine?: (code: string) => void;
  /** Has the account's line and card looked at again: a card that went with a rotation's head and wasn't stored is sent again. */
  readonly lookAgain?: () => void;
  /**
   * Takes a browser's chats back (the chats spec, rule 55, item 1; core/people/talk-wraps.ts `takeChatsBack`): its record says `talk` `false`, its talk wraps are
   * deleted and the account's talk card turns. Only where this device can turn the card (a phone, in a build with chats); left out, Devices offers none.
   */
  readonly takeChatsBack?: (browser: Uint8Array) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** Told after this device removed a browser: the account's talk card is owed a turn (crypto objects spec, rule 391), which the look at the talk keys makes. */
  readonly talkAgain?: () => void;
  /** Told once this device's own rotation is stored and it holds the new root key: its next session is signed at once, naming the new head (backend API spec, rule 202). */
  readonly onRotated?: () => void;
  /**
   * On a desktop, the app's own native code, which alone signs a home statement there (the desktop app's `home_leave`): the head that brings
   * the Sylo back without its computer, with `remove` without that computer either. Absent on a phone, which signs it itself.
   */
  readonly nativeDrop?: (remove: boolean) => Promise<{ readonly ok: true; readonly head: Uint8Array } | { readonly ok: false; readonly code: string }>;
}

/**
 * What a kept removal this look took up again has to say, when it has: it can't finish; it still isn't confirmed; or the backend has
 * now refused it, which is shown, since nothing of it is kept to tell later.
 */
function resumedProblem(resumed: Removed | undefined): { readonly code: string; readonly line: string } | undefined {
  if (resumed === undefined) {
    return undefined;
  }
  if (!resumed.ok) {
    return { code: resumed.code, line: removalLine(resumed.code) };
  }
  return resumed.state === "unfinished" || resumed.state === "unconfirmed" ? { code: resumed.state, line: removalLine(resumed.state) } : undefined;
}

/** Where our servers saw it join, from its record. */
export type Place = RecordPlace;

/** Where the last head of this device's own chain says the Sylo lives: on this very device (the computer that hosts it), on another, or in the cloud. */
export type ChainHome = "here" | "elsewhere" | "cloud";

/** The system of a desktop that can host the person's Sylo, from what it registers as: a Mac or a PC (rule 265: no other hosts). */
function homeSystem(platform: string): HomeSystem | undefined {
  if (platform === "macos") {
    return "mac";
  }
  return platform === "windows" ? "windows" : undefined;
}

/** Where the chat reaches your Sylo (core/home/transport.ts): on the person's computer the names records are asked of it, through an open channel. */
export type DevicesReach = Pick<HomeView, "where" | "state" | "channel" | "steps" | "back">;

/** A full device as the list shows it. */
export interface ListedDevice {
  readonly kind: "device";
  /** The device's id, base64url. */
  readonly id: string;
  /** What to call it: its record's label, as its own word, or what its registration says it runs on. */
  readonly name: string;
  /** Its record's label, when it has one: the device's own word for itself, shown as such. */
  readonly label?: string;
  readonly platform?: DevicePlatformName;
  /** When it was last used: the backend's hour, or your Sylo's last session from it while connected. */
  readonly lastUse?: number;
  readonly place?: Place;
  /** The computer it runs on, when its record says (the desktop app writes it): equal to a host's `machine`, it is the same computer (client protocol, rule 825). */
  readonly machine?: string;
  readonly isThis: boolean;
  /** When its pairing was approved, and by which device (base64url), for one that joined so. */
  readonly added?: number;
  readonly addedBy?: string;
  /** A dev device, which production refuses: the web build's and the terminal client's. */
  readonly isDev: boolean;
  /** Whether this device can remove it now: any but this one, from a device that can ask for the person's presence. */
  readonly canRemove: boolean;
  readonly isRemoving: boolean;
  /** Whether this device can write its record's new label: any listed device, from a full device of the account. */
  readonly canRename: boolean;
  /**
   * A web entry (crypto objects spec, rule 246): a browser on a computer, its keys in software, opened with that computer's passkey (rule 259). `until`
   * is when it ends; `synced` is the join proof's BE flag as its approving device wrote it, undefined when the record does not say; `scopes` are the
   * join's scopes as that device verified them.
   */
  readonly web?: {
    readonly until: number;
    readonly synced?: boolean;
    readonly scopes: readonly string[];
    /** Whether its record says the person gave it their chats (backend API spec, rule 152): a record without it says no. */
    readonly talk?: boolean;
    /** Whether this device can take its chats back now: it has them, and this device can turn the account's talk card. */
    readonly canTakeChats?: boolean;
    readonly isTakingChats?: boolean;
  };
}

/** A web login as the list shows it. */
export interface ListedLogin {
  readonly kind: "login";
  /** The grant's id, base64url. */
  readonly grant: string;
  readonly name: string;
  readonly label?: string;
  readonly place?: Place;
  /** The device that approved it, base64url. */
  readonly by: string;
  /** When it was approved, and when it stops working. */
  readonly at: number;
  readonly exp: number;
  readonly lastUse?: number;
  /** A connection of it is open now: known only while your Sylo lists the logins live (client protocol, rule 256). */
  readonly isOpen?: boolean;
  /** How it ended, once it has: `cancelled` (a device ended it), `removed` (the device that approved it was), `expired`, `signed-out`. */
  readonly ended?: { readonly at: number; readonly how: string };
  /** The Chrome extension's link (a `hands` grant), which the person linked to let their Sylo use their own Chrome. */
  readonly isChrome?: true;
  /** The computer a Chrome link says it runs on, from your Sylo's hosts (client protocol, rule 825): what folds it under that computer's entry. */
  readonly machine?: string;
  readonly canEnd: boolean;
  readonly isEnding: boolean;
  /** Whether this device can write its record's new label: a login that hasn't ended, from a full device of the account. */
  readonly canRename: boolean;
}

/** How a rename came out: done, or why not as a sentence. */
export type RenameResult = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly line: string };

/** A device's record (kind `device`, its id) or a login's (kind `login`, its grant's id). */
export interface RenameTarget {
  readonly kind: "device" | "login";
  /** The device's id or the grant's id, base64url. */
  readonly id: string;
}

/** A device added or a browser logged in that this device hasn't shown the person before (backend API spec, rule 139). */
export interface DevicesNotice {
  readonly kind: "device" | "login";
  /** The device's or the grant's id, base64url: what `seen` takes. */
  readonly id: string;
  readonly name: string;
  readonly place?: Place;
  readonly at?: number;
  /** A login this device can end: the notice's "End it". */
  readonly canEnd: boolean;
}

/**
 * loading: not read yet · ready: listed · unavailable: this device isn't the session's account's, or the session ended, so nothing is
 * listed here · removed: another of the person's devices removed this one (`removed` says when, and whether its keys are erased yet).
 */
export interface DevicesSnapshot {
  readonly state: "loading" | "ready" | "unavailable" | "removed";
  /** This device first, then the others, most recently used first. */
  readonly devices: readonly ListedDevice[];
  /** The logins still on first, newest first; then those that ended in the last 30 days. */
  readonly logins: readonly ListedLogin[];
  readonly notices: readonly DevicesNotice[];
  /** Why the last read, removal or ending didn't go, or how a removal stands, as `{ code, line }`; until the next one. */
  readonly problem?: { readonly code: string; readonly line: string };
  /** `byRotation`: "Remove and lock out" on another device signed this one out (crypto objects spec, rule 343); its keys are erased at once, and it pairs again. */
  /**
   * `rotationKept`: this removed phone made a "Lock out the other devices" it hasn't seen through, whose head may already be stored: its
   * keys are not erased while that stands, since the new root key here may be the only copy.
   */
  readonly removed?: { readonly at: number; readonly isErased: boolean; readonly byRotation?: true; readonly rotationKept?: true };
  /** This device made a rotation at `at` and the person hasn't yet put away what it says needs doing again (core/rotation/after.ts). */
  /** `words`: the new recovery words it made, until the person has them; `wordsLost`: it made new words and the app stopped before showing them. */
  readonly rotated?: { readonly at: number; readonly words?: readonly string[]; readonly wordsLost?: true };
  /** When the list was last read from the backend. */
  readonly readAt?: number;
}

const LOADING: DevicesSnapshot = Object.freeze({ state: "loading", devices: [], logins: [], notices: [] });
const SHOWN_PREFIX = "sylo.devices.shown.";
/** The ids a device keeps as shown: more than an account's devices and a month's logins. */
const MAX_SHOWN = 256;
const PLATFORMS: readonly DevicePlatformName[] = ["ios", "android", "windows", "macos", "linux", "web", "terminal"];
/** The states of the computer that hosts your Sylo in which it answers nothing: its names wait until it is back. */
const AWAY: ReadonlySet<HomeState> = new Set(["offline", "asleep", "failing"]);
/** What the list says while the names records can't be read at home: the computer isn't answering yet, or it is away. */
const HOME_LINES: ReadonlySet<string> = new Set(["home_waiting", "home_away"]);

/** What a read gave, kept so a live list from your Sylo can change the last use and the logins' state without reading again. */
interface Read {
  /** The account, base64url: what the notices shown are kept under. */
  readonly account: string;
  readonly me: Uint8Array;
  readonly listed: readonly ListedEntry[];
  readonly registrations: readonly Registration[];
  readonly logins: readonly LoginRow[];
  readonly devices: ReadonlyMap<string, KeptRecord>;
  readonly names: ReadonlyMap<string, KeptRecord>;
  readonly blocked: string | undefined;
  /** Why the records weren't read this time (`devices` and `names` are then the last read's, or none): nothing is written from them. */
  readonly unnamed: string | undefined;
}

/** A thrown error's content-free code, or `failed_here` for one that names none. */
function codeOf(error: unknown): string {
  const named = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof named === "string" && /^[a-z_]{1,40}$/.test(named) ? named : "failed_here";
}

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Tells the device the name each Chrome link carries in its record, so what it shows of that Chrome follows a rename (backend API rule 144). */
function tellChromeNames(device: DevicesDevice, read: Read): void {
  if (device.chromeNames === undefined) {
    return;
  }
  const names = new Map<string, string>();
  for (const row of read.logins) {
    const grant = encodeBase64url(row.grant);
    const label = row.kind === "hands" ? read.names.get(grant)?.names.label : undefined;
    if (label !== undefined) {
      names.set(grant, label);
    }
  }
  device.chromeNames(names);
}

function platformOf(name: string | undefined): DevicePlatformName | undefined {
  return PLATFORMS.find((platform) => platform === name);
}

function latest(...times: readonly (number | undefined)[]): number | undefined {
  const known = times.filter((time): time is number => time !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
}

type ListedHostRead = Pick<ListedHost, "hostId" | "platform" | "state" | "since" | "linkedAt" | "machine">;

/** Whether two listings of a host say the same of what the device list reads of it: the fields `hosts` takes, not the frame's other ones. */
function sameHost(a: ListedHostRead | undefined, b: ListedHostRead | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.hostId === b.hostId &&
      a.platform === b.platform &&
      a.state === b.state &&
      a.since === b.since &&
      a.linkedAt === b.linkedAt &&
      a.machine === b.machine)
  );
}

/** How long a device a rotation signed out waits for its host's link to be let go before it erases its keys anyway. */
export const LET_GO_MS = 3000;

export class DevicesCore {
  readonly #source: DevicesSource;
  readonly #routes: DevicesRoutes;
  readonly #rotation: RotationRoutes;
  /** New recovery words this device's rotation made, until the person says they have them. In memory only, never written. */
  #madeWords: string | undefined;
  /** A rotation found this device's `biometric` key ended by a new face or finger: the recovery words sign from then on. */
  #isBiometricEnded = false;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #stops: (() => void)[] = [];
  #snapshot: DevicesSnapshot = LOADING;
  #read: Read | undefined;
  #live: DevicesFrame | undefined;
  /** The linked hosts as your Sylo last listed them: a Chrome's link is the grant that has its id, and says whether it is connected. */
  #hosts: readonly Pick<ListedHost, "hostId" | "platform" | "state" | "since" | "linkedAt" | "machine">[] = [];
  /** The latest use of each Chrome link this core has watched, by grant: what its row says once the link is gone from your Sylo's hosts. */
  readonly #linkUse = new Map<string, number>();
  /** Where the chat reaches your Sylo, once it says; until then the records are asked for as anywhere. */
  #reach: DevicesReach | undefined;
  /** Whether a read was asked for (the core started, or a screen read): only then does a channel opening read the names again. */
  #isStarted: boolean = false;
  #shown: Set<string> | undefined;
  #removing: string | undefined;
  /** The browser whose chats are being taken back, by id (base64url). */
  #takingChats: string | undefined;
  #ending: string | undefined;
  #queued: Promise<void> | undefined;
  /** The logins this device ended, by grant, with when: gone from the list at once, before the backend's row says so. */
  readonly #endedHere = new Map<string, number>();
  /** One read, removal, ending or erasure at a time, in the order asked. */
  #turn: Promise<unknown> = Promise.resolve();
  #isDisposed: boolean = false;

  constructor(source: DevicesSource) {
    this.#source = source;
    this.#routes = devicesRoutes(source.target);
    this.#rotation = rotationRoutes(source.target);
    this.#now = source.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): DevicesSnapshot => this.#snapshot;

  /** Reads the list, and looks for this device's removal at each refusal of the session's tokens. */
  start(): Promise<void> {
    const stop = this.#source.refusals?.listen(() => void this.#inTurn(() => this.#checkRemoved().catch((error: unknown) => this.#failed(error))));
    if (stop !== undefined) {
      this.#stops.push(stop);
    }
    return this.refresh();
  }

  dispose(): void {
    this.#isDisposed = true;
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
    this.#listeners.clear();
  }

  /** Reads the chain, the registrations and logins, and the records again: at the screen's start, on the app's return, after a notice. */
  refresh(): Promise<void> {
    this.#isStarted = true;
    // a read already waiting for its turn serves this ask too: a page that reads every few seconds never queues one behind another
    if (this.#queued !== undefined) {
      return this.#queued;
    }
    const queued = this.#inTurn(async () => {
      this.#queued = undefined;
      await this.#refresh().catch((error: unknown) => this.#failed(error));
    });
    this.#queued = queued;
    return queued;
  }

  /**
   * Removes the full device `id` (base64url) from the account, after the person's presence check: what came of it is in the snapshot. True when
   * the device is removed or its removal is signed and kept to be sent (it is no longer listed); false when nothing was removed.
   */
  remove(id: string): Promise<boolean> {
    return this.#inTurn(() => this.#remove(id));
  }

  /**
   * Takes the chats back from the browser `id` (base64url), which stays on the account (`DevicesSource.takeChatsBack`): true once its record says no, its wraps
   * are deleted and the account's talk card turned; false with the line in the snapshot otherwise. Nothing asks the person for a check: no key is used but the
   * background key's, and nothing is given.
   */
  takeChatsBack(id: string): Promise<boolean> {
    return this.#inTurn(() => this.#takeChatsBack(id));
  }

  async #takeChatsBack(id: string): Promise<boolean> {
    const take = this.#source.takeChatsBack;
    const browser = decodeBase64url(id);
    const entry = this.#snapshot.devices.find((each) => each.id === id);
    if (take === undefined || browser === undefined || entry?.web?.canTakeChats !== true) {
      return false;
    }
    this.#takingChats = id;
    this.#setListed();
    const taken = await take(browser).catch(() => ({ ok: false as const, code: "unknown" }));
    this.#takingChats = undefined;
    await this.#refresh();
    if (!taken.ok) {
      // a record that says no already isn't offered again: what is left is finished by the next look, which the noted turn asks for
      const isWrittenOff = this.#snapshot.devices.find((each) => each.id === id)?.web?.talk !== true;
      this.#set({ problem: { code: taken.code, line: takeChatsBackLine(taken.code, isWrittenOff) } });
    }
    return taken.ok;
  }

  /**
   * Whether "Remove and lock out" can be done from this device, and who signs it here (crypto objects spec, rules 340 and 343): read from
   * this device's own chain and keys, and from whether the account has a recovery wrap. A phone another device removed is asked too: a
   * plain head that dropped it left its trusted key in the set (rule 331), and its recovery words still sign.
   */
  async lockOutStanding(): Promise<LockOutStanding> {
    if (this.#source.offersLockOut !== true) {
      return LOCK_OUT_OFF;
    }
    const place = placeOf(this.#source.platform);
    if (place === "desktop") {
      return this.#desktopStanding();
    }
    if (place !== "phone" || this.#source.reopen === undefined) {
      return standingOf(place, undefined, undefined);
    }
    const standing = await this.#signedStanding("phone", undefined);
    if (standing.can || standing.why !== "home_elsewhere") {
      return standing;
    }
    // a rotation is made from the home (rule 340, step 3): where the build offers it there, the words name that computer
    const named = await this.#homeNamed();
    return named === undefined ? standing : { ...standing, home: named };
  }

  /**
   * The desktop app's standing: on the computer that hosts the person's Sylo, where it is offered there, it signs as a phone does (Touch ID
   * or the words on a Mac, the words alone on a PC); on another computer of such an account, the words send the person to that computer
   * where it is offered, or back through the cloud first; on an account whose Sylo is in the cloud, to the phone.
   */
  async #desktopStanding(): Promise<LockOutStanding> {
    const home = await this.chainHome().catch(() => undefined);
    const system = homeSystem(this.#source.platform);
    if (home === "here" && system !== undefined && (await this.#offersHere())) {
      const standing = await this.#signedStanding("home", system);
      return { ...standing, on: system };
    }
    if (home === "here" || home === "elsewhere") {
      const named = home === "elsewhere" ? await this.#homeNamed() : undefined;
      return { can: false, why: "desktop_home", ...(named === undefined ? {} : { home: named }) };
    }
    return standingOf("desktop", undefined, undefined);
  }

  /** Who signs a lock-out on this device, a phone or the computer that hosts, from its own chain and keys and the account's recovery wrap. */
  async #signedStanding(place: "phone" | "home", system: HomeSystem | undefined): Promise<LockOutStanding> {
    const said = (await this.#rotatingDevice())?.rotation?.()?.signers();
    // a key the phone's new face or finger ended signs nothing again: the committed words do (rule 334); a PC's presence keys are all
    // `passcode` keys, which never sign one (rule 331): only its words do
    const signers = said !== undefined && !("blocked" in said) && (system === "windows" || this.#isBiometricEnded) ? { ...said, biometric: false } : said;
    const needsWrap = signers !== undefined && !("blocked" in signers) && signers.biometric && !signers.committed && !signers.wrapNamed;
    const served = needsWrap ? await this.#rotation.wrap() : undefined;
    return standingOf(place, signers, served === undefined || served === "network" ? undefined : served !== null);
  }

  /**
   * Whether a lock-out may be begun on this desktop: the build offers it at the home, this device can be opened again under its new id, and
   * the agent running here says its keeper follows the rotation (home spec, rule 49). The chain naming this computer is the caller's check.
   */
  async #offersHere(): Promise<boolean> {
    if (this.#source.offersLockOutAtHome !== true || this.#source.reopen === undefined || this.#source.homeFollows === undefined) {
      return false;
    }
    return (await this.#source.homeFollows().catch(() => false)) === true;
  }

  /**
   * The computer that hosts the person's Sylo, as the words name it, where the build offers a lock-out there: its name from the device
   * list when the list has it. Undefined where the build doesn't offer it, so the words say only the move back to the cloud.
   */
  async #homeNamed(): Promise<HomeNamed | undefined> {
    if (this.#source.offersLockOutAtHome !== true) {
      return undefined;
    }
    const device = await this.#source.current().catch(() => undefined);
    const home = device?.home?.();
    if (home === undefined || home === null) {
      return {};
    }
    const id = encodeBase64url(home);
    const name = this.#snapshot.devices.find((each) => each.id === id)?.name;
    return name === undefined || name.length === 0 ? {} : { name };
  }

  /**
   * "Remove and lock out": gives the account a new root key, keeps this device, and removes every other device and browser, after the check
   * the signer needs (crypto objects spec, rule 340). What came of it is the answer; the list is read again either way. New recovery
   * words it made stay in this core's memory until the person says they have them (`seenWords`), whichever try finishes the rotation.
   */
  lockOut(choice: LockOutChoice): Promise<LockedOut> {
    return this.#inTurn(async () => {
      const device = await this.#rotatingDevice();
      const input = device === undefined ? undefined : this.#lockOutInput(device);
      if (input === undefined) {
        return { ok: false, code: "unavailable_here" };
      }
      if (this.#source.offersLockOut !== true || !(await this.#beginsHere(choice))) {
        return this.#resumeOnly(device);
      }
      // a new key kept here that doesn't read throws: told by its code, like any other reason nothing was signed
      const result = await lockOut(input, choice, lockOutPrompt()).catch((error: unknown): LockedOut => ({ ok: false, code: codeOf(error) }));
      if (result.ok) {
        this.#source.onRotated?.();
      } else if (result.code === "invalidated") {
        this.#isBiometricEnded = true;
      }
      // what the look afterwards finds is the list's to say: it never changes what the rotation came to
      await (!result.ok && result.code === "locked_out" ? this.#checkRemoved() : this.#refresh()).catch((error: unknown) => this.#failed(error));
      return result;
    });
  }

  /**
   * Whether a new lock-out may be begun here: anywhere but the desktop app, as the crypto core decides; on the desktop app only on the
   * computer that hosts the person's Sylo, where it is offered (`#offersHere`), and on a PC only with the recovery words, as its presence
   * keys are all `passcode` keys, which never sign one (rule 331). One a computer already keeps is still seen through.
   */
  async #beginsHere(choice: LockOutChoice): Promise<boolean> {
    if (placeOf(this.#source.platform) !== "desktop") {
      return true;
    }
    const system = homeSystem(this.#source.platform);
    if (system === undefined || (system === "windows" && choice.way !== "words")) {
      return false;
    }
    return (await this.chainHome().catch(() => undefined)) === "here" && (await this.#offersHere());
  }

  /**
   * A build that doesn't offer "Remove and lock out" begins none, ever: a rotation this phone already keeps is seen through, and if that
   * one lost its place to another head, nothing is made in its stead.
   */
  async #resumeOnly(device: DevicesDevice | undefined): Promise<LockedOut> {
    const resumed = device === undefined ? undefined : await this.#resumeLockOut(device);
    await this.#refresh().catch((error: unknown) => this.#failed(error));
    return resumed ?? { ok: false, code: "unavailable_here" };
  }

  /** The person has their new recovery words: they leave this core's memory, and nothing says they are unseen any more. */
  seenWords(): Promise<void> {
    return this.#inTurn(async () => {
      this.#madeWords = undefined;
      const after = await this.#ownAfter();
      if (after !== undefined) {
        const { wordsUnseen: _seen, ...rest } = after;
        await keepAfter(this.#source.store, rest.at === 0 && rest.unsent === undefined ? undefined : rest);
      }
      this.#set({ rotated: await this.#rotatedNote() });
    });
  }

  /** Puts away what the device list says after this device's rotation, once the person has seen to it: new words shown there are then seen. */
  dismissRotated(): Promise<void> {
    return this.#inTurn(async () => {
      this.#madeWords = undefined;
      const after = await this.#ownAfter();
      if (after !== undefined) {
        // a head an object has yet to take is still sent: only the note's showing ends
        const named = after.account === undefined ? {} : { account: after.account };
        await keepAfter(this.#source.store, after.unsent === undefined ? undefined : { at: 0, unsent: after.unsent, ...named });
      }
      this.#set({ rotated: undefined });
    });
  }

  /**
   * The device a rotation is made from: this device on the account; or this phone as another device removed it, while it still keeps its
   * keys. A removed phone's owner locks the others out from it, which is what the theft of another device comes to (rule 343).
   */
  async #rotatingDevice(): Promise<DevicesDevice | undefined> {
    const device = await this.#source.device();
    if (device !== undefined) {
      return device;
    }
    const current = await this.#source.current();
    return current !== undefined && (await removedAt(this.#source.store, current.id)) !== undefined ? current : undefined;
  }

  /** The note of this device's rotation on the account it is on now; another account's is neither shown nor changed. */
  async #ownAfter(): Promise<AfterRotation | undefined> {
    const device = (await this.#source.device()) ?? (await this.#source.current());
    return device === undefined ? undefined : afterOf(await readAfter(this.#source.store), encodeBase64url(device.account()));
  }

  /** What the list says after this device's rotation: when, and its new recovery words while this run holds them, or that they were lost. */
  async #rotatedNote(): Promise<DevicesSnapshot["rotated"]> {
    const after = await this.#ownAfter();
    if (after === undefined || (after.at === 0 && after.wordsUnseen !== true)) {
      return undefined;
    }
    if (after.wordsUnseen !== true) {
      return { at: after.at };
    }
    return this.#madeWords === undefined ? { at: after.at, wordsLost: true } : { at: after.at, words: this.#madeWords.split(" ") };
  }

  /**
   * This device for a read of the list: a rotation it kept is seen through first, after which it is the device opened again under its new
   * id; and whether the list still says what its rotation ended.
   */
  async #deviceToRead(): Promise<DevicesDevice | undefined> {
    // a phone another device removed that made a rotation sees it through here too, as any phone does: finished, it is on the account again
    const first = (await this.#source.device()) ?? (await this.#removedRotating());
    if (first !== undefined) {
      await this.#resumeLockOut(first);
    }
    // asked again: a rotation seen through opened the device again under its new id
    const device = await this.#source.device();
    if (device !== undefined) {
      this.#set({ rotated: await this.#rotatedNote() });
    }
    return device;
  }

  /** This phone as another device removed it, when it keeps a rotation of its own to see through; undefined otherwise. */
  async #removedRotating(): Promise<DevicesDevice | undefined> {
    const current = await this.#source.current();
    if (current === undefined || (await removedAt(this.#source.store, current.id)) === undefined) {
      return undefined;
    }
    return (await current.rotation?.()?.pending()) === undefined ? undefined : current;
  }

  /**
   * A look or an erase that threw (a kept rotation's record the phone's store wouldn't give, or that doesn't read): said on the list as its
   * problem, with the content-free code, rather than lost in a promise nobody waits for. Nothing was erased or signed.
   */
  #failed(error: unknown): void {
    const code = codeOf(error);
    this.#set({ problem: { code, line: lockOutLine(code) } });
  }

  #withLine(device: DevicesDevice): { readonly line?: LineSource } {
    const line = this.#lineOf(device);
    return line === undefined ? {} : { line };
  }

  #lockOutInput(device: DevicesDevice): LockOutInput | undefined {
    const reopen = this.#source.reopen;
    const words = {
      hold: (made: string) => {
        this.#madeWords = made;
      },
      held: () => this.#madeWords,
    };
    const line = this.#lineOf(device);
    return reopen === undefined
      ? undefined
      : {
          device,
          routes: this.#routes,
          rotation: this.#rotation,
          store: this.#source.store,
          reopen,
          now: this.#now,
          words,
          ...(line === undefined ? {} : { line }),
          cardOwed: () => this.#source.lookAgain?.(),
          lineMismatch: (code) => this.#source.reportLine?.(code),
        };
  }

  /** How an act of `device`'s takes the account's served line before it signs; undefined where this build reads none. */
  #lineOf(device: DevicesDevice): LineSource | undefined {
    const take = this.#source.takeLine;
    const check = device.checkLine;
    return take === undefined || check === undefined
      ? undefined
      : (forLockOut) => take({ account: () => device.account(), checkLine: (statements) => check(statements) }, forLockOut);
  }

  /**
   * Sees through a rotation this device made and didn't finish, before anything reads the chain: a chain that no longer lists this device's
   * old id is then its own rotation, never its removal. What it came to, or undefined when nothing was kept.
   */
  async #resumeLockOut(device: DevicesDevice): Promise<LockedOut | undefined> {
    const input = this.#lockOutInput(device);
    const wasKept = (await device.rotation?.()?.pending()) !== undefined;
    const resumed = input === undefined ? undefined : await resumeLockOut(input).catch(() => undefined);
    if (wasKept && resumed?.ok === true) {
      this.#source.onRotated?.();
    }
    return resumed;
  }

  /** Ends the web login `grant` (base64url), through the web companion's core. */
  end(grant: string): Promise<void> {
    return this.#inTurn(() => this.#end(grant));
  }

  /** Ends each of the logins `grants` (base64url), one after the other: the Chrome links of a computer that was removed. */
  endAll(grants: readonly string[]): Promise<void> {
    return this.#inTurn(() => this.#endEach(grants));
  }

  /**
   * The computer this device runs on, as the desktop app says it (client protocol rule 825), written into this device's own record so the list
   * shows this device and that computer as one entry. True once the record says it; false when it could not be written yet (try again later).
   */
  reportMachine(machine: string): Promise<boolean> {
    return this.#inTurn(() => this.#reportMachine(machine));
  }

  /**
   * Gives the device or login `target` the name `text`: its sealed record is written again at the next version with the new label and the place
   * it had (rule 138), a version another device moved first once more after that. Only the record: a grant is never rewritten or signed again.
   * A name that isn't 1 to 64 code points with no control character is refused before anything is written.
   */
  rename(target: RenameTarget, text: string): Promise<RenameResult> {
    return this.#inTurn(() => this.#rename(target, text));
  }

  /** The person saw the notice for `id` (a device's or a grant's): it isn't shown again. */
  seen(id: string): void {
    void this.#inTurn(async () => {
      const shown = this.#shown;
      if (shown === undefined) {
        return;
      }
      shown.add(`device:${id}`);
      shown.add(`login:${id}`);
      await this.#keepShown();
      this.#set({ notices: this.#snapshot.notices.filter((notice) => notice.id !== id) });
    });
  }

  /** Your Sylo's live list (client protocol, rule 256), on a connection that carries one: last use and logins' state, and a read for what's new. */
  live(frame: DevicesFrame): void {
    this.#live = frame;
    const read = this.#read;
    if (read === undefined) {
      return;
    }
    const known = new Set(read.listed.map((entry) => encodeBase64url(entry.id)));
    const grants = new Set(read.logins.map((login) => encodeBase64url(login.grant)));
    const isNew = frame.devices.some((device) => !known.has(device.device)) || frame.logins.some((login) => !grants.has(login.grant));
    if (isNew || frame.devices.length !== known.size) {
      void this.refresh();
      return;
    }
    this.#set(this.#listedFrom(read));
    if (this.#webPlacings(read, frame).length > 0) {
      void this.#inTurn(() => this.#placeWebs());
    }
  }

  /** Your Sylo's linked hosts: a Chrome's last use is its link's, while it is connected and when it last was. */
  hosts(hosts: readonly Pick<ListedHost, "hostId" | "platform" | "state" | "since" | "linkedAt" | "machine">[]): void {
    const was = this.#hosts;
    this.#hosts = hosts;
    this.#rememberLinks(was, hosts);
    const read = this.#read;
    // the host frame carries more than the list reads (a host's `acting` token changes with each request it serves): only what the list draws is a change
    if (read !== undefined && !(was.length === hosts.length && was.every((host, index) => sameHost(host, hosts[index])))) {
      this.#set(this.#listedFrom(read));
    }
  }

  /**
   * What a Chrome link was last used, kept while it is listed and when it drops out (a connected link that drops out was in use until now), so
   * the row never falls back to the hour the backend keeps.
   */
  #rememberLinks(
    was: readonly Pick<ListedHost, "hostId" | "platform" | "state" | "since" | "linkedAt" | "machine">[],
    hosts: readonly Pick<ListedHost, "hostId" | "platform" | "state" | "since" | "linkedAt" | "machine">[],
  ): void {
    const now = this.#now();
    const remember = (grant: string, at: number): void => {
      this.#linkUse.set(grant, at);
    };
    const kept = new Set(hosts.filter((host) => host.platform === "chrome").map((host) => host.hostId));
    for (const host of hosts.filter((each) => each.platform === "chrome")) {
      remember(host.hostId, linkUse(host, now));
    }
    for (const host of was.filter((each) => each.platform === "chrome" && !kept.has(each.hostId))) {
      remember(host.hostId, linkUse(host, now));
    }
  }

  /**
   * Where the chat reaches your Sylo now: a channel to the computer that hosts it opening is a cue to read the names it couldn't, and while
   * none is open the list's line follows whether that computer is away.
   */
  reach(reach: DevicesReach | undefined): void {
    const was = this.#reach;
    this.#reach =
      reach === undefined
        ? undefined
        : {
            where: reach.where,
            state: reach.state,
            channel: reach.channel,
            ...(reach.steps === undefined ? {} : { steps: reach.steps }),
            ...(reach.back === undefined ? {} : { back: reach.back }),
          };
    const read = this.#read;
    if (read !== undefined && read.unnamed === undefined) {
      return;
    }
    if (reach?.channel === "open" && was?.channel !== "open") {
      // a core nothing has asked to read yet reads at its start, not here
      if (this.#isStarted) {
        void this.refresh();
      }
      return;
    }
    const problem = this.#snapshot.problem;
    const said = this.#namesProblem(read?.unnamed);
    if (problem !== undefined && HOME_LINES.has(problem.code) && said !== undefined && said.code !== problem.code) {
      this.#set({ problem: said });
    }
  }

  /** Your Sylo said a device was removed (client protocol, rule 258): a cue to read the chain, which says whether it was this one. */
  removedFrame(frame: DeviceRemovedFrame): void {
    const look = async (): Promise<void> => {
      const device = await this.#source.current();
      if (device !== undefined && frame.device === encodeBase64url(device.id)) {
        await this.#checkRemoved();
      }
      if (this.#snapshot.state !== "removed") {
        await this.#refresh();
      }
    };
    void this.#inTurn(() => look().catch((error: unknown) => this.#failed(error)));
  }

  /**
   * To call once this phone joined the account again in this run: the removal said of the device before it is not the new one's, whether or not the
   * list can be read now, and a removal of the new one is then told as any first one is (`onRemoved`).
   */
  joined(): Promise<void> {
    return this.#inTurn(async () => {
      if (this.#snapshot.state === "removed") {
        this.#set({ state: "loading", removed: undefined });
      }
      await this.#refresh().catch((error: unknown) => this.#failed(error));
    });
  }

  /** Erases this device's keys here, once the person says so after its removal; then the app signs them out. */
  eraseRemoved(): Promise<void> {
    return this.#inTurn(() => this.#eraseRemoved().catch((error: unknown) => this.#failed(error)));
  }

  async #eraseRemoved(): Promise<void> {
    const device = await this.#source.current();
    const at = device === undefined ? undefined : await removedAt(this.#source.store, device.id);
    if (device === undefined || at === undefined) {
      return;
    }
    // A rotation this phone made may already be stored: it is seen through first, and nothing is erased while it is kept or once it
    // finished. Whether the session can give a device says nothing here (an offline phone's can't): what the rotation came to does.
    if ((await device.rotation?.()?.pending()) !== undefined) {
      const resumed = await this.#resumeLockOut(device);
      if (resumed?.ok === true) {
        // finished: this phone is the device the rotation kept, and holds the account's new root key. There is nothing to erase.
        await this.#refresh();
        return;
      }
      const now = await this.#source.current();
      if (now === undefined || !same(now.id, device.id) || (await now.rotation?.()?.pending()) !== undefined || now.keptByRotation?.() === true) {
        this.#set({ problem: { code: "rotation_kept", line: lockOutLine("rotation_kept") } });
        return;
      }
      // Gone, which only this phone's verified chain holding another head at its place does (rotation-keep.ts): the phone is still the
      // removed one the person asked to erase, and that goes on in the same tap.
    }
    // never the device a rotation just kept, whatever led here: its chain lists its own keys under the new identity
    if (device.keptByRotation?.() === true) {
      return;
    }
    await this.#source.erase(encodeBase64url(device.account()));
    await forgetRemoved(this.#source.store, device.id);
    this.#set({ state: "removed", removed: { at, isErased: true }, devices: [], logins: [], notices: [] });
    this.#source.onErased?.();
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work, work);
    this.#turn = next.catch(() => undefined);
    return next;
  }

  async #refresh(): Promise<void> {
    const device = await this.#deviceToRead();
    if (device === undefined) {
      await this.#withoutDevice();
      return;
    }
    const at = await removedAt(this.#source.store, device.id);
    if (at !== undefined) {
      this.#set({ state: "removed", removed: { at, isErased: false }, devices: [], logins: [], notices: [] });
      return;
    }
    const chain = await this.#readChain(device);
    const isCurrent = chain.isCurrent;
    const resumed = await resumeRemoval(device, this.#routes, this.#source.store);
    // A kept removal this look found can't finish is told now, ahead of a failed read, as nothing of it is kept to tell later.
    const unfinished = resumedProblem(resumed);
    // a chain the backend didn't give may hide a removal done elsewhere: the list is what this device saw last, and says so
    const told = unfinished ?? (chain.unread === undefined ? undefined : { code: chain.unread, line: readLine(chain.unread) });
    if (!device.listed().some((entry) => same(entry.id, device.id))) {
      await this.#wasRemoved(device);
      return;
    }
    // Names that weren't read never hold the list back: its entries come from the chain and the registrations, named as last read or by type.
    const listing = this.#routes.devices();
    const [listed, records] = await Promise.all([listing, this.#readNames(device, listing)]);
    if (!listed.ok) {
      this.#set({ problem: told ?? { code: listed.code, line: readLine(listed.code) } });
      return;
    }
    const read: Read = {
      account: encodeBase64url(device.account()),
      me: device.id,
      listed: device.listed(),
      registrations: listed.value.devices,
      logins: listed.value.logins,
      ...records,
      blocked: device.removalBlocked(),
    };
    this.#read = read;
    if (read.unnamed === undefined) {
      tellChromeNames(device, read);
    }
    const shown = await this.#loadShown(device);
    const snapshot = this.#listedFrom(read);
    const fresh = [
      ...snapshot.devices.filter((each) => !each.isThis).map((each) => `device:${each.id}`),
      ...snapshot.logins.map((each) => `login:${each.grant}`),
    ];
    if (shown === undefined) {
      // The first look on this device shows what is there as it is: a notice is for what came after.
      this.#shown = new Set(fresh);
      await this.#keepShown();
    }
    this.#set({ ...snapshot, state: "ready", readAt: this.#now(), problem: told ?? this.#namesProblem(read.unnamed) });
    if (read.unnamed === undefined) {
      await this.#tidy(device, read, isCurrent);
    }
  }

  /**
   * The `device` and `login` records, opened, after the ones kept to write again went; when either can't be read, the last read's (or none) and
   * why. With no channel open to the computer that keeps them they would wait for one, so they aren't asked for and are read once it opens.
   */
  async #readNames(device: DevicesDevice, listing: ReturnType<DevicesRoutes["devices"]>): Promise<Pick<Read, "devices" | "names" | "unnamed">> {
    const last = this.#read;
    const unread = { devices: last?.devices ?? new Map<string, KeptRecord>(), names: last?.names ?? new Map<string, KeptRecord>() };
    if (!this.#canAskRecords()) {
      return { ...unread, unnamed: "network" };
    }
    // a record that didn't go when its device was approved, written again before the records are read (pending-records.ts)
    const logins = async (): Promise<ReadonlySet<string> | undefined> => {
      const listed = await listing;
      return listed.ok ? new Set(listed.value.logins.filter((row) => row.ended === undefined).map((row) => recordId(row.grant))) : undefined;
    };
    await resendRecords(device, this.#routes, this.#source.store, logins).catch(() => undefined);
    await payWraps(device, this.#routes, this.#source.store).catch(() => undefined);
    const [devices, names] = await Promise.all([readRecords(device, this.#routes, "device"), readRecords(device, this.#routes, "login")]);
    if (!devices.ok || !names.ok) {
      const failed = [devices, names].find((each) => !each.ok);
      return { ...unread, unnamed: failed !== undefined && !failed.ok ? failed.code : "unexpected" };
    }
    return {
      devices: new Map(devices.value.map((record) => [record.id, record])),
      names: new Map(names.value.map((record) => [record.id, record])),
      unnamed: undefined,
    };
  }

  /** What the list says of names it couldn't read (`unnamed`, why), or nothing when they were read. */
  #namesProblem(unnamed: string | undefined): DevicesSnapshot["problem"] {
    const code = unnamed === undefined ? undefined : this.#unnamedCode(unnamed);
    return code === undefined ? undefined : { code, line: readLine(code) };
  }

  /** Whether the records can be asked for now: not while your Sylo lives on the person's computer with no channel to it open. */
  #canAskRecords(): boolean {
    const reach = this.#reach;
    return reach === undefined || reach.where !== "home" || reach.channel === "open";
  }

  /**
   * What the list says of records it couldn't read: at home (the backend refuses them there, `home_account`, or no channel to the computer), that
   * the computer is away or not answering yet; anywhere else, why the read failed.
   */
  #unnamedCode(code: string): string {
    const reach = this.#reach;
    if (code !== "home_account" && (code !== "network" || reach?.where !== "home")) {
      return code;
    }
    return reach !== undefined && AWAY.has(reach.state) ? "home_away" : "home_waiting";
  }

  /** A read for which this device can't sign: its removal, if that is what it is, else the last list kept (or none, if none was read). */
  async #withoutDevice(): Promise<void> {
    await this.#checkRemoved();
    if (this.#snapshot.state === "ready") {
      // A session that can't sign for a moment (its token being renewed, no network) is not the account ending, which builds a new core:
      // what was listed stays, and the list says it is what this device saw last.
      this.#set({ problem: { code: "network", line: readLine("network") } });
    } else if (this.#snapshot.state !== "removed") {
      this.#set({ state: "unavailable", devices: [], logins: [], notices: [] });
    }
  }

  /**
   * The chain the backend serves, taken when it keeps this device's pin; heads this device holds that the backend lacks are posted (rule 22).
   * `isCurrent` is true when this device's chain is the backend's newest then; `unread` is the code of a chain the backend didn't give.
   */
  async #readChain(device: DevicesDevice): Promise<{ readonly isCurrent: boolean; readonly unread?: string }> {
    const chain = await this.#routes.chain();
    if (!chain.ok) {
      return { isCurrent: false, unread: chain.code };
    }
    if (await device.adoptChain(chain.value)) {
      return { isCurrent: true };
    }
    const held = device.heads();
    const isBehind = chain.value.length < held.length && chain.value.every((head, index) => same(head, held[index] ?? new Uint8Array()));
    if (!isBehind) {
      return { isCurrent: false };
    }
    for (const head of held.slice(chain.value.length)) {
      if ((await this.#routes.postHead(head)) !== "stored") {
        return { isCurrent: false };
      }
    }
    return { isCurrent: true };
  }

  /**
   * Whether this device was removed, from what the per-person object keeps, which needs no session (backend API spec, rule 94): its heads
   * after this device's pin, taken only when they extend it.
   */
  async #checkRemoved(): Promise<void> {
    if (await this.#eraseLockedOut()) {
      return;
    }
    const device = await this.#source.current();
    if (device === undefined) {
      return;
    }
    const at = await removedAt(this.#source.store, device.id);
    const isKept = (await device.rotation?.()?.pending()) !== undefined;
    if (at !== undefined) {
      this.#set({
        state: "removed",
        removed: { at, isErased: false, ...(isKept ? { rotationKept: true as const } : {}) },
        devices: [],
        logins: [],
        notices: [],
      });
    }
    // The chain is read for a removed phone too: a rotation on another device since then signs it out for good (crypto objects rule 343).
    const heads = await this.#routes.edgeHeads(device.account(), device.pin().seq + 1);
    if (heads.ok && heads.value.length > 0) {
      await device.adoptChain([...device.heads(), ...heads.value]);
    }
    if (at === undefined) {
      if (!device.listed().some((entry) => same(entry.id, device.id))) {
        await this.#wasRemoved(device);
      }
      return;
    }
    if (!isKept && device.keptByRotation?.() !== true && device.lockedOut?.() === true) {
      await forgetRemoved(this.#source.store, device.id);
      await this.#wasLockedOut(device);
    }
  }

  async #wasRemoved(device: DevicesDevice): Promise<void> {
    // A rotation of this device's own lists it under a new id (crypto objects spec, rule 336): seen through at the next look, never a
    // removal. So is a chain whose kept device carries this device's own keys, whatever became of the record of it: erasing then would
    // leave the account's new root key with nobody.
    if ((await device.rotation?.()?.pending()) !== undefined || device.keptByRotation?.() === true) {
      return;
    }
    // The desktop app too: its host's link goes with it (`onLockedOut`), and a Sylo it hosted is wiped by its own keeper, on the same head.
    if (device.lockedOut?.() === true) {
      await this.#wasLockedOut(device);
      return;
    }
    const at = this.#now();
    await markRemoved(this.#source.store, device.id, at);
    this.#set({ state: "removed", removed: { at, isErased: false }, devices: [], logins: [], notices: [] });
  }

  /**
   * "Remove and lock out" on another device removed this one (crypto objects spec, rule 343; client protocol, rule 258): its chain, which
   * it verified, moved to an identity it doesn't hold. It says so from now on, and at the next launch (core/rotation/locked-out.ts); what
   * it kept of the account goes at once (`onRemoved`); and so do its keys, without asking, since the root key it held opens nothing the
   * account writes from here on and it pairs again with new ones. Only once they are gone is it said erased and the person signed out as
   * Log out does (`onErased`); an erase that failed is tried again at each look.
   */
  async #wasLockedOut(device: DevicesDevice): Promise<void> {
    const at = this.#now();
    await noteLockedOut(this.#source.store, at, encodeBase64url(device.account()));
    this.#set({ state: "removed", devices: [], logins: [], notices: [], rotated: undefined, removed: { at, isErased: false, byRotation: true } });
    await this.#eraseLockedOut();
  }

  /** Erases what a device a rotation signed out still keeps, when it hasn't been: true when this device is one, erased or not. */
  async #eraseLockedOut(): Promise<boolean> {
    await loadLockedOut(this.#source.store);
    const notice = lockedOutNotice();
    if (notice === undefined) {
      return false;
    }
    const gone = { state: "removed", devices: [], logins: [], notices: [], rotated: undefined } as const;
    // A note whose own write to the store failed names no account: the device still here says whose it was.
    const kept = notice.erased || notice.account !== undefined ? undefined : await this.#source.current().catch(() => undefined);
    const account = notice.account ?? (kept === undefined ? undefined : encodeBase64url(kept.account()));
    if (!notice.erased && account !== undefined) {
      // Before the keys go, and again at each look until they have: what else on this device stood on the old identity is let go.
      await this.#letGo();
      const isErased = await this.#source.erase(account).then(
        () => true,
        () => false,
      );
      if (!isErased) {
        this.#set({ ...gone, removed: { at: notice.at, isErased: false, byRotation: true } });
        return true;
      }
      await keepAfter(this.#source.store, undefined).catch(() => undefined);
      await noteErased(this.#source.store);
      this.#set({ ...gone, removed: { at: notice.at, isErased: true, byRotation: true } });
      this.#source.onErased?.();
      return true;
    }
    this.#set({ ...gone, removed: { at: notice.at, isErased: notice.erased, byRotation: true } });
    return true;
  }

  /**
   * Tells `onLockedOut` and waits for it, a few seconds at most: the erase that follows never depends on it. One that throws, rejects or
   * doesn't answer in time is left behind; your Sylo ended its side of that link already, when it pinned the rotation.
   */
  async #letGo(): Promise<void> {
    const told = this.#source.onLockedOut;
    if (told === undefined) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#source.letGoWithin ?? LET_GO_MS);
    });
    const letGo = Promise.resolve()
      .then(() => told())
      .catch(() => undefined);
    await Promise.race([letGo, bound]);
    clearTimeout(timer);
  }

  /** The list, its notices and each entry's state, from a read and your Sylo's live list where there is one. */
  #listedFrom(read: Read): Pick<DevicesSnapshot, "devices" | "logins" | "notices"> {
    const live = this.#live;
    const registrations = new Map(read.registrations.map((registration) => [encodeBase64url(registration.device), registration]));
    const liveDevices = new Map((live?.devices ?? []).map((device) => [device.device, device]));
    const ownPlatform = platformOf(this.#source.platform);
    const devices = read.listed.map((entry) => {
      const id = encodeBase64url(entry.id);
      const facts = {
        registration: registrations.get(id),
        record: read.devices.get(id),
        seen: liveDevices.get(id)?.seen,
        ownPlatform,
        takesChats: this.#source.takeChatsBack !== undefined && read.unnamed === undefined,
        takingChats: this.#takingChats === id,
      };
      return listedDevice(entry, read, facts, this.#removing === id);
    });
    devices.sort((a, b) => Number(b.isThis) - Number(a.isThis) || (b.lastUse ?? 0) - (a.lastUse ?? 0));
    const liveLogins = new Map((live?.logins ?? []).map((login) => [login.grant, login]));
    const now = this.#now();
    const canEnd = this.#source.endLogin !== undefined;
    const links = new Map(this.#hosts.filter((host) => host.platform === "chrome").map((host) => [host.hostId, host]));
    const logins = read.logins.map((row) => {
      const grant = encodeBase64url(row.grant);
      return listedLogin(row, {
        record: read.names.get(grant),
        isNamed: read.unnamed === undefined,
        heard: liveLogins.get(grant),
        link: links.get(grant),
        lastLinkUse: this.#linkUse.get(grant),
        now,
        canEnd,
        isEnding: this.#ending === grant,
        endedHere: this.#endedHere.get(grant),
      });
    });
    for (const login of logins) {
      if (login.ended !== undefined) {
        this.#source.onLoginEnded?.(login.grant);
      }
    }
    logins.sort((a, b) => Number(a.ended !== undefined) - Number(b.ended !== undefined) || (b.ended?.at ?? b.at) - (a.ended?.at ?? a.at));
    return { devices, logins, notices: noticesOf(devices, logins, this.#shown, encodeBase64url(read.me)) };
  }

  /**
   * This device's own record when it has none and didn't join by a pairing, whose approving device writes it (rule 138); the records of
   * logins the backend no longer keeps deleted, and, while this device's chain is the backend's newest, those of devices it no longer lists.
   */
  async #tidy(device: DevicesDevice, read: Read, isCurrent: boolean): Promise<void> {
    const me = recordId(read.me);
    const mine = read.registrations.find((registration) => same(registration.device, read.me));
    if (!read.devices.has(me) && mine?.added === undefined) {
      // While a move back may still bring it back, a record with a history (a move's deletion among them) is taken as it is: a label alone never
      // goes over the person's name, place and computer. Otherwise a deletion is written over, as any record is made again after one.
      const adopt = this.#moveBackPending();
      const written = await writeRecord(device, this.#routes, { kind: "device", id: me, version: 0 }, { label: this.#source.label() }, { adopt });
      if (written.ok && written.adopted !== true) {
        const devices = new Map(read.devices).set(me, { id: me, version: written.version, names: { label: this.#source.label() } });
        this.#read = { ...read, devices };
        this.#set(this.#listedFrom(this.#read));
      }
    }
    const listed = new Set(read.listed.map((entry) => recordId(entry.id)));
    const grants = new Set(read.logins.map((login) => recordId(login.grant)));
    for (const record of read.devices.values()) {
      if (isCurrent && !listed.has(record.id)) {
        await deleteRecord(device, this.#routes, { kind: "device", id: record.id, version: record.version });
      }
    }
    for (const record of read.names.values()) {
      if (!grants.has(record.id)) {
        await deleteRecord(device, this.#routes, { kind: "login", id: record.id, version: record.version });
      }
    }
  }

  /**
   * Brings the Sylo back to the cloud without its computer (client protocol, rule 997), from this device: signed after the person's presence
   * check, or on a desktop by the app's own native code; then stored and sent to both objects. What came of it, as a removal says it.
   */
  async dropHome(prompt: string): Promise<Removed> {
    const device = await this.#source.device();
    if (device === undefined) {
      return { ok: false, code: "unavailable_here" };
    }
    const nativeDrop = this.#source.nativeDrop;
    const dropped = await dropHome({
      device,
      routes: this.#routes,
      store: this.#source.store,
      prompt,
      ...(nativeDrop === undefined ? {} : { native: () => nativeDrop(false) }),
    });
    await this.#refresh();
    return dropped;
  }

  /**
   * Where the last head of this device's own verified chain says the Sylo lives (crypto objects spec, rule 265), whatever the session: read from
   * this device alone, so it answers offline too. Undefined where there is no device here or it can't say.
   */
  async chainHome(): Promise<ChainHome | undefined> {
    const device = await this.#source.current();
    const home = device?.home?.();
    if (device === undefined || home === undefined) {
      return undefined;
    }
    if (home === null) {
      return "cloud";
    }
    return same(home, device.id) ? "here" : "elsewhere";
  }

  async #remove(id: string): Promise<boolean> {
    const target = decodeBase64url(id);
    const device = await this.#source.device();
    const entry = this.#snapshot.devices.find((each) => each.id === id);
    if (device === undefined || target === undefined || entry === undefined) {
      this.#set({ problem: { code: "unavailable_here", line: removalLine("unavailable_here") } });
      return false;
    }
    this.#removing = id;
    this.#setListed();
    const home = device.home?.();
    const nativeDrop = this.#source.nativeDrop;
    const removesHome = home != null && home.length === target.length && home.every((byte, index) => byte === target[index]);
    // Removing the computer that hosts the Sylo brings it back to the cloud in the same head (client protocol, rule 997); on a desktop the app's
    // own native code signs that head.
    const removed =
      removesHome && nativeDrop !== undefined
        ? await dropHome({
            device,
            routes: this.#routes,
            store: this.#source.store,
            prompt: removalPrompt(),
            native: () => nativeDrop(true),
            removes: target,
            ...this.#withLine(device),
          })
        : await removeDevice({ device, routes: this.#routes, store: this.#source.store, target, prompt: removalPrompt(), ...this.#withLine(device) });
    this.#removing = undefined;
    if (!removed.ok) {
      this.#setListed();
      this.#set({ problem: { code: removed.code, line: removalLine(removed.code) } });
      return false;
    }
    if (removed.state === "unconfirmed") {
      // Signed and sent, with no answer: nothing is removed until the backend holds it. The device stays in the list, its record
      // stays, and the person is told it isn't confirmed; the next look sends the same bytes again.
      this.#setListed();
      this.#set({ problem: { code: "unconfirmed", line: removalLine("unconfirmed") } });
      return false;
    }
    // a record only as last read, its keeper not reached then, is left to the next look's tidy
    const record = this.#read?.unnamed === undefined ? this.#read?.devices.get(id) : undefined;
    if (record !== undefined) {
      await deleteRecord(device, this.#routes, { kind: "device", id, version: record.version });
    }
    if (entry.web !== undefined) {
      // the account's talk card is owed a turn now (crypto objects spec, rule 391), and nothing of the removal waits for it
      this.#source.talkAgain?.();
    }
    await this.#refresh();
    if (removed.state !== "removed") {
      this.#set({ problem: { code: removed.state, line: removalLine(removed.state) } });
    } else if (entry.web === undefined) {
      // a full device keeps the account's root key after its removal (crypto objects spec, "Removing a device is not revocation"); a web
      // device holds none, and its removal gives the Vault a new key
      this.#set({ problem: { code: "keeps_keys", line: removalLine("keeps_keys") } });
    }
    return true;
  }

  async #rename(target: RenameTarget, text: string): Promise<RenameResult> {
    const refused = (code: string): RenameResult => ({ ok: false, code, line: renameLine(code) });
    const label = cleanLabel(text);
    if (label === undefined) {
      return refused("invalid");
    }
    const read = this.#read;
    const device = await this.#source.device();
    // a record not read this time could be written over what another device wrote since
    if (device === undefined || read === undefined || read.unnamed !== undefined) {
      return refused("unavailable_here");
    }
    const { kind, id } = target;
    const listed =
      kind === "device" ? read.listed.some((entry) => encodeBase64url(entry.id) === id) : read.logins.some((row) => encodeBase64url(row.grant) === id);
    if (!listed) {
      return refused("not_listed");
    }
    const kept = (kind === "device" ? read.devices : read.names).get(id);
    // the rest of what the record says (where it joined, which computer it is) is written again as it was: only the label changes
    const { place, machine, synced, scopes } = kept?.names ?? {};
    const names: Names = {
      label,
      ...(place === undefined ? {} : { place }),
      ...(machine === undefined ? {} : { machine }),
      ...webMembersOf(kind, kept?.names),
      ...(synced === undefined ? {} : { synced }),
      ...(scopes === undefined ? {} : { scopes }),
    };
    // Moved on since this read: the new label goes over what the record says now, never over fewer facts than it holds.
    const { written, wrote } = await this.#writeOver(device, { kind, id, version: kept?.version ?? 0 }, names, {
      merge: (now) => ({ ...now.names, label, ...(kind === "login" ? { own: true as const } : {}) }),
      gone: names,
    });
    if (!written.ok) {
      return refused(written.code);
    }
    const record: KeptRecord = { id, version: written.version, names: wrote };
    const next = new Map(kind === "device" ? read.devices : read.names).set(id, record);
    const renamed: Read = kind === "device" ? { ...read, devices: next } : { ...read, names: next };
    this.#read = renamed;
    tellChromeNames(device, renamed);
    this.#setListed();
    return { ok: true };
  }

  /** The web logins whose record lacks the computer their browser says it runs on (rule 1103), or the name of it, as `frame` heard it: what a full device writes. */
  #webPlacings(read: Read, frame: DevicesFrame): readonly { readonly grant: string; readonly kept: KeptRecord; readonly names: Names }[] {
    if (read.unnamed !== undefined) {
      return [];
    }
    const now = this.#now();
    return frame.logins.flatMap((heard) => {
      const kept = read.names.get(heard.grant);
      const row = read.logins.find((login) => encodeBase64url(login.grant) === heard.grant);
      const names =
        kept === undefined || row === undefined || row.kind === "hands" || endedOf(row, now) !== undefined ? undefined : placedNames(kept.names, heard);
      return kept === undefined || names === undefined ? [] : [{ grant: heard.grant, kept, names }];
    });
  }

  async #placeWebs(): Promise<void> {
    const device = await this.#source.device();
    const live = this.#live;
    if (device === undefined || live === undefined) {
      return;
    }
    // each in its own read of what is kept now: another turn may have written first
    for (const { grant } of this.#read === undefined ? [] : this.#webPlacings(this.#read, live)) {
      const read = this.#read;
      const placing = read === undefined ? undefined : this.#webPlacings(read, live).find((each) => each.grant === grant);
      const heard = live.logins.find((login) => login.grant === grant);
      if (read === undefined || placing === undefined || heard === undefined) {
        continue;
      }
      const { written, wrote } = await this.#writeOver(device, { kind: "login", id: grant, version: placing.kept.version }, placing.names, {
        merge: (now) => placedNames(now.names, heard),
        gone: undefined,
      });
      if (written.ok) {
        const now = this.#read ?? read;
        this.#read = { ...now, names: new Map(now.names).set(grant, { id: grant, version: written.version, names: wrote }) };
        this.#setListed();
      }
    }
  }

  async #reportMachine(machine: string): Promise<boolean> {
    const read = this.#read;
    const device = await this.#source.device();
    if (!isMachineId(machine) || device === undefined || read === undefined || read.unnamed !== undefined) {
      return false;
    }
    const me = recordId(read.me);
    const kept = read.devices.get(me);
    // a device with no record yet has it written by the one that approved it, or by this core's own tidy: the computer is told once that exists
    if (kept === undefined) {
      return false;
    }
    if (kept.names.machine === machine) {
      return true;
    }
    // Moved on since this read: the computer goes into the record as it is now (taken as it is when it says it already), and nothing is
    // written over a record no longer there.
    const { written, wrote } = await this.#writeOver(
      device,
      { kind: "device", id: me, version: kept.version },
      { ...kept.names, machine },
      {
        merge: (now) => (now.names.machine === machine ? undefined : { ...now.names, machine }),
        gone: undefined,
      },
    );
    if (!written.ok) {
      return false;
    }
    this.#read = { ...read, devices: new Map(read.devices).set(me, { id: me, version: written.version, names: wrote }) };
    this.#setListed();
    return true;
  }

  /**
   * `names` written as a record after `version`, read anew if another writer moved it first: what goes over it then is `merge` of it as it is
   * now (undefined: it says it already, and is taken as it is), or `gone` where none is live (undefined: nothing; and nothing while a move back
   * may still bring back a deletion), so no write puts back fewer facts than the record holds. Answers what it wrote, or took.
   */
  async #writeOver(
    device: DevicesDevice,
    record: { readonly kind: "device" | "login"; readonly id: string; readonly version: number },
    names: Names,
    rebuild: { readonly merge: (now: KeptRecord) => Names | undefined; readonly gone: Names | undefined },
  ): Promise<{ readonly written: Awaited<ReturnType<typeof writeRecord>>; readonly wrote: Names }> {
    let wrote = names;
    let taken: KeptRecord | undefined;
    let waits = false;
    const again = async (): Promise<Names | undefined> => {
      const now = await this.#recordNow(device, record.kind, record.id);
      if (now === undefined) {
        waits = this.#moveBackPending();
        wrote = waits ? wrote : (rebuild.gone ?? wrote);
        return waits ? undefined : rebuild.gone;
      }
      const next = now === "unread" ? undefined : rebuild.merge(now);
      taken = now !== "unread" && next === undefined ? now : undefined;
      wrote = next ?? wrote;
      return next;
    };
    const written = await writeRecord(device, this.#routes, record, names, { again });
    if (!written.ok && taken !== undefined) {
      return { written: { ok: true, version: taken.version }, wrote: taken.names };
    }
    // Held while the cloud puts back a move back, or a deletion it may still bring back: this device can't write it just now, and says so.
    return { written: !written.ok && (written.code === PUTTING_BACK || waits) ? { ok: false, code: "unavailable_here" } : written, wrote };
  }

  /**
   * Whether a move back may still bring back what a move deleted, as far as this device heard (client protocol, rule 997): the cloud's steps say
   * it imports or puts back, or they or its word still count records left or set aside. A deletion the device sees can't say whose it is.
   */
  #moveBackPending(): boolean {
    const steps = this.#reach?.steps;
    const back = this.#reach?.back;
    const counted = (steps?.left ?? 0) + (steps?.aside ?? 0) + (back?.left ?? 0) + (back?.aside ?? 0);
    return steps?.stage === "importing" || steps?.stage === "putting_back" || counted > 0;
  }

  /** A record as the records' keeper holds it now, read anew: undefined when it holds none live, `unread` when it can't be read. */
  async #recordNow(device: DevicesDevice, kind: "device" | "login", id: string): Promise<KeptRecord | undefined | "unread"> {
    const read = await readRecords(device, this.#routes, kind).catch(() => undefined);
    return read?.ok === true ? read.value.find((record) => record.id === id) : "unread";
  }

  async #end(grant: string): Promise<void> {
    await this.#endEach([grant]);
  }

  /**
   * Ends each login in turn, then reads the list once; the first one that did not end is said as the problem line, after that read (which would
   * otherwise clear it), and none that did is undone by it.
   */
  async #endEach(grants: readonly string[]): Promise<void> {
    const endLogin = this.#source.endLogin;
    if (endLogin === undefined) {
      this.#set({ problem: { code: "unavailable_here", line: endLine("unavailable_here") } });
      return;
    }
    let failed: string | undefined;
    for (const grant of grants) {
      this.#ending = grant;
      this.#setListed();
      const ended = await endLogin(grant).catch(() => "failed" as const);
      this.#ending = undefined;
      if (ended === "ended") {
        this.#endedHere.set(grant, this.#now());
        this.#source.onLoginEnded?.(grant);
      } else {
        failed ??= ended;
      }
    }
    await this.#refresh();
    if (failed !== undefined) {
      this.#set({ problem: { code: failed, line: endLine(failed) } });
    }
  }

  async #loadShown(device: DevicesDevice): Promise<Set<string> | undefined> {
    if (this.#shown !== undefined) {
      return this.#shown;
    }
    const text = await this.#source.store.get(`${SHOWN_PREFIX}${encodeBase64url(device.account())}`);
    if (text === undefined) {
      return undefined;
    }
    try {
      const value: unknown = JSON.parse(text);
      this.#shown = new Set(Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);
    } catch {
      this.#shown = new Set();
    }
    return this.#shown;
  }

  async #keepShown(): Promise<void> {
    const read = this.#read;
    const shown = this.#shown;
    if (read !== undefined && shown !== undefined) {
      await this.#source.store.set(`${SHOWN_PREFIX}${read.account}`, JSON.stringify([...shown].slice(-MAX_SHOWN)));
    }
  }

  #setListed(): void {
    if (this.#read !== undefined) {
      this.#set(this.#listedFrom(this.#read));
    }
  }

  #set(change: { readonly [K in keyof DevicesSnapshot]?: DevicesSnapshot[K] | undefined }): void {
    if (this.#isDisposed) {
      return;
    }
    const next: Record<string, unknown> = { ...this.#snapshot };
    for (const [name, value] of Object.entries(change)) {
      if (value === undefined) {
        delete next[name];
      } else {
        next[name] = value;
      }
    }
    const wasRemoved = this.#snapshot.state === "removed";
    this.#snapshot = next as unknown as DevicesSnapshot;
    if (!wasRemoved && this.#snapshot.state === "removed") {
      this.#source.onRemoved?.();
    }
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** How a login ended, as the backend keeps it, or by its own time when the backend hasn't said yet. */
function endedOf(row: LoginRow, now: number): { readonly at: number; readonly how: string } | undefined {
  if (row.ended !== undefined && row.end !== undefined) {
    return { at: row.ended, how: row.end };
  }
  return row.exp <= now ? { at: row.exp, how: "expired" } : undefined;
}

/** What a full device's entry is made from beside the head's: its registration, its record, your Sylo's last session from it. */
interface DeviceFacts {
  readonly registration: Registration | undefined;
  readonly record: KeptRecord | undefined;
  readonly seen: number | undefined;
  /** What this device registers as, for this device's own entry before its registration is read. */
  readonly ownPlatform: DevicePlatformName | undefined;
  /** Whether this device takes a browser's chats back (`DevicesSource.takeChatsBack`), and whether it is doing so for this one now. */
  readonly takesChats: boolean;
  readonly takingChats: boolean;
}

function listedDevice(entry: ListedEntry, read: Read, facts: DeviceFacts, isRemoving: boolean): ListedDevice {
  const { registration, record } = facts;
  const isThis = same(entry.id, read.me);
  const platform = platformOf(registration?.platform) ?? (isThis ? facts.ownPlatform : undefined);
  const by = registration?.by === undefined ? undefined : encodeBase64url(registration.by);
  const label = record === undefined ? undefined : tidyLabel(record.names.label);
  return {
    kind: "device",
    id: encodeBase64url(entry.id),
    // a label written before the friendly model names is read as a device would write it now
    name: label ?? deviceName(platform),
    ...member("label", label),
    ...member("platform", platform),
    ...member("lastUse", latest(registration?.seen, facts.seen)),
    ...member("place", record?.names.place),
    ...member("machine", record?.names.machine),
    isThis,
    ...member("added", registration?.added),
    ...member("addedBy", by),
    isDev: entry.dev,
    canRemove: !isThis && read.blocked === undefined,
    isRemoving,
    canRename: !isRemoving && read.unnamed === undefined,
    ...(entry.web === undefined ? {} : { web: webOf(entry.web, record, facts, isRemoving) }),
  };
}

/** A web entry's part of the list (`ListedDevice.web`): from the head, its record, and whether this device takes its chats back. */
function webOf(
  web: NonNullable<ListedEntry["web"]>,
  record: KeptRecord | undefined,
  facts: DeviceFacts,
  isRemoving: boolean,
): NonNullable<ListedDevice["web"]> {
  const talk = record?.names.talk === true;
  return {
    until: web.until,
    ...member("synced", record?.names.synced),
    scopes: record?.names.scopes ?? [],
    ...(talk ? { talk } : {}),
    ...(facts.takesChats && talk && !isRemoving ? { canTakeChats: true } : {}),
    ...(facts.takingChats ? { isTakingChats: true } : {}),
  };
}

/** What a web login's entry is made from beside the backend's row: its record, your Sylo's live word on it, and what this device can do. */
interface LoginFacts {
  readonly record: KeptRecord | undefined;
  /** Whether its record was read this time: only then is it renamed. */
  readonly isNamed: boolean;
  readonly heard: DevicesFrame["logins"][number] | undefined;
  /** A Chrome link's host entry, when your Sylo lists one under this grant. */
  readonly link: Pick<ListedHost, "state" | "since" | "linkedAt" | "machine"> | undefined;
  /** The latest use of the link this device has watched, which outlasts the link's entry in your Sylo's hosts. */
  readonly lastLinkUse: number | undefined;
  readonly now: number;
  readonly canEnd: boolean;
  readonly isEnding: boolean;
  /** When this device ended it, before the backend's row or your Sylo's list said so. */
  readonly endedHere: number | undefined;
}

/** The members a rename keeps of a web login's record, and marks it the person's own name (rule 1103): no computer's name ever replaces it. */
function webMembersOf(kind: "device" | "login", names: Names | undefined): Pick<Names, "computer" | "own"> {
  return kind === "login" ? { ...(names?.computer === undefined ? {} : { computer: names.computer }), own: true } : {};
}

/** The computer id a web login says: its Chrome link's, else its record's, else what your Sylo heard from its browser. */
function loginMachine(
  record: KeptRecord | undefined,
  heard: DevicesFrame["logins"][number] | undefined,
  link: { readonly machine?: string } | undefined,
): string | undefined {
  return link?.machine ?? record?.names.machine ?? heard?.machine;
}

/**
 * A web login's record as it is once its browser has said the computer it runs on (rule 1103), or undefined when it already says it. The label becomes
 * "Chrome on <computer>" only while it is still what the browser wrote for itself, and never once the person named it.
 */
function placedNames(names: Names, heard: { readonly machine?: string; readonly computer?: string }): Names | undefined {
  const { machine, computer } = heard;
  if (!isMachineId(machine)) {
    return undefined;
  }
  const known = computer ?? names.computer;
  const isAuto = names.own !== true && (isBrowserLabel(names.label) || (names.computer !== undefined && names.label === `Chrome on ${names.computer}`));
  const label = isAuto && known !== undefined ? `Chrome on ${known}` : names.label;
  if (names.machine === machine && names.computer === known && names.label === label) {
    return undefined;
  }
  return { ...names, label, machine, ...(known === undefined ? {} : { computer: known }) };
}

function listedLogin(row: LoginRow, facts: LoginFacts): ListedLogin {
  const { record, heard, link, now } = facts;
  const isChrome = row.kind === "hands";
  const ended =
    heard?.ended !== undefined
      ? { at: heard.ended, how: heard.reason ?? "ended" }
      : (endedOf(row, now) ?? (facts.endedHere === undefined ? undefined : { at: facts.endedHere, how: "cancelled" }));
  const isOpen = heard === undefined ? undefined : heard.open > 0;
  // a browser says "Chrome on macOS" once, when it logs in; it is read as people say it ("Chrome on Mac")
  const label = record === undefined || isChrome ? record?.names.label : tidyLabel(record.names.label);
  return {
    kind: "login",
    grant: encodeBase64url(row.grant),
    name: isChrome ? chromeName(record?.names.label) : (label ?? loginName()),
    ...member("label", label),
    ...member("place", record?.names.place),
    by: encodeBase64url(row.by),
    at: row.at,
    exp: row.exp,
    // A Chrome's link is its own activity: connected now, or when it last was (the hour the backend keeps is only when it was set up)
    ...member(
      "lastUse",
      latest(
        row.seen,
        heard?.last,
        isOpen === true ? now : undefined,
        link === undefined ? undefined : linkUse(link, now),
        facts.lastLinkUse,
        endUse(isChrome, ended, facts.lastLinkUse),
      ),
    ),
    ...member("isOpen", isOpen),
    ...member("machine", loginMachine(record, heard, link)),
    ...member("ended", ended),
    ...(isChrome ? { isChrome: true as const } : {}),
    canEnd: ended === undefined && facts.canEnd,
    isEnding: facts.isEnding,
    canRename: ended === undefined && facts.isNamed,
  };
}

/** A Chrome ended by a person was in use until then, when this device didn't watch its link; a lapsed one wasn't used at its expiry. */
function endUse(isChrome: boolean, ended: { readonly at: number; readonly how: string } | undefined, watched: number | undefined): number | undefined {
  return isChrome && ended !== undefined && ended.how !== "expired" && watched === undefined ? ended.at : undefined;
}

/** When a Chrome's link was last in use: now while it is connected, else when it went quiet (never before it was linked). */
function linkUse(link: Pick<ListedHost, "state" | "since" | "linkedAt">, now: number): number {
  return link.state === "offline" ? Math.max(link.since, link.linkedAt) : now;
}

/**
 * The notices for what `shown` doesn't hold: devices but this one, and logins still on. None before the first look is kept. A Chrome this very
 * device approved is not told again: the person just did it, and it is listed once below.
 */
function noticesOf(devices: readonly ListedDevice[], logins: readonly ListedLogin[], shown: ReadonlySet<string> | undefined, me: string): DevicesNotice[] {
  if (shown === undefined) {
    return [];
  }
  const added = devices
    .filter((each) => !each.isThis && !shown.has(`device:${each.id}`))
    .map(
      (each): DevicesNotice => ({ kind: "device", id: each.id, name: each.name, ...member("place", each.place), ...member("at", each.added), canEnd: false }),
    );
  const loggedIn = logins
    .filter((each) => each.ended === undefined && !shown.has(`login:${each.grant}`) && !(each.isChrome === true && each.by === me))
    .map((each): DevicesNotice => ({ kind: "login", id: each.grant, name: each.name, ...member("place", each.place), at: each.at, canEnd: each.canEnd }));
  return [...added, ...loggedIn];
}

/** `{ name: value }`, or nothing when `value` is undefined: for a member an entry may leave out. */
function member<K extends string, V>(name: K, value: V | undefined): { readonly [P in K]?: V } {
  return (value === undefined ? {} : { [name]: value }) as { readonly [P in K]?: V };
}
