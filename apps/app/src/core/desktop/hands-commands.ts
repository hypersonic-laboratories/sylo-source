// The page's side of the desktop app's own commands: the twenty-seven its window is granted (capabilities/hands.json for Computer use on a Mac,
// opening at login, keeping the Mac awake and reopening the app; capabilities/device.json for this computer's own: the app's updates, the
// system's notifications and their setting, and the native side's error reports), typed from what the app takes and answers
// (apps/desktop/src-tauri/src/hands/commands.rs, src/notify, src/diagnostics.rs). The page reads status and asks for changes; the host decides, and a change that
// loosens anything waits for the person's own yes in a confirmation the host draws. Nothing here runs an op, answers an Ask or reads what an op
// read. Which window has a host to ask is hands.ts's to say (hands.web.ts on the web).

import { encodeBase64url } from "@sylo/protocol/base64url";

/** The page's commands: exactly the ones the window's two capabilities grant. */
export const HANDS_COMMANDS = [
  "hands_state",
  "hands_wait",
  "hands_activity",
  "hands_request_permission",
  "hands_open_settings",
  "hands_set_policy",
  "hands_pause",
  "hands_choose",
  "hands_token",
  "hands_unlink",
  "login_item_get",
  "login_item_set",
  "app_relaunch",
  "window_tint",
  "hands_set_keep_awake",
  "update_state",
  "update_install",
  "update_check",
  "update_open_download",
  "hands_take_join",
  "hands_reset_permission",
  "hands_set_remote",
  "hands_relink",
  "hands_place",
  "notify_show",
  "notify_previews_get",
  "notify_previews_set",
  "diagnostics_take",
  "hands_set_slack_code",
  "hands_session",
  "hands_session_forget",
] as const;
export type HandsCommand = (typeof HANDS_COMMANDS)[number];

/** How a command reaches the native host. Only the desktop window has one. */
export type Invoke = (command: HandsCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>;

export const VERDICTS = ["allow", "ask", "deny"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const OP_CLASSES = ["see", "change", "send", "delete"] as const;
export type OpClass = (typeof OP_CLASSES)[number];
/** A folder has no send setting: nothing in a folder reaches anyone. */
export type FolderClass = Exclude<OpClass, "send">;

const PERMISSION_STATUSES = ["granted", "notAsked", "denied", "notGranted", "unknown"] as const;
export type PermissionStatus = (typeof PERMISSION_STATUSES)[number];

/** The panes of System Settings the page may ask the host to open. */
export type Pane = "accessibility" | "screenRecording" | "fullDiskAccess" | "calendars" | "contacts" | "filesAndFolders";

/** One of the system's own prompts. `apps` is control of the common apps, which the Mac asks about together: the page names none of them. */
export type PermissionRequest = { readonly kind: "accessibility" | "screenRecording" | "calendars" | "contacts" | "apps" };

const REFUSALS = [
  "invalid",
  "protected",
  "not_chosen",
  "not_installed",
  "busy",
  "throttled",
  "declined",
  "closed",
  "changed",
  "not_saved",
  "cancelled",
  "not_a_vault",
  "unavailable",
  "unsupported",
  "not_this_mac",
] as const;
/** Why the host didn't do what it was asked. */
export type Refusal = (typeof REFUSALS)[number];

/** Which claim of the session's token the host turned away (`invalid`, with a `why`): what lets the page say plainly why this Mac didn't link. */
export const TOKEN_WHYS = ["malformed", "wrong_env", "wrong_audience", "expired", "not_yet_valid", "no_account", "other_account"] as const;
export type TokenWhy = (typeof TOKEN_WHYS)[number];

export interface HandsPermissions {
  readonly accessibility: PermissionStatus;
  readonly screenRecording: PermissionStatus;
  readonly fullDiskAccess: PermissionStatus;
  readonly calendars: PermissionStatus;
  readonly contacts: PermissionStatus;
}

/** A folder the person chose, in `~` form. */
export interface ChosenFolder {
  readonly folder: string;
  /** The Sylo folder, where files are made and changed without asking. */
  readonly sylo: boolean;
  readonly see: Verdict;
  readonly change: Verdict;
  readonly delete: Verdict;
  /**
   * An Obsidian vault: the folder holds a `.obsidian` folder. `null` when it can't be told: the folder is in a place macOS guards and this
   * Mac has not given Sylo Full Disk Access, so the host does not look inside.
   */
  readonly vault?: boolean | null;
}

/**
 * Which link this Mac holds and whether it was made under the device the page names now (`this`), under another (`other`: the Mac moved to
 * hardware keys and the link did not follow), or before the host recorded the device (`unknown`). Ids only: never the secret.
 */
export interface MacLink {
  readonly hostId: string;
  readonly made: "this" | "other" | "unknown";
}

/** `hands_state`: status without anything an op read. */
export interface HandsState {
  /** Moves on every change the page can see; `wait` returns once it differs. */
  readonly version: number;
  readonly paused: boolean;
  /** The stored settings couldn't be read and were reset to nothing chosen. */
  readonly reset: boolean;
  /** This Mac works for the signed-in Sylo. Until then the page hands it no token of its own accord. */
  readonly linked: boolean;
  readonly connection: string;
  /** The host needs a fresh edge token to connect with. */
  readonly wantsToken: boolean;
  /** Whether the host holds the session to renew its own tokens with (`held`), holds none (`none`), or the backend no longer takes it (`signed_out`). */
  readonly session: "none" | "held" | "signed_out";
  /** The bundle id of the app being worked in, or undefined. */
  readonly acting: string | undefined;
  /** The host's own Ask is open, waiting for the person. */
  readonly asking: boolean;
  /** A confirmation or a picker of the host's is open on the window. */
  readonly confirming: boolean;
  readonly permissions: HandsPermissions;
  readonly folders: readonly ChosenFolder[];
  /**
   * Remote is on for this Mac: the phone and the person's other devices see every Claude Code session on it and start new ones in folders in the home
   * folder. One switch for the whole Mac, set on the Mac (the host asks the person first); a host that doesn't say reads as off.
   */
  readonly remote: boolean;
  /**
   * "Start Code sessions from Slack" on this Mac: a message the person sends Sylo in Slack may start Code here, in a copy of a folder they allowed, in the host's fixed
   * posture. Off by default; set on the Mac (the host asks the person first); a host that doesn't say reads as off.
   */
  readonly slackCode: boolean;
  /** "Keep this Mac awake while it's plugged in": the Mac holds it only while linked and not paused. */
  readonly keepAwake: boolean;
  /**
   * Where the app keeps the Sylo extension for a Chrome that loads it from a folder, in `~` form, once it has made it, and up to date from then on.
   * Absent when the app has none (a build without the extension): the Chrome Web Store route needs no folder.
   */
  readonly extensionFolder?: string;
  /**
   * Whether the Sylo extension is in this Mac's Chrome already (the Web Store's, or one loaded from the app's folder), as the app found it in the
   * browser's profiles: a yes or no, nothing else of the profile. Setup then says it is added without being told, and waits for its ask.
   */
  readonly chromeExtension: boolean;
  /**
   * Whether Google Chrome is installed on this Mac (its app is in Applications). Absent when the host does not say, which reads as not known:
   * the page never claims Chrome is missing on a host that did not look.
   */
  readonly chromeInstalled?: boolean;
  /** The id this Mac keeps for the signed-in account (client protocol rule 825), once linked: what tells the person's devices which computer this is. */
  readonly machine?: string;
  /** The name System Settings gives this Mac, from the Mac itself, so it is known while the Mac is offline too: what it is called until the person names its device. */
  readonly computerName?: string;
  /** The link this Mac holds, while linked; a host that doesn't say reads as none. */
  readonly link?: MacLink;
}

/** A change to the settings. Folders are named in `~` form, as `hands_state` gave them: the page never sends a path. */
export type PolicyChange =
  | { readonly kind: "removeFolder"; readonly folder: string }
  | { readonly kind: "setFolder"; readonly folder: string; readonly class: FolderClass; readonly verdict: Verdict }
  | { readonly kind: "keepSyloFolder" };

/** One line of the activity log. Its label may name a recipient, a note's title or a file's name, never what anything holds. */
export interface ActivityEntry {
  readonly seq: number;
  readonly at: number;
  readonly target: string;
  readonly op: string;
  readonly outcome: string;
  readonly code: string | undefined;
  readonly ms: number;
  readonly label: string;
}

export interface Refused {
  readonly ok: false;
  readonly code: Refusal;
  /** Only on a token the host refused: which claim it was. */
  readonly why?: TokenWhy;
}
/** What the host answered. A window without hands answers `unsupported`, as the host does for a command it doesn't have yet. */
export type Answer<T = object> = ({ readonly ok: true } & T) | Refused;

/** The longest wait the host holds, and the most log entries it reads at once. */
export const MAX_WAIT_MS = 25_000;
export const MAX_ACTIVITY = 100;
/** The longest token the host reads. */
export const MAX_TOKEN = 1024;

/**
 * The device the Mac's own host signs as (client protocol, rule 972): the tag its keys were made under, and the newest head it verified. A
 * first link also carries the account's whole chain of heads (`heads`), which the host checks against its own device's vault: a Mac links, with
 * no question, to the account that device belongs to and to no other.
 */
export interface HostDevice {
  readonly tag: string;
  readonly head: Uint8Array;
  readonly heads?: readonly Uint8Array[];
}

/** What a relink replaces: the host id of the link a linked Mac holds, or the computer an unlinked Mac is. */
export type RelinkTarget = { readonly replaces: string; readonly machine?: undefined } | { readonly machine: string; readonly replaces?: undefined };

/** Why an update stopped short: the download, its signature, the new build's own signature, the install, a place Sylo can't replace itself in, or the move to Applications. */
export const UPDATE_FAILURES = ["download", "signature", "publisher", "install", "not_writable", "move"] as const;
export type UpdateFailure = (typeof UPDATE_FAILURES)[number];

/** Why a downloaded build couldn't be put in place when Restart was pressed: the system won't let Sylo change itself where it is, no room on the disk, Sylo was moved while it ran, or something else. */
export const UPDATE_PROBLEMS = ["permission", "space", "moved", "other"] as const;
export type UpdateProblem = (typeof UPDATE_PROBLEMS)[number];

/**
 * Where the app's own update stands: nothing newer known; a newer build downloading (with how much, once known); downloaded and waiting for
 * Restart; Restart pressed while the Mac's hands work, so it waits for them (`on: "sylo"`: on the computer that hosts your Sylo, while it
 * finishes a run first); Restart pressed and under way until the window goes; (a Linux .deb, which its package manager owns and the app never
 * downloads) a newer build that waits on Sylo's download page; the last try stopped short; or (a Mac running Sylo from its DMG or Downloads)
 * a move to Applications first.
 */
export type UpdateStatus =
  | { readonly state: "current" }
  | { readonly state: "downloading"; readonly version: string; readonly percent: number | undefined }
  | { readonly state: "ready"; readonly version: string; readonly problem?: UpdateProblem }
  | { readonly state: "waiting"; readonly version: string; readonly on?: "sylo" }
  | { readonly state: "restarting"; readonly version: string | undefined }
  | { readonly state: "available"; readonly version: string }
  | { readonly state: "failed"; readonly code: UpdateFailure; readonly version: string | undefined }
  | { readonly state: "move" };

/** What a check the person asked for came to: a newer build (downloading, held or told), nothing newer, or no answer from the feed. */
export type UpdateChecked = "newer" | "none" | "failed";

/** An update status as the app answered it, or undefined for one this page doesn't know. */
export function readUpdate(value: Record<string, unknown> | undefined): UpdateStatus | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value.state === "current" || value.state === "move") {
    return { state: value.state };
  }
  const version = text(value.version) || undefined;
  // a press under way may not know its version yet (the computer's own check for it is still running)
  if (value.state === "restarting") {
    return { state: "restarting", version };
  }
  return value.state === "failed" ? readFailed(value, version) : readNewer(value, version);
}

// A stopped update: its code must be one this page knows; the version is there when it got as far as one.
function readFailed(value: Record<string, unknown>, version: string | undefined): UpdateStatus | undefined {
  const code = oneOf(UPDATE_FAILURES, value.code);
  return code === undefined ? undefined : { state: "failed", code, version };
}

// A newer build, which always names its version.
function readNewer(value: Record<string, unknown>, version: string | undefined): UpdateStatus | undefined {
  if (version === undefined) {
    return undefined;
  }
  if (value.state === "downloading") {
    const percent = count(value.percent);
    return { state: "downloading", version, percent: percent !== undefined && percent <= 100 ? percent : undefined };
  }
  if (value.state === "ready") {
    const problem = oneOf(UPDATE_PROBLEMS, value.problem);
    return problem === undefined ? { state: "ready", version } : { state: "ready", version, problem };
  }
  if (value.state === "waiting") {
    return value.on === "sylo" ? { state: "waiting", version, on: "sylo" } : { state: "waiting", version };
  }
  return value.state === "available" ? { state: "available", version } : undefined;
}

/** What a notification is about, as the phone's are (backend API spec, rule 109). */
export type NoticeKind = "message" | "card" | "task";

/**
 * A notification the page asks the app to show while the person isn't looking at the window. The app shows `title` and `body` only while
 * the previews setting is on (it reads the setting itself); off, it shows "Your Sylo" and the fixed words for `kind`.
 *
 * `chat` is a message in a chat with a person or a group (the chats spec, rule 54): shown whether or not the window is looked at, as the page decides
 * that by the chat open in front; titled with the contact's or the group's name, and off, or with no name, it says "New message" and names nobody.
 */
export interface DesktopNotice {
  readonly kind: NoticeKind | "chat";
  /** Your Sylo's name; for `chat`, the person's own name for the contact, or the group's. */
  readonly title: string;
  readonly body: string;
  /** `main`, or a side chat's id; for `chat`, a number the page gave the chat for this run, never its name or id (features/people-chats/desk-alerts.ts). */
  readonly chat: string;
}

/** A panic of the app's native side, as its record keeps it: where it happened, never what it said. */
export interface NativePanic {
  /** The source file from its crate's folder on (`src/hands/exec.rs`). */
  readonly file: string;
  readonly line: number;
  /** The part of the app it is in, from a fixed list (`hands`, `updates`, `dependency`…). */
  readonly category: string;
  readonly version: string;
}

/** What the native side has to report, given once: its last panic, and whether the run before this one ended without a clean exit. */
export interface NativeDiagnostics {
  readonly panic: NativePanic | undefined;
  readonly uncleanExit: boolean;
  readonly system: "macos" | "windows" | "linux";
  readonly version: string;
}

const SYSTEMS = ["macos", "windows", "linux"] as const;
const CATEGORY = /^[a-z_]{1,32}$/;
const SOURCE_FILE = /^[\w./-]{0,160}$/;
const VERSION = /^[0-9A-Za-z.+-]{0,64}$/;

function readPanic(value: unknown): NativePanic | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { file, category, version } = value;
  const line = count(value.line);
  if (typeof file !== "string" || !SOURCE_FILE.test(file) || typeof category !== "string" || !CATEGORY.test(category) || line === undefined) {
    return undefined;
  }
  return { file, line, category, version: typeof version === "string" && VERSION.test(version) ? version : "" };
}

/** The native side's report as it answered, read strictly: anything this page doesn't know is no report. */
export function readDiagnostics(value: Record<string, unknown> | undefined): NativeDiagnostics | undefined {
  const system = oneOf(SYSTEMS, value?.system);
  if (value === undefined || system === undefined) {
    return undefined;
  }
  const version = typeof value.version === "string" && VERSION.test(value.version) ? value.version : "";
  return { panic: readPanic(value.panic), uncleanExit: value.uncleanExit === true, system, version };
}

export interface Hands {
  /** The status, or undefined where this window has no hands: a phone, a browser tab, Windows, Linux, a Mac whose host couldn't start. */
  state(): Promise<HandsState | undefined>;
  /** Holds until the version isn't `after`, or `timeoutMs` passed, and gives the version then; undefined when the host held no wait. */
  wait(after: number, timeoutMs: number): Promise<number | undefined>;
  activity(limit: number, before?: number): Promise<Answer<{ readonly entries: readonly ActivityEntry[] }>>;
  requestPermission(request: PermissionRequest): Promise<Answer>;
  openSettings(pane: Pane): Promise<Answer>;
  /**
   * Forgets what macOS holds for this app under Accessibility, Screen Recording or Full Disk Access, so the next ask is a fresh one: for an entry
   * a different copy of Sylo left, which System Settings shows switched on while macOS still refuses. It only takes away; nothing is granted.
   */
  resetPermission(pane: "accessibility" | "screenRecording" | "fullDiskAccess"): Promise<Answer>;
  /** Tightening applies at once. Anything that loosens is answered only after the host's own confirmation, and may come back refused. */
  setPolicy(changes: readonly PolicyChange[]): Promise<Answer<{ readonly saved: boolean }>>;
  /** Pausing applies at once; resuming waits for the host's confirmation. */
  pause(paused: boolean): Promise<Answer<{ readonly saved: boolean }>>;
  /** Turning Remote off applies at once; turning it on is answered only after the host's own confirmation on this Mac, and may come back refused. */
  setRemote(on: boolean): Promise<Answer<{ readonly saved: boolean }>>;
  /** As `setRemote`, for "Start Code sessions from Slack": off at once, on only after the host's own confirmation on this Mac (default Don't Allow). */
  setSlackCode(on: boolean): Promise<Answer<{ readonly saved: boolean }>>;
  /**
   * The system's picker. `chosen` is the folder in `~` form. `vault` is the folder picker for an Obsidian vault: the
   * Mac adds it with a vault's settings, or refuses a folder that holds no vault (`not_a_vault`). `needsFullDiskAccess` comes back for a
   * folder in a place macOS guards, which is kept but not looked into until Sylo has Full Disk Access.
   */
  choose(kind: "folder" | "vault"): Promise<Answer<{ readonly chosen: string | undefined; readonly needsFullDiskAccess?: boolean }>>;
  /**
   * Hands the host the session's edge token, and with it the device the host signs as (client protocol, rule 972): this device's keys' tag and
   * its newest verified head, which the host checks itself. The host checks the token. A first link takes the device's whole chain too, and
   * the host links with no question only when it is the chain of the account its own device belongs to.
   */
  token(token: string, device?: HostDevice): Promise<Answer>;
  unlink(): Promise<Answer>;
  /**
   * Hands the host the session's secret, so it asks the backend for its own edge tokens and its link recovers with no page behind it. Only a signed-in
   * session, and only where the host is linked; the host never hands it back. Idempotent: the same session again changes nothing.
   */
  session(session: string): Promise<Answer>;
  /** The person signed out: the host forgets the session it holds, in memory and in the system's keystore. */
  forgetSession(): Promise<Answer>;
  /**
   * Makes the Mac's link again under `device`, the device this page names now, for the account the Mac works for: it never asks the person and
   * never links another account (the host holds the same checks as a first link, and refuses with `invalid`). A linked Mac names the host id it
   * replaces (`replaces`) and answers it as `replaced`; a Mac with no link names the computer it is (`machine`, the id the edge lists for it),
   * which the host takes only when it is its own (`not_this_mac` otherwise), and answers `replaced: undefined`. Only follow-move.ts calls it.
   */
  relink(token: string, device: HostDevice, target: RelinkTarget): Promise<Answer<{ readonly replaced: string | undefined }>>;
  /**
   * Tells the host what the person calls the computer `device` (its id in base64url, from the device list), so the menu bar can say where the
   * Sylo lives when the head the host checked names that computer as the home. Display only; the host keeps it in memory and ignores it for any
   * other computer.
   */
  place(device: string, name: string): Promise<Answer>;
  /** Whether the app opens at login, or undefined where it can't: outside Sylo.app, or without hands. */
  loginItem(): Promise<boolean | undefined>;
  /** Turning it off applies at once; turning it on is answered only after the host's own confirmation, and may come back refused. */
  setLoginItem(enabled: boolean): Promise<Answer<{ readonly enabled: boolean }>>;
  /** Quits the app and opens it again, window showing. It answers only when it couldn't: otherwise this page is gone. */
  relaunch(): Promise<Answer>;
  /** Colours the window's title bar like the page's backdrop (`#rrggbb`), so the bar and the page read as one. */
  tint(color: string): Promise<Answer>;
  /** Turning it off applies at once; turning it on is answered only after the host's own confirmation, and may come back refused. */
  setKeepAwake(enabled: boolean): Promise<Answer<{ readonly enabled: boolean }>>;
  /** The app's own update, or undefined where it checks for none: a build with no feed, another system, a browser tab. */
  update(): Promise<UpdateStatus | undefined>;
  /** Asks the feed now (the answer comes once it did), with the state after; undefined where the app checks for none. */
  checkUpdate(): Promise<{ readonly checked: UpdateChecked; readonly status: UpdateStatus } | undefined>;
  /**
   * Installs the update that is downloaded and opens the app again, or (a Mac running Sylo from a read-only place) moves it to Applications and
   * opens it there. On success the page is gone; an answer that comes says it waits for the Mac's hands to finish, or couldn't.
   */
  installUpdate(): Promise<Answer<{ readonly waiting: boolean }>>;
  /** Opens Sylo's download page for the new .deb in the system's browser. The app holds the address: this page names none. */
  openUpdateDownload(): Promise<Answer>;
  /**
   * The pairing code the Sylo extension on this Mac handed to the host, taken once (the host forgets it as it answers), or none. A window with
   * no hands never has one: it answers `unsupported`, and the poll stops. The code is carried as the host holds it, `K7MPQ9WX4J`. With a code comes
   * this Mac's own name as the system gives it (`computer`), which the sheet compares with the name the offer says. `wake` is true when the browser's
   * host woke this running app (a sign-in waits on the Vault): the app connects to your Sylo at once if it is not connected. It comes with or without a code.
   */
  takeJoin(): Promise<Answer<{ readonly code: string | undefined; readonly computer?: string; readonly wake?: true }>>;
  /** Shows a system notification unless the person is looking at the window (`shown` false then); its words follow the previews setting. */
  notify(notice: DesktopNotice): Promise<Answer<{ readonly shown: boolean }>>;
  /** The previews setting as this computer keeps it, or undefined where the window has no app around it. */
  previews(): Promise<boolean | undefined>;
  setPreviews(on: boolean): Promise<Answer<{ readonly previews: boolean }>>;
  /** The native side's report, taken once (the app forgets it as it answers), or undefined where there is none to ask. */
  takeDiagnostics(): Promise<NativeDiagnostics | undefined>;
}

const UNSUPPORTED: Refused = { ok: false, code: "unsupported" };

type Done = { readonly ok: true; readonly members: Record<string, unknown> } | Refused;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(names: readonly T[], value: unknown): T | undefined {
  return names.find((name) => name === value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function list<T>(value: unknown, read: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: T[] = [];
  for (const item of value) {
    const one = read(item);
    if (one === undefined) {
      return undefined;
    }
    items.push(one);
  }
  return items;
}

function readPermissions(value: unknown): HandsPermissions | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const accessibility = oneOf(PERMISSION_STATUSES, value.accessibility);
  const screenRecording = oneOf(PERMISSION_STATUSES, value.screenRecording);
  const fullDiskAccess = oneOf(PERMISSION_STATUSES, value.fullDiskAccess);
  const calendars = oneOf(PERMISSION_STATUSES, value.calendars);
  const contacts = oneOf(PERMISSION_STATUSES, value.contacts);
  if (accessibility === undefined || screenRecording === undefined || fullDiskAccess === undefined || calendars === undefined || contacts === undefined) {
    return undefined;
  }
  return { accessibility, screenRecording, fullDiskAccess, calendars, contacts };
}

function readFolder(value: unknown): ChosenFolder | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const folder = text(value.folder);
  const see = oneOf(VERDICTS, value.see);
  const change = oneOf(VERDICTS, value.change);
  const del = oneOf(VERDICTS, value.delete);
  if (folder === undefined || see === undefined || change === undefined || del === undefined) {
    return undefined;
  }
  const vault = value.vault === true || value.vault === null ? { vault: value.vault } : {};
  return { folder, sylo: value.sylo === true, see, change, delete: del, ...vault };
}

/**
 * The status as the host answered it, read strictly: a member missing or of a kind this page doesn't know is no status at all, so the page shows
 * nothing rather than a setting it misread. Members a later host adds are ignored.
 */
export function readState(value: unknown): HandsState | undefined {
  if (!isRecord(value) || value.supported !== true) {
    return undefined;
  }
  const version = count(value.version);
  const permissions = readPermissions(value.permissions);
  const folders = list(value.folders, readFolder);
  // a short text or nothing: the page shows it, and a long one is not a folder of ours
  const folder = text(value.extensionFolder);
  if (version === undefined || permissions === undefined || folders === undefined) {
    return undefined;
  }
  return {
    version,
    // Whatever isn't plainly said reads the careful way: paused, not linked, wanting nothing.
    paused: value.paused !== false,
    reset: value.reset === true,
    linked: value.linked === true,
    connection: text(value.connection) ?? "off",
    wantsToken: value.wantsToken === true,
    session: value.session === "held" || value.session === "signed_out" ? value.session : "none",
    acting: text(value.acting),
    asking: value.asking === true,
    confirming: value.confirming === true,
    permissions,
    folders,
    remote: value.remote === true,
    slackCode: value.slackCode === true,
    keepAwake: value.keepAwake === true,
    ...(folder === undefined || folder === "" || folder.length > 1024 ? {} : { extensionFolder: folder }),
    chromeExtension: value.chromeExtension === true,
    ...(typeof value.chromeInstalled === "boolean" ? { chromeInstalled: value.chromeInstalled } : {}),
    ...machineOf(value.machine),
    ...computerNameOf(value.computerName),
    ...linkOf(value.link),
  };
}

const LINK_MADE = ["this", "other", "unknown"] as const;

/** The link as a member to spread in, read strictly: both members, or nothing. */
function linkOf(value: unknown): { readonly link: MacLink } | Record<string, never> {
  if (!isRecord(value)) {
    return {};
  }
  const hostId = text(value.hostId);
  const made = oneOf(LINK_MADE, value.made);
  return hostId === undefined || hostId === "" || made === undefined ? {} : { link: { hostId, made } };
}

/** The computer's id as a member to spread in, or nothing when the Mac names none. */
function machineOf(value: unknown): { readonly machine: string } | Record<string, never> {
  const machine = text(value);
  return machine === undefined ? {} : { machine };
}

/** The Mac's own name as a member to spread in: 1 to 64 characters with no control character, else nothing. */
function computerNameOf(value: unknown): { readonly computerName: string } | Record<string, never> {
  const name = typeof value === "string" ? value.trim() : "";
  return name === "" || [...name].length > 64 || /[\p{Cc}\u2028\u2029]/u.test(name) ? {} : { computerName: name };
}

function readEntry(value: unknown): ActivityEntry | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const seq = count(value.seq);
  const at = count(value.at);
  const ms = count(value.ms);
  const target = text(value.target);
  const op = text(value.op);
  const outcome = text(value.outcome);
  const label = text(value.label);
  if (seq === undefined || at === undefined || ms === undefined || target === undefined || op === undefined || outcome === undefined || label === undefined) {
    return undefined;
  }
  return { seq, at, target, op, outcome, code: text(value.code), ms, label };
}

/**
 * The page's commands over `invoke`, and nothing else over it. Without one, no command is sent and every answer is `unsupported`: a phone and
 * a browser tab have no host to ask. An `invoke` that throws (a window whose capability grants no such command) reads as unsupported too.
 */
export function handsOver(invoke: Invoke | undefined): Hands {
  // Without a host there is nothing to send to: the answer is none.
  const send: Invoke = invoke ?? (() => Promise.resolve(undefined));
  // The host's answer when it has hands, or undefined: no host, a host that answered `supported: false`, or a call that failed.
  const ask = async (command: HandsCommand, args: Readonly<Record<string, unknown>> = {}): Promise<Record<string, unknown> | undefined> => {
    try {
      const value = await send(command, args);
      return isRecord(value) && value.supported === true ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const done = async (command: HandsCommand, args: Readonly<Record<string, unknown>> = {}): Promise<Done> => {
    const members = await ask(command, args);
    if (members === undefined) {
      return UNSUPPORTED;
    }
    if (members.ok === true) {
      return { ok: true, members };
    }
    const why = oneOf(TOKEN_WHYS, members.why);
    return { ok: false, code: oneOf(REFUSALS, members.code) ?? "unavailable", ...(why === undefined ? {} : { why }) };
  };
  const plain = async (command: HandsCommand, args: Readonly<Record<string, unknown>> = {}): Promise<Answer> => {
    const answer = await done(command, args);
    return answer.ok ? { ok: true } : answer;
  };
  const saved = async (command: HandsCommand, args: Readonly<Record<string, unknown>>): Promise<Answer<{ readonly saved: boolean }>> => {
    const answer = await done(command, args);
    return answer.ok ? { ok: true, saved: answer.members.saved === true } : answer;
  };
  return {
    state: async () => readState(await ask("hands_state")),
    wait: async (after, timeoutMs) => {
      const answer = await done("hands_wait", { after, timeoutMs: Math.min(Math.max(0, Math.trunc(timeoutMs)), MAX_WAIT_MS) });
      return answer.ok ? count(answer.members.version) : undefined;
    },
    activity: async (limit, before) => {
      const answer = await done("hands_activity", {
        limit: Math.min(Math.max(1, Math.trunc(limit)), MAX_ACTIVITY),
        ...(before === undefined ? {} : { before }),
      });
      if (!answer.ok) {
        return answer;
      }
      const entries = list(answer.members.entries, readEntry);
      return entries === undefined ? { ok: false, code: "unavailable" } : { ok: true, entries };
    },
    requestPermission: (request) => plain("hands_request_permission", { kind: request.kind }),
    openSettings: (pane) => plain("hands_open_settings", { pane }),
    resetPermission: (pane) => plain("hands_reset_permission", { pane }),
    setPolicy: (changes) => saved("hands_set_policy", { changes }),
    pause: (paused) => saved("hands_pause", { paused }),
    setRemote: (on) => saved("hands_set_remote", { on }),
    setSlackCode: (on) => saved("hands_set_slack_code", { on }),
    choose: async (kind) => {
      const answer = await done("hands_choose", { kind });
      return answer.ok
        ? {
            ok: true,
            chosen: text(answer.members.folder),
            ...(answer.members.needsFullDiskAccess === true ? { needsFullDiskAccess: true } : {}),
          }
        : answer;
    },
    // A token the host would refuse for its length alone never leaves the page.
    token: (token, device) =>
      token === "" || token.length > MAX_TOKEN
        ? Promise.resolve<Answer>({ ok: false, code: "invalid" })
        : plain(
            "hands_token",
            device === undefined
              ? { token }
              : {
                  token,
                  device: {
                    tag: device.tag,
                    head: encodeBase64url(device.head),
                    ...(device.heads === undefined ? {} : { heads: device.heads.map((each) => encodeBase64url(each)) }),
                  },
                },
          ),
    unlink: () => plain("hands_unlink"),
    // A session the host would refuse for its shape alone never leaves the page: base64url of 32 bytes is 43 characters.
    session: (session) => (session.length !== 43 ? Promise.resolve<Answer>({ ok: false, code: "invalid" }) : plain("hands_session", { session })),
    forgetSession: () => plain("hands_session_forget"),
    relink: async (token, device, target) => {
      if (token === "" || token.length > MAX_TOKEN || device.heads === undefined || device.heads.length === 0) {
        return { ok: false, code: "invalid" };
      }
      const answer = await done("hands_relink", {
        token,
        device: { tag: device.tag, head: encodeBase64url(device.head), heads: device.heads.map((each) => encodeBase64url(each)) },
        ...(target.replaces === undefined ? {} : { replaces: target.replaces }),
        ...(target.machine === undefined ? {} : { machine: target.machine }),
      });
      if (!answer.ok) {
        return answer;
      }
      const replaced = text(answer.members.replaced);
      return { ok: true, replaced: replaced === "" ? undefined : replaced };
    },
    place: (device, name) => plain("hands_place", { device, name }),
    loginItem: async () => {
      const answer = await done("login_item_get");
      return answer.ok && typeof answer.members.enabled === "boolean" ? answer.members.enabled : undefined;
    },
    setLoginItem: async (enabled) => {
      const answer = await done("login_item_set", { enabled });
      return answer.ok ? { ok: true, enabled: answer.members.enabled === true } : answer;
    },
    relaunch: () => plain("app_relaunch"),
    tint: (color) => plain("window_tint", { color }),
    update: async () => readUpdate(await ask("update_state")),
    checkUpdate: async () => {
      const answer = await done("update_check");
      if (!answer.ok) {
        return undefined;
      }
      const checked = oneOf(["newer", "none", "failed"] as const, answer.members.checked);
      const status = readUpdate(answer.members);
      return checked === undefined || status === undefined ? undefined : { checked, status };
    },
    installUpdate: async () => {
      const answer = await done("update_install");
      return answer.ok ? { ok: true, waiting: answer.members.waiting === true } : answer;
    },
    openUpdateDownload: () => plain("update_open_download"),
    setKeepAwake: async (enabled) => {
      const answer = await done("hands_set_keep_awake", { enabled });
      return answer.ok ? { ok: true, enabled: answer.members.enabled === true } : answer;
    },
    takeJoin: async () => {
      const answer = await done("hands_take_join");
      if (!answer.ok) {
        return answer;
      }
      const computer = text(answer.members.computer);
      return {
        ok: true,
        code: text(answer.members.code),
        ...(computer === undefined ? {} : { computer }),
        ...(answer.members.wake === true ? { wake: true as const } : {}),
      };
    },
    notify: async (notice) => {
      const answer = await done("notify_show", { kind: notice.kind, title: notice.title, body: notice.body, chat: notice.chat });
      return answer.ok ? { ok: true, shown: answer.members.shown === true } : answer;
    },
    previews: async () => {
      const answer = await done("notify_previews_get");
      return answer.ok && typeof answer.members.previews === "boolean" ? answer.members.previews : undefined;
    },
    setPreviews: async (on) => {
      const answer = await done("notify_previews_set", { previews: on });
      return answer.ok ? { ok: true, previews: answer.members.previews === true } : answer;
    },
    takeDiagnostics: async () => {
      const answer = await done("diagnostics_take");
      return answer.ok ? readDiagnostics(answer.members) : undefined;
    },
  };
}
